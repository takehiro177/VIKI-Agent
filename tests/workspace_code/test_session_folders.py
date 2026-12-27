"""Ticked folders (`chat.workspace_ids`, ADR-050): a spawn with no session root adds each trusted
code folder the user ticked as its own `--add-dir`, asked again at every spawn."""

from __future__ import annotations

import functools
import json
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import COMMAND, service_at, store_at
from tests.conversations.test_session import SID, Drivers, gated, setup, watch
from tests.test_server import _open_v2, authed
from tests.workspace_code.test_roots_server import _build, _folders, running
from tests.workspace_code.test_session_roots import FORK, REVOKE, SESSION, Env, bot_copy
from tests.workspace_code.test_workspaces_code import trusted
from viki_agent import server
from viki_agent.app.settings import SettingsService
from viki_agent.code.projects import ProjectService
from viki_agent.code.session_roots import NamedFolder, RootError, SessionRoots
from viki_agent.code.worktrees import worktree_area
from viki_agent.conversations.chat_parts import PartChange
from viki_agent.drivers.base import StartError
from viki_agent.drivers.claude.control import Launch, build_argv
from viki_agent.events import ChatPart
from viki_agent.session import SessionManager, now_iso
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionRootRow
from viki_agent.workspaces import WorkspaceError, WorkspaceService

from replay import init_frame, out, result_frame, user_in

ROOT = Path("C:/Code/app")


@pytest.fixture
def env(tmp_path: Path) -> Env:
    store = store_at(tmp_path)
    return Env(tmp_path, store, service_at(tmp_path, store))


def _roots(
    env: Env, ticked: list[str], shared: Callable[[str], Path | None] | None = None
) -> SessionRoots:
    return SessionRoots(
        env.store,
        env.service,
        exists=env.known.__contains__,
        actor=env.actors.get,
        ticked=lambda: tuple(ticked),
        shared_folder=shared or (lambda _workspace_id: None),
    )


def _code(spaces: WorkspaceService, tmp_path: Path, name: str) -> tuple[str, str]:
    """A trusted code folder: its id and the root a spawn names."""
    folder = tmp_path / name
    folder.mkdir()
    workspace_id = trusted(spaces, folder)
    return workspace_id, spaces.get(workspace_id, kind="code").root.display


def _chats(
    tmp_path: Path,
    ticked: list[str],
    shared: Callable[[str], Path | None] | None = None,
) -> tuple[SessionManager, Drivers, WorkspaceService]:
    """A manager bound to real session roots on its own store; `ticked` is the user's setting."""
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    spaces = service_at(tmp_path, manager.app_state.store)
    roots = SessionRoots(
        manager.app_state.store,
        spaces,
        exists=lambda _session_id: False,
        actor=manager.get,
        ticked=lambda: tuple(ticked),
        shared_folder=shared or (lambda _workspace_id: None),
    )
    manager.bind_roots(roots.resolve, context=roots.context, folders=roots.folders)
    return manager, drivers, spaces


async def test_ticked_folder_reaches_the_argv(tmp_path: Path) -> None:
    ticked: list[str] = []
    manager, drivers, spaces = _chats(tmp_path, ticked)
    workspace_id, display = _code(spaces, tmp_path, "repo")
    ticked.append(workspace_id)
    actor = manager.create(SESSION)
    seen = watch(actor)
    assert await actor.start()
    _, launch, prefs, _ = drivers.made[0]
    assert launch.cwd is None and launch.add_dirs == (display,)
    argv = build_argv(["claude.exe"], launch, mode=prefs.mode, effort=prefs.effort)
    assert argv[argv.index(f"--session-id={SESSION}") + 1 :] == [f"--add-dir={display}"]
    started = await seen.until("session.started")
    assert started["data"]["additional_folders"] == [display]
    assert actor.started is not None and actor.started.additional_folders == [display]
    await actor.close()


