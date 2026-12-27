"""The cleanup sweep, the window's removal and `restore` on trees in the work home (AC-12): a
pinned row is kept, a home tree's trash sits beside it and is purged by row id, its scratch folder
goes with it and is never archived, `done`'s `finishing` flag skips the idle window, and a restore
re-adds a home tree only while the current work home names its folder; all against real
repositories in `tmp_path`. The service reads its project folder through `project_folder`, so no
ProjectService stands in here."""

from __future__ import annotations

import asyncio
import os
import shutil
import stat
import sys
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, cast

import pytest

from tests.app.test_workspaces import make_junction, protected_at
from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_worktree_removal import WINDOWS_ONLY, _half_made
from tests.workspace_code.test_worktree_sweep import (
    NOW,
    Rig,
    _age,
    _archive,
    _branches,
    _rig,
)
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    deleted,
    needs_git,
)
from viki_agent import workspaces
from viki_agent.code import worktrees
from viki_agent.code.worktree_rules import Decision
from viki_agent.code.worktrees import MAX_CHAT_WORKTREES, MAX_WORKTREES, Worktree, WorktreeError
from viki_agent.protection import create_private_directory, require_private_directory
from viki_agent.storage import WorktreeDetailRow

OWNER = "11111111-1111-4111-8111-111111111111"
STAMP = "2026-11-01T00:00:00.000Z"
OLD = NOW - timedelta(hours=100)  # idle past both tiers


def _link(link: Path, target: Path) -> None:
    if sys.platform == "win32":
        make_junction(link, target)
    else:
        link.symlink_to(target, target_is_directory=True)


@dataclass
class Home:
    rig: Rig
    folder: Path
    slug: str

    @property
    def scratch_root(self) -> Path:
        return self.folder / ".scratch"

    def scratch(self, name: str) -> Path:
        return self.scratch_root / name

    async def make(self, name: str = "proof-1") -> Worktree:
        workspace = self.rig.workspaces.get(self.rig.workspace_id, kind="code")
        return await self.rig.service.create_named(
            self.rig.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            self.folder,
            self.scratch_root,
            name,
            base=None,
            branch=None,
            purpose="",
            owner_session=OWNER,
        )

    def names(self) -> list[str]:
        """What sits in the project folder: `.scratch`, plus any tree or trash."""
        return sorted(entry.name for entry in self.folder.iterdir())

    def point_at(self, folder: Path | None) -> None:
        """Make the service's project folder reader answer `folder` (None: no folder)."""
        answer = None if folder is None else (folder, folder / ".scratch")
        self.rig.service._project_folder = lambda _id: answer  # pyright: ignore[reportPrivateUsage]

    def write_scratch(self, name: str) -> Path:
        note = self.scratch(name) / "deep" / "note.txt"
        note.parent.mkdir()
        note.write_text("notes\n", encoding="utf-8")
        return note

    async def reload(self, worktree: Worktree) -> tuple[Any, Any]:
        """The row and its folder, as the sweep loads them."""
        row = self.rig.store.get_worktree(worktree.worktree_id)
        folder = await asyncio.to_thread(
            self.rig.service._load_folder,  # pyright: ignore[reportPrivateUsage]
            worktree.workspace_id,
        )
        return row, folder


def _home(tmp_path: Path, **kwargs: Any) -> Home:
    rig = _rig(tmp_path, **kwargs)
    slug = rig.store.ensure_project(rig.workspace_id, ["proj"], STAMP)
    (tmp_path / "work").mkdir()
    folder = tmp_path / "work" / slug
    assert create_private_directory(folder)
    assert create_private_directory(folder / ".scratch")
    home = Home(rig, folder, slug)
    home.point_at(folder)
    return home


def _verdicts(decisions: list[Decision]) -> dict[str, tuple[str, str]]:
    return {d.worktree_id: (d.action, d.reason) for d in decisions}


