"""The per-process temp folder: every Claude process gets its own private `CLAUDE_CODE_TMPDIR`
folder, which goes with its contents once that process has ended, and an earlier run's
leftovers go at launch, by name, without following a link."""

from __future__ import annotations

import asyncio
import logging
import os
import stat
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_session import FORK, HANG_GUARD_S, eventually, watch
from viki_agent import osfs, protection, session_temp, winproc
from viki_agent import session as session_module
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import ClaudeDriver, DriverConfig
from viki_agent.session import SessionManager
from viki_agent.session_temp import ENV, SessionTemp, TempFolder
from viki_agent.state import AppState, Prefs

from replay import DEFAULT_INIT, SID, Entry, FakeSpawner, init_frame, out, result_frame, user_in

TURN = [user_in(), out(init_frame()), out(result_frame())]
CRASH = [
    user_in(),
    out(init_frame()),
    out({"type": "fake.stderr", "text": "segfault\n"}),
    out({"type": "fake.exit", "code": 3}),
]
KINDS = ["create", "open", "fork", "read_only", "profile", "root", "agent_cli"]


class Spawns:
    """A FakeSpawner that keeps each process's argv and environment."""

    def __init__(self, script: list[Entry]) -> None:
        self.fake = FakeSpawner(script)
        self.argvs: list[list[str]] = []
        self.envs: list[dict[str, str]] = []

    async def __call__(self, argv: Sequence[str], cwd: Path, env: Mapping[str, str]) -> Any:
        self.argvs.append(list(argv))
        self.envs.append(dict(env))
        return await self.fake(argv, cwd, env)


def _manager(
    base: Path, script: list[Entry], *, temp: SessionTemp | None
) -> tuple[SessionManager, Spawns]:
    spawns = Spawns(script)
    (base / "home" / "sessions").mkdir(parents=True, exist_ok=True)
    manager = SessionManager(
        config=DriverConfig(
            cli=("claude.exe",),
            vault=base,
            env={"PATH": "synthetic"},
            spawner=spawns,
            grace_s=0.05,
            poll_s=0.05,
            control_timeout_s=0.05,
        ),
        state=AppState(base / "state.json", Prefs(mode="auto", effort="low")),
        claude_home=base / "home",
    )
    if temp is not None:
        manager.bind_session_temp(temp)
    return manager, spawns


def _folder(env: Mapping[str, str], root: Path) -> Path:
    """The folder one process got: a private, 8-hex-named folder right under the root."""
    path = Path(env[ENV])
    assert path.parent == root.absolute() and len(path.name) == 8
    assert int(path.name, 16) >= 0 and path.name == path.name.lower()
    protection.require_private_directory(path)
    return path


async def _settled(driver: ClaudeDriver) -> None:
    """Wait for _on_exit's release when the exit got there before a close's."""
    if driver._temp_release is not None:
        await asyncio.wait_for(asyncio.shield(driver._temp_release), HANG_GUARD_S)


def _link(target: Path, at: Path) -> None:
    """A junction on Windows (no privilege needed), a symlink elsewhere."""
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(at))
    else:
        at.symlink_to(target, target_is_directory=True)


def _actor(manager: SessionManager, kind: str, base: Path) -> Any:
    async def allow(*_args: object) -> None:
        return None

    async def root(_session_id: str) -> Path | None:
        return base

    if kind == "create":
        return manager.create(SID)
    if kind == "open":
        return manager.open(SID)
    if kind == "fork":
        return manager.fork(SID, FORK)
    if kind == "read_only":
        return manager.create(SID, read_only_tools=True)
    if kind == "profile":
        manager.bind_profiles(allow, allow, initialized=allow)
        return manager.open(SID, profile=True)
    if kind == "root":
        return manager.create(SID, root_resolver=root)
    return manager.create(SID, agent_cli=True)


async def _one_turn(manager: SessionManager, kind: str, base: Path) -> tuple[Any, ClaudeDriver]:
    actor = _actor(manager, kind, base)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    driver = actor._driver
    assert isinstance(driver, ClaudeDriver)
    return actor, driver


