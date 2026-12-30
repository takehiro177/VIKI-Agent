"""`WorktreeService.plan`, the dry run that decides every `ready` row's cleanup action from real
Git and disk state without leasing, renaming or writing anything (AC-8), and `sweep`, which acts
on those verdicts at once, and `run_sweeps`, its loop (AC-3, AC-4, AC-5, AC-7, AC-9)."""

from __future__ import annotations

import asyncio
import errno
import logging
import os
import shutil
import stat
import sys
import tempfile
import time
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import COMMAND, make_junction, protected_at, service_at, store_at
from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_workspaces_code import trusted
from tests.workspace_code.test_worktree_removal import SESSION, WINDOWS_ONLY, FakeActor
from tests.workspace_code.test_worktrees import (
    _committed,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    deleted,
    needs_git,
)
from viki_agent import winproc
from viki_agent.code import worktree_archive, worktrees
from viki_agent.code.code_files import CodeFiles
from viki_agent.code.code_git import CodeGit
from viki_agent.code.merge_proof import NoPrIndex, PrAnswer, PrIndex
from viki_agent.code.session_roots import LiveActor, SessionRoots
from viki_agent.code.worktree_archive import PREFIX, Snapshot
from viki_agent.code.worktree_rules import ARCHIVE_DAYS, MAX_UNTRACKED_FILE, Decision, Facts
from viki_agent.code.worktrees import Worktree, WorktreeError, WorktreeService, worktree_area
from viki_agent.session import now_iso
from viki_agent.storage import SessionStore
from viki_agent.vaults.vault_mutation import MutationCoordinator, OrdinaryMutationRoot
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver
from viki_agent.workspaces import WorkspaceService, root_key

BRANCH = "viki/20261003-ab12"  # matches AUTO_BRANCH: a 24h tier
NOW = datetime(2026, 11, 10, 12, 0, 0, tzinfo=UTC)
RECENT = NOW - timedelta(hours=1)  # inside the 24h tier
PAST = NOW - timedelta(hours=25)  # past the 24h tier
HANG_GUARD_S = 30.0  # guards a real process start or stop, and events that fire in milliseconds


def _past_the_window() -> datetime:
    """A clock past both tiers of a row made now: a gone folder's idle clock is its row's last
    change (`updated_at`, stamped by the real clock), not a file's mtime."""
    return datetime.now(UTC) + timedelta(hours=73)


@dataclass
class Rig:
    store: SessionStore
    workspaces: WorkspaceService
    git: CodeGit
    coordinator: MutationCoordinator
    resolver: WorkspaceMutationResolver
    roots: SessionRoots
    service: WorktreeService
    workspace_id: str
    repo: Path
    area: Path

    async def create(self, branch: str = BRANCH) -> Worktree:
        workspace = self.workspaces.get(self.workspace_id, kind="code")
        return await self.service.create(
            self.workspace_id, workspace.policy_revision, workspace.root.physical_id, branch
        )

    def state(self, worktree_id: str) -> str | None:
        row = self.store.get_worktree(worktree_id)
        return row["state"] if row is not None else None

    def root(self) -> OrdinaryMutationRoot:
        workspace = self.workspaces.get(self.workspace_id, kind="code")
        return self.resolver(
            self.workspace_id, workspace.policy_revision, workspace.root.physical_id, kind="code"
        )

    def listed(self) -> set[str]:
        raw = _git(self.repo, "worktree", "list", "--porcelain", "-z")
        return {
            root_key(part[len("worktree ") :])
            for part in raw.split("\0")
            if part.startswith("worktree ")
        }

    def insert_ready(
        self,
        worktree_id: str,
        *,
        path: Path,
        branch: str = BRANCH,
        workspace_id: str | None = None,
    ) -> None:
        """A `ready` row Git never made, as `plan` sees rows it cannot admit or find."""
        stamp = "2026-01-01T00:00:00.000Z"
        self.store.insert_worktree(
            {
                "worktree_id": worktree_id,
                "workspace_id": workspace_id if workspace_id is not None else self.workspace_id,
                "path": str(path),
                "branch": branch,
                "base_oid": "a" * 40,
                "state": "creating",
                "created_at": stamp,
                "updated_at": stamp,
            },
            limit=32,
        )
        self.store.update_worktree_state(worktree_id, "creating", "ready", stamp)


def _rig(
    tmp_path: Path,
    *,
    trust: bool = True,
    now: Callable[[], datetime] = lambda: NOW,
    in_use: Callable[[str], bool] = lambda _worktree_id: False,
    enabled: Callable[[], bool] = lambda: True,
    actor: Callable[[str], LiveActor | None] = lambda _session_id: None,
    pr_index: Callable[[], PrIndex] = NoPrIndex,
    **more: Any,
) -> Rig:
    repo = _committed(tmp_path)
    store = store_at(tmp_path)
    # Git available, so the registered identity holds the Git common dir admission needs.
    workspaces = service_at(tmp_path, store, git=True)
    if trust:
        workspace_id = trusted(workspaces, repo)
    else:
        workspace_id = workspaces.register_existing(COMMAND, str(repo), kind="code")[0].workspace_id
    git = CodeGit(workspaces, CodeFiles(workspaces), git_available=lambda: True)
    coordinator = MutationCoordinator()
    resolver = WorkspaceMutationResolver(workspaces, git_available=lambda: True)
    roots = SessionRoots(store, workspaces, exists=lambda _: False, actor=actor)
    area = worktree_area(tmp_path / "data")
    service = WorktreeService(
        store, workspaces, git, coordinator, resolver, roots,
        area=area, now=now, in_use=in_use, enabled=enabled, pr_index=pr_index, **more,
    )  # fmt: skip
    return Rig(
        store, workspaces, git, coordinator, resolver, roots, service, workspace_id, repo, area
    )


def _stamp_tree(tree: Path, stamp: float) -> None:
    paths = [tree]
    for root, dirs, files in os.walk(tree):
        paths.extend(Path(root) / name for name in dirs)
        paths.extend(Path(root) / name for name in files)
    for path in paths:
        os.utime(path, (stamp, stamp))


def _age(tree: Path, moment: datetime) -> None:
    """Back-date `tree` (every file and folder) and its per-worktree `HEAD`, `index` and
    `logs/HEAD` to `moment`, so `worktree_probe.inspect` reads the worktree as idle since
    then. A clean tracked file's mtime-only mismatch makes Git rewrite the index once, to
    the real "now", the next time something reads status; one settling `status` call (the
    exact one `inspect` itself runs) absorbs that rewrite before the three git-path files
    are stamped last, so nothing moves their mtime again before the test's own `plan` call."""
    stamp = moment.timestamp()
    _stamp_tree(tree, stamp)
    _git(tree, "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all")
    for name in ("HEAD", "index", "logs/HEAD"):
        git_path = Path(_git(tree, "rev-parse", "--git-path", name).strip())
        os.utime(git_path, (stamp, stamp))


@needs_git
async def test_outside_the_area_keeps_unknown(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id = "00000000-0000-4000-8000-000000000001"
    rig.insert_ready(worktree_id, path=tmp_path / "elsewhere" / worktree_id)

    decisions = await rig.service.plan()

    assert decisions == [Decision(worktree_id, "keep", "unknown", None, None, None)]


@needs_git
async def test_an_untrusted_folder_keeps_untrusted_without_running_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path, trust=False)
    worktree_id = "00000000-0000-4000-8000-000000000002"
    rig.insert_ready(worktree_id, path=rig.area / worktree_id)
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(rig.git, "git", lambda root, *args, **kw: calls.append(args) or "")

    decisions = await rig.service.plan()

    assert decisions == [Decision(worktree_id, "keep", "untrusted", None, None, None)]
    assert calls == []


@needs_git
async def test_a_live_viki_session_keeps_live(tmp_path: Path) -> None:
    live_ids: set[str] = set()
    rig = _rig(tmp_path, in_use=lambda worktree_id: worktree_id in live_ids)
    worktree = await rig.create()
    live_ids.add(worktree.worktree_id)

    decisions = await rig.service.plan()

    assert decisions == [Decision(worktree.worktree_id, "keep", "live", None, None, None, False)]


@needs_git
async def test_a_locked_worktree_keeps_locked(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _git(rig.repo, "worktree", "lock", worktree.path)

    decisions = await rig.service.plan()

    assert decisions == [Decision(worktree.worktree_id, "keep", "locked", None, None, None, False)]


@needs_git
async def test_a_gone_folder_removes_missing(tmp_path: Path) -> None:
    rig = _rig(tmp_path, now=_past_the_window)
    worktree = await rig.create()
    shutil.rmtree(worktree.path)

    decisions = await rig.service.plan()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "missing")}
    assert decisions[0].idle_since is not None and decisions[0].eligible_at is not None
    assert rig.state(worktree.worktree_id) == "ready"
    assert root_key(worktree.path) in rig.listed()


@needs_git
async def test_a_folder_moved_by_hand_keeps_its_registration_inside_the_idle_window(
    tmp_path: Path,
) -> None:
    """The owner moved the folder in Explorer; Git's record of it (index, HEAD, reflog)
    stays for the idle window, so `git worktree repair` can still reconnect it."""
    rig = _rig(tmp_path, now=lambda: datetime.now(UTC) + timedelta(hours=23))
    worktree = await rig.create()
    moved = tmp_path / "moved"
    os.rename(worktree.path, moved)

    assert _verdicts(await rig.service.plan()) == {worktree.worktree_id: ("keep", "recent")}
    assert _verdicts(await rig.service.sweep()) == {worktree.worktree_id: ("keep", "recent")}

    assert rig.state(worktree.worktree_id) == "ready"
    assert root_key(worktree.path) in rig.listed()
    _git(moved, "worktree", "repair")  # reconnects only while Git still has the record
    assert root_key(str(moved)) in rig.listed()


@needs_git
async def test_idle_within_the_tier_keeps_recent(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), RECENT)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    d = decisions[0]
    assert (d.action, d.reason) == ("keep", "recent")
    assert d.idle_since is not None and d.eligible_at is not None and d.bytes is not None