def _insert(rig: Rig, path: Path, name: str, origin: str, *, pinned: bool = False) -> str:
    """A `ready` row Git never made, with the step-46 columns."""
    worktree_id = str(uuid.uuid4())
    detail: WorktreeDetailRow = {
        "name": name,
        "origin": origin,  # type: ignore[typeddict-item]
        "owner_session": OWNER if origin == "cli" else None,
        "purpose": "",
        "pinned": pinned,
    }
    rig.store.insert_worktree(
        {
            "worktree_id": worktree_id,
            "workspace_id": rig.workspace_id,
            "path": str(path),
            "branch": f"held/{name}",
            "base_oid": "a" * 40,
            "state": "creating",
            "created_at": STAMP,
            "updated_at": STAMP,
        },
        limit=MAX_WORKTREES,
        detail=detail,
    )
    rig.store.update_worktree_state(worktree_id, "creating", "ready", STAMP)
    return worktree_id


@needs_git
async def test_a_pinned_tree_is_kept_by_the_plan_and_the_sweep_until_unpinned(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    free = await home.make("free")
    held = await home.make("held")
    window = await home.rig.create()  # a window tree in the private area
    for worktree in (free, held, window):
        _age(Path(worktree.path), OLD)
    home.rig.store.set_worktree_detail(held.worktree_id, pinned=True)
    home.rig.store.set_worktree_detail(window.worktree_id, pinned=True)
    expected = {
        free.worktree_id: ("remove", "merged"),
        held.worktree_id: ("keep", "pinned"),
        window.worktree_id: ("keep", "pinned"),
    }

    assert _verdicts(await home.rig.service.plan()) == expected
    assert _verdicts(await home.rig.service.sweep()) == expected

    assert not Path(free.path).exists() and not home.scratch("free").exists()
    for kept in (held, window):
        assert Path(kept.path).is_dir()
        assert home.rig.state(kept.worktree_id) == "ready"
    assert home.scratch("held").is_dir()

    home.rig.store.set_worktree_detail(held.worktree_id, pinned=False)
    assert _verdicts(await home.rig.service.sweep())[held.worktree_id] == ("remove", "merged")
    assert not Path(held.path).exists() and not home.scratch("held").exists()
    assert Path(window.path).is_dir()


@needs_git
async def test_only_a_managed_row_is_decided_the_rest_read_unknown(tmp_path: Path) -> None:
    home = _home(tmp_path)
    rig = home.rig
    ours = _insert(rig, home.folder / "ours", "ours", "cli")  # tree gone: `missing`
    adopted = _insert(rig, home.folder / "taken", "taken", "adopted")
    renamed = _insert(rig, home.folder / "two", "one", "cli")
    (tmp_path / "work" / "other").mkdir()
    elsewhere = _insert(rig, tmp_path / "work" / "other" / "x", "x", "cli")
    (tmp_path / "via").mkdir()
    _link(tmp_path / "via" / home.slug, home.folder)
    linked = _insert(rig, tmp_path / "via" / home.slug / "lk", "lk", "cli")

    assert _verdicts(await rig.service.plan()) == {
        ours: ("remove", "missing"),
        adopted: ("keep", "adopted"),
        renamed: ("keep", "unknown"),
        elsewhere: ("keep", "unknown"),
        linked: ("keep", "unknown"),  # its folder is a link, not a private folder
    }


@needs_git
async def test_a_row_without_a_slug_is_not_managed(tmp_path: Path) -> None:
    home = _home(tmp_path)
    other = tmp_path / "work" / "proj-2"
    assert create_private_directory(other)
    assert create_private_directory(other / ".scratch")
    stray = _insert(home.rig, other / "stray", "stray", "cli")  # no project holds `proj-2`

    assert _verdicts(await home.rig.service.plan()) == {stray: ("keep", "unknown")}


@needs_git
async def test_a_merged_home_tree_goes_with_its_scratch_and_its_branch(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    note = home.write_scratch("proof-1")
    _age(Path(worktree.path), OLD)

    decisions = await home.rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "merged")}
    assert not Path(worktree.path).exists() and not note.exists()
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert _branches(home.rig) == {"main"}
    assert _archive(home.rig, worktree.worktree_id) == ""
    assert not home.rig.roots.blocked(worktree.worktree_id)