@pytest.mark.parametrize("kind", KINDS)
async def test_every_kind_of_spawn_gets_its_own_folder_and_close_deletes_it(
    tmp_path: Path, kind: str
) -> None:
    root = tmp_path / "data" / "session-tmp"
    root.parent.mkdir()
    manager, spawns = _manager(tmp_path / "chat", TURN, temp=SessionTemp(root))
    actor, driver = await _one_turn(manager, kind, tmp_path / "chat")
    [env] = spawns.envs
    folder = _folder(env, root)
    (folder / "claude-501").mkdir()
    (folder / "claude-501" / "shell-snapshot.sh").write_text("x", encoding="utf-8")
    await actor.close()
    await _settled(driver)
    assert not folder.exists() and root.exists()
    # The folder rides the environment only: the argv is the one an unbound manager builds.
    plain, plain_spawns = _manager(tmp_path / "chat", TURN, temp=None)
    other, _ = await _one_turn(plain, kind, tmp_path / "chat")
    assert plain_spawns.argvs == spawns.argvs
    assert ENV not in plain_spawns.envs[0]
    await other.close()


async def test_a_crash_deletes_the_folder_and_the_resume_gets_a_fresh_one(tmp_path: Path) -> None:
    root = tmp_path / "session-tmp"
    manager, spawns = _manager(tmp_path, CRASH, temp=SessionTemp(root))
    actor = manager.create(SID)
    seen = watch(actor)
    await actor.send("hello")
    first_driver = actor._driver
    assert isinstance(first_driver, ClaudeDriver)
    await seen.until("error")
    first = Path(spawns.envs[0][ENV])
    await _settled(first_driver)
    assert not first.exists()
    await actor.send("again")  # the crash rebuilt the launch as a resume
    second_driver = actor._driver
    assert isinstance(second_driver, ClaudeDriver)
    await seen.until("error", count=2)
    assert f"--resume={SID}" in spawns.argvs[1]
    second = Path(spawns.envs[1][ENV])
    assert second != first and second.parent == first.parent
    await _settled(second_driver)
    assert not second.exists()
    await actor.close()


async def test_an_exit_after_a_cancelled_close_still_deletes_the_folder(tmp_path: Path) -> None:
    """A cancelled close never reaches _close_control and the process runs on; once it exits
    (here by crashing), _on_exit deletes its folder."""
    root = tmp_path / "session-tmp"
    manager, spawns = _manager(tmp_path, [user_in()], temp=SessionTemp(root))  # never picked up
    actor = manager.create(SID)
    assert await actor.send("hello")
    driver = actor._driver
    assert isinstance(driver, ClaudeDriver) and driver.busy
    folder = _folder(spawns.envs[0], root)
    closing = asyncio.create_task(actor.close())
    await eventually(lambda: driver._closing)
    closing.cancel()
    with pytest.raises(asyncio.CancelledError):
        await closing
    assert folder.is_dir()
    spawns.fake.children[0].process.exit(3)
    await eventually(lambda: not driver.alive)
    assert driver._temp_release is not None
    await asyncio.wait_for(asyncio.shield(driver._temp_release), HANG_GUARD_S)
    assert not folder.exists()
    await driver.close()  # what the cancelled close left undone


async def test_a_refused_start_deletes_the_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(DEFAULT_INIT, "account", {})  # the initialize reply names no sign-in
    root = tmp_path / "session-tmp"
    manager, spawns = _manager(tmp_path, TURN, temp=SessionTemp(root))
    actor = manager.create(SID)
    seen = watch(actor)
    assert not await actor.start()
    assert (await seen.until("error"))["data"]["code"] == "not_logged_in"
    assert not Path(spawns.envs[0][ENV]).exists()
    assert list(root.iterdir()) == []


