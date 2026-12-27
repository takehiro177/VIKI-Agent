"""`WorktreeService.finish_merged` (AC-5): after the window's Merge, a pull request index that
knows the one merge it just saw removes the worktree, its scratch folder and its local branch,
while every tree that index or Git does not prove merged and clean is kept with its reason,
nothing archived and its branch where it was. Real repositories in `tmp_path`, with a bare remote
that squash-merged the branch into its `main`; the code folder never fetches that merge, so only
the index can prove it."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest

from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_worktree_home_cleanup import Home, _home
from tests.workspace_code.test_worktree_removal import SESSION, FakeActor
from tests.workspace_code.test_worktree_sweep import _archive, _branches
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    deleted,
    needs_git,
)
from viki_agent.code.merge_proof import PrAnswer
from viki_agent.code.worktrees import Worktree
from viki_agent.session import now_iso

NUMBER = 41


class OneMerge:
    """A pull request index that knows one merge, as the merge route's `KnownMerge` does:
    merged PR `NUMBER` for `branch` at `head` into a base named `base`, and nothing else."""

    def __init__(self, branch: str, head: str, base: str = "main") -> None:
        self.branch, self.head, self.base = branch, head, base
        self.fetched: list[str] = []

    def fetch(self, code_root: Path, branch: str) -> None:
        self.fetched.append(branch)

    def answer(
        self, code_root: Path, branch: str, head: str, names: frozenset[str]
    ) -> PrAnswer | None:
        if (branch, head) == (self.branch, self.head) and self.base.casefold() in names:
            return PrAnswer(merged=NUMBER)
        return None


def _head(path: Path, ref: str = "HEAD") -> str:
    return _git(path, "rev-parse", ref).strip()


def _merged_on_github(tmp_path: Path, home: Home, worktree: Worktree) -> str:
    """Give the tree's branch a commit of its own, push it to a bare `origin`, and squash-merge
    it into `origin`'s `main` from another clone, as GitHub does. Answers the merged head."""
    bare = tmp_path / "remote.git"
    _git(tmp_path, "init", "-q", "--bare", "-b", "main", str(bare))
    _git(home.rig.repo, "remote", "add", "origin", str(bare))
    _git(home.rig.repo, "push", "-q", "origin", "main")
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("merged work\n", encoding="utf-8")
    _commit(tree, "work")
    _git(tree, "push", "-q", "origin", worktree.branch)
    clone = tmp_path / "github"
    _git(tmp_path, "clone", "-q", str(bare), str(clone))
    _git(clone, "config", "user.email", "t@example.com")
    _git(clone, "config", "user.name", "t")
    _git(clone, "merge", "-q", "--squash", f"origin/{worktree.branch}")
    _git(clone, "commit", "-q", "-m", f"work (#{NUMBER})")
    _git(clone, "push", "-q", "origin", "main")
    assert _head(bare, "main") != _head(home.rig.repo, "refs/remotes/origin/main")
    return _head(tree)


async def _merged_tree(tmp_path: Path, **kwargs: object) -> tuple[Home, Worktree, str, Path]:
    home = _home(tmp_path, **kwargs)
    worktree = await home.make()
    head = _merged_on_github(tmp_path, home, worktree)
    note = home.write_scratch("proof-1")
    return home, worktree, head, note


@needs_git
async def test_a_known_merge_removes_the_tree_its_scratch_and_its_local_branch(
    tmp_path: Path,
) -> None:
    home, worktree, head, note = await _merged_tree(tmp_path)
    prs = OneMerge(worktree.branch, head)

    decision = await home.rig.service.finish_merged(worktree.worktree_id, prs)

    assert (decision.worktree_id, decision.action, decision.reason) == (
        worktree.worktree_id,
        "remove",
        "merged",
    )
    assert not Path(worktree.path).exists() and not note.exists()
    await deleted(home.rig.service)
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert _branches(home.rig) == {"main"}
    assert _head(home.rig.repo, f"refs/remotes/origin/{worktree.branch}") == head
    assert _archive(home.rig, worktree.worktree_id) == ""
    assert not home.rig.roots.blocked(worktree.worktree_id)
    assert prs.fetched == [worktree.branch]


