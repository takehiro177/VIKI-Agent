"""The worktree in-use guard: a removal refuses a worktree that a check or terminal holds, and the
removal's block is visible through `SessionRoots.blocked` while it holds the id, against real
repositories under a short folder (Git breaks in deep Windows paths)."""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
import tempfile
import uuid
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace

import pytest

from tests.workspace_code.test_code_git import _commit, _git, _repo
from tests.workspace_code.test_worktree_removal import Rig, _rig, needs_git
from tests.workspace_code.test_worktrees import deleted
from viki_agent import winproc
from viki_agent.code import worktrees
from viki_agent.code.worktrees import WorktreeError, WorktreeService
from viki_agent.workspaces import root_key

BRANCH = "viki/20261004-e05a"
HANG_GUARD_S = 30.0


@pytest.fixture(autouse=True)
def _empty_git_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No developer `GIT_*` variable and an empty home, as in `test_worktree_removal`."""
    for name in list(os.environ):
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)
    home = tmp_path / "git-home"
    home.mkdir()
    for name in ("HOME", "USERPROFILE", "XDG_CONFIG_HOME"):
        monkeypatch.setenv(name, str(home))


@pytest.fixture(autouse=True)
def _no_retry_pause(monkeypatch: pytest.MonkeyPatch) -> None:
    """A refused rename's retries run without the real pause between them."""
    monkeypatch.setattr(worktrees, "_pause", lambda _seconds: None)


def _short_rig(tmp_path: Path) -> Rig:
    return _rig(Path(tempfile.mkdtemp(dir=tmp_path.parent, prefix="c")))


def _worktree(rig: Rig) -> tuple[str, Path]:
    """A real `git worktree add` of the folder and its `ready` row."""
    worktree_id = str(uuid.uuid4())
    path = rig.insert(worktree_id, "ready", folder=False)
    _git(rig.repo, "worktree", "add", "-b", BRANCH, str(path), "HEAD")
    return worktree_id, path


def _admin(tree: Path) -> Path:
    return Path(_git(tree, "rev-parse", "--absolute-git-dir").strip())


def _rewrite(path: Path, text: str) -> None:
    """In place: Git for Windows marks `.git` hidden, and mode `w` cannot open a hidden file."""
    with path.open("r+", encoding="utf-8", newline="") as opened:
        opened.write(text)
        opened.truncate()


def _with_in_use(rig: Rig, in_use: Callable[[str], bool]) -> None:
    rig.service = WorktreeService(
        rig.store, rig.workspaces, rig.git, rig.coordinator, rig.resolver, rig.roots,
        area=rig.area, in_use=in_use,
    )  # fmt: skip


@needs_git
async def test_removal_refuses_a_worktree_in_use(tmp_path: Path) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    asked: list[str] = []

    def in_use(asked_id: str) -> bool:
        asked.append(asked_id)
        return True

    _with_in_use(rig, in_use)

    assert await rig.refusal(worktree_id) == "worktree_in_use"
    assert asked == [worktree_id]
    assert rig.state(worktree_id) == "ready"
    assert path.is_dir()
    assert not rig.roots.blocked(worktree_id)


@needs_git
async def test_blocked_holds_only_while_a_removal_holds_the_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    blocked_when_asked: list[bool] = []

    def in_use(asked_id: str) -> bool:
        blocked_when_asked.append(rig.roots.blocked(asked_id))
        return False

    _with_in_use(rig, in_use)
    entered, release = asyncio.Event(), asyncio.Event()
    real = rig.roots.live_in

    async def held_live_in(asked_id: str) -> bool:
        entered.set()
        await release.wait()
        return await real(asked_id)

    monkeypatch.setattr(rig.roots, "live_in", held_live_in)
    assert not rig.roots.blocked(worktree_id)

    removing = asyncio.create_task(rig.remove(worktree_id))
    await asyncio.wait_for(entered.wait(), HANG_GUARD_S)
    assert rig.roots.blocked(worktree_id)
    assert not rig.roots.blocked(str(uuid.uuid4()))

    release.set()
    removal = await asyncio.wait_for(removing, HANG_GUARD_S)
    assert removal.outcome == "removed"
    assert blocked_when_asked == [True]
    assert not rig.roots.blocked(worktree_id)
    assert not path.exists()


@needs_git
async def test_the_default_in_use_keeps_todays_removal(tmp_path: Path) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("removed", None)
    assert rig.state(worktree_id) == "removed"
    assert not path.exists()


