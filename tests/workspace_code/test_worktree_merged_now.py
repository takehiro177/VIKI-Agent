"""A worktree whose own work is merged goes right after the merge, and one nobody worked in never
does: `plan`'s `merged` answer and the rounds between two full sweeps, over real Git."""

from __future__ import annotations

import asyncio
import shutil
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_worktree_sweep import (
    BRANCH,
    Prs,
    Rig,
    _archive,
    _assert_untouched,
    _branches,
    _rig,
    _verdicts,
    push_commit,
)
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.code import worktrees
from viki_agent.code.merge_proof import MergedHead, PrAnswer
from viki_agent.code.worktree_rules import FULL_SWEEP_S, Decision
from viki_agent.code.worktrees import Worktree

SWEEPS = pytest.mark.parametrize("merged_only", [False, True], ids=["full", "between"])


def _now() -> datetime:
    return datetime.now(UTC)


def _work(tree: Path, name: str = "work.txt") -> str:
    """One commit in the tree. Answers its id."""
    (tree / name).write_text("work\n", encoding="utf-8")
    _commit(tree, name)
    return _git(tree, "rev-parse", "HEAD").strip()


def _merge(rig: Rig, branch: str) -> None:
    _git(rig.repo, "merge", "-q", "--no-ff", "-m", "merge", branch)


def _none(_branch: str) -> PrAnswer:
    return PrAnswer()


class AnyPrs(Prs):
    """Every fetched branch gets `reply(branch)`: the listing worked, whatever it holds."""

    def __init__(self, reply: Callable[[str], PrAnswer] = _none) -> None:
        super().__init__()
        self.reply = reply

    def fetch(self, code_root: Path, branch: str) -> None:
        super().fetch(code_root, branch)
        self.answers[branch] = self.reply(branch)


async def _only(rig: Rig) -> Decision:
    [decision] = await rig.service.plan()
    return decision


@needs_git
@SWEEPS
async def test_own_merged_work_goes_at_the_next_round(tmp_path: Path, merged_only: bool) -> None:
    rig = _rig(tmp_path, now=_now)
    worktree = await rig.create()
    _work(Path(worktree.path))
    _merge(rig, BRANCH)

    decision = await _only(rig)
    assert (decision.action, decision.reason, decision.merged) == ("remove", "merged", True)
    await rig.service.sweep(merged_only=merged_only)

    assert not Path(worktree.path).exists()
    assert rig.state(worktree.worktree_id) == "removed"
    assert BRANCH not in _branches(rig)


@needs_git
@SWEEPS
@pytest.mark.parametrize("updated", ["", "fast-forward", "rebase"])
async def test_a_tree_nobody_committed_in_is_never_removed_early(
    tmp_path: Path, merged_only: bool, updated: str
) -> None:
    """Git calls a new tree merged, and one only updated since too, even while a merged pull
    request holds its commit."""
    prs = AnyPrs()
    rig = _rig(tmp_path, now=_now, pr_index=prs)
    worktree = await rig.create()
    head = worktree.base_oid
    if updated:
        head = _work(rig.repo, "others.txt")
        how = ["merge", "-q", "--ff-only"] if updated == "fast-forward" else ["rebase", "-q"]
        _git(Path(worktree.path), *how, "main")
    prs.reply = lambda _branch: PrAnswer(merged=5, heads=(MergedHead(5, head, "develop"),))

    decision = await _only(rig)
    assert (decision.reason, decision.merged, decision.merged_pr) == ("recent", False, None)
    await rig.service.sweep(merged_only=merged_only)

    _assert_untouched(rig, worktree)


@needs_git
@SWEEPS
async def test_a_tree_updated_from_a_branch_that_was_merged_is_never_removed_early(
    tmp_path: Path, merged_only: bool
) -> None:
    """Its commits are inside a merged pull request and on no base, but others made them."""
    prs = AnyPrs()
    rig = _rig(tmp_path, now=_now, pr_index=prs)
    worktree = await rig.create()
    _git(rig.repo, "checkout", "-q", "-b", "develop")
    _work(rig.repo, "one.txt")
    _git(Path(worktree.path), "merge", "-q", "--ff-only", "develop")
    tip = _work(rig.repo, "two.txt")
    _git(rig.repo, "checkout", "-q", "main")
    prs.reply = lambda _branch: PrAnswer(heads=(MergedHead(5, tip, "develop"),))

    decision = await _only(rig)
    assert (decision.reason, decision.merged) == ("recent", False)
    await rig.service.sweep(merged_only=merged_only)

    _assert_untouched(rig, worktree)


async def _stacked(tmp_path: Path) -> tuple[Rig, Worktree, AnyPrs]:
    """A branch whose commits another branch builds on; that one was squash-merged as PR 9."""
    prs = AnyPrs()
    rig = _rig(tmp_path, now=_now, pr_index=prs)
    worktree = await rig.create()
    _work(Path(worktree.path))
    _git(rig.repo, "checkout", "-q", "-b", "top", BRANCH)
    top = _work(rig.repo, "top.txt")
    _git(rig.repo, "checkout", "-q", "main")
    # The newest pull request's commit is not in this repository: it proves nothing.
    heads = (MergedHead(12, "1" * 40, "far"), MergedHead(9, top, "top"))
    prs.reply = lambda _branch: PrAnswer(heads=heads)
    return rig, worktree, prs