def _move_head(home: Home, worktree: Worktree) -> None:
    tree = Path(worktree.path)
    (tree / "later.txt").write_text("after the merge\n", encoding="utf-8")
    _commit(tree, "later")
    _git(tree, "push", "-q", "origin", worktree.branch)


def _dirty(home: Home, worktree: Worktree) -> None:
    (Path(worktree.path) / "a.txt").write_text("edited, not committed\n", encoding="utf-8")


def _unpushed(home: Home, worktree: Worktree) -> None:
    tree = Path(worktree.path)
    (tree / "later.txt").write_text("only here\n", encoding="utf-8")
    _commit(tree, "later")


def _locked(home: Home, worktree: Worktree) -> None:
    _git(home.rig.repo, "worktree", "lock", worktree.path)


def _unchanged(_home: Home, _worktree: Worktree) -> None:
    pass


KEEPS: list[tuple[str, Callable[[Home, Worktree], None], str]] = [
    ("moved_head", _move_head, "not_merged"),
    ("dirty", _dirty, "dirty"),
    ("unpushed", _unpushed, "unpushed"),
    ("locked", _locked, "locked"),
    ("other_head", _unchanged, "not_merged"),
]


@needs_git
@pytest.mark.parametrize(
    ("change", "reason"),
    [(change, reason) for _id, change, reason in KEEPS],
    ids=[name for name, _change, _reason in KEEPS],
)
async def test_unproven_work_is_kept_with_its_reason_and_never_archived(
    tmp_path: Path, change: Callable[[Home, Worktree], None], reason: str
) -> None:
    home, worktree, head, note = await _merged_tree(tmp_path)
    change(home, worktree)
    tree = Path(worktree.path)
    branch_head = _head(tree)
    known = head if change is not _unchanged else _head(home.rig.repo, "main")
    prs = OneMerge(worktree.branch, known)

    decision = await home.rig.service.finish_merged(worktree.worktree_id, prs)

    assert (decision.worktree_id, decision.action, decision.reason) == (
        worktree.worktree_id,
        "keep",
        reason,
    )
    _assert_kept(home, worktree, note, branch_head)
    if change is _dirty:
        assert (tree / "a.txt").read_text(encoding="utf-8") == "edited, not committed\n"


@needs_git
async def test_a_live_chat_in_the_tree_keeps_it(tmp_path: Path) -> None:
    actors: dict[str, FakeActor] = {}
    home, worktree, head, note = await _merged_tree(tmp_path, actor=actors.get)
    home.rig.store.put_session_root(
        {
            "session_id": SESSION,
            "workspace_id": home.rig.workspace_id,
            "worktree_id": worktree.worktree_id,
            "display_root": worktree.path,
            "created_at": now_iso(),
        }
    )
    actors[SESSION] = FakeActor(live=True)

    decision = await home.rig.service.finish_merged(
        worktree.worktree_id, OneMerge(worktree.branch, head)
    )

    assert (decision.action, decision.reason) == ("keep", "live")
    _assert_kept(home, worktree, note, head)


def _assert_kept(home: Home, worktree: Worktree, note: Path, branch_head: str) -> None:
    """The tree, its scratch, its row and its branch as `finish_merged` found them."""
    assert Path(worktree.path).is_dir() and note.exists()
    assert home.rig.state(worktree.worktree_id) == "ready"
    assert _head(home.rig.repo, f"refs/heads/{worktree.branch}") == branch_head
    assert _archive(home.rig, worktree.worktree_id) == ""
    assert not home.rig.roots.blocked(worktree.worktree_id)