@needs_git
@pytest.mark.parametrize("state", ["ready", "kept"])
async def test_a_posix_process_in_the_worktree_refuses_before_state_or_git_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    if state == "kept":
        rig.force(worktree_id, "kept")
    before = rig.store.get_worktree(worktree_id)
    inspected: list[Path] = []
    monkeypatch.setattr(worktrees, "sys", SimpleNamespace(platform="linux"))

    def inside(candidate: Path) -> bool:
        inspected.append(candidate)
        assert rig.store.get_worktree(worktree_id) == before
        return True

    monkeypatch.setattr(worktrees, "has_process_inside", inside)
    real_git = rig.git.git
    writes: list[tuple[str, ...]] = []

    def git(cwd: Path, *args: str, timeout: float = 5.0, index: Path | None = None) -> str:
        if args[:2] == ("worktree", "remove"):
            writes.append(args)
        return real_git(cwd, *args, timeout=timeout, index=index)

    monkeypatch.setattr(rig.git, "git", git)
    assert await rig.refusal(worktree_id) == "worktree_in_use"
    assert inspected == [path] and writes == []
    assert rig.store.get_worktree(worktree_id) == before
    assert path.is_dir() and not rig.roots.blocked(worktree_id)


@needs_git
async def test_a_posix_process_entering_during_the_lease_wait_keeps_the_worktree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    monkeypatch.setattr(worktrees, "sys", SimpleNamespace(platform="linux"))
    inspected: list[Path] = []

    def inside(candidate: Path) -> bool:
        inspected.append(candidate)
        return len(inspected) == 2

    monkeypatch.setattr(worktrees, "has_process_inside", inside)
    assert await rig.refusal(worktree_id) == "worktree_in_use"
    assert inspected == [path, path]
    assert rig.state(worktree_id) == "ready" and path.is_dir()
    assert not rig.roots.blocked(worktree_id)


@needs_git
@pytest.mark.skipif(sys.platform == "win32", reason="POSIX open-directory removal")
async def test_a_real_posix_process_keeps_its_worktree_until_it_exits(tmp_path: Path) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    child = await winproc.spawn(
        [sys.executable, "-c", "import time; time.sleep(60)"],
        cwd=path,
        env=winproc.scrub_env(os.environ),
    )
    try:
        assert await rig.refusal(worktree_id) == "worktree_in_use"
        assert rig.state(worktree_id) == "ready" and path.is_dir()
    finally:
        child.kill_tree()
        await asyncio.wait_for(child.process.wait(), HANG_GUARD_S)
        child.release()
    assert (await rig.remove(worktree_id)).outcome == "removed"


@needs_git
@pytest.mark.skipif(sys.platform != "win32", reason="Windows refuses to rename an open folder")
async def test_a_real_windows_process_keeps_its_worktree_until_it_exits(tmp_path: Path) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    child = await winproc.spawn(
        [sys.executable, "-c", "import time; time.sleep(60)"],
        cwd=path,
        env=winproc.scrub_env(os.environ),
    )
    try:
        assert await rig.refusal(worktree_id) == "worktree_in_use"
        assert rig.state(worktree_id) == "ready"
        assert (path / "a.txt").read_text(encoding="utf-8") == "alpha\n"
        assert root_key(path) in rig.listed()
    finally:
        child.kill_tree()
        await asyncio.wait_for(child.process.wait(), HANG_GUARD_S)
        child.release()
    # The folder's handle can outlive the exit by about 0.1 s: poll for the removal.
    deadline = asyncio.get_running_loop().time() + HANG_GUARD_S
    while True:
        try:
            removal = await rig.remove(worktree_id)
            break
        except WorktreeError as refused:
            assert refused.code == "worktree_in_use"
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.02)
    assert (removal.outcome, removal.reason) == ("removed", None)
    await deleted(rig.service)
    assert not path.exists() and not (path.parent / f".trash-{worktree_id}").exists()
    assert root_key(path) not in rig.listed()