async def test_a_live_chat_keeps_its_folders_and_the_next_spawn_takes_the_new_set(
    tmp_path: Path,
) -> None:
    ticked: list[str] = []
    manager, drivers, spaces = _chats(tmp_path, ticked)
    first, first_display = _code(spaces, tmp_path, "first")
    second, second_display = _code(spaces, tmp_path, "second")
    ticked.append(first)
    actor = manager.create(SESSION)
    assert await actor.start()
    ticked[:] = [second]  # the user changes the setting while the chat runs
    assert await actor.start() and await actor.send("hello")
    assert len(drivers.made) == 1  # the running process keeps the launch it was checked with
    await manager.close(SESSION)
    again = manager.open(SESSION)
    assert await again.start()
    assert [launch.add_dirs for _, launch, _, _ in drivers.made] == [
        (first_display,),
        (second_display,),
    ]
    assert again.started is not None and again.started.additional_folders == [second_display]
    await again.close()


async def test_a_model_switch_re_emits_session_started_with_the_same_folders(
    tmp_path: Path,
) -> None:
    """After a model switch, `set_model` re-emits the driver's own stored SessionStarted, not the
    actor's corrected copy, so the driver must carry `additional_folders` from the start too."""
    script = [user_in(), out(init_frame()), out(result_frame())]
    manager, spawner = setup(tmp_path, script)
    root = tmp_path / "app"  # absolute on every OS; build_argv refuses a relative add-dir

    async def no_root(_session_id: str) -> Path | None:
        return None

    async def folders(_session_id: str) -> tuple[Path, ...]:
        return (root,)

    manager.bind_roots(no_root, folders=folders)
    actor = manager.create(SID)
    seen = watch(actor)
    await actor.send("hello")
    await seen.until("turn.done")
    assert f"--add-dir={root}" in spawner.children[0].argv
    first = await seen.until("session.started")
    assert first["data"]["additional_folders"] == [str(root)]
    await actor.set_model("opus")
    second = await seen.until("session.started", count=2)
    assert second["data"]["model"] == "opus"
    assert second["data"]["additional_folders"] == [str(root)]
    await actor.close()


@pytest.mark.parametrize("kind", ["root", "profile", "bot", "read_only"])
async def test_only_an_ordinary_chat_without_a_root_asks_for_ticked_folders(
    tmp_path: Path, kind: str
) -> None:
    asked: list[str] = []

    async def folders(session_id: str) -> tuple[Path, ...]:
        asked.append(session_id)
        return (tmp_path,)

    async def root(_session_id: str) -> Path | None:
        return ROOT if kind == "root" else None

    async def allow(*_args: object) -> None:
        return None

    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    manager.bind_roots(root, folders=folders)
    if kind == "profile":
        manager.bind_profiles(allow, allow, initialized=allow)
        actor = manager.attach_prepared(SESSION, profile=True)
        assert await actor.send("hello")
    else:
        actor = (
            manager.create(SESSION, root_resolver=root)
            if kind == "bot"
            else manager.create(SESSION, read_only_tools=kind == "read_only")
        )
        assert await actor.start()
    assert asked == [] and drivers.made[0][1].add_dirs == ()
    assert actor.started is not None and actor.started.additional_folders == []
    await actor.close()