@needs_git
async def test_a_clean_idle_worktree_removes_merged(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    d = decisions[0]
    assert (d.action, d.reason) == ("remove", "merged")
    assert d.idle_since is not None and d.eligible_at is not None and d.bytes is not None


@needs_git
async def test_a_committed_gitlink_keeps_submodule(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    head = _git(tree, "rev-parse", "HEAD").strip()
    _git(tree, "update-index", "--add", "--cacheinfo", "160000", head, "sub")
    # Not `_commit`: its `add -A` scans the working tree, finds no real "sub" there, and
    # stages the gitlink's removal again, since it is only an index entry, never a real file.
    _git(tree, "commit", "-q", "-m", "add gitlink")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("keep", "submodule")


@needs_git
async def test_a_nested_repository_keeps_embedded_repo(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    nested = tree / "nested" / "embedded"
    nested.mkdir(parents=True)
    _git(nested, "init", "-q")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("keep", "embedded_repo")


@needs_git
async def test_a_private_worktree_ref_keeps_worktree_refs(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    _git(tree, "update-ref", "refs/worktree/x", "HEAD")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("keep", "worktree_refs")


@needs_git
async def test_an_assume_unchanged_entry_keeps_hidden_changes(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    _git(tree, "update-index", "--assume-unchanged", "a.txt")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("keep", "hidden_changes")


@needs_git
async def test_a_merge_in_progress_keeps_in_progress(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    marker = Path(_git(tree, "rev-parse", "--git-path", "MERGE_HEAD").strip())
    marker.write_text(_git(tree, "rev-parse", "HEAD").strip() + "\n", encoding="utf-8")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("keep", "in_progress")


@needs_git
async def test_a_switched_branch_keeps_branch_changed(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    _git(tree, "checkout", "-q", "-b", "other")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("keep", "branch_changed")


@needs_git
async def test_an_oversized_untracked_file_keeps_large_untracked(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    big = tree / "big.bin"
    big.write_bytes(b"")
    os.truncate(big, MAX_UNTRACKED_FILE + 1)
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("keep", "large_untracked")


@needs_git
async def test_a_tracked_edit_archives_dirty(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    d = decisions[0]
    assert (d.action, d.reason) == ("archive", "dirty")
    assert d.idle_since is not None and d.eligible_at is not None and d.bytes is not None


@needs_git
async def test_a_commit_on_no_other_ref_archives_unpushed(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("more\n", encoding="utf-8")
    _commit(tree, "more")
    _age(tree, PAST)

    decisions = await rig.service.plan()

    assert len(decisions) == 1
    assert (decisions[0].action, decisions[0].reason) == ("archive", "unpushed")


@needs_git
async def test_an_unreadable_listing_keeps_every_row_in_the_folder_unknown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)  # otherwise eligible to remove, were the listing read
    real = rig.git.git

    def failing(root: Path, *args: str, timeout: float = 5.0) -> str:
        if args[:2] == ("worktree", "list"):
            raise RuntimeError("git worktree failed")
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(rig.git, "git", failing)

    decisions = await rig.service.plan()

    assert decisions == [Decision(worktree.worktree_id, "keep", "unknown", None, None, None)]


@needs_git
async def test_plan_of_an_untrusted_workspace_refuses_trust_required(tmp_path: Path) -> None:
    rig = _rig(tmp_path, trust=False)

    with pytest.raises(WorktreeError) as refused:
        await rig.service.plan(rig.workspace_id)

    assert refused.value.code == "trust_required"


@needs_git
async def test_plan_scoped_to_one_workspace_excludes_another_folders_rows(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    other_repo = _committed(tmp_path / "other")
    other_workspace_id = trusted(rig.workspaces, other_repo)
    other_id = "00000000-0000-4000-8000-000000000099"
    rig.insert_ready(other_id, path=tmp_path / "elsewhere", workspace_id=other_workspace_id)

    scoped = await rig.service.plan(rig.workspace_id)
    everyone = await rig.service.plan()

    assert [d.worktree_id for d in scoped] == [worktree.worktree_id]
    assert {d.worktree_id for d in everyone} == {worktree.worktree_id, other_id}


@needs_git
async def test_a_plan_changes_no_row_ref_or_file(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    mergeable = await rig.create("viki/20261003-aa11")
    dirty = await rig.create("viki/20261003-bb22")
    (Path(dirty.path) / "new.txt").write_text("new\n", encoding="utf-8")
    _age(Path(mergeable.path), PAST)
    _age(Path(dirty.path), PAST)
    before_listed = rig.listed()
    before_rows, _ = rig.store.list_worktrees(100)
    before_refs = _git(rig.repo, "for-each-ref", "--format=%(refname)")

    decisions = await rig.service.plan()

    actions = {d.worktree_id: d.action for d in decisions}
    assert actions[mergeable.worktree_id] == "remove"
    assert actions[dirty.worktree_id] == "archive"
    assert rig.listed() == before_listed
    rows_after, _ = rig.store.list_worktrees(100)
    assert rows_after == before_rows
    assert _git(rig.repo, "for-each-ref", "--format=%(refname)") == before_refs
    assert Path(mergeable.path).is_dir() and Path(dirty.path).is_dir()
    assert rig.state(mergeable.worktree_id) == "ready"
    assert rig.state(dirty.worktree_id) == "ready"


@needs_git
async def test_a_path_that_cannot_be_resolved_keeps_unknown_in_the_plan_and_the_sweep(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)  # otherwise eligible to remove

    def unresolved(path: str) -> str:
        raise OSError(64, "network name deleted")

    monkeypatch.setattr(worktrees, "_listing_key", unresolved)
    caplog.set_level(logging.WARNING)
    kept = [Decision(worktree.worktree_id, "keep", "unknown", None, None, None)]

    assert await rig.service.plan() == kept
    assert await rig.service.sweep() == kept

    _assert_untouched(rig, worktree)
    assert "path not resolved (OSError)" in caplog.text


@needs_git
async def test_a_plan_ends_at_the_next_row_once_its_caller_has_left(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    await rig.create("viki/20261003-aa11")
    newest = await rig.create("viki/20261003-bb22")
    left = iter([False, True])

    async def abandoned() -> bool:
        return next(left)

    decisions = await rig.service.plan(abandoned=abandoned)

    assert [decision.worktree_id for decision in decisions] == [newest.worktree_id]


@needs_git
async def test_the_plan_deadline_keeps_a_row_not_yet_reached_unknown_without_inspecting_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R11: a dry run over many rows must still answer within the client's own timeout, so a row
    `plan` has not reached once `PLAN_DEADLINE_S` is up answers `keep unknown` untouched, while a
    row it already reached keeps its real, inspected verdict."""
    rig = _rig(tmp_path)
    one = await rig.create("viki/20261003-aa11")
    two = await rig.create("viki/20261003-bb22")
    _age(Path(one.path), PAST)
    _age(Path(two.path), PAST)
    monkeypatch.setattr(worktrees, "PLAN_DEADLINE_S", 0.2)
    real_inspect = worktrees.inspect
    inspected: list[str] = []

    def slow_inspect(git: CodeGit, tree: Path) -> Facts:
        facts = real_inspect(git, tree)
        inspected.append(str(tree))
        time.sleep(0.4)  # pushes `plan` past its 0.2s deadline before the next row's check
        return facts

    monkeypatch.setattr(worktrees, "inspect", slow_inspect)

    decisions = await rig.service.plan()

    assert len(inspected) == 1  # the deadline stopped `plan` from ever inspecting the second row
    reached, unreached = (one, two) if inspected == [one.path] else (two, one)
    verdicts = {d.worktree_id: d for d in decisions}
    assert (verdicts[reached.worktree_id].action, verdicts[reached.worktree_id].reason) == (
        "remove",
        "merged",
    )
    assert verdicts[unreached.worktree_id] == Decision(
        unreached.worktree_id, "keep", "unknown", None, None, None
    )


def _branches(rig: Rig) -> set[str]:
    return set(_git(rig.repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/").split())


def _archive(rig: Rig, worktree_id: str) -> str:
    """The commit `refs/viki/archive/<worktree_id>` names, or "" without one."""
    return _git(rig.repo, "for-each-ref", "--format=%(objectname)", PREFIX + worktree_id).strip()


def _assert_untouched(rig: Rig, worktree: Worktree) -> None:
    """The tree, its row, its Git registration and its branch as the sweep found them."""
    assert Path(worktree.path).is_dir()
    assert rig.state(worktree.worktree_id) == "ready"
    assert root_key(worktree.path) in rig.listed()
    assert worktree.branch in _branches(rig)
    assert not rig.roots.blocked(worktree.worktree_id)
    assert not os.path.lexists(rig.area / f".trash-{worktree.worktree_id}")


def _verdicts(decisions: list[Decision]) -> dict[str, tuple[str, str]]:
    return {d.worktree_id: (d.action, d.reason) for d in decisions}


@needs_git
async def test_a_sweep_removes_an_idle_merged_tree_and_archives_an_idle_dirty_one(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    merged = await rig.create("viki/20261003-aa11")
    dirty = await rig.create("viki/20261003-bb22")
    (Path(dirty.path) / "a.txt").write_text("edited\n", encoding="utf-8")
    (Path(dirty.path) / "new.txt").write_text("new\n", encoding="utf-8")
    _age(Path(merged.path), PAST)
    _age(Path(dirty.path), PAST)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {
        merged.worktree_id: ("remove", "merged"),
        dirty.worktree_id: ("archive", "dirty"),
    }
    for worktree in (merged, dirty):
        assert not Path(worktree.path).exists()
        assert root_key(worktree.path) not in rig.listed()
        assert rig.state(worktree.worktree_id) == "removed"
        assert not rig.roots.blocked(worktree.worktree_id)
    assert list(rig.area.iterdir()) == []
    archive = _archive(rig, dirty.worktree_id)
    assert _git(rig.repo, "show", f"{archive}:a.txt") == "edited\n"
    assert _git(rig.repo, "show", f"{archive}:new.txt") == "new\n"
    assert _archive(rig, merged.worktree_id) == ""
    assert _branches(rig) == {"main", dirty.branch}  # an archive keeps its branch (AC-11)


class Prs:
    """A `pr_index` factory whose every run is this one index: `answer` gives `answers[branch]`
    only for a branch fetched before (as `PrRun` answers from its cache), and every `fetch`
    is recorded with whether a lease was held then (`watch_lease`) and what `look` saw."""

    def __init__(
        self,
        answers: dict[str, PrAnswer] | None = None,
        *,
        fail: bool = False,
        look: Callable[[str], object] = lambda _branch: None,
    ) -> None:
        self.answers = answers if answers is not None else {}
        self.fail = fail
        self.look = look
        self.runs = 0
        self.held = 0
        self.fetched: list[tuple[str, bool, object]] = []

    def __call__(self) -> Prs:
        self.runs += 1
        return self

    def fetch(self, code_root: Path, branch: str) -> None:
        self.fetched.append((branch, self.held > 0, self.look(branch)))
        if self.fail:  # as a `gh` that is missing, signed out or timed out, were it to raise
            raise RuntimeError("gh failed")

    def answer(
        self, code_root: Path, branch: str, head: str, names: frozenset[str]
    ) -> PrAnswer | None:
        if self.fail or branch not in {found for found, _held, _look in self.fetched}:
            return None
        return self.answers.get(branch)


def watch_lease(rig: Rig, prs: Prs, monkeypatch: pytest.MonkeyPatch) -> None:
    """Count `prs.held` up while the service holds a folder's lease."""
    real = rig.service._lease

    @asynccontextmanager
    async def watched(root: OrdinaryMutationRoot) -> AsyncIterator[None]:
        async with real(root):
            prs.held += 1
            try:
                yield
            finally:
                prs.held -= 1

    monkeypatch.setattr(rig.service, "_lease", watched)


def push_commit(rig: Rig, worktree: Worktree) -> str:
    """A commit on the tree's branch that a remote also has (`refs/remotes/origin/<branch>`)
    and no base does: pushed, not merged. Answers its id."""
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("pushed\n", encoding="utf-8")
    _commit(tree, "pushed")
    head = _git(tree, "rev-parse", "HEAD").strip()
    _git(rig.repo, "update-ref", f"refs/remotes/origin/{worktree.branch}", head)
    return head


def _remote_ref(rig: Rig, branch: str) -> str:
    return _git(rig.repo, "for-each-ref", "--format=%(objectname)", f"refs/remotes/origin/{branch}")


@needs_git
async def test_a_proven_tree_goes_with_its_local_branch_and_leaves_the_remote_ref(
    tmp_path: Path,
) -> None:
    """AC-7: a tree at the base's commit is proven merged (ancestor); its local branch goes by
    compare-and-delete even though a remote has it, and the remote-tracking ref stays."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _git(rig.repo, "update-ref", f"refs/remotes/origin/{BRANCH}", worktree.base_oid)
    _age(Path(worktree.path), PAST)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "merged")}
    assert not Path(worktree.path).exists()
    assert rig.state(worktree.worktree_id) == "removed"
    assert BRANCH not in _branches(rig)
    assert _remote_ref(rig, BRANCH).strip() == worktree.base_oid


def _squash_into_main(rig: Rig, worktree: Worktree) -> str:
    """A commit on the tree's branch that `main` then takes as one squash commit. Answers the
    branch's head."""
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("squashed\n", encoding="utf-8")
    _commit(tree, "work")
    _git(rig.repo, "merge", "-q", "--squash", worktree.branch)
    _git(rig.repo, "commit", "-q", "-m", "squash")
    return _git(tree, "rev-parse", "HEAD").strip()


@needs_git
@pytest.mark.parametrize("pushed", [True, False], ids=["pushed", "unpushed"])
async def test_a_squash_merged_tree_goes_with_its_branch_only_once_pushed(
    tmp_path: Path, pushed: bool
) -> None:
    """The tree proof holds only for a branch whose commits another ref has: an unpushed one
    is archived with its branch kept, never deleted with its only copy of the commit."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    head = _squash_into_main(rig, worktree)
    if pushed:
        _git(rig.repo, "update-ref", f"refs/remotes/origin/{BRANCH}", head)
    _age(Path(worktree.path), PAST)

    decisions = await rig.service.sweep()

    expected = ("remove", "merged") if pushed else ("archive", "unpushed")
    assert _verdicts(decisions) == {worktree.worktree_id: expected}
    assert not Path(worktree.path).exists()
    assert (BRANCH in _branches(rig)) is not pushed
    assert (_archive(rig, worktree.worktree_id) != "") is not pushed


@needs_git
async def test_a_reverted_experiment_is_archived_with_its_branch(tmp_path: Path) -> None:
    """Its net diff is empty, so merge-tree gives main's tree, but its two commits live only
    on the branch."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    (tree / "exp.py").write_text("an experiment\n", encoding="utf-8")
    _commit(tree, "experiment")
    (tree / "exp.py").unlink()
    _commit(tree, "revert experiment")
    head = _git(tree, "rev-parse", "HEAD").strip()
    (rig.repo / "z.txt").write_text("unrelated\n", encoding="utf-8")
    _commit(rig.repo, "main moves on")
    _age(tree, PAST)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("archive", "unpushed")}
    assert _git(rig.repo, "rev-parse", f"refs/heads/{BRANCH}").strip() == head


@needs_git
@pytest.mark.parametrize("rewound", [True, False], ids=["rewound", "unchanged"])
async def test_a_base_rewound_between_proof_and_act_keeps_the_branch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, rewound: bool
) -> None:
    """Local `main` took the branch's commit by fast-forward (an ancestor proof), then is
    rewound after the proof and before the act: the commit is the branch's alone again, so the
    branch stays though the clean tree goes. An unchanged base lets it go."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("feature\n", encoding="utf-8")
    _commit(tree, "feature")
    head = _git(tree, "rev-parse", "HEAD").strip()
    _git(rig.repo, "merge", "-q", "--ff-only", BRANCH)
    _age(tree, PAST)
    real_act = WorktreeService._act

    def act(self: WorktreeService, *args: Any) -> Any:
        if rewound:
            _git(rig.repo, "update-ref", "refs/heads/main", worktree.base_oid, head)
        return real_act(self, *args)

    monkeypatch.setattr(WorktreeService, "_act", act)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "merged")}
    assert not tree.exists()
    assert (BRANCH in _branches(rig)) is rewound


@needs_git
async def test_a_pushed_unmerged_clean_tree_is_archived_not_merged_and_keeps_its_branch(
    tmp_path: Path,
) -> None:
    """AC-7: nothing only on the branch (a remote has its commit) no longer reads as merged."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    head = push_commit(rig, worktree)
    _age(Path(worktree.path), PAST)

    assert _verdicts(await rig.service.plan()) == {worktree.worktree_id: ("archive", "not_merged")}
    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("archive", "not_merged")}
    assert not Path(worktree.path).exists()
    assert rig.state(worktree.worktree_id) == "removed"
    assert _archive(rig, worktree.worktree_id) != ""
    assert BRANCH in _branches(rig)
    assert _git(rig.repo, "rev-parse", f"refs/heads/{BRANCH}").strip() == head
    assert _remote_ref(rig, BRANCH).strip() == head


@needs_git
@pytest.mark.parametrize(
    ("answer", "fail"),
    [(PrAnswer(merged=7), False), (None, False), (PrAnswer(merged=7), True)],
    ids=["merged-pr", "no-answer", "gh-failed"],
)
async def test_only_a_merged_pr_with_the_same_head_proves_a_tree_git_cannot(
    tmp_path: Path, answer: PrAnswer | None, fail: bool
) -> None:
    """AC-8: a pushed commit no base holds goes only on the PR rule; with no answer (no index,
    `gh` missing, signed out, timed out or busy) it is archived and keeps its branch."""
    prs = Prs({} if answer is None else {BRANCH: answer}, fail=fail)
    rig = _rig(tmp_path, pr_index=prs)
    worktree = await rig.create()
    head = push_commit(rig, worktree)
    _age(Path(worktree.path), PAST)

    decisions = await rig.service.sweep()

    proven = answer is not None and not fail
    assert _verdicts(decisions) == {
        worktree.worktree_id: ("remove", "merged") if proven else ("archive", "not_merged")
    }
    assert rig.state(worktree.worktree_id) == "removed"
    assert (BRANCH in _branches(rig)) is not proven
    assert (_archive(rig, worktree.worktree_id) == "") is proven
    assert _remote_ref(rig, BRANCH).strip() == head


@needs_git
@pytest.mark.parametrize("dirty", [False, True], ids=["clean", "dirty"])
async def test_an_open_pr_keeps_the_tree_pr_open(tmp_path: Path, dirty: bool) -> None:
    """AC-9: an unproven tree whose pull request is open stays as it is, changes or none."""
    rig = _rig(tmp_path, pr_index=Prs({BRANCH: PrAnswer(open=5)}))
    worktree = await rig.create()
    push_commit(rig, worktree)
    if dirty:
        (Path(worktree.path) / "new.txt").write_text("new\n", encoding="utf-8")
    _age(Path(worktree.path), PAST)
    kept = {worktree.worktree_id: ("keep", "pr_open")}

    assert _verdicts(await rig.service.plan()) == kept
    assert _verdicts(await rig.service.sweep()) == kept

    _assert_untouched(rig, worktree)
    assert _archive(rig, worktree.worktree_id) == ""


@needs_git
async def test_one_pr_run_per_round_fetched_before_the_lease_and_bases_read_once_per_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-10: a sweep (its release round included) and a plan each make one index run; every
    fetch happens while the row is still `ready` and no lease is held, so `_act_checked` never
    reaches GitHub; the base commits are read once per folder per run."""
    prs = Prs()
    rig = _rig(tmp_path, pr_index=prs)
    baseline(rig)  # the CodeGit the server builds, which knows a Bot copy
    one = await rig.create("viki/20261003-aa11")
    two = await rig.create("viki/20261003-bb22")
    copy = await rig.create("viki/bot-20261003-cc3333")
    for worktree in (one, two, copy):
        push_commit(rig, worktree)
        _age(Path(worktree.path), PAST)
    bind_copy(rig, copy.worktree_id, "released")
    ids = (one.worktree_id, two.worktree_id, copy.worktree_id)
    by_branch = {worktree.branch: worktree.worktree_id for worktree in (one, two, copy)}
    prs.look = lambda branch: rig.state(by_branch[branch])
    watch_lease(rig, prs, monkeypatch)
    real_bases = worktrees.candidate_bases
    reads: list[Path] = []

    def counted(git: CodeGit, code_root: Path, main: str | None, branch: str | None) -> Any:
        reads.append(code_root)
        return real_bases(git, code_root, main, branch)

    monkeypatch.setattr(worktrees, "candidate_bases", counted)

    assert {d.action for d in await rig.service.plan()} == {"archive"}
    assert (prs.runs, len(reads)) == (1, 1)
    prs.fetched.clear()
    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree_id: ("archive", "not_merged") for worktree_id in ids}
    assert (prs.runs, len(reads)) == (2, 2)  # the release round shared the sweep's run
    assert sorted(branch for branch, _held, _look in prs.fetched) == sorted(
        [one.branch, two.branch, copy.branch]
    )
    # Before each row's `ready` to `removing` change, and never under a lease.
    assert all(not held and seen == "ready" for _branch, held, seen in prs.fetched)


@needs_git
async def test_a_plan_without_time_for_a_gh_wait_proves_by_git_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A dry run starts no `gh` wait that would not fit in `PLAN_DEADLINE_S`; the git proofs of
    a row it reached still run."""
    prs = Prs({"viki/20261003-bb22": PrAnswer(merged=3)})
    rig = _rig(tmp_path, pr_index=prs)
    proven = await rig.create("viki/20261003-aa11")
    by_pr = await rig.create("viki/20261003-bb22")
    push_commit(rig, by_pr)
    _age(Path(proven.path), PAST)
    _age(Path(by_pr.path), PAST)
    monkeypatch.setattr(worktrees, "PLAN_DEADLINE_S", 5)

    short = _verdicts(await rig.service.plan())

    assert prs.fetched == []
    assert short == {
        proven.worktree_id: ("remove", "merged"),
        by_pr.worktree_id: ("archive", "not_merged"),
    }
    monkeypatch.setattr(worktrees, "PLAN_DEADLINE_S", 50)
    assert _verdicts(await rig.service.plan())[by_pr.worktree_id] == ("remove", "merged")


@needs_git
async def test_a_folder_deleted_by_hand_is_unregistered_and_its_branch_stays(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path, now=_past_the_window)
    worktree = await rig.create()
    shutil.rmtree(worktree.path)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "missing")}
    assert rig.state(worktree.worktree_id) == "removed"
    assert root_key(worktree.path) not in rig.listed()
    assert BRANCH in _branches(rig)


@needs_git
async def test_a_swept_gone_home_tree_keeps_its_scratch_folder(tmp_path: Path) -> None:
    """The sweep only unregisters a gone work-home tree; its scratch notes stay."""
    from tests.workspace_code.test_worktree_home_cleanup import _home  # imports this module

    home = _home(tmp_path, now=_past_the_window)
    worktree = await home.make()
    note = home.write_scratch("proof-1")
    shutil.rmtree(worktree.path)

    decisions = await home.rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "missing")}
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert root_key(worktree.path) not in home.rig.listed()
    assert note.is_file()
    assert home.names() == [".scratch"]


@needs_git
async def test_a_folder_replaced_by_another_repository_is_not_renamed_aside(
    tmp_path: Path,
) -> None:
    """The sweep's path: the folder was deleted by hand and a clone of the repository
    made at its path, on the row's branch; Git still lists the path for the first repository.
    The clone's own `.git` does not point back at that admin folder, so nothing is deleted."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    shutil.rmtree(tree)
    _git(tmp_path, "clone", "-q", str(rig.repo), str(tree))
    _git(tree, "checkout", "-q", "-b", BRANCH)
    # As `_age`, for a `.git` folder: stamp, let `status` refresh the index, stamp again.
    _stamp_tree(tree, PAST.timestamp())
    _git(tree, "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all")
    _stamp_tree(tree, PAST.timestamp())

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "unknown")}
    assert (tree / ".git").is_dir()
    assert _git(tree, "rev-parse", "--abbrev-ref", "HEAD").strip() == BRANCH
    assert rig.state(worktree.worktree_id) == "ready"
    assert root_key(worktree.path) in rig.listed()


@needs_git
async def test_a_tree_git_would_refuse_is_kept_before_any_archive_is_saved(
    tmp_path: Path,
) -> None:
    """A dirty tree is due an archive, but its `.git` points at a sibling's admin folder of the
    same repository, so Git would refuse to remove it in place. It is kept as it is and the
    sweep leaves no archive ref behind, here or on the next sweep."""
    rig = _rig(tmp_path)
    first = await rig.create("viki/20261003-aa11")
    second = await rig.create("viki/20261003-bb22")
    tree, other = Path(first.path), Path(second.path)
    _git(other, "switch", "-q", "--detach")
    _git(tree, "switch", "-q", "--detach")
    _git(other, "switch", "-q", first.branch)
    admin = Path(_git(other, "rev-parse", "--absolute-git-dir").strip())
    (tree / ".git").unlink()
    (tree / ".git").write_text(f"gitdir: {admin.as_posix()}\n", encoding="utf-8")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(tree, PAST)

    for _ in range(2):
        decisions = await rig.service.sweep()

        assert _verdicts(decisions)[first.worktree_id] == ("keep", "unknown")
        assert tree.is_dir()
        assert rig.state(first.worktree_id) == "ready"
        assert _git(rig.repo, "for-each-ref", "--format=%(refname)", PREFIX).strip() == ""


def _linked_tree(tmp_path: Path) -> tuple[Path, Path]:
    """A repository and a clean linked worktree of it on its own branch."""
    repo = _committed(tmp_path)
    tree = tmp_path / "tree"
    _git(repo, "worktree", "add", "-q", "-b", "side", str(tree))
    return repo, tree


@needs_git
def test_a_clean_registered_worktree_is_one_git_would_remove(tmp_path: Path) -> None:
    repo, tree = _linked_tree(tmp_path)
    assert worktrees._git_would_refuse(repo, tree, "") is False


@needs_git
def test_a_locked_worktree_is_one_git_would_refuse(tmp_path: Path) -> None:
    """Git refuses a locked worktree before it moves anything, so the sweep keeps it."""
    repo, tree = _linked_tree(tmp_path)
    _git(repo, "worktree", "lock", str(tree))
    assert worktrees._git_would_refuse(repo, tree, "") is True


@needs_git
def test_a_worktree_with_submodule_data_in_its_admin_folder_is_one_git_would_refuse(
    tmp_path: Path,
) -> None:
    repo, tree = _linked_tree(tmp_path)
    (repo / ".git" / "worktrees" / tree.name / "modules").mkdir()
    assert worktrees._git_would_refuse(repo, tree, "") is True


@needs_git
def test_a_checked_out_submodule_in_the_staged_list_is_one_git_would_refuse(
    tmp_path: Path,
) -> None:
    repo, tree = _linked_tree(tmp_path)
    (tree / "sub").mkdir()
    (tree / "sub" / ".git").write_text("gitdir: elsewhere\n", encoding="utf-8")
    staged = "160000 " + "a" * 40 + " 0\tsub\0"
    assert worktrees._git_would_refuse(repo, tree, staged) is True


def _files(tree: Path) -> set[str]:
    return {
        Path(root, name).relative_to(tree).as_posix()
        for root, dirs, files in os.walk(tree)
        for name in [*dirs, *files]
    }


@needs_git
@pytest.mark.parametrize("blind", [False, True], ids=["seen-by-inspect", "missed-by-inspect"])
async def test_a_merged_clean_tree_with_a_checked_out_submodule_is_not_renamed_aside(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, blind: bool
) -> None:
    """A merged, clean tree whose submodule is checked out: removing it would delete the
    submodule's work and its repository in the tree's admin folder (`modules`), which Git's own
    `worktree remove` refuses. The verdict keeps it `submodule`; where the look misses it
    (`blind`: neither the gitlink nor the nested `.git` seen), the act still checks before
    renaming anything (`_git_would_refuse`)."""
    rig = _rig(tmp_path)
    library = _committed(tmp_path / "library")
    _git(
        rig.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", str(library), "sub"
    )
    _git(rig.repo, "commit", "-q", "-m", "add submodule")
    worktree = await rig.create()
    tree = Path(worktree.path)
    _git(tree, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init")
    assert (tree / "sub" / "a.txt").is_file()
    assert _git(tree, "status", "--porcelain") == ""
    _age(tree, PAST)
    before = _files(tree)
    if blind:
        real = worktrees.inspect
        monkeypatch.setattr(
            worktrees,
            "inspect",
            lambda git, path: replace(real(git, path), submodule=False, embedded=False),
        )

    decisions = await rig.service.sweep()

    reason = "unknown" if blind else "submodule"
    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", reason)}
    assert _files(tree) == before
    assert not os.path.lexists(tree.parent / f".trash-{worktree.worktree_id}")
    assert rig.state(worktree.worktree_id) == "ready"
    assert root_key(worktree.path) in rig.listed()
    assert BRANCH in _branches(rig)


@needs_git
@pytest.mark.parametrize("detach", [True, False], ids=["detached", "other-branch"])
async def test_a_gone_folder_on_another_head_keeps_branch_changed_and_its_registration(
    tmp_path: Path, detach: bool
) -> None:
    """Git still lists the gone folder on a detached HEAD or another branch: that HEAD and its
    reflog live only in the registration, so the plan and the sweep keep it, and the commit
    stays reachable for Git's gc."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    _git(tree, "checkout", "-q", *(["--detach"] if detach else ["-b", "other"]))
    (tree / "work.txt").write_text("work\n", encoding="utf-8")
    _commit(tree, "work")
    commit = _git(tree, "rev-parse", "HEAD").strip()
    shutil.rmtree(tree)
    kept = [Decision(worktree.worktree_id, "keep", "branch_changed", None, None, None)]

    assert await rig.service.plan() == kept
    assert await rig.service.sweep() == kept

    assert rig.state(worktree.worktree_id) == "ready"
    assert root_key(worktree.path) in rig.listed()
    assert commit in _git(rig.repo, "rev-list", "--all", "--reflog").split()


@needs_git
async def test_a_named_tree_idle_for_48_hours_stays_recent(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create("feature/x")
    _age(Path(worktree.path), NOW - timedelta(hours=48))

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "recent")}
    _assert_untouched(rig, worktree)


@needs_git
async def test_the_sweep_keeps_each_guarded_tree_with_its_reason(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    reasons = (
        "locked",
        "submodule",
        "embedded_repo",
        "worktree_refs",
        "hidden_changes",
        "in_progress",
        "branch_changed",
        "large_untracked",
    )
    trees = {reason: await rig.create(f"viki/20261003-{n:04x}") for n, reason in enumerate(reasons)}
    path = {reason: Path(worktree.path) for reason, worktree in trees.items()}
    _git(rig.repo, "worktree", "lock", str(path["locked"]))
    head = _git(path["submodule"], "rev-parse", "HEAD").strip()
    _git(path["submodule"], "update-index", "--add", "--cacheinfo", "160000", head, "sub")
    _git(path["submodule"], "commit", "-q", "-m", "add gitlink")
    (path["embedded_repo"] / "nested").mkdir()
    _git(path["embedded_repo"] / "nested", "init", "-q")
    _git(path["worktree_refs"], "update-ref", "refs/worktree/x", "HEAD")
    _git(path["hidden_changes"], "update-index", "--assume-unchanged", "a.txt")
    marker = Path(_git(path["in_progress"], "rev-parse", "--git-path", "MERGE_HEAD").strip())
    marker.write_text(head + "\n", encoding="utf-8")
    _git(path["branch_changed"], "checkout", "-q", "-b", "other")
    big = path["large_untracked"] / "big.bin"
    big.write_bytes(b"")
    os.truncate(big, MAX_UNTRACKED_FILE + 1)
    for tree in path.values():
        _age(tree, PAST)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {
        worktree.worktree_id: ("keep", reason) for reason, worktree in trees.items()
    }
    for worktree in trees.values():
        _assert_untouched(rig, worktree)


@needs_git
async def test_a_live_viki_session_keeps_its_tree(tmp_path: Path) -> None:
    actors: dict[str, FakeActor] = {}
    rig = _rig(tmp_path, actor=actors.get)
    worktree = await rig.create()
    rig.store.put_session_root(
        {
            "session_id": SESSION,
            "workspace_id": rig.workspace_id,
            "worktree_id": worktree.worktree_id,
            "display_root": worktree.path,
            "created_at": now_iso(),
        }
    )
    actors[SESSION] = FakeActor(live=True)
    _age(Path(worktree.path), PAST)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "live")}
    _assert_untouched(rig, worktree)


@needs_git
async def test_a_check_that_starts_after_the_verdict_keeps_its_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The live re-check after the spawn block: a check or preview starts while `inspect`
    runs, after the verdict's own live check passed."""
    live: set[str] = set()
    rig = _rig(tmp_path, in_use=lambda worktree_id: worktree_id in live)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)
    real = worktrees.inspect

    def inspect_then_start(git: CodeGit, tree: Path) -> Facts:
        facts = real(git, tree)
        live.add(worktree.worktree_id)
        return facts

    monkeypatch.setattr(worktrees, "inspect", inspect_then_start)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "live")}
    _assert_untouched(rig, worktree)