@needs_git
async def test_a_dirty_home_tree_is_archived_but_its_scratch_is_not(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    note = home.write_scratch("proof-1")
    _age(tree, OLD)

    decisions = await home.rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("archive", "dirty")}
    archive = _archive(home.rig, worktree.worktree_id)
    assert _git(home.rig.repo, "show", f"{archive}:a.txt") == "edited\n"
    assert "note.txt" not in _git(home.rig.repo, "ls-tree", "-r", "--name-only", archive)
    assert not tree.exists() and not note.exists() and not home.scratch("proof-1").exists()
    assert home.names() == [".scratch"]


@needs_git
async def test_the_trash_sits_beside_the_tree_holds_the_scratch_and_is_purged_by_the_next_sweep(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    home.write_scratch("proof-1")
    _age(Path(worktree.path), OLD)
    trash = home.folder / f".trash-{worktree.worktree_id}"
    real = worktrees._delete_trash  # pyright: ignore[reportPrivateUsage]
    seen: list[tuple[Path, list[str]]] = []
    monkeypatch.setattr(
        worktrees, "_delete_trash", lambda path: seen.append((path, sorted(os.listdir(path))))
    )

    await home.rig.service.sweep()

    assert seen == [(trash, [".git", ".scratch", "a.txt", "dir"])]
    assert (trash / ".scratch" / "deep" / "note.txt").is_file()
    assert home.names() == sorted([".scratch", trash.name])

    monkeypatch.setattr(worktrees, "_delete_trash", real)
    assert await home.rig.service.sweep() == []

    assert home.names() == [".scratch"]


@needs_git
async def test_a_scratch_beside_a_tracked_scratch_folder_still_goes_in_the_trash(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    (home.rig.repo / ".scratch").mkdir()
    (home.rig.repo / ".scratch" / "tracked.txt").write_text("t\n", encoding="utf-8")
    _commit(home.rig.repo, "track a .scratch folder")
    worktree = await home.make()
    home.write_scratch("proof-1")
    _age(Path(worktree.path), OLD)
    real = worktrees._delete_trash  # pyright: ignore[reportPrivateUsage]
    seen: list[list[str]] = []

    def watch(path: Path) -> None:
        seen.append(sorted(os.listdir(path)))
        real(path)

    monkeypatch.setattr(worktrees, "_delete_trash", watch)

    await home.rig.service.sweep()

    assert seen == [[".git", ".scratch", f".scratch-{worktree.worktree_id}", "a.txt", "dir"]]
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []


@needs_git
async def test_a_scratch_that_is_a_link_is_left_alone(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep\n", encoding="utf-8")
    home.scratch("proof-1").rmdir()
    _link(home.scratch("proof-1"), outside)
    _age(Path(worktree.path), OLD)

    decisions = await home.rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "merged")}
    assert not Path(worktree.path).exists()
    assert os.path.lexists(home.scratch("proof-1"))
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "keep\n"


@needs_git
@pytest.mark.parametrize("found", [pytest.param(True, marks=WINDOWS_ONLY), False])
async def test_a_scratch_a_protected_vault_was_moved_into_is_left_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, found: bool
) -> None:
    """Also where the system cannot say where the vault went."""
    home = _home(tmp_path)
    if not found:
        monkeypatch.setattr(workspaces, "_look_up", lambda _row: ("unknown", None))
    worktree = await home.make()
    private = tmp_path / "PrivateSrc"
    private.mkdir()
    (private / "note.md").write_text("mine\n", encoding="utf-8")
    protected_at(home.rig.workspaces, private)
    private.rename(home.scratch("proof-1") / "Private")
    _age(Path(worktree.path), OLD)

    decisions = await home.rig.service.sweep()

    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "merged")}
    assert not Path(worktree.path).exists()
    kept = home.scratch("proof-1") / "Private" / "note.md"
    assert kept.read_text(encoding="utf-8") == "mine\n"