@needs_git
async def test_a_refused_rename_changes_nothing_and_runs_no_git_remove(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    before = rig.store.get_worktree(worktree_id)
    real_rename = os.rename

    def rename(source: str, target: str) -> None:
        if Path(source) == path:
            raise PermissionError(32, "in use by another process")
        real_rename(source, target)

    monkeypatch.setattr(os, "rename", rename)
    real_git = rig.git.git
    removes: list[tuple[str, ...]] = []

    def git(cwd: Path, *args: str, timeout: float = 5.0, index: Path | None = None) -> str:
        if ("worktree", "remove") in zip(args, args[1:], strict=False):
            removes.append(args)
        return real_git(cwd, *args, timeout=timeout, index=index)

    monkeypatch.setattr(rig.git, "git", git)

    assert await rig.refusal(worktree_id) == "worktree_in_use"
    after = rig.store.get_worktree(worktree_id)
    assert removes == []
    assert before is not None and after is not None
    assert {**after, "updated_at": ""} == {**before, "updated_at": ""}
    assert (path / "a.txt").read_text(encoding="utf-8") == "alpha\n"
    assert root_key(path) in rig.listed() and not rig.roots.blocked(worktree_id)


# A short Git read in the tree (the Projects list's) makes Windows refuse the rename for a moment:
# the removal looks again and retries a few times before it answers `worktree_in_use`.


def _refusing(
    rig: Rig, path: Path, monkeypatch: pytest.MonkeyPatch, refuse: Callable[[int], bool]
) -> list[str]:
    """Record the tree's Git reads, the injected pauses and each rename of the tree (`refuse`
    is asked with the rename's number, from 1) in one list, in order."""
    events: list[str] = []
    real_rename, real_git = os.rename, rig.git.git

    def rename(source: str, target: str) -> None:
        if Path(source) == path:
            events.append("rename")
            if refuse(events.count("rename")):
                raise PermissionError(32, "in use by another process")
        real_rename(source, target)

    def git(cwd: Path, *args: str, timeout: float = 5.0, index: Path | None = None) -> str:
        if Path(cwd) == path:
            # The private index comparison sets its own Git options on all platforms.
            at = 0
            while args[at] == "-c":
                at += 2
            events.append(args[at])
        return real_git(cwd, *args, timeout=timeout, index=index)

    monkeypatch.setattr(os, "rename", rename)
    monkeypatch.setattr(rig.git, "git", git)
    monkeypatch.setattr(worktrees, "_pause", lambda seconds: events.append(f"pause {seconds}"))
    return events


@needs_git
async def test_a_rename_refused_once_is_retried_and_removes_the_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    events = _refusing(rig, path, monkeypatch, lambda number: number == 1)

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("removed", None)
    assert events.count("rename") == 2
    await deleted(rig.service)
    assert not path.exists() and not (path.parent / f".trash-{worktree_id}").exists()
    assert root_key(path) not in rig.listed() and not rig.roots.blocked(worktree_id)


@needs_git
async def test_a_rename_refused_every_time_keeps_the_tree_after_the_bounded_attempts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    before = rig.store.get_worktree(worktree_id)
    events = _refusing(rig, path, monkeypatch, lambda _number: True)

    assert await rig.refusal(worktree_id) == "worktree_in_use"

    # Each attempt checks status and hidden work, including a fresh content comparison.
    look = [
        "ls-files",
        "status",
        "rev-parse",
        "ls-files",
        "for-each-ref",
        "read-tree",
        "diff",
        "rename",
    ]
    pause = [f"pause {worktrees.REMOVE_RETRY_S}"]
    assert events == look + (pause + look) * (worktrees.REMOVE_ATTEMPTS - 1)
    after = rig.store.get_worktree(worktree_id)
    assert before is not None and after is not None
    assert {**after, "updated_at": ""} == {**before, "updated_at": ""}
    assert (path / "a.txt").read_text(encoding="utf-8") == "alpha\n"
    assert root_key(path) in rig.listed() and not rig.roots.blocked(worktree_id)


@needs_git
async def test_a_change_written_while_the_rename_is_refused_keeps_the_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)

    def refuse_and_write(number: int) -> bool:
        (path / "new.txt").write_text("new\n", encoding="utf-8")  # another program's write
        return number == 1

    events = _refusing(rig, path, monkeypatch, refuse_and_write)

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason, removal.changes) == ("kept", "dirty", 1)
    assert events.count("rename") == 1 and events[-1] == "status"
    assert (path / "new.txt").read_text(encoding="utf-8") == "new\n"
    assert root_key(path) in rig.listed()


# Git's own checks before `worktree remove` deletes a tree, which it skips for a tree renamed
# aside: the removal keeps such a tree, as Git did.


@needs_git
async def test_a_checked_out_submodule_keeps_the_worktree(tmp_path: Path) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    sub = _repo(tmp_path / "sub")
    (sub / "s.txt").write_text("sub\n", encoding="utf-8")
    _commit(sub, "sub")
    _git(path, "-c", "protocol.file.allow=always", "submodule", "add", "-q", str(sub), "s")
    _commit(path, "submodule")

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("kept", "git_refused")
    assert (path / "s" / "s.txt").exists() and root_key(path) in rig.listed()


@needs_git
async def test_a_repository_of_its_own_in_the_folder_keeps_the_worktree(tmp_path: Path) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    shutil.rmtree(path)
    _git(tmp_path, "clone", "-q", str(rig.repo), str(path))  # `.git` is a folder, no pointer

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("kept", "git_refused")
    assert (path / ".git").is_dir() and (path / "a.txt").exists()