@needs_git
@SWEEPS
async def test_a_stacked_branch_goes_once_the_one_above_it_is_merged(
    tmp_path: Path, merged_only: bool
) -> None:
    rig, worktree, _prs = await _stacked(tmp_path)

    decision = await _only(rig)
    assert (decision.reason, decision.merged, decision.merged_pr) == ("merged", True, 9)
    await rig.service.sweep(merged_only=merged_only)

    assert not Path(worktree.path).exists()
    assert BRANCH not in _branches(rig)


@needs_git
@SWEEPS
async def test_a_commit_after_the_merge_keeps_a_stacked_branch(
    tmp_path: Path, merged_only: bool
) -> None:
    rig, worktree, _prs = await _stacked(tmp_path)
    _work(Path(worktree.path), "later.txt")

    decision = await _only(rig)
    assert (decision.reason, decision.merged) == ("recent", False)
    await rig.service.sweep(merged_only=merged_only)

    _assert_untouched(rig, worktree)


@needs_git
@SWEEPS
@pytest.mark.parametrize("guard", ["dirty", "pinned", "live", "locked", "open"])
async def test_a_merged_tree_still_in_use_stays_and_says_it_is_merged(
    tmp_path: Path, merged_only: bool, guard: str
) -> None:
    prs = AnyPrs()
    rig = _rig(tmp_path, now=_now, pr_index=prs, in_use=lambda _id: guard == "live")
    worktree = await rig.create()
    head = _work(Path(worktree.path))
    _merge(rig, BRANCH)
    if guard == "dirty":
        (Path(worktree.path) / "new.txt").write_text("new\n", encoding="utf-8")
    elif guard == "pinned":
        await rig.service.set_detail(worktree.worktree_id, pinned=True)
    elif guard == "locked":
        _git(rig.repo, "worktree", "lock", worktree.path)
    opened = 8 if guard == "open" else None
    prs.reply = lambda _branch: PrAnswer(7, opened, heads=(MergedHead(7, head, BRANCH),))

    decision = await _only(rig)
    reason = "recent" if guard in ("dirty", "open") else guard
    assert (decision.action, decision.reason) == ("keep", reason)
    assert (decision.merged, decision.merged_pr) == (True, 7)
    await rig.service.sweep(merged_only=merged_only)

    if guard == "locked":
        _git(rig.repo, "worktree", "unlock", worktree.path)
    _assert_untouched(rig, worktree)
    assert _archive(rig, worktree.worktree_id) == ""


@needs_git
@pytest.mark.parametrize("known", [True, False])
async def test_unmerged_work_is_told_apart_from_work_that_could_not_be_checked(
    tmp_path: Path, known: bool
) -> None:
    prs = AnyPrs(lambda _branch: PrAnswer(partial=not known))
    rig = _rig(tmp_path, now=_now, pr_index=prs)
    worktree = await rig.create()
    push_commit(rig, worktree)

    decision = await _only(rig)

    assert (decision.reason, decision.merged) == ("recent", False if known else None)


@needs_git
@SWEEPS
@pytest.mark.parametrize("merged", [True, False])
async def test_a_gone_folder_settles_at_once_when_its_branch_is_merged(
    tmp_path: Path, merged_only: bool, merged: bool
) -> None:
    rig = _rig(tmp_path, now=_now)
    worktree = await rig.create()
    _work(Path(worktree.path))
    if merged:
        _merge(rig, BRANCH)
    shutil.rmtree(worktree.path)

    await rig.service.sweep(merged_only=merged_only)

    assert rig.state(worktree.worktree_id) == ("removed" if merged else "ready")
    assert BRANCH in _branches(rig)


@needs_git
async def test_a_round_between_two_full_ones_walks_no_unmerged_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nor does it prove one twice while nothing changed; a merge since is seen."""
    prs = AnyPrs()
    rig = _rig(tmp_path, now=lambda: _now() + timedelta(days=9), pr_index=prs)
    worktree = await rig.create()
    push_commit(rig, worktree)
    walked: list[Path] = []
    proved: list[str] = []
    real_inspect, real_prove = worktrees.inspect, worktrees.prove
    monkeypatch.setattr(
        worktrees, "inspect", lambda git, tree: walked.append(tree) or real_inspect(git, tree)
    )
    monkeypatch.setattr(
        worktrees, "prove", lambda *a, **kw: proved.append(kw["branch"]) or real_prove(*a, **kw)
    )

    for _ in range(3):
        assert await rig.service.sweep(merged_only=True) == []
    assert (walked, proved) == ([], [BRANCH])
    _assert_untouched(rig, worktree)

    _merge(rig, BRANCH)
    decisions = await rig.service.sweep(merged_only=True)
    assert _verdicts(decisions) == {worktree.worktree_id: ("remove", "merged")}


async def test_the_loop_looks_at_every_tree_at_launch_and_every_full_interval(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    clock = [datetime(2026, 11, 10, tzinfo=UTC)]
    rig = _rig(tmp_path, now=lambda: clock[0])
    rounds: list[bool] = []

    async def sweep(*, merged_only: bool = False) -> list[Decision]:
        rounds.append(merged_only)
        if len(rounds) == 1:
            raise OSError("one bad round")  # a full round that failed is tried again
        return []

    async def wait(seconds: float) -> None:
        clock[0] += timedelta(seconds=seconds)
        if len(rounds) == 6:
            raise asyncio.CancelledError

    monkeypatch.setattr(rig.service, "sweep", sweep)
    monkeypatch.setattr(worktrees.asyncio, "sleep", wait)
    with pytest.raises(asyncio.CancelledError):
        await rig.service.run_sweeps(FULL_SWEEP_S / 3)

    assert rounds == [False, False, True, True, False, True]