def test_create_app_gives_a_new_chat_the_ticked_folders(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folders = _folders(tmp_path)
    settings = SettingsService(
        AppState(tmp_path / "data" / "state.json", Prefs()).store,
        provider_defaults=Prefs,
        on_chat_defaults=lambda _prefs: None,
    )
    settings.patch(str(uuid.uuid4()), 0, {"chat.workspace_ids": json.dumps([folders.code_id])})
    # `_build` with the user's settings: the one argument it does not pass itself.
    monkeypatch.setattr(
        server, "create_app", functools.partial(server.create_app, settings=settings)
    )
    built = _build(folders)
    display = built.spaces.get(folders.code_id, kind="code").root.display
    with running(built) as client, authed(client) as ws:
        snapshot, _ = _open_v2(ws, SESSION)
    assert [launch.add_dirs for launch in built.launches] == [(display,)]
    assert snapshot["data"]["state"]["info"]["additional_folders"] == [display]


def _first_chat_with_a_shared_project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, work_home: Path | None
) -> tuple[list[Launch], dict[str, Any], str, str]:
    """`create_app` over one ticked code folder whose project folder was placed first in
    `work_home` (None: the default one); a new chat's launches, its snapshot, the folder's root
    and the project folder (empty when `place_for` refused)."""
    folders = _folders(tmp_path)
    (tmp_path / "home").mkdir(exist_ok=True)
    state = AppState(tmp_path / "data" / "state.json", Prefs())
    configured = "" if work_home is None else str(work_home)
    placed = ProjectService(
        state.store, folders.spaces(state), configured=lambda: configured
    ).place_for(folders.code_id)
    settings = SettingsService(
        state.store, provider_defaults=Prefs, on_chat_defaults=lambda _prefs: None
    )
    values = {"chat.workspace_ids": json.dumps([folders.code_id])}
    if work_home is not None:
        values["code.work_home"] = configured
    settings.patch(str(uuid.uuid4()), 0, values)
    monkeypatch.setattr(
        server, "create_app", functools.partial(server.create_app, settings=settings)
    )
    built = _build(folders)
    display = built.spaces.get(folders.code_id, kind="code").root.display
    with running(built) as client, authed(client) as ws:
        snapshot, _ = _open_v2(ws, SESSION)
    return built.launches, snapshot, display, "" if placed is None else str(placed[0])


def test_create_app_gives_a_new_chat_the_shared_projects_work_home_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    launches, snapshot, display, folder = _first_chat_with_a_shared_project(
        tmp_path, monkeypatch, None
    )
    assert folder != ""
    assert [launch.add_dirs for launch in launches] == [(display, folder)]
    assert snapshot["data"]["state"]["info"]["additional_folders"] == [display, folder]