@needs_git
async def test_a_pointer_to_a_sibling_worktree_keeps_the_worktree(tmp_path: Path) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    sibling = path.parent / "sibling"
    _git(rig.repo, "worktree", "add", "-b", "viki/sibling", str(sibling), "HEAD")
    _rewrite(path / ".git", f"gitdir: {_admin(sibling).as_posix()}\n")

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("kept", "git_refused")
    assert (path / "a.txt").exists() and root_key(path) in rig.listed()


@needs_git
async def test_a_pointer_to_another_repositorys_worktree_keeps_the_worktree(
    tmp_path: Path,
) -> None:
    """That admin folder names this tree back, but it is not in this repository's `worktrees`."""
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    clone = tmp_path / "clone"
    _git(tmp_path, "clone", "-q", str(rig.repo), str(clone))
    _git(clone, "config", "core.autocrlf", "false")
    other = tmp_path / "other"
    _git(clone, "worktree", "add", "-b", "other", str(other), "HEAD")
    admin = _admin(other)
    _rewrite(admin / "gitdir", f"{(path / '.git').as_posix()}\n")
    _rewrite(path / ".git", f"gitdir: {admin.as_posix()}\n")

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("kept", "git_refused")
    assert (path / "a.txt").exists() and root_key(path) in rig.listed()


@needs_git
async def test_a_locked_worktree_is_kept_and_never_renamed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    _git(rig.repo, "worktree", "lock", "--reason", "mine", str(path))
    real_rename = os.rename
    renamed: list[str] = []

    def rename(source: str, target: str) -> None:
        renamed.append(str(source))
        real_rename(source, target)

    monkeypatch.setattr(os, "rename", rename)

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("kept", "git_refused")
    assert renamed == []
    assert (path / "a.txt").read_text(encoding="utf-8") == "alpha\n"
    assert root_key(path) in rig.listed()
    assert "\0locked mine\0" in _git(rig.repo, "worktree", "list", "--porcelain", "-z")


@needs_git
async def test_a_leftover_trash_beside_the_tree_goes_with_the_removal(tmp_path: Path) -> None:
    """A reclaim whose delete failed leaves `.trash-<id>` beside a present tree."""
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    leftover = path.parent / f".trash-{worktree_id}"
    (leftover / "pkg").mkdir(parents=True)
    (leftover / "pkg" / "index.js").write_text("built\n", encoding="utf-8")

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("removed", None)
    await deleted(rig.service)
    assert not path.exists() and not leftover.exists()
    assert root_key(path) not in rig.listed()


@needs_git
async def test_a_leftover_trash_beside_an_unmanaged_tree_stays(tmp_path: Path) -> None:
    """Outside the private area and a managed work-home folder the purge keeps such a folder."""
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    rig.service = WorktreeService(
        rig.store, rig.workspaces, rig.git, rig.coordinator, rig.resolver, rig.roots,
        area=rig.area.parent / "another-area",
    )  # fmt: skip
    leftover = path.parent / f".trash-{worktree_id}"
    leftover.mkdir()
    (leftover / "kept.txt").write_text("kept\n", encoding="utf-8")

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason, removal.changes) == ("kept", "trash_left", None)
    assert (leftover / "kept.txt").read_text(encoding="utf-8") == "kept\n"
    assert (path / "a.txt").exists() and rig.state(worktree_id) == "ready"


@needs_git
async def test_a_git_refusal_after_the_rename_is_not_retried(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only a refused rename is tried again: Git refusing after the rename answers at once."""
    rig = _short_rig(tmp_path)
    worktree_id, path = _worktree(rig)
    events: list[str] = []
    real_rename, real_git = os.rename, rig.git.git

    def rename(source: str, target: str) -> None:
        events.append("rename")
        real_rename(source, target)

    def git(cwd: Path, *args: str, timeout: float = 5.0, index: Path | None = None) -> str:
        if ("worktree", "remove") in zip(args, args[1:], strict=False):
            events.append("worktree remove")
            raise RuntimeError("refused")
        return real_git(cwd, *args, timeout=timeout, index=index)

    monkeypatch.setattr(os, "rename", rename)
    monkeypatch.setattr(rig.git, "git", git)
    monkeypatch.setattr(worktrees, "_pause", lambda _seconds: events.append("pause"))

    removal = await rig.remove(worktree_id)

    assert (removal.outcome, removal.reason) == ("kept", "git_refused")
    assert events == ["rename", "worktree remove", "rename"]  # the second rename is the undo
    assert (path / "a.txt").read_text(encoding="utf-8") == "alpha\n"