@needs_git
@pytest.mark.skipif(sys.platform == "darwin", reason="no macOS runner for the lsof check")
async def test_a_process_with_its_cwd_inside_keeps_in_use(tmp_path: Path) -> None:
    """Windows refuses the rename aside; Linux finds the cwd in `/proc` before it."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    deep = Path(worktree.path) / "dir" / "deep"
    deep.mkdir()
    _age(Path(worktree.path), PAST)
    child = await winproc.spawn(
        [sys.executable, "-c", "import time; time.sleep(60)"], cwd=deep, env=os.environ
    )
    try:
        decisions = await rig.service.sweep()
    finally:
        child.kill_tree()
        await asyncio.wait_for(child.process.wait(), HANG_GUARD_S)
        child.release()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "in_use")}
    _assert_untouched(rig, worktree)


@needs_git
async def test_a_busy_lease_keeps_busy_and_puts_the_row_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)
    monkeypatch.setattr(worktrees, "LEASE_WAIT_S", 0.05)

    async with rig.coordinator.lease(rig.root(), ()):
        decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "busy")}
    _assert_untouched(rig, worktree)


@needs_git
async def test_the_archive_ref_exists_before_the_tree_is_renamed_aside(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(tree, PAST)
    real = os.rename
    seen: list[tuple[str, str | None, bool]] = []

    def spy(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
        worktree_id = worktree.worktree_id
        seen.append(
            (_archive(rig, worktree_id), rig.state(worktree_id), rig.roots.blocked(worktree_id))
        )
        real(source, target)

    monkeypatch.setattr(worktrees.os, "rename", spy)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("archive", "dirty")}
    assert len(seen) == 1
    archive, state, blocked = seen[0]
    assert archive != "" and archive == _archive(rig, worktree.worktree_id)
    assert (state, blocked) == ("removing", True)
    assert not tree.exists() and rig.state(worktree.worktree_id) == "removed"


@needs_git
async def test_a_second_snapshot_that_differs_keeps_changed_and_the_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(tree, PAST)
    real = worktree_archive.snapshot
    taken: list[Snapshot] = []

    def snapshot(git: CodeGit, path: Path) -> Snapshot:
        taken.append(real(git, path))
        # The second look finds another tree, as a write during the archive would leave.
        return taken[0] if len(taken) == 1 else replace(taken[-1], tree=taken[-1].index_tree)

    monkeypatch.setattr(worktree_archive, "snapshot", snapshot)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "changed")}
    assert len(taken) == 2
    assert _archive(rig, worktree.worktree_id) != ""  # saved before the second look, and kept
    _assert_untouched(rig, worktree)
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n"


@needs_git
@pytest.mark.parametrize("dirty", [True, False], ids=["archive", "merged"])
async def test_a_change_after_the_inspection_keeps_changed_without_an_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dirty: bool
) -> None:
    """An archive candidate's changed file touched past the inspected activity, or a merged
    one's status no longer empty: either keeps the tree, before any snapshot."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    if dirty:
        (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(tree, PAST)
    real = worktrees.inspect
    later = (PAST + timedelta(minutes=1)).timestamp()

    def inspect_then_change(git: CodeGit, path: Path) -> Facts:
        facts = real(git, path)
        if dirty:
            os.utime(path / "a.txt", (later, later))
        else:
            (path / "new.txt").write_text("new\n", encoding="utf-8")
        return facts

    monkeypatch.setattr(worktrees, "inspect", inspect_then_change)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "changed")}
    assert _archive(rig, worktree.worktree_id) == ""
    _assert_untouched(rig, worktree)