async def test_a_driver_that_cannot_be_built_deletes_its_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "session-tmp"
    manager, spawns = _manager(tmp_path, TURN, temp=SessionTemp(root))
    built: list[TempFolder | None] = []

    def explode(*_args: Any, config: DriverConfig, **_kwargs: Any) -> Any:
        built.append(config.session_temp)
        raise ValueError("synthetic build failure")

    monkeypatch.setattr(session_module, "ClaudeDriver", explode)
    actor = manager.create(SID)
    seen = watch(actor)
    assert not await actor.start()
    assert (await seen.until("error"))["data"]["code"] == "internal"
    [temp] = built
    assert temp is not None and not temp.path.exists() and spawns.envs == []


async def test_a_bot_launch_gets_a_folder_too(tmp_path: Path) -> None:
    root = tmp_path / "session-tmp"
    manager, _spawns = _manager(tmp_path, TURN, temp=SessionTemp(root))
    settings = str(tmp_path / "bot-memory-settings" / f"{'a' * 64}.json")
    launch = Launch(SID, agent_cli=True, bot_memory_settings=settings)
    driver = manager._claude_driver(launch, Prefs(mode="auto", effort="low"), lambda _event: None)
    assert isinstance(driver, ClaudeDriver)
    temp = driver._config.session_temp
    assert temp is not None and temp.path.is_dir()
    assert driver._transport._env[ENV] == str(temp.path)
    await driver.close()
    assert not temp.path.exists()


@pytest.mark.parametrize("broken", ["no_parent", "file", "link"])
async def test_no_folder_no_variable_and_the_chat_starts_anyway(
    tmp_path: Path, broken: str, caplog: pytest.LogCaptureFixture
) -> None:
    root = tmp_path / "data" / "session-tmp"
    if broken == "file":
        root.parent.mkdir()
        root.write_text("x", encoding="utf-8")
    elif broken == "link":
        (tmp_path / "elsewhere").mkdir()
        root.parent.mkdir()
        _link(tmp_path / "elsewhere", root)
    manager, spawns = _manager(tmp_path / "chat", TURN, temp=SessionTemp(root))
    with caplog.at_level(logging.WARNING, logger=session_temp.__name__):
        actor, _driver = await _one_turn(manager, "create", tmp_path / "chat")
    [env] = spawns.envs
    assert ENV not in env and env["PATH"] == "synthetic"
    assert caplog.records and str(tmp_path) not in caplog.text
    if broken == "link":
        assert list((tmp_path / "elsewhere").iterdir()) == []
    await actor.close()


async def test_no_folder_until_a_root_is_bound(tmp_path: Path) -> None:
    manager, spawns = _manager(tmp_path, TURN, temp=None)
    actor, _driver = await _one_turn(manager, "agent_cli", tmp_path)
    assert not any(name.upper() == ENV for name in spawns.envs[0])
    await actor.close()


def test_folders_are_fresh_and_never_reuse_a_leftover_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "session-tmp"
    root.mkdir()
    (root / "0badf00d").mkdir()  # an earlier run's, noted below
    temp = SessionTemp(root)
    (root / "0000cafe").mkdir()  # taken after construction
    names = iter(["0badf00d", "0000cafe", "1234abcd"])
    monkeypatch.setattr(session_temp, "token_hex", lambda _n: next(names))
    made = temp.make()
    assert made is not None and made.path == root.absolute() / "1234abcd"
    assert not any((root / "0badf00d").iterdir())  # the leftover stays untouched until purged


def test_eight_taken_names_give_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    root = tmp_path / "session-tmp"
    root.mkdir()
    (root / "aaaaaaaa").mkdir()
    temp = SessionTemp(tmp_path / "session-tmp")
    monkeypatch.setattr(session_temp, "token_hex", lambda _n: "aaaaaaaa")
    with caplog.at_level(logging.WARNING, logger=session_temp.__name__):
        assert temp.make() is None
    assert len(caplog.records) == 1


def test_release_keeps_the_folder_locked_until_removal_finishes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = SessionTemp(tmp_path / "session-tmp").make()
    assert folder is not None
    remove = session_temp._remove

    def removing(path: Path) -> None:
        # This is the point at which the other worker could return early from release().
        assert folder._lock.locked()
        remove(path)

    monkeypatch.setattr(session_temp, "_remove", removing)
    folder.release()
    assert not folder.path.exists()
    assert not folder._lock.locked()