@needs_git
async def test_remove_from_list_unregisters_a_home_tree_deleted_by_hand_and_deletes_its_scratch(
    tmp_path: Path,
) -> None:
    """`done` (Remove from list) does not wait; the sweep keeps a gone tree's scratch instead
    (test_worktree_sweep's `test_a_swept_gone_home_tree_keeps_its_scratch_folder`)."""
    home = _home(tmp_path)
    worktree = await home.make()
    note = home.write_scratch("proof-1")
    shutil.rmtree(worktree.path)

    decision = await home.rig.service.done(worktree.worktree_id)

    assert (decision.action, decision.reason) == ("remove", "missing")
    assert home.rig.state(worktree.worktree_id) == "removed"
    await deleted(home.rig.service)
    assert not note.exists() and not home.scratch("proof-1").exists()
    assert home.names() == [".scratch"]
    assert "viki/proof-1" in _branches(home.rig)


@needs_git
async def test_a_scratch_that_cannot_move_stays_for_the_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    note = home.write_scratch("proof-1")
    shutil.rmtree(worktree.path)
    scratch = home.scratch("proof-1")
    real = os.rename

    def refuse(source: Any, target: Any) -> None:
        if Path(source) == scratch:
            raise PermissionError
        real(source, target)

    monkeypatch.setattr(os, "rename", refuse)

    await home.rig.service.done(worktree.worktree_id)  # the sweep would keep the scratch anyway

    assert home.rig.state(worktree.worktree_id) == "removed"
    assert note.is_file()  # fail closed: nothing deleted that could not be moved aside