@needs_git
@pytest.mark.parametrize("dirty", [False, True])
async def test_a_repository_made_in_an_ignored_folder_after_the_inspection_keeps_the_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dirty: bool
) -> None:
    """`git status` names an ignored folder without what is in it, so the look right before a
    removal or an archive reads the folder itself, as Remove does."""
    rig = _rig(tmp_path, now=_past_the_window)
    (rig.repo / ".gitignore").write_text("build/\n", encoding="utf-8")
    _commit(rig.repo, "ignore the build")
    worktree = await rig.create()
    tree = Path(worktree.path)
    if dirty:
        (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    real = worktrees.inspect

    def inspect_then_clone(git: CodeGit, path: Path) -> Facts:
        facts = real(git, path)
        nested = path / "build" / "lib"
        nested.mkdir(parents=True)
        _git(nested, "init", "-q")
        return facts

    monkeypatch.setattr(worktrees, "inspect", inspect_then_clone)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "embedded_repo")}
    assert _archive(rig, worktree.worktree_id) == ""
    assert (tree / "build" / "lib" / ".git").is_dir()
    assert rig.state(worktree.worktree_id) == "ready"


@needs_git
async def test_a_refused_worktree_remove_renames_the_tree_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)
    real = rig.git.git

    def refusing(root: Path, *args: str, timeout: float = 5.0, index: Path | None = None) -> str:
        if ("worktree", "remove") in zip(args, args[1:], strict=False):  # after any `-c` pair
            raise RuntimeError(f"git worktree remove failed for {worktree.path}")
        if index is None:
            return real(root, *args, timeout=timeout)
        return real(root, *args, timeout=timeout, index=index)

    monkeypatch.setattr(rig.git, "git", refusing)
    caplog.set_level(logging.WARNING)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "git_refused")}
    _assert_untouched(rig, worktree)
    assert (Path(worktree.path) / "a.txt").read_text(encoding="utf-8") == "alpha\n"
    assert "git worktree remove failed (RuntimeError)" in caplog.text
    for secret in (worktree.path, worktree.worktree_id, BRANCH, str(tmp_path)):
        assert secret not in caplog.text