def test_release_is_once_and_deletes_read_only_files_and_inner_links_as_links(
    tmp_path: Path,
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("kept", encoding="utf-8")
    temp = SessionTemp(tmp_path / "session-tmp")
    made = temp.make()
    assert made is not None
    locked = made.path / "locked.txt"
    locked.write_text("x", encoding="utf-8")
    os.chmod(locked, stat.S_IREAD)
    _link(outside, made.path / "inner")
    made.release()
    made.release()
    assert not made.path.exists()
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "kept"


def test_release_and_purge_delete_a_folder_with_a_path_past_max_path(tmp_path: Path) -> None:
    root = tmp_path / "session-tmp"
    leftover = root / "0123abcd"
    leftover.mkdir(parents=True)
    temp = SessionTemp(root)
    made = temp.make()
    assert made is not None
    for folder in (made.path, leftover):
        deep = folder / "node_modules" / ("p" * 120) / ("q" * 120)
        os.makedirs(osfs.long_path(deep))
        Path(osfs.long_path(deep / "index.js")).write_text("x", encoding="utf-8")
        assert len(str(deep / "index.js")) > 260
    made.release()
    temp.purge_leftovers()
    assert list(root.iterdir()) == []


def test_release_never_follows_a_folder_turned_into_a_link(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("kept", encoding="utf-8")
    temp = SessionTemp(tmp_path / "session-tmp")
    made = temp.make()
    assert made is not None
    made.path.rmdir()
    _link(outside, made.path)
    made.release()
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "kept"


def test_purge_deletes_only_noted_eight_hex_plain_folders(tmp_path: Path) -> None:
    root = tmp_path / "session-tmp"
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("kept", encoding="utf-8")
    root.mkdir()
    (root / "0123abcd" / "claude-501").mkdir(parents=True)
    (root / "0123abcd" / "claude-501" / "x.tmp").write_text("x", encoding="utf-8")
    _link(outside, root / "0123abcd" / "inner")
    (root / "deadbeef").write_text("a file", encoding="utf-8")
    _link(outside, root / "cafebabe")
    for kept in ("ABCDEF01", "notes", "0123abc", "0123abcde"):
        (root / kept).mkdir()
    temp = SessionTemp(root)
    (root / "feedface").mkdir()  # appeared after the names were noted
    made = temp.make()
    assert made is not None
    temp.purge_leftovers()
    assert sorted(p.name for p in root.iterdir()) == sorted(
        ["deadbeef", "cafebabe", "ABCDEF01", "notes", "0123abc", "0123abcde", "feedface"]
        + [made.path.name]
    )
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "kept"
    assert (root / "cafebabe" / "keep.txt").exists()


def test_purge_never_enters_a_linked_root(tmp_path: Path) -> None:
    elsewhere = tmp_path / "elsewhere"
    (elsewhere / "0123abcd").mkdir(parents=True)
    _link(elsewhere, tmp_path / "linked")
    SessionTemp(tmp_path / "linked").purge_leftovers()
    # A root swapped for a link after the names were noted is refused too.
    root = tmp_path / "session-tmp"
    (root / "89abcdef").mkdir(parents=True)
    temp = SessionTemp(root)
    root.rename(tmp_path / "moved")
    _link(tmp_path / "moved", root)
    temp.purge_leftovers()
    assert (elsewhere / "0123abcd").is_dir() and (tmp_path / "moved" / "89abcdef").is_dir()


def test_an_inherited_variable_is_scrubbed_in_any_letter_case() -> None:
    env = {"PATH": "synthetic", ENV: "a", ENV.lower(): "b", "Claude_Code_TmpDir": "c"}
    assert winproc.scrub_env(env) == {"PATH": "synthetic"}
    assert not any(name.upper() == ENV for name in winproc.child_env("sdk-py", env))