@needs_git
async def test_the_window_removal_of_a_home_tree_deletes_its_scratch_only_when_it_goes(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    note = home.write_scratch("proof-1")
    workspace = home.rig.workspaces.get(home.rig.workspace_id, kind="code")
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")

    kept = await home.rig.service.remove(
        worktree.worktree_id, workspace.policy_revision, workspace.root.physical_id
    )

    assert (kept.outcome, kept.reason) == ("kept", "dirty")
    assert note.is_file() and tree.is_dir()

    _git(tree, "checkout", "--", "a.txt")
    gone = await home.rig.service.remove(
        worktree.worktree_id, workspace.policy_revision, workspace.root.physical_id
    )

    assert gone.outcome == "removed"
    await deleted(home.rig.service)
    assert not tree.exists() and not note.exists()
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []


@needs_git
async def test_the_purge_deletes_a_home_rows_trash_but_no_link_stray_name_or_running_removal(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path, enabled=lambda: False)  # the purge runs with cleanup off
    first, second, third, fourth = [await home.make(f"t{n}") for n in range(4)]
    leftover = home.folder / f".trash-{first.worktree_id}"
    (leftover / "dir").mkdir(parents=True)
    held = leftover / "dir" / "read-only.txt"
    held.write_text("x\n", encoding="utf-8")
    held.chmod(stat.S_IREAD)  # Windows refuses to delete it until made writable again
    stray = home.folder / f".trash-{uuid.uuid4()}"  # no row of this folder has that id
    stray.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep\n", encoding="utf-8")
    link = home.folder / f".trash-{second.worktree_id}"
    _link(link, outside)
    busy = home.folder / f".trash-{third.worktree_id}"
    busy.mkdir()
    home.rig.service._removing.add(third.worktree_id)  # pyright: ignore[reportPrivateUsage]

    assert await home.rig.service.sweep() == []

    assert not os.path.lexists(leftover)
    assert stray.is_dir() and os.path.lexists(link) and busy.is_dir()
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "keep\n"
    assert Path(fourth.path).is_dir()


@needs_git
async def test_the_purge_never_looks_in_an_unmanaged_rows_folder(tmp_path: Path) -> None:
    home = _home(tmp_path, enabled=lambda: False)
    folder = tmp_path / "adopted-folder"
    folder.mkdir()
    adopted = _insert(home.rig, folder / "tree", "tree", "adopted")
    kept = folder / f".trash-{adopted}"
    kept.mkdir()
    (kept / "keep.txt").write_text("keep\n", encoding="utf-8")

    assert await home.rig.service.sweep() == []

    assert (kept / "keep.txt").is_file()


@needs_git
@pytest.mark.parametrize("dirty", [True, False])
async def test_a_finishing_row_skips_the_idle_window_and_an_archive_keeps_its_branch(
    tmp_path: Path, dirty: bool
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    tree = Path(worktree.path)
    if dirty:
        (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    home.write_scratch("proof-1")
    assert _verdicts(await home.rig.service.plan()) == {worktree.worktree_id: ("keep", "recent")}
    row, folder = await home.reload(worktree)

    decision = await home.rig.service._sweep_row(  # pyright: ignore[reportPrivateUsage]
        row, folder, finishing=True
    )

    assert (decision.action, decision.reason) == (
        ("archive", "dirty") if dirty else ("remove", "merged")
    )
    assert not tree.exists() and not home.scratch("proof-1").exists()
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert ("viki/proof-1" in _branches(home.rig)) is dirty


@needs_git
async def test_a_finishing_row_that_is_pinned_is_kept(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    home.rig.store.set_worktree_detail(worktree.worktree_id, pinned=True)
    row, folder = await home.reload(worktree)

    decision = await home.rig.service._sweep_row(  # pyright: ignore[reportPrivateUsage]
        row, folder, finishing=True
    )

    assert (decision.action, decision.reason) == ("keep", "pinned")
    assert Path(worktree.path).is_dir() and home.rig.state(worktree.worktree_id) == "ready"


async def _swept(home: Home, name: str = "proof-1") -> Worktree:
    """A dirty home tree the sweep archived and removed, with notes in its scratch."""
    worktree = await home.make(name)
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    home.write_scratch(name)
    _age(tree, OLD)
    decisions = await home.rig.service.sweep()
    assert _verdicts(decisions) == {worktree.worktree_id: ("archive", "dirty")}
    assert not tree.exists() and home.rig.state(worktree.worktree_id) == "removed"
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []
    return worktree


async def _restore(home: Home, worktree: Worktree) -> Worktree:
    workspace = home.rig.workspaces.get(home.rig.workspace_id, kind="code")
    return await home.rig.service.restore(
        worktree.worktree_id, workspace.policy_revision, workspace.root.physical_id
    )


async def _refusal(home: Home, worktree: Worktree) -> str:
    with pytest.raises(WorktreeError) as refused:
        await _restore(home, worktree)
    return refused.value.code


def _nothing_came_back(home: Home, worktree: Worktree) -> None:
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []
    assert _archive(home.rig, worktree.worktree_id) != ""


@needs_git
async def test_a_restore_past_the_chat_budget_is_worktree_limit_and_changes_nothing(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree = await _swept(home)
    for index in range(MAX_CHAT_WORKTREES):
        _insert(home.rig, home.folder / f"held-{index}", f"held-{index}", "cli")
    row = home.rig.store.get_worktree(worktree.worktree_id)

    assert await _refusal(home, worktree) == "worktree_limit"

    _nothing_came_back(home, worktree)
    assert home.rig.store.get_worktree(worktree.worktree_id) == row


@needs_git
async def test_a_restore_re_adds_a_home_tree_with_an_empty_private_scratch(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await _swept(home)

    restored = await _restore(home, worktree)

    tree = Path(restored.path)
    assert restored.state == "ready" and tree == home.folder / "proof-1"
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n"
    assert _git(tree, "rev-parse", "--abbrev-ref", "HEAD").strip() == "viki/proof-1"
    scratch = home.scratch("proof-1")
    assert scratch.is_dir() and list(scratch.iterdir()) == []
    require_private_directory(scratch)
    assert _archive(home.rig, worktree.worktree_id) == ""


@needs_git
async def test_a_restore_keeps_a_private_scratch_that_is_already_there(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await _swept(home)
    assert create_private_directory(home.scratch("proof-1"))
    (home.scratch("proof-1") / "left.txt").write_text("left\n", encoding="utf-8")

    await _restore(home, worktree)

    assert (home.scratch("proof-1") / "left.txt").read_text(encoding="utf-8") == "left\n"


@needs_git
@pytest.mark.parametrize(
    ("moved", "code"), [("elsewhere", "home_changed"), ("none", "work_home_unusable")]
)
async def test_a_restore_refuses_unless_the_work_home_still_names_the_folder(
    tmp_path: Path, moved: str, code: str
) -> None:
    home = _home(tmp_path)
    worktree = await _swept(home)
    other = tmp_path / "work" / "proj-moved"
    assert create_private_directory(other)
    assert create_private_directory(other / ".scratch")
    home.point_at(other if moved == "elsewhere" else None)

    assert await _refusal(home, worktree) == code

    _nothing_came_back(home, worktree)
    assert list(other.iterdir()) == [other / ".scratch"]
    assert list((other / ".scratch").iterdir()) == []


@needs_git
async def test_a_restore_refuses_a_scratch_path_that_is_a_link(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await _swept(home)
    outside = tmp_path / "outside"
    outside.mkdir()
    _link(home.scratch("proof-1"), outside)

    assert await _refusal(home, worktree) == "unavailable"

    assert home.names() == [".scratch"] and list(outside.iterdir()) == []
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert _archive(home.rig, worktree.worktree_id) != ""


@needs_git
async def test_a_restore_whose_add_fails_leaves_no_scratch_behind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    worktree = await _swept(home)
    real: Callable[..., str] = home.rig.git.git

    def failing(root: Path, *args: str, **kwargs: Any) -> str:
        if "add" in args and "worktree" in args:
            raise RuntimeError("refused")
        return real(root, *args, **kwargs)

    monkeypatch.setattr(home.rig.git, "git", failing)

    assert await _refusal(home, worktree) == "git_failed"

    _nothing_came_back(home, worktree)


def _cut_short_create(home: Home, name: str = "proof-1") -> str:
    """A `creating` row of a chat's tree whose scratch was made but whose tree never was: the app
    died between the two steps of `create_named`."""
    worktree_id = _insert(home.rig, home.folder / name, name, "cli")
    home.rig.store.update_worktree_state(worktree_id, "ready", "creating", STAMP)
    home.scratch(name).mkdir()
    return worktree_id


@needs_git
async def test_recovery_removes_the_empty_scratch_of_a_creation_cut_short(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree_id = _cut_short_create(home)

    await home.rig.service.recover()

    assert home.rig.store.get_worktree(worktree_id) is None
    assert list(home.scratch_root.iterdir()) == []
    made = await home.make()
    assert Path(made.path) == home.folder / "proof-1"


@needs_git
async def test_a_create_cut_short_in_its_checkout_leaves_its_name_free(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    _half_made(cast(Any, home.rig), worktree, "initializing")
    home.rig.store.update_worktree_state(worktree.worktree_id, "ready", "creating", STAMP)

    await home.rig.service.recover()

    assert home.rig.state(worktree.worktree_id) is None
    assert not home.scratch("proof-1").exists()
    assert Path((await home.make()).path).is_dir()


@needs_git
async def test_recovery_keeps_a_scratch_that_holds_something_or_is_a_link(tmp_path: Path) -> None:
    home = _home(tmp_path)
    full = _cut_short_create(home, "full")
    (home.scratch("full") / "note.txt").write_text("notes\n", encoding="utf-8")
    linked = _cut_short_create(home, "linked")
    home.scratch("linked").rmdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    _link(home.scratch("linked"), outside)

    await home.rig.service.recover()

    for worktree_id in (full, linked):
        assert home.rig.store.get_worktree(worktree_id) is None
    assert (home.scratch("full") / "note.txt").is_file()
    assert os.path.lexists(home.scratch("linked")) and outside.is_dir()