@needs_git
async def test_a_kept_act_leaves_the_rows_last_change_as_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The act changed nothing in the tree: its setup and idle clock stand."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)
    before = rig.store.get_worktree(worktree.worktree_id)
    assert before is not None
    real = rig.git.git

    def refusing(root: Path, *args: str, timeout: float = 5.0, index: Path | None = None) -> str:
        if ("worktree", "remove") in zip(args, args[1:], strict=False):
            raise RuntimeError("refused")
        if index is None:
            return real(root, *args, timeout=timeout)
        return real(root, *args, timeout=timeout, index=index)

    monkeypatch.setattr(rig.git, "git", refusing)

    decisions = await rig.service.sweep()

    after = rig.store.get_worktree(worktree.worktree_id)
    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "git_refused")}
    assert after is not None
    assert (after["state"], after["updated_at"]) == ("ready", before["updated_at"])


WORK = "work only this tree holds\n"


UNTRACKED = "untracked only here\n"


async def _stuck_archive(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, *, refusals: int | None, occupied: bool = False
) -> tuple[Worktree, Path, list[Decision]]:
    """An idle dirty tree whose archive verdict met a refused `git worktree remove` (its first
    `refusals` runs in the sweep, every one with None) and a refused rename back: a scanner
    holds a file, or with `occupied` something made a folder at the tree's path meanwhile.
    Answers the tree, its `.trash-<id>` and the sweep's verdicts."""
    worktree = await rig.create()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text(WORK, encoding="utf-8")
    (tree / "new.txt").write_text(UNTRACKED, encoding="utf-8")
    _age(tree, PAST)
    real_git, real_rename = rig.git.git, os.rename
    trash = tree.parent / f".trash-{worktree.worktree_id}"
    refused: list[int] = []

    def refusing(root: Path, *args: str, timeout: float = 5.0, index: Path | None = None) -> str:
        removing = ("worktree", "remove") in zip(args, args[1:], strict=False)
        if removing and (refusals is None or len(refused) < refusals):
            refused.append(1)
            if occupied:
                (tree / ".vscode").mkdir(parents=True)  # the path is taken: no rename back
            raise RuntimeError("git worktree remove failed")
        if index is None:
            return real_git(root, *args, timeout=timeout)
        return real_git(root, *args, timeout=timeout, index=index)

    def rename(source: Any, target: Any) -> None:
        if Path(source) == trash:  # only the rename back is refused
            raise PermissionError(13, "Access is denied")
        real_rename(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(rig.git, "git", refusing)
        if not occupied:
            patch.setattr(os, "rename", rename)
        decisions = await rig.service.sweep()
    return worktree, trash, decisions


async def _restores_the_work(rig: Rig, worktree: Worktree) -> None:
    assert [found.worktree_id for found in rig.service.archives(rig.workspace_id)] == [
        worktree.worktree_id
    ]
    workspace = rig.workspaces.get(rig.workspace_id, kind="code")
    await rig.service.restore(
        worktree.worktree_id, workspace.policy_revision, workspace.root.physical_id
    )
    assert (Path(worktree.path) / "a.txt").read_text(encoding="utf-8") == WORK


@needs_git
async def test_a_stuck_archive_verdict_ends_listed_and_restorable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Git refused `worktree remove` once and the rename back failed: the work is already in
    the archive, so the missing path is unregistered, the row settles `removed`, the renamed
    tree is deleted, and the archive is listed and restorable."""
    rig = _rig(tmp_path)
    worktree, trash, decisions = await _stuck_archive(rig, monkeypatch, refusals=1)
    wid = worktree.worktree_id

    assert _verdicts(decisions) == {wid: ("archive", "dirty")}
    assert rig.state(wid) == "removed"
    assert root_key(worktree.path) not in rig.listed()
    assert not os.path.lexists(worktree.path) and not os.path.lexists(trash)
    await _restores_the_work(rig, worktree)


@needs_git
async def test_a_stuck_archive_verdict_git_still_refuses_keeps_the_tree_until_remove(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Git refuses to unregister the missing path too: the row stays `kept`, the next sweep's
    purge leaves the renamed tree beside its missing path, and the owner's Remove then
    unregisters it, so the archive is listed and restorable."""
    rig = _rig(tmp_path)
    worktree, trash, decisions = await _stuck_archive(rig, monkeypatch, refusals=None)
    wid = worktree.worktree_id
    assert _verdicts(decisions) == {wid: ("keep", "git_refused")}
    assert rig.state(wid) == "kept"

    await rig.service.sweep()

    assert rig.state(wid) == "kept"
    assert (trash / "a.txt").read_text(encoding="utf-8") == WORK
    assert _archive(rig, wid) != ""
    workspace = rig.workspaces.get(rig.workspace_id, kind="code")
    removal = await rig.service.remove(wid, workspace.policy_revision, workspace.root.physical_id)
    assert (removal.outcome, rig.state(wid)) == ("removed", "removed")
    await _restores_the_work(rig, worktree)


def _holds_the_work(trash: Path) -> bool:
    return (trash / "a.txt").read_text(encoding="utf-8") == WORK and (trash / "new.txt").read_text(
        encoding="utf-8"
    ) == UNTRACKED


async def _remove_row(rig: Rig, worktree_id: str) -> worktrees.Removal:
    workspace = rig.workspaces.get(rig.workspace_id, kind="code")
    removal = await rig.service.remove(
        worktree_id, workspace.policy_revision, workspace.root.physical_id
    )
    await deleted(rig.service)
    return removal


@needs_git
async def test_a_renamed_tree_whose_path_was_taken_is_kept_through_sweeps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Git refused `worktree remove` and the path was taken, so the rename back failed: the row
    is `kept` with a folder at its path, and the purge leaves the renamed tree, edited and
    untracked files in it, with its archive ref."""
    rig = _rig(tmp_path)
    worktree, trash, decisions = await _stuck_archive(
        rig, monkeypatch, refusals=None, occupied=True
    )
    wid = worktree.worktree_id
    assert _verdicts(decisions) == {wid: ("keep", "git_refused")}
    assert rig.state(wid) == "kept" and os.path.lexists(worktree.path)

    await rig.service.sweep()
    await rig.service.sweep()

    assert _holds_the_work(trash)
    assert rig.state(wid) == "kept" and _archive(rig, wid) != ""


@needs_git
async def test_the_owners_remove_leaves_a_renamed_tree_whose_path_was_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same row, Remove pressed before any sweep: the answer is the existing `git_refused`
    keep reason, the renamed tree stays, and so does the archive ref."""
    rig = _rig(tmp_path)
    worktree, trash, _ = await _stuck_archive(rig, monkeypatch, refusals=None, occupied=True)
    wid = worktree.worktree_id

    removal = await _remove_row(rig, wid)

    assert (removal.outcome, removal.reason) == ("kept", "git_refused")
    assert _holds_the_work(trash)
    assert rig.state(wid) == "kept" and _archive(rig, wid) != ""


def _row_with_trash(
    rig: Rig, worktree: Worktree, state: str, *, git_file: bool, archive: bool
) -> Path:
    """A `state` row whose tree is in place, and a `.trash-<id>` folder beside it: a renamed
    tree when `git_file` (it has a `.git` file at its top level), with the row's archive ref when
    `archive`; else what a reclaim leaves."""
    wid = worktree.worktree_id
    if state == "removing":
        rig.store.update_worktree_state(wid, "ready", "removing", now_iso())
    else:
        rig.store.update_worktree_state(wid, "ready", "kept", now_iso())
    trash = Path(worktree.path).parent / f".trash-{wid}"
    (trash / "dir").mkdir(parents=True)
    (trash / "dir" / "left.txt").write_text(WORK, encoding="utf-8")
    if git_file:
        (trash / ".git").write_text("gitdir: elsewhere\n", encoding="utf-8")
    if archive:
        _git(rig.repo, "update-ref", PREFIX + wid, "HEAD")
    return trash


@needs_git
@pytest.mark.parametrize("state", ["kept", "removing"])
@pytest.mark.parametrize(
    ("git_file", "archive", "held"),
    [(True, False, True), (False, True, False), (True, True, True), (False, False, False)],
    ids=["renamed-tree", "archive-ref", "both", "reclaim-leftover"],
)
async def test_the_purge_holds_the_trash_of_a_renamed_tree_beside_a_tree_in_place(
    tmp_path: Path, state: str, git_file: bool, archive: bool, held: bool
) -> None:
    """With the row's own tree at its path, the trash of a `kept` or `removing` row stays only
    when it holds a renamed tree (a `.git` file at its top level); what a reclaim leaves is
    deleted, an archive ref of the row or not, so the disk space is freed."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), RECENT)
    trash = _row_with_trash(rig, worktree, state, git_file=git_file, archive=archive)

    await rig.service.sweep()

    assert os.path.lexists(trash) is held
    if held:
        assert (trash / "dir" / "left.txt").read_text(encoding="utf-8") == WORK


@needs_git
@pytest.mark.parametrize(
    ("git_file", "archive", "held"),
    [(True, False, True), (False, True, False), (False, False, False)],
    ids=["renamed-tree", "archive-ref", "reclaim-leftover"],
)
async def test_the_owners_remove_drops_a_reclaim_leftover_but_not_a_renamed_tree(
    tmp_path: Path, git_file: bool, archive: bool, held: bool
) -> None:
    """Remove deletes the leftover a reclaim left beside a present tree, an archive ref of the
    row or not, then removes the tree. A renamed tree stays, and the tree is kept `trash_left`:
    its name is taken."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    _age(Path(worktree.path), RECENT)
    trash = _row_with_trash(rig, worktree, "kept", git_file=git_file, archive=archive)

    removal = await _remove_row(rig, worktree.worktree_id)

    assert os.path.lexists(trash) is held
    if held:
        assert (removal.outcome, removal.reason) == ("kept", "trash_left")
        assert (trash / "dir" / "left.txt").read_text(encoding="utf-8") == WORK
        assert Path(worktree.path).is_dir()
    else:
        assert removal.outcome == "removed"


@needs_git
@pytest.mark.parametrize("first", ["purge", "remove"])
@pytest.mark.parametrize("leftover", ["archive-ref", "git-folder", "unreadable-archives"])
async def test_a_reclaim_leftover_beside_a_kept_tree_in_place_is_freed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, first: str, leftover: str
) -> None:
    """A `kept` row whose own tree is at its path, and what a reclaim left beside it: with a
    stale archive ref of the row, with a repository's `.git` folder at its top level (a vendored
    checkout), or with the archive list unreadable. The purge (cleanup off) deletes it, or the
    owner's Remove does first; either way Remove then removes the tree, so nothing waits on a
    folder the owner would have to delete by hand."""
    rig = _rig(tmp_path, enabled=lambda: False)
    worktree = await rig.create()
    wid, tree = worktree.worktree_id, Path(worktree.path)
    trash = tree.parent / f".trash-{wid}"
    trash.mkdir()
    (trash / "junk.bin").write_bytes(b"x" * 4096)  # what a reclaim moved out of the tree
    if leftover == "git-folder":
        (trash / ".git").mkdir()
    if leftover == "archive-ref":
        _git(rig.repo, "update-ref", PREFIX + wid, "HEAD")
    rig.store.update_worktree_state(wid, "ready", "kept", worktree.updated_at)
    if leftover == "unreadable-archives":

        def unreadable(*_args: object, **_kwargs: object) -> list[worktree_archive.Archive]:
            raise worktree_archive.ArchiveError("unreadable")

        monkeypatch.setattr(worktree_archive, "list_archives", unreadable)

    if first == "purge":
        await rig.service.sweep()
        await rig.service.sweep()
        assert not os.path.lexists(trash)
    removal = await _remove_row(rig, wid)

    assert (removal.outcome, removal.reason) == ("removed", None)
    assert not os.path.lexists(trash) and not tree.exists()
    assert rig.state(wid) == "removed"