def test_create_app_fences_the_bot_copy_area_out_of_the_shared_folders(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    area = worktree_area(tmp_path / "data")
    launches, snapshot, display, folder = _first_chat_with_a_shared_project(
        tmp_path, monkeypatch, area
    )
    assert folder != "" and Path(folder).parent == area
    assert [launch.add_dirs for launch in launches] == [(display,)]
    assert snapshot["data"]["state"]["info"]["additional_folders"] == [display]


async def test_folders_are_the_ticked_trusted_code_folders(env: Env) -> None:
    ticked = sorted((env.code(), env.code("other")))
    assert await _roots(env, ticked).folders(SESSION) == tuple(
        Path(env.display(workspace_id)) for workspace_id in ticked
    )


@pytest.mark.parametrize("bad", ["untrusted", "protected", "unknown", "missing", "vault"])
async def test_folders_skip_an_id_that_is_no_trusted_code_folder(env: Env, bad: str) -> None:
    good = env.code()
    if bad == "untrusted":
        bad_id = env.code("bad", trust=False)
    elif bad == "unknown":
        bad_id = str(uuid.uuid4())
    elif bad == "vault":
        notes = env.tmp_path / "notes"
        notes.mkdir()
        bad_id = env.service.register_existing(COMMAND, str(notes))[0].workspace_id
    else:
        bad_id = env.code("bad")
        if bad == "protected":
            env.service.set_policy(REVOKE, bad_id, 2, "protected", [])
        else:
            (env.tmp_path / "bad").rmdir()
    assert await _roots(env, [bad_id, good]).folders(SESSION) == (Path(env.display(good)),)


async def test_a_session_with_a_root_adds_no_folders(env: Env) -> None:
    workspace_id, ticked = env.code(), env.code("other")
    roots = _roots(env, [ticked])
    await roots.prepare(SESSION, workspace_id, None)
    assert await roots.folders(SESSION) == ()


async def test_a_stored_code_selection_launches_chat_only_and_adds_the_ticked_folders(
    env: Env,
) -> None:
    active, ticked = env.code(), env.code("other")
    env.store.select_workspace(active)  # a code selection an earlier version stored
    assert await _roots(env, [ticked]).folders(SESSION) == (Path(env.display(ticked)),)
    assert env.store.get_session_root(SESSION) is None


async def test_a_ticked_root_is_followed_by_its_shared_folder(env: Env) -> None:
    workspace_id = env.code()
    shared = env.tmp_path / "work" / "repo"
    asked: list[str] = []

    def stub(asked_id: str) -> Path | None:
        asked.append(asked_id)
        return shared

    folders = await _roots(env, [workspace_id], stub).folders(SESSION)
    assert folders == (Path(env.display(workspace_id)), shared)
    assert asked == [workspace_id]


@pytest.mark.parametrize("bad", ["untrusted", "unknown"])
async def test_a_skipped_tick_asks_for_no_shared_folder(env: Env, bad: str) -> None:
    good = env.code()
    bad_id = env.code("bad", trust=False) if bad == "untrusted" else str(uuid.uuid4())
    asked: list[str] = []

    def stub(asked_id: str) -> Path | None:
        asked.append(asked_id)
        return env.tmp_path / "work" / "shared"

    folders = await _roots(env, [bad_id, good], stub).folders(SESSION)
    assert folders == (Path(env.display(good)), env.tmp_path / "work" / "shared")
    assert asked == [good]


async def test_three_shared_projects_give_six_folders_the_argv_accepts(env: Env) -> None:
    ids = [env.code(name) for name in ("one", "two", "three")]
    shared = {workspace_id: env.tmp_path / "work" / f"p{n}" for n, workspace_id in enumerate(ids)}
    folders = await _roots(env, ids, shared.get).folders(SESSION)
    assert folders == tuple(
        path
        for workspace_id in ids
        for path in (Path(env.display(workspace_id)), shared[workspace_id])
    )
    assert len(folders) == 6
    add_dirs = tuple(str(path) for path in folders)
    argv = build_argv(["claude.exe"], Launch(SESSION, add_dirs=add_dirs), mode="auto", effort="low")
    assert [item for item in argv if item.startswith("--add-dir=")] == [
        f"--add-dir={path}" for path in add_dirs
    ]


async def test_a_session_with_a_root_asks_for_no_shared_folder(env: Env) -> None:
    workspace_id, ticked = env.code(), env.code("other")
    asked: list[str] = []

    def stub(asked_id: str) -> Path | None:
        asked.append(asked_id)
        return env.tmp_path / "work" / "shared"

    roots = _roots(env, [ticked], stub)
    await roots.prepare(SESSION, workspace_id, None)
    assert await roots.folders(SESSION) == ()
    assert asked == []


async def test_the_shared_folder_is_read_again_at_every_spawn_and_made_by_nothing_here(
    tmp_path: Path,
) -> None:
    ticked: list[str] = []
    (tmp_path / "home").mkdir()
    manager, drivers, spaces = _chats(tmp_path, ticked)
    service = ProjectService(manager.app_state.store, spaces, configured=lambda: "")
    roots = SessionRoots(
        manager.app_state.store,
        spaces,
        exists=lambda _session_id: False,
        actor=manager.get,
        ticked=lambda: tuple(ticked),
        shared_folder=service.shared_folder,
    )
    manager.bind_roots(roots.resolve, context=roots.context, folders=roots.folders)
    workspace_id, display = _code(spaces, tmp_path, "repo")
    ticked.append(workspace_id)
    actor = manager.create(SESSION)
    assert await actor.start()
    assert drivers.made[0][1].add_dirs == (display,)
    assert manager.app_state.store.list_projects() == []
    assert not (tmp_path / "home" / "viki-work").exists()

    placed = service.place_for(workspace_id)
    assert placed is not None
    await manager.close(SESSION)
    again = manager.open(SESSION)
    assert await again.start()
    assert drivers.made[1][1].add_dirs == (display, str(placed[0]))
    assert again.started is not None and again.started.additional_folders == [
        display,
        str(placed[0]),
    ]
    await again.close()


async def test_a_session_root_on_a_removed_folder_refuses_with_the_removal_text(env: Env) -> None:
    workspace_id = env.code()
    roots = _roots(env, [])
    await roots.prepare(SESSION, workspace_id, None)
    env.service.remove(workspace_id)
    with pytest.raises(StartError) as refusal:
        await roots.resolve(SESSION)
    assert (refusal.value.code, refusal.value.message) == (
        "bad_request",
        "This session's folder is not trusted, or was removed from VIKI Agent, so it can't start. "
        "Trust it on its page in Projects, then send again. If it was removed, start a new chat.",
    )


def _tree(env: Env, workspace_id: str, path: Path, *, made_by: str | None = None) -> str:
    """A ready worktree at `path`, made by that chat or in the window."""
    path.mkdir(parents=True)
    worktree_id, stamp = str(uuid.uuid4()), now_iso()
    env.store.insert_worktree(
        {
            "worktree_id": worktree_id,
            "workspace_id": workspace_id,
            "path": str(path),
            "branch": f"viki/{path.name}",
            "base_oid": "a" * 40,
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        },
        limit=32,
        detail={
            "name": path.name,
            "origin": "cli" if made_by else "ui",
            "owner_session": made_by,
            "purpose": "",
            "pinned": False,
        },
    )
    env.store.update_worktree_state(worktree_id, "creating", "ready", stamp)
    return worktree_id


def _names(roots: SessionRoots, folder: object, session_id: str = SESSION) -> object:
    try:
        return roots.named(session_id, str(folder))
    except RootError as exc:
        return exc.code


async def test_a_chat_can_name_each_folder_it_can_change_and_no_other(env: Env) -> None:
    """For work it hands over. The chat runs in the vault, with one project shared."""
    vault = env.tmp_path / "vault"
    (vault / "notes").mkdir(parents=True)
    opened, _ = env.service.register_existing(COMMAND, str(vault))
    env.service.select(str(uuid.uuid4()), opened.workspace_id)
    env.service = service_at(env.tmp_path, env.store)  # the next launch opens it
    shared, closed = env.code("shared"), env.code("closed")
    project, work = Path(env.display(shared)), env.tmp_path / "work"
    in_work = _tree(env, shared, work / "shared" / "parser")
    mine = _tree(env, closed, work / "closed" / "mine", made_by=SESSION)
    _tree(env, closed, work / "closed" / "other", made_by=FORK)
    roots = _roots(env, [shared], lambda workspace_id: work / "shared")
    (work / "shared" / "parser" / "src").mkdir()
    (project / "src").mkdir()

    whole = NamedFolder(shared, None, project)
    parser = NamedFolder(shared, in_work, work / "shared" / "parser")
    assert _names(roots, project) == _names(roots, project / "src") == whole
    assert _names(roots, parser.path) == _names(roots, parser.path / "src") == parser
    assert _names(roots, parser.path.as_posix()) == parser
    assert _names(roots, work / "closed" / "mine") == NamedFolder(
        closed, mine, work / "closed" / "mine"
    )
    assert _names(roots, vault) is _names(roots, vault / "notes") is None  # its own folder
    for other in (
        env.display(closed),
        work / "closed" / "other",
        work / "shared",  # it holds worktrees, and is none
        env.tmp_path,
        project / "gone",
        "src",
        "",
        "\0",
    ):
        assert _names(roots, other) == "unknown_folder", other


@pytest.mark.parametrize("around", ["vault", "project"])
async def test_a_git_folder_the_app_does_not_track_is_not_taken_for_the_one_around_it(
    env: Env, around: str
) -> None:
    """One that Claude Code made below a project, for example: the work would start elsewhere."""
    shared = env.code("shared")
    (env.tmp_path / "vault").mkdir()
    opened, _ = env.service.register_existing(COMMAND, str(env.tmp_path / "vault"))
    env.service.select(str(uuid.uuid4()), opened.workspace_id)
    env.service = service_at(env.tmp_path, env.store)
    roots = _roots(env, [shared])
    outer = env.tmp_path / "vault" if around == "vault" else Path(env.display(shared))
    inner = outer / ".claude" / "worktrees" / "feature"
    (inner / "src").mkdir(parents=True)
    before = _names(roots, inner)
    assert before == _names(roots, outer) != "unknown_folder"
    (inner / ".git").write_text("gitdir: synthetic", encoding="utf-8")
    assert _names(roots, inner) == _names(roots, inner / "src") == "unknown_folder"
    assert _names(roots, inner.parent) == before


def _root(workspace_id: str, worktree_id: str | None, path: Path) -> SessionRootRow:
    """The folder of a chat that was handed work."""
    return {
        "session_id": str(uuid.uuid4()),
        "workspace_id": workspace_id,
        "worktree_id": worktree_id,
        "display_root": str(path),
        "created_at": now_iso(),
    }


@pytest.mark.parametrize("rooted", [False, True])
async def test_what_a_chat_made_stays_its_own_when_its_agent_changes(
    env: Env, rooted: bool
) -> None:
    """A project that is not shared, or a worktree outside of the project the chat runs in."""
    code = env.code("code")
    tree = env.tmp_path / "work" / "mine"
    made = _tree(env, code, tree, made_by=SESSION)
    roots, handed = _roots(env, []), _root(code, made, tree)
    if rooted:
        for session_id in (SESSION, FORK):
            await roots.prepare(session_id, code, None)
    assert roots.reaches(SESSION, handed) and not roots.reaches(FORK, handed)
    assert _names(roots, tree, FORK) == "unknown_folder"
    before = ChatPart(session_id=SESSION, provider="claude", model=None)
    after = ChatPart(session_id=FORK, provider="codex", model=None)
    change = PartChange(scope="scope", before=(before,), target=after, seen=())
    with env.store._connection(write=True) as connection:
        change.record(connection, str(uuid.uuid4()), now_iso())
    assert roots.reaches(SESSION, handed) and roots.reaches(FORK, handed)
    assert _names(roots, tree, FORK) == NamedFolder(code, made, tree)


async def test_a_folder_where_no_new_one_may_lie_is_known_by_its_ids(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Earlier versions kept worktrees in a private place, which no path names any more."""
    code = env.code("code")
    tree = env.tmp_path / "private" / "old"
    old = _tree(env, code, tree)
    roots = _roots(env, [])
    await roots.prepare(SESSION, code, old)
    canonicalise = env.service.canonicalise

    def refuse(raw: str) -> Any:
        if Path(raw) == tree:
            raise WorkspaceError("denied_location")
        return canonicalise(raw)

    monkeypatch.setattr(env.service, "canonicalise", refuse)
    assert _names(roots, tree) == "unknown_folder"
    assert roots.reaches(SESSION, _root(code, old, tree))
    assert not roots.reaches(SESSION, _root(code, None, tree))


async def test_a_chat_in_a_project_can_name_its_worktrees_alone(env: Env) -> None:
    repo, other = env.code("repo"), env.code("other")
    inside = _tree(env, repo, Path(env.display(repo)) / ".trees" / "parser")
    roots = _roots(env, [other])  # a chat with a root gets no shared project
    await roots.prepare(SESSION, repo, None)
    project = Path(env.display(repo))
    assert _names(roots, project) == NamedFolder(repo, None, project)
    tree = project / ".trees" / "parser"
    assert _names(roots, tree) == NamedFolder(repo, inside, tree)
    assert _names(roots, env.display(other)) == "unknown_folder"


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ("unshared", "unknown_folder"),
        ("untrusted", "unknown_folder"),
        ("untrusted and made here", "trust_required"),
        ("removed", "unknown_folder"),
        ("bot", "bot_copy_root"),
    ],
)
async def test_a_folder_that_went_away_can_no_longer_be_named(
    env: Env, change: str, code: str
) -> None:
    shared = env.code("shared")
    ticked, work = [shared], env.tmp_path / "work"
    made_by = SESSION if "made here" in change else None
    worktree_id = _tree(env, shared, work / "parser", made_by=made_by)
    roots = _roots(env, ticked, lambda workspace_id: work)
    assert isinstance(_names(roots, work / "parser"), NamedFolder)
    if change == "unshared":
        ticked.clear()
    elif "untrusted" in change:
        env.service.set_policy(REVOKE, shared, 2, "existing_readonly", [])
    elif change == "removed":
        env.store.update_worktree_state(worktree_id, "ready", "removing", now_iso())
    else:
        bot_copy(env.store, shared, worktree_id)
    assert _names(roots, work / "parser") == code
