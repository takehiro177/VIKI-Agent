"""A worktree whose own work is merged goes right after the merge, and one nobody worked in never
does: `plan`'s `merged` answer and the rounds between two full sweeps, over real Git."""

from __future__ import annotations

import asyncio
import os
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_issues import Done, _gh
from tests.workspace_code.test_pull_index import GONE, OTHER_URL, OWNER_URL, _item, _listing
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
from viki_agent.code.issues import GhCli
from viki_agent.code.merge_proof import MergedHead, PrAnswer
from viki_agent.code.pulls import PullIndex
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
@pytest.mark.parametrize("how", ["merge", "fast-forward", "update"])
async def test_own_merged_work_goes_at_the_next_round(
    tmp_path: Path, merged_only: bool, how: str
) -> None:
    """Integrate fast-forwards the base to the branch's own commit, which after Update from base
    is a merge."""
    rig = _rig(tmp_path, now=_now, pr_index=AnyPrs())
    worktree = await rig.create()
    _work(Path(worktree.path))
    if how == "merge":
        _merge(rig, BRANCH)
    else:
        if how == "update":
            _work(rig.repo, "others.txt")
            _git(Path(worktree.path), "merge", "-q", "--ff", "--commit", "--no-edit", "main")
        _git(rig.repo, "merge", "-q", "--ff-only", BRANCH)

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


@needs_git
@SWEEPS
@pytest.mark.parametrize("how", ["reset", "cherry-pick"])
async def test_a_branch_moved_to_others_merged_commit_is_never_removed_early(
    tmp_path: Path, merged_only: bool, how: str
) -> None:
    """The branch has a commit of its own in its past, but its head is somebody else's."""
    rig = _rig(tmp_path, now=_now, pr_index=AnyPrs())
    worktree = await rig.create()
    tree = Path(worktree.path)
    if how == "reset":
        _work(tree, "wip.txt")
    _git(rig.repo, "checkout", "-q", "-b", "feature")
    _work(rig.repo, "one.txt")
    _git(rig.repo, "checkout", "-q", "main")
    _merge(rig, "feature")
    _git(
        tree, *(["reset", "-q", "--keep"] if how == "reset" else ["cherry-pick", "--ff"]), "feature"
    )

    decision = await _only(rig)
    assert (decision.reason, decision.merged) == ("recent", False)
    await rig.service.sweep(merged_only=merged_only)

    _assert_untouched(rig, worktree)


@needs_git
@SWEEPS
@pytest.mark.parametrize("how", ["empty", "reverted"])
async def test_a_branch_that_changes_nothing_is_not_merged_by_its_tree(
    tmp_path: Path, merged_only: bool, how: str
) -> None:
    """Its commits are pushed and the base's tree already "has" them: there is nothing to have."""
    rig = _rig(tmp_path, now=_now, pr_index=AnyPrs())
    worktree = await rig.create()
    tree = Path(worktree.path)
    if how == "empty":
        _git(tree, "commit", "-q", "--allow-empty", "-m", "start work")
    else:
        _work(tree)
        _git(tree, "revert", "--no-edit", "HEAD")
        _git(tree, "commit", "-q", "--amend", "-m", "back to the start")
    head = _git(tree, "rev-parse", "HEAD").strip()
    _git(rig.repo, "update-ref", f"refs/remotes/origin/{BRANCH}", head)

    decision = await _only(rig)
    assert (decision.reason, decision.merged) == ("recent", False)
    await rig.service.sweep(merged_only=merged_only)

    _assert_untouched(rig, worktree)


@needs_git
@SWEEPS
@pytest.mark.parametrize("proof", ["git", "pull request"])
async def test_a_restored_archive_gets_its_idle_window_back(
    tmp_path: Path, merged_only: bool, proof: str
) -> None:
    """Its branch was merged while it was archived; work done after the restore ends the wait."""
    prs = AnyPrs()
    clock = [_now() + timedelta(days=9)]
    rig = _rig(tmp_path, now=lambda: clock[0], pr_index=prs)
    worktree = await rig.create()
    tree = Path(worktree.path)
    head = _work(tree)
    [archived] = await rig.service.sweep()
    assert (archived.action, tree.exists()) == ("archive", False)
    if proof == "git":
        _merge(rig, BRANCH)
    else:
        prs.reply = lambda _branch: PrAnswer(merged=7, heads=(MergedHead(7, head, BRANCH),))
    clock[0] = _now()
    root = rig.root()
    await rig.service.restore(worktree.worktree_id, root.policy_revision, root.physical_id)
    # A round trip to another commit is no work either.
    _git(tree, "checkout", "-q", "--detach", "HEAD~1")
    _git(tree, "checkout", "-q", BRANCH)

    decision = await _only(rig)
    assert (decision.reason, decision.merged) == ("recent", True)
    await rig.service.sweep(merged_only=merged_only)
    assert tree.exists() and rig.state(worktree.worktree_id) == "ready"

    _work(tree, "more.txt")
    prs.reply = _none
    _merge(rig, BRANCH)
    await rig.service.sweep(merged_only=merged_only)
    assert rig.state(worktree.worktree_id) == "removed"