VAULT_FILES = {"secret.md": b"mine\n", "journal.log": b"ignored by the repository\n"}


def _vault_moved_in(
    rig: Rig, tmp_path: Path, tree: Path, *, own_repo: bool = False, below: str = ""
) -> Path:
    """A protected vault (the owner's notes: nothing may change them), one file in it ignored by
    the repository, moved by its owner into `tree` as `Private`, or into `below` in the tree."""
    private = tmp_path / "PrivateSrc"
    private.mkdir()
    for name, data in VAULT_FILES.items():
        (private / name).write_bytes(data)
    if own_repo:
        _git(private, "init", "-q")
    protected_at(rig.workspaces, private)
    moved = tree / below / "Private"
    moved.parent.mkdir(parents=True, exist_ok=True)
    private.rename(moved)
    return moved


def _vault_intact(vault: Path) -> bool:
    return all(
        (vault / name).is_file() and (vault / name).read_bytes() == data
        for name, data in VAULT_FILES.items()
    )


@needs_git
@pytest.mark.parametrize(
    ("how", "verdict"),
    [
        ("untracked", ("keep", "protected_inside")),
        ("ignored", ("keep", "protected_inside")),
        ("tracked", ("keep", "protected_inside")),
        ("own-repository", ("keep", "embedded_repo")),
        pytest.param("in-ignored-folder", ("keep", "protected_inside"), marks=WINDOWS_ONLY),
    ],
)
async def test_the_sweep_keeps_a_tree_a_protected_vault_was_moved_into(
    tmp_path: Path, how: str, verdict: tuple[str, str]
) -> None:
    """An idle tree that holds a protected vault's folder is kept (`protected_inside`), the
    vault and every file in it as they were, nothing archived: whether Git lists the folder as
    untracked, ignores it whole, tracks it (committed on a merged branch, so the tree reads
    clean and merged), it holds a repository of its own, or it is below an ignored folder, of
    which Git lists the folder only."""
    rig = _rig(tmp_path)
    ignored = {"ignored": "Private/\n", "in-ignored-folder": "node_modules/\n"}.get(how, "")
    (rig.repo / ".gitignore").write_text(f"*.log\n{ignored}", encoding="utf-8")
    _commit(rig.repo, "ignore logs")
    worktree = await rig.create()
    tree = Path(worktree.path)
    vault = _vault_moved_in(
        rig,
        tmp_path,
        tree,
        own_repo=how == "own-repository",
        below="node_modules/x" if how == "in-ignored-folder" else "",
    )
    if how == "tracked":
        _commit(tree, "the vault, committed by a chat")
        _git(rig.repo, "merge", "-q", "--ff-only", BRANCH)
    _age(tree, PAST)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: verdict}
    assert _vault_intact(vault)
    assert rig.state(worktree.worktree_id) == "ready"
    assert _archive(rig, worktree.worktree_id) == ""
    assert not os.path.lexists(rig.area / f".trash-{worktree.worktree_id}")


@needs_git
@WINDOWS_ONLY
async def test_the_sweep_removes_a_tree_with_an_ignored_junction_in_it(tmp_path: Path) -> None:
    """A junction the repository ignores, to an ordinary folder (a dataset on another drive, say),
    does not keep the tree: removing the tree never follows it, and the folder it points to stays
    as it was."""
    rig = _rig(tmp_path, now=_past_the_window)  # the junction's own mtime is now
    (rig.repo / ".gitignore").write_text("link\n", encoding="utf-8")
    _commit(rig.repo, "ignore the link")
    worktree = await rig.create()
    tree = Path(worktree.path)
    dataset = tmp_path / "dataset"
    dataset.mkdir()
    (dataset / "keep.txt").write_bytes(b"data\n")
    make_junction(tree / "link", dataset)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "merged")}
    assert not tree.exists()
    assert rig.state(worktree.worktree_id) == "removed"
    assert (dataset / "keep.txt").read_bytes() == b"data\n"


