"""A work-home tree holding a path past Windows' MAX_PATH (a pnpm `node_modules`, an ignored build
folder) is still measured: `worktree_probe` walks and stats with `\\\\?\\` paths, so `Facts.bytes`
is a number, an untracked file that deep is read, and `done` removes a clean merged tree instead of
keeping it `unknown`. Remove reads status with long paths on, so such a file keeps the tree, and a
renamed-aside tree that deep is deleted from its trash. A tracked file that deep is one nobody
changed to Review, Commit, Update and Remove. Windows only: elsewhere the walk is unchanged. Real
Git repositories."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_worktree_home_cleanup import _home
from tests.workspace_code.test_worktree_removal import BRANCH, Rig
from tests.workspace_code.test_worktree_removal import _rig as _removal_rig
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    deleted,
    needs_git,
)
from viki_agent.code import worktree_probe
from viki_agent.code.code_checkout import checkout
from viki_agent.code.code_commit import CodeCommitter
from viki_agent.code.code_review import CodeReview, ReviewEntry
from viki_agent.code.code_update import CodeUpdate
from viki_agent.code.worktree_probe import tree_bytes
from viki_agent.code.worktrees import Worktree, _delete_trash  # pyright: ignore[reportPrivateUsage]

pytestmark = [
    needs_git,
    pytest.mark.skipif(sys.platform != "win32", reason="Windows MAX_PATH"),
]


def _deep_file(tree: Path, folder: str, content: bytes) -> Path:
    """`<folder>/<120 p>/<120 q>/lib/index.js` under `tree`, a path past 300 characters."""
    deep = tree / folder / ("p" * 120) / ("q" * 120) / "lib"
    os.makedirs("\\\\?\\" + str(deep))
    with open("\\\\?\\" + str(deep / "index.js"), "wb") as handle:
        handle.write(content)
    assert len(str(deep / "index.js")) > 300
    return deep / "index.js"


async def test_done_removes_a_clean_tree_with_a_deep_ignored_folder(tmp_path: Path) -> None:
    home = _home(tmp_path)
    (home.rig.repo / ".git" / "info").mkdir(exist_ok=True)
    (home.rig.repo / ".git" / "info" / "exclude").write_text("node_modules/\n", encoding="utf-8")
    worktree = await home.make()
    tree = Path(worktree.path)
    _deep_file(tree, "node_modules", b"module.exports = 1;\n")

    assert _git(tree, "-c", "core.longpaths=true", "status", "--porcelain") == ""
    assert (tree_bytes(tree) or 0) >= len(b"module.exports = 1;\n")

    decision = await home.rig.service.done(worktree.worktree_id)

    assert (decision.action, decision.reason) == ("remove", "merged")
    assert home.rig.state(worktree.worktree_id) == "removed"


async def test_inspect_sizes_a_deep_ignored_folder_and_reads_a_deep_untracked_file(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    (home.rig.repo / ".git" / "info").mkdir(exist_ok=True)
    (home.rig.repo / ".git" / "info" / "exclude").write_text("node_modules/\n", encoding="utf-8")
    worktree = await home.make()
    tree = Path(worktree.path)
    _deep_file(tree, "node_modules", b"x" * 40)
    _deep_file(tree, "scratch", b"y" * 7)

    facts = worktree_probe.inspect(home.rig.git, tree)

    assert facts.readable
    assert facts.bytes is not None and facts.bytes >= 47
    assert facts.untracked_max == 7


@pytest.mark.parametrize("tracked_parent", [True, False])
async def test_remove_keeps_a_tree_whose_only_change_is_an_untracked_file_past_max_path(
    tmp_path: Path, tracked_parent: bool
) -> None:
    """Remove renames the tree aside, so Git's own clean check never runs: its status read,
    with long paths on, is the only one."""
    rig = _removal_rig(tmp_path)
    if tracked_parent:
        (rig.repo / "src").mkdir()
        (rig.repo / "src" / "keep.txt").write_text("k\n", encoding="utf-8")
        _commit(rig.repo, "src")
    worktree = await rig.create("viki/20261003-cd34")
    tree = Path(worktree.path)
    deep = tree / ("src" if tracked_parent else "notes")
    while len(str(deep)) < 300:
        deep = deep / ("d" * 40)
    os.makedirs("\\\\?\\" + str(deep))
    with open("\\\\?\\" + str(deep / "work.txt"), "w", encoding="utf-8") as handle:
        handle.write("an afternoon of notes\n")
    assert _git(tree, "-c", "core.longpaths=true", "status", "--porcelain=v2", "-z")

    removal = await rig.remove(worktree.worktree_id)

    assert (removal.outcome, removal.reason) == ("kept", "dirty")
    assert removal.changes is not None and removal.changes >= 1
    assert os.path.exists("\\\\?\\" + str(deep / "work.txt"))
    assert rig.state(worktree.worktree_id) == "ready"


async def test_a_removed_tree_with_a_deep_ignored_folder_leaves_no_trash(tmp_path: Path) -> None:
    rig = _removal_rig(tmp_path)  # the repository ignores `build/`
    worktree = await rig.create()
    tree = Path(worktree.path)
    deep = tree / "build"
    while len(str(deep)) < 300:
        deep = deep / ("pkg" + "n" * 30)
    os.makedirs("\\\\?\\" + str(deep))
    with open("\\\\?\\" + str(deep / "index.js"), "w", encoding="utf-8") as handle:
        handle.write("module.exports = 1\n")

    removal = await rig.remove(worktree.worktree_id)
    await deleted(rig.service)

    left = [entry.name for entry in rig.area.iterdir() if entry.name.startswith(".trash-")]
    assert removal.outcome == "removed"
    assert left == []


def test_delete_trash_deletes_a_folder_past_max_path_and_says_so(tmp_path: Path) -> None:
    trash = tmp_path / ".trash-x"
    _deep_file(trash, "node_modules", b"x")

    assert _delete_trash(trash) is True
    assert not os.path.lexists(trash)


DEEP = f"src/{'d' * 85}/{'e' * 85}/S.txt"


async def _tracked_deep(tmp_path: Path) -> tuple[Rig, Worktree, Path]:
    """An untouched worktree whose tracked `DEEP` is past MAX_PATH there and not in the main
    checkout."""
    rig = _removal_rig(tmp_path)
    file = rig.repo / DEEP
    assert len(str(file)) < 259
    file.parent.mkdir(parents=True)
    file.write_text("one\n", encoding="utf-8")
    _commit(rig.repo, "deep")
    worktree = await rig.create()
    tree = Path(worktree.path)
    assert len(str(tree / DEEP)) > 260
    return rig, worktree, tree


def _reviewed(rig: Rig, worktree: Worktree) -> tuple[ReviewEntry, ...]:
    work = checkout(rig.store, rig.git, rig.workspace_id, worktree.worktree_id)
    return CodeReview(rig.store, rig.git).entries(work).items


async def _commit_reviewed(rig: Rig, worktree: Worktree, entry: ReviewEntry) -> None:
    root = rig.root()
    committer = CodeCommitter(
        CodeReview(rig.store, rig.git), rig.git, rig.store, rig.coordinator, rig.resolver,
        busy=lambda _session: False,
    )  # fmt: skip
    head = _git(Path(worktree.path), "rev-parse", "HEAD").strip()
    await committer.commit(
        rig.workspace_id, worktree.worktree_id, root.policy_revision, root.physical_id, BRANCH,
        head, "mine", [(entry.path, entry.digest or "")],
    )  # fmt: skip


async def test_review_and_commit_hold_only_what_changed_beside_a_deep_tracked_file(
    tmp_path: Path,
) -> None:
    rig, worktree, tree = await _tracked_deep(tmp_path)
    assert _reviewed(rig, worktree) == ()
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    found = _reviewed(rig, worktree)
    assert [(entry.path, entry.change) for entry in found] == [("a.txt", "modified")]

    await _commit_reviewed(rig, worktree, found[0])

    assert _git(tree, "show", "--name-status", "--format=").split() == ["M", "a.txt"]
    assert _reviewed(rig, worktree) == ()


async def test_an_edit_of_a_deep_tracked_file_commits_and_its_deletion_reviews_as_one(
    tmp_path: Path,
) -> None:
    rig, worktree, tree = await _tracked_deep(tmp_path)
    deep = "\\\\?\\" + str(tree / DEEP)
    with open(deep, "w", encoding="utf-8") as handle:
        handle.write("two, and longer\n")
    (found,) = _reviewed(rig, worktree)
    assert (found.path, found.change, found.kind) == (DEEP, "modified", "text")
    await _commit_reviewed(rig, worktree, found)
    assert _git(tree, "cat-file", "blob", f"HEAD:{DEEP}") == "two, and longer\n"

    os.unlink(deep)

    assert [(entry.path, entry.change) for entry in _reviewed(rig, worktree)] == [(DEEP, "deleted")]


async def test_update_and_remove_find_a_tree_with_a_deep_tracked_file_unchanged(
    tmp_path: Path,
) -> None:
    rig, worktree, tree = await _tracked_deep(tmp_path)
    (rig.repo / "a.txt").write_text("newer\n", encoding="utf-8")
    _commit(rig.repo, "upstream")
    root = rig.root()
    service = CodeUpdate(
        rig.git, rig.store, rig.coordinator, rig.resolver, busy=lambda _session: False
    )

    updated = await service.update(
        worktree.worktree_id, root.policy_revision, root.physical_id,
        _git(tree, "rev-parse", "HEAD").strip(), "base",
    )  # fmt: skip
    removal = await rig.remove(worktree.worktree_id)

    assert updated.outcome == "merged"
    assert (removal.outcome, removal.reason) == ("removed", None)