@needs_git
@SWEEPS
async def test_merged_work_waits_while_a_pull_request_listing_failed(
    tmp_path: Path, merged_only: bool
) -> None:
    """An open pull request may be missing from what is known; a later round can tell."""
    prs = AnyPrs(lambda _branch: PrAnswer(partial=True))
    rig = _rig(tmp_path, now=_now, pr_index=prs)
    worktree = await rig.create()
    _work(Path(worktree.path))
    _merge(rig, BRANCH)

    decision = await _only(rig)
    assert (decision.reason, decision.merged) == ("recent", True)
    await rig.service.sweep(merged_only=merged_only)
    _assert_untouched(rig, worktree)

    prs.reply = _none
    await rig.service.sweep(merged_only=merged_only)
    assert rig.state(worktree.worktree_id) == "removed"


def _on_github(tmp_path: Path, listings: dict[str, Done], tracked: str | None = "public") -> Rig:
    """A rig with the owner's remotes: `origin` names a repository GitHub cannot resolve, and
    `public` holds the pull requests; the main checkout's branch tracks `tracked`, and no other
    branch has an upstream. The real index reads `listings` (repository to what `gh` answers)."""

    def run(argv: list[str], **_: Any) -> Done:
        return listings[argv[argv.index("--repo") + 1]]

    listings.setdefault("octo/repo", GONE)
    index: list[PullIndex] = []
    rig = _rig(tmp_path, now=_now, pr_index=lambda: index[0].run())
    gh = GhCli(rig.store, rig.git, environ={"PATH": str(_gh(tmp_path).parent)}, run=run)
    index.append(PullIndex(gh, rig.git))
    _git(rig.repo, "remote", "add", "origin", OWNER_URL)
    _git(rig.repo, "remote", "add", "public", OTHER_URL)
    if tracked is not None:
        _git(rig.repo, "config", "branch.main.remote", tracked)
        _git(rig.repo, "config", "branch.main.merge", "refs/heads/main")
    return rig


@needs_git
@SWEEPS
@pytest.mark.parametrize("tracked", ["public", None])
async def test_a_squash_merge_counts_on_the_remote_the_main_branch_tracks(
    tmp_path: Path, merged_only: bool, tracked: str | None
) -> None:
    """On a remote nothing of the owner's tracks, a merge proves nothing."""
    listings: dict[str, Done] = {}
    rig = _on_github(tmp_path, listings, tracked)
    worktree = await rig.create()
    head = _work(Path(worktree.path))
    listings["octo/other"] = _listing(_item(9, "MERGED", BRANCH, head))

    decision = await _only(rig)
    assert (decision.merged, decision.merged_pr) == ((True, 9) if tracked else (False, None))
    await rig.service.sweep(merged_only=merged_only)

    if tracked is None:
        _assert_untouched(rig, worktree)
    else:
        assert rig.state(worktree.worktree_id) == "removed"
        assert BRANCH not in _branches(rig)


@needs_git
@SWEEPS
async def test_an_open_pull_request_on_another_remote_keeps_merged_work(
    tmp_path: Path, merged_only: bool
) -> None:
    """Also one from a fork: it is at this very commit."""
    listings: dict[str, Done] = {}
    rig = _on_github(tmp_path, listings)
    worktree = await rig.create()
    head = _work(Path(worktree.path))
    listings["octo/other"] = _listing(_item(9, "MERGED", BRANCH, head))
    listings["octo/repo"] = _listing(_item(3, "OPEN", BRANCH, head, cross=True))

    decision = await _only(rig)
    assert (decision.reason, decision.merged, decision.merged_pr) == ("recent", True, 9)
    await rig.service.sweep(merged_only=merged_only)

    _assert_untouched(rig, worktree)


@needs_git
@SWEEPS
@pytest.mark.parametrize("remote", [None, "https://gitlab.com/octo/repo.git"])
async def test_merged_work_goes_early_where_github_has_no_part(
    tmp_path: Path, merged_only: bool, remote: str | None
) -> None:
    rig = _on_github(tmp_path, {})
    for name in ("origin", "public"):
        _git(rig.repo, "remote", "remove", name)
    if remote is not None:
        _git(rig.repo, "remote", "add", "origin", remote)
    worktree = await rig.create()
    _work(Path(worktree.path))
    _merge(rig, BRANCH)

    await rig.service.sweep(merged_only=merged_only)

    assert rig.state(worktree.worktree_id) == "removed"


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
async def test_a_folder_moved_by_hand_keeps_its_registration_though_its_branch_is_merged(
    tmp_path: Path, merged_only: bool, merged: bool
) -> None:
    rig = _rig(tmp_path, now=_now, pr_index=AnyPrs())
    worktree = await rig.create()
    _work(Path(worktree.path))
    if merged:
        _merge(rig, BRANCH)
    moved = tmp_path / "moved"
    os.rename(worktree.path, moved)

    decision = await _only(rig)
    assert (decision.reason, decision.merged) == ("recent", merged)
    await rig.service.sweep(merged_only=merged_only)

    assert rig.state(worktree.worktree_id) == "ready"
    _git(moved, "worktree", "repair")  # reconnects only while Git still has the record
    assert "work.txt" in os.listdir(moved)
    assert _git(moved, "status", "--porcelain") == ""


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