def _another_copy(base: Path, repo: Path, now: Callable[[], datetime]) -> Rig:
    """Another copy of the app (its own data folder and store) on the same repository."""
    base.mkdir()
    store = store_at(base)
    workspaces = service_at(base, store, git=True)
    workspace_id = trusted(workspaces, repo)
    git = CodeGit(workspaces, CodeFiles(workspaces), git_available=lambda: True)
    coordinator = MutationCoordinator()
    resolver = WorkspaceMutationResolver(workspaces, git_available=lambda: True)
    roots = SessionRoots(store, workspaces, exists=lambda _: False, actor=lambda _s: None)
    area = worktree_area(base / "data")
    service = WorktreeService(
        store, workspaces, git, coordinator, resolver, roots,
        area=area, now=now, enabled=lambda: True, pr_index=NoPrIndex,
    )  # fmt: skip
    return Rig(
        store, workspaces, git, coordinator, resolver, roots, service, workspace_id, repo, area
    )


@needs_git
async def test_another_copy_keeps_an_archive_it_has_no_row_for_90_days(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Copy B keeps its archive while its row is `kept`; copy A, with its own store on the same
    repository, has no row for it, so it drops that archive only past `ARCHIVE_DAYS_UNKNOWN`
    (90 days), not at the 30 days it keeps its own removed rows' archives."""
    rig_b = _rig(tmp_path)
    worktree, _, _ = await _stuck_archive(rig_b, monkeypatch, refusals=None)
    wid = worktree.worktree_id
    assert rig_b.state(wid) == "kept" and _archive(rig_b, wid) != ""
    clock = {"days": 31}
    rig_a = _another_copy(
        tmp_path / "other-copy",
        rig_b.repo,
        lambda: datetime.now(UTC) + timedelta(days=clock["days"]),
    )
    await rig_a.create("viki/other-work")  # any row of A's in this repository

    await rig_a.service.sweep()
    kept_at_31 = _archive(rig_b, wid) != ""
    clock["days"] = 91
    await rig_a.service.sweep()

    assert (kept_at_31, _archive(rig_b, wid)) == (True, "")


def _reader_once(monkeypatch: pytest.MonkeyPatch, tree: Path) -> list[int]:
    """The first rename of `tree` refused, as Windows refuses it while a short reader (the
    Projects list's per-row Git read) has its cwd inside; every later one runs. Answers the
    count of refusals."""
    real = os.rename
    refused: list[int] = []

    def rename(src: Any, dst: Any, *args: Any, **kwargs: Any) -> None:
        if not refused and os.path.normcase(str(src)) == os.path.normcase(str(tree)):
            refused.append(1)
            raise PermissionError(13, "Access is denied")
        real(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "rename", rename)
    monkeypatch.setattr(worktrees, "_pause", lambda _s: None)
    return refused


@needs_git
@pytest.mark.parametrize("dirty", [False, True])
async def test_done_keeps_a_draft_written_while_a_reader_blocks_the_rename(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dirty: bool
) -> None:
    from tests.workspace_code.test_worktree_home_cleanup import _home

    home = _home(tmp_path)
    worktree = await home.make()
    tree = Path(worktree.path)
    if dirty:
        (tree / "a.txt").write_text("before the archive", encoding="utf-8")
    refused = _reader_once(monkeypatch, tree)
    draft = tree / "new-draft.md"

    def write_draft(delay: float) -> None:
        draft.write_text("new work", encoding="utf-8")

    monkeypatch.setattr("viki_agent.code.worktrees._pause", write_draft)
    with pytest.raises(WorktreeError) as error:
        await home.rig.service.done(worktree.worktree_id)
    assert error.value.code == "changed"
    assert refused == [1]
    assert draft.read_text(encoding="utf-8") == "new work"
    assert home.rig.state(worktree.worktree_id) == "ready"


@needs_git
@pytest.mark.parametrize("rewrite", [True, False])
async def test_done_retries_only_the_contents_it_archived(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, rewrite: bool
) -> None:
    from tests.workspace_code.test_worktree_home_cleanup import _home

    home = _home(tmp_path)
    worktree = await home.make()
    tree = Path(worktree.path)
    draft = tree / "a.txt"
    draft.write_bytes(b"before")
    info = draft.stat()
    refused = _reader_once(monkeypatch, tree)

    def retry(delay: float) -> None:
        if rewrite:
            draft.write_bytes(b"second")
            os.utime(draft, ns=(info.st_atime_ns, info.st_mtime_ns))

    monkeypatch.setattr("viki_agent.code.worktrees._pause", retry)
    if rewrite:
        with pytest.raises(WorktreeError) as error:
            await home.rig.service.done(worktree.worktree_id)
        assert error.value.code == "changed"
        assert draft.read_bytes() == b"second"
    else:
        assert (await home.rig.service.done(worktree.worktree_id)).action == "archive"
        assert not tree.exists()
    assert refused == [1]
    assert _archive(home.rig, worktree.worktree_id)


@needs_git
@pytest.mark.parametrize("archive", [False, True])
async def test_done_rechecks_tracked_bytes_even_when_the_timestamp_did_not_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, archive: bool
) -> None:
    from tests.workspace_code.test_worktree_home_cleanup import _home
    from tests.workspace_code.test_worktree_removal import _cached_file

    home = _home(tmp_path)
    worktree = await home.make()
    tree = Path(worktree.path)
    tracked, stamp, changed = _cached_file(tree)
    if archive:
        (tree / "draft.txt").write_bytes(b"keep me")
    refused = _reader_once(monkeypatch, tree)

    def retry(delay: float) -> None:
        tracked.write_bytes(changed)
        os.utime(tracked, ns=(stamp, stamp))

    monkeypatch.setattr("viki_agent.code.worktrees._pause", retry)
    with pytest.raises(WorktreeError) as error:
        await home.rig.service.done(worktree.worktree_id)
    assert error.value.code == "changed"
    assert refused == [1]
    assert tracked.read_bytes() == changed
    assert home.rig.state(worktree.worktree_id) == "ready"
    if archive:
        assert (tree / "draft.txt").read_bytes() == b"keep me"


@needs_git
async def test_done_rides_out_one_short_reader(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.workspace_code.test_worktree_home_cleanup import _home  # it imports this module

    home = _home(tmp_path)
    worktree = await home.make()
    refused = _reader_once(monkeypatch, Path(worktree.path))

    try:
        decision, code = await home.rig.service.done(worktree.worktree_id), None
    except WorktreeError as exc:
        decision, code = None, exc.code

    assert refused == [1]
    assert code is None and decision is not None and decision.action == "remove"
    assert not Path(worktree.path).exists()


@needs_git
async def test_remove_outside_rides_out_one_short_reader(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.workspace_code.test_outside_adopt import _case
    from tests.workspace_code.test_worktree_outside_remove import _remove  # it imports this

    case = _case(tmp_path)
    tree = case.tree()
    refused = _reader_once(monkeypatch, tree)

    removal = await _remove(case, tree, head=None)

    assert refused == [1]
    assert removal.outcome in ("removed", "archived"), removal
    assert not tree.exists()


@needs_git
async def test_no_git_runs_in_a_repository_planted_at_a_listed_path(tmp_path: Path) -> None:
    """The folder was deleted by hand and another repository made at its path, with a hook and
    a filter of its own. Its `.git` does not point back at this repository's admin folder for
    the path, so neither the dry run nor the sweep runs Git there: nothing of it runs."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    tree = Path(worktree.path)
    shutil.rmtree(tree)
    _git(tmp_path, "clone", "-q", str(rig.repo), str(tree))
    _git(tree, "checkout", "-q", "-b", BRANCH)
    hook_marker = tmp_path / "hook-marker"
    filter_marker = tmp_path / "filter-marker"
    hook = tree / ".git" / "hooks" / "post-index-change"
    hook.write_text(f"#!/bin/sh\ntouch '{hook_marker.as_posix()}'\n", encoding="utf-8")
    hook.chmod(0o755)
    (tree / ".git" / "info").mkdir(exist_ok=True)
    (tree / ".git" / "info" / "attributes").write_text("* filter=evil\n", encoding="utf-8")
    _git(tree, "config", "filter.evil.clean", f"touch {filter_marker.as_posix()}; cat")
    _stamp_tree(tree, PAST.timestamp())

    planned = await rig.service.plan()
    swept = await rig.service.sweep()

    assert _verdicts(planned) == {worktree.worktree_id: ("keep", "unknown")}
    assert _verdicts(swept) == {worktree.worktree_id: ("keep", "unknown")}
    assert (hook_marker.exists(), filter_marker.exists()) == (False, False)
    assert (tree / ".git").is_dir() and rig.state(worktree.worktree_id) == "ready"


@needs_git
async def test_no_folder_for_the_hooks_keeps_git_refused_and_renames_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`hooks_off` cannot make its empty folder (a full disk): an idle merged tree is kept
    before its rename aside, and a gone folder before its `worktree remove`."""
    rig = _rig(tmp_path, now=_past_the_window)
    merged = await rig.create("viki/20261003-aa11")
    gone = await rig.create("viki/20261003-bb22")
    _age(Path(merged.path), PAST)  # otherwise removed as merged
    shutil.rmtree(gone.path)  # otherwise unregistered as missing

    def full(*args: object, **kwargs: object) -> str:
        raise OSError(errno.ENOSPC, "no space left on device")

    monkeypatch.setattr(tempfile, "mkdtemp", full)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {
        merged.worktree_id: ("keep", "git_refused"),
        gone.worktree_id: ("keep", "git_refused"),
    }
    _assert_untouched(rig, merged)
    assert rig.state(gone.worktree_id) == "ready"
    assert root_key(gone.path) in rig.listed()


@needs_git
async def test_a_disabled_sweep_answers_nothing_and_runs_no_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path, enabled=lambda: False)
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(rig.git, "git", lambda root, *args, **kw: calls.append(args) or "")

    assert await rig.service.sweep() == []

    assert calls == []
    _assert_untouched(rig, worktree)


@needs_git
async def test_the_sweep_purges_leftover_trash_but_no_link_or_other_name(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    rig.area.mkdir()
    leftover = rig.area / f".trash-{uuid.uuid4()}"
    (leftover / "dir").mkdir(parents=True)
    held = leftover / "dir" / "read-only.txt"
    held.write_text("x\n", encoding="utf-8")
    held.chmod(stat.S_IREAD)  # Windows refuses to delete it until made writable again
    other = rig.area / ".trash-not-a-uuid"
    other.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep\n", encoding="utf-8")
    link = rig.area / f".trash-{uuid.uuid4()}"
    if sys.platform == "win32":
        make_junction(link, outside)
    else:
        link.symlink_to(outside, target_is_directory=True)

    assert await rig.service.sweep() == []

    assert not os.path.lexists(leftover)
    assert other.is_dir()
    assert os.path.lexists(link)
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "keep\n"


@needs_git
@pytest.mark.skipif(sys.platform == "win32", reason="POSIX folder modes: VIKI's Linux check")
async def test_the_sweep_purges_trash_with_folders_closed_to_writes_or_search(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    rig.area.mkdir()
    leftover = rig.area / f".trash-{uuid.uuid4()}"
    closed = leftover / "read-only" / "closed"
    closed.mkdir(parents=True)
    (closed.parent / "file.txt").write_text("x\n", encoding="utf-8")
    (closed / "file.txt").write_text("x\n", encoding="utf-8")
    closed.chmod(0o000)  # no read or search: `rmtree` cannot list it
    closed.parent.chmod(0o555)  # no write: no entry in it can be deleted

    assert await rig.service.sweep() == []

    assert not os.path.lexists(leftover)


LONG_AGO = "2026-01-01T00:00:00.000Z"  # a row settled past its archive's 30 days


def _dated_archive(rig: Rig, worktree_id: str, moment: datetime) -> None:
    """An archive ref whose commit the test's own Git dates at `moment`."""
    tree = _git(rig.repo, "rev-parse", "HEAD^{tree}").strip()
    stamp = f"{int(moment.timestamp())} +0000"
    done = winproc.run(
        ["git", "commit-tree", tree, "-m", "archive"],
        cwd=rig.repo,
        env={**os.environ, "GIT_COMMITTER_DATE": stamp, "GIT_AUTHOR_DATE": stamp},
    )
    assert done.returncode == 0, done.stderr
    _git(rig.repo, "update-ref", PREFIX + worktree_id, done.stdout.strip())


@needs_git
async def test_retention_drops_old_archives_of_removed_or_absent_rows_only(
    tmp_path: Path,
) -> None:
    """Changed on purpose in 0.3.0: an archive this store has no row for (another copy's, or
    one of a data folder since reset) is kept `ARCHIVE_DAYS_UNKNOWN` days, not `ARCHIVE_DAYS`."""
    rig = _rig(tmp_path)
    ready = await rig.create()
    _age(Path(ready.path), RECENT)  # kept `recent`, so its row stays `ready`
    old = NOW - timedelta(days=ARCHIVE_DAYS, hours=1)
    young = NOW - timedelta(days=ARCHIVE_DAYS - 1)
    older = NOW - timedelta(days=worktrees.ARCHIVE_DAYS_UNKNOWN, hours=1)
    removed_old, removed_young, absent, absent_older = (str(uuid.uuid4()) for _ in range(4))
    for worktree_id in (removed_old, removed_young):
        rig.insert_ready(worktree_id, path=rig.area / worktree_id)
        rig.store.update_worktree_state(worktree_id, "ready", "removed", LONG_AGO)
    _dated_archive(rig, removed_old, old)
    _dated_archive(rig, absent, old)
    _dated_archive(rig, absent_older, older)
    _dated_archive(rig, removed_young, young)
    _dated_archive(rig, ready.worktree_id, older)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {ready.worktree_id: ("keep", "recent")}
    assert worktrees.ARCHIVE_DAYS_UNKNOWN == 90
    assert _archive(rig, removed_old) == ""
    assert _archive(rig, absent) != ""
    assert _archive(rig, absent_older) == ""
    assert _archive(rig, removed_young) != ""
    assert _archive(rig, ready.worktree_id) != ""


@needs_git
async def test_run_sweeps_runs_at_once_and_after_the_interval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    interval = 3600.0
    events: list[str | float] = []
    second = asyncio.Event()
    real_sleep = asyncio.sleep

    async def sweep(*, merged_only: bool = False) -> list[Decision]:
        events.append("sweep")
        if events.count("sweep") == 2:
            second.set()
        return []

    async def sleep(delay: float) -> None:
        if delay != interval:
            return await real_sleep(delay)
        events.append(delay)
        if events.count("sweep") == 2:
            await asyncio.Event().wait()  # parked here until cancelled

    with monkeypatch.context() as patch:
        patch.setattr(rig.service, "sweep", sweep)
        patch.setattr(worktrees.asyncio, "sleep", sleep)
        task = asyncio.create_task(rig.service.run_sweeps(interval))
        await asyncio.wait_for(second.wait(), HANG_GUARD_S)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert events == ["sweep", interval, "sweep", interval]


@needs_git
async def test_run_sweeps_logs_a_failed_round_by_type_and_goes_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    rig = _rig(tmp_path)
    rounds: list[int] = []
    second = asyncio.Event()

    async def sweep(*, merged_only: bool = False) -> list[Decision]:
        rounds.append(len(rounds) + 1)
        if len(rounds) == 1:
            raise RuntimeError(f"failed at {tmp_path}")
        second.set()
        return []

    monkeypatch.setattr(rig.service, "sweep", sweep)
    caplog.set_level(logging.WARNING)
    task = asyncio.create_task(rig.service.run_sweeps(0))
    await asyncio.wait_for(second.wait(), HANG_GUARD_S)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert "worktree: sweep failed (RuntimeError)" in caplog.text
    assert str(tmp_path) not in caplog.text


BOT = "00000000-0000-4000-8000-0000000000b0"


def bind_copy(rig: Rig, worktree_id: str, state: str = "bound") -> None:
    """Record `worktree_id` as a Bot's chat copy in `state`, as `BotCode` and a release do."""
    with rig.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO bot_code_copies VALUES (?,?,?,?,NULL,?,?)",
            (worktree_id, rig.workspace_id, BOT, str(uuid.uuid4()), state, now_iso()),
        )


def baseline(rig: Rig) -> Path:
    """Swap in a CodeGit that checks the folder's Git settings against a Bot-copy baseline of
    their current state; answers the folder's root."""
    git = CodeGit(
        rig.workspaces, CodeFiles(rig.workspaces), git_available=lambda: True,
        bot_code_store=rig.store,
    )  # fmt: skip
    assert rig.store.insert_bot_code_baseline(
        {
            "workspace_id": rig.workspace_id,
            "git_fingerprint": git.settings_fingerprint(rig.repo),
            "created_at": now_iso(),
        }
    )
    rig.git = git
    rig.service._git = git
    return rig.repo


def change_settings(root: Path) -> None:
    _git(root, "config", "guard.synthetic", "changed")


def change_on_resolve(rig: Rig, monkeypatch: pytest.MonkeyPatch, call: int) -> None:
    """Change the folder's Git settings when the service admits it for the `call`th time."""
    resolve = rig.service._resolve_root
    calls = 0

    def resolving(*args: Any, **kwargs: Any) -> OrdinaryMutationRoot:
        nonlocal calls
        calls += 1
        if calls == call:
            change_settings(rig.repo)
        return resolve(*args, **kwargs)

    monkeypatch.setattr(rig.service, "_resolve_root", resolving)


@needs_git
async def test_a_bound_copy_is_kept_for_its_chat_idle_merged_or_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    idle = await rig.create("viki/bot-20261003-aa1111")
    gone = await rig.create("viki/bot-20261003-bb2222")
    _age(Path(idle.path), PAST)
    shutil.rmtree(gone.path)
    for worktree in (idle, gone):
        bind_copy(rig, worktree.worktree_id)
    inspected: list[Path] = []
    monkeypatch.setattr(worktrees, "inspect", lambda git, tree: inspected.append(tree) or Facts())
    kept = {worktree.worktree_id: ("keep", "bot_chat") for worktree in (idle, gone)}

    assert _verdicts(await rig.service.plan()) == kept
    assert _verdicts(await rig.service.sweep()) == kept

    assert inspected == []  # nothing in a bound copy is even read
    _assert_untouched(rig, idle)
    assert rig.state(gone.worktree_id) == "ready" and root_key(gone.path) in rig.listed()
    assert rig.store.copy_states([idle.worktree_id])[idle.worktree_id]["state"] == "bound"


@needs_git
async def test_the_sweep_decides_a_released_copy_once_through_its_release(
    tmp_path: Path,
) -> None:
    """A released copy kept by its release (here: live) is not decided again by the same
    sweep, so no round acts on it twice."""
    live: set[str] = set()
    rig = _rig(tmp_path, in_use=lambda worktree_id: worktree_id in live)
    baseline(rig)  # the CodeGit the server builds, which knows a Bot copy
    worktree = await rig.create()
    _age(Path(worktree.path), PAST)
    bind_copy(rig, worktree.worktree_id, "released")
    live.add(worktree.worktree_id)

    decisions = await rig.service.sweep()

    assert [(d.worktree_id, d.action, d.reason) for d in decisions] == [
        (worktree.worktree_id, "keep", "live")
    ]
    _assert_untouched(rig, worktree)


@needs_git
async def test_retention_reaches_a_folder_whose_rows_are_all_removed(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    removed = str(uuid.uuid4())
    rig.insert_ready(removed, path=rig.area / removed)
    rig.store.update_worktree_state(removed, "ready", "removed", LONG_AGO)
    _dated_archive(rig, removed, NOW - timedelta(days=ARCHIVE_DAYS, hours=1))

    assert await rig.service.sweep() == []

    assert _archive(rig, removed) == ""


@needs_git
@pytest.mark.parametrize("phase", ["lease", "look"])
async def test_settings_changed_under_the_lease_keep_the_row_unknown_and_put_it_back(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    phase: str,
) -> None:
    """Changed during the lease wait (the act's own fresh check) or before the act's fresh
    look at the tree: the row goes back to `ready`, kept `unknown`, its code logged."""
    rig = _rig(tmp_path)
    worktree = await rig.create()
    (Path(worktree.path) / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(Path(worktree.path), PAST)
    baseline(rig)
    if phase == "lease":
        change_on_resolve(rig, monkeypatch, 2)  # 1: the folder's load, 2: after the lease wait
    else:
        real = rig.git.output
        looks = 0

        def output(root: Path, *args: str, **kwargs: Any) -> str:
            nonlocal looks
            if "--branch" in args:
                looks += 1
                if looks == 2:  # 1: the inspection, 2: the act's fresh look
                    change_settings(rig.repo)
            return real(root, *args, **kwargs)

        monkeypatch.setattr(rig.git, "output", output)
    caplog.set_level(logging.WARNING)

    decisions = await rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("keep", "unknown")}
    _assert_untouched(rig, worktree)
    assert _archive(rig, worktree.worktree_id) == ""
    assert "sweep skipped a row (git_settings_changed)" in caplog.text
    for secret in (worktree.path, worktree.worktree_id, BRANCH, str(tmp_path)):
        assert secret not in caplog.text


@needs_git
async def test_retention_skips_a_folder_whose_settings_changed_under_its_lease(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    rig = _rig(tmp_path)
    removed = str(uuid.uuid4())
    rig.insert_ready(removed, path=rig.area / removed)
    rig.store.update_worktree_state(removed, "ready", "removed", LONG_AGO)
    _dated_archive(rig, removed, NOW - timedelta(days=ARCHIVE_DAYS, hours=1))
    baseline(rig)
    change_on_resolve(rig, monkeypatch, 2)  # 1: the folder's load, 2: retention's lease
    caplog.set_level(logging.WARNING)

    assert await rig.service.sweep() == []

    assert _archive(rig, removed) != ""
    assert "retention skipped a folder (git_settings_changed)" in caplog.text
