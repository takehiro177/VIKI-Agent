"""Tests for the worktree cleanup policy: constants, `tier` and every `decide` outcome."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import pytest

from viki_agent.code import worktree_rules
from viki_agent.code.merge_proof import NOT_PROVEN, Proof
from viki_agent.code.worktree_rules import (
    ARCHIVE_DAYS,
    AUTO_BRANCH,
    FULL_SWEEP_S,
    MAX_UNTRACKED_FILE,
    MAX_UNTRACKED_TOTAL,
    MAX_WALK_ENTRIES,
    PROOF_REASONS,
    REASONS,
    SWEEP_INTERVAL_S,
    WALK_TIMEOUT_S,
    Decision,
    Facts,
    decide,
    tier,
)

NOW = datetime(2026, 11, 10, 0, 0, 0, tzinfo=UTC)
AUTO_NAME = "viki/20261101-ab12"
BASE_ACTIVITY = NOW - timedelta(hours=100)  # past both tiers, so "recent" never fires by default
PROVEN = Proof(kind="ancestor", base="refs/remotes/origin/main")
OPEN_PR = Proof(pr_number=7, pr_open=True)  # not proven, its pull request still open


def _facts(
    *,
    readable: bool = True,
    branch: str | None = "main",
    changes: int = 0,
    unmerged: bool = False,
    submodule: bool = False,
    embedded: bool = False,
    worktree_refs: bool = False,
    hidden: bool = False,
    unpushed: int = 0,
    untracked_max: int = 0,
    untracked_total: int = 0,
    activity: datetime | None = BASE_ACTIVITY,
    bytes: int | None = 1024,
) -> Facts:
    return Facts(
        readable=readable,
        branch=branch,
        changes=changes,
        unmerged=unmerged,
        submodule=submodule,
        embedded=embedded,
        worktree_refs=worktree_refs,
        hidden=hidden,
        unpushed=unpushed,
        untracked_max=untracked_max,
        untracked_total=untracked_total,
        activity=activity,
        bytes=bytes,
    )


def _decide(
    *,
    row_branch: str = "main",
    in_area: bool = True,
    trusted: bool = True,
    live: bool = False,
    locked: bool = False,
    present: bool = True,
    facts: Facts | None,
    now: datetime = NOW,
    copy: Literal["bound", "released"] | None = None,
    pinned: bool = False,
    finishing: bool = False,
    proof: Proof | None = None,
    changed: datetime | None = BASE_ACTIVITY,
) -> Decision:
    return decide(
        "w1",
        row_branch,
        in_area=in_area,
        trusted=trusted,
        live=live,
        locked=locked,
        present=present,
        facts=facts,
        now=now,
        copy=copy,
        pinned=pinned,
        finishing=finishing,
        proof=proof,
        changed=changed,
    )


def test_constants_match_the_plan() -> None:
    assert SWEEP_INTERVAL_S == 600
    assert FULL_SWEEP_S == 21600
    assert ARCHIVE_DAYS == 30
    assert MAX_UNTRACKED_FILE == 50 * 1024 * 1024
    assert MAX_UNTRACKED_TOTAL == 200 * 1024 * 1024
    assert MAX_WALK_ENTRIES == 1_000_000
    assert WALK_TIMEOUT_S == 30


def test_auto_branch_matches_the_whole_name_only() -> None:
    assert AUTO_BRANCH.fullmatch(AUTO_NAME)
    assert not AUTO_BRANCH.fullmatch("main")
    assert not AUTO_BRANCH.fullmatch(AUTO_NAME + "-extra")
    assert not AUTO_BRANCH.fullmatch("prefix-" + AUTO_NAME)


def test_tier_is_24h_for_an_auto_branch_and_72h_otherwise() -> None:
    assert tier(AUTO_NAME) == timedelta(hours=24)
    assert tier("main") == timedelta(hours=72)
    assert tier("feature/x") == timedelta(hours=72)


def test_a_bot_copy_branch_gets_the_named_tier_and_no_tier_of_its_own() -> None:
    assert tier("viki/bot-20261110-ab12cd") == timedelta(hours=72)
    assert not hasattr(worktree_rules, "BOT_BRANCH")


def test_reasons_covers_every_decide_outcome_plus_the_act_only_five() -> None:
    expected = {
        "unknown",
        "pinned",
        "untrusted",
        "live",
        "bot_chat",
        "locked",
        "missing",
        "recent",
        "submodule",
        "embedded_repo",
        "worktree_refs",
        "hidden_changes",
        "in_progress",
        "branch_changed",
        "merged",
        "pr_open",
        "not_merged",
        "filtered",
        "large_untracked",
        "dirty",
        "unpushed",
        "busy",
        "changed",
        "in_use",
        "git_refused",
        "protected_inside",
        "adopted",
    }
    assert set(REASONS) == expected
    assert len(REASONS) == len(expected) == 27
    assert REASONS[:3] == ("unknown", "adopted", "pinned")  # the client mirrors this order
    assert REASONS[15:18] == ("merged", "pr_open", "not_merged")


def test_proof_reasons_are_the_first_pass_outcomes_a_proof_can_change() -> None:
    assert {"filtered", "large_untracked", "dirty", "unpushed", "not_merged"} == PROOF_REASONS
    assert set(REASONS) >= PROOF_REASONS
    for facts in (
        _facts(),
        _facts(unpushed=1),
        _facts(changes=1),
        replace(_facts(), filtered=True),
    ):
        assert _decide(facts=facts).reason in PROOF_REASONS


def test_outside_the_area_keeps_unknown() -> None:
    d = _decide(in_area=False, facts=None)
    assert (d.action, d.reason) == ("keep", "unknown")
    assert d.idle_since is None
    assert d.eligible_at is None
    assert d.bytes is None


@pytest.mark.parametrize(
    "kwargs",
    [
        {"facts": _facts()},
        {"facts": None},
        {"trusted": False, "facts": None},
        {"live": True, "facts": None},
        {"locked": True, "facts": None},
        {"present": False, "facts": None},
        {"copy": "bound", "facts": None},
        {"copy": "released", "facts": _facts(changes=1)},
    ],
)
def test_a_pinned_row_keeps_pinned_ahead_of_every_other_check(kwargs: dict[str, Any]) -> None:
    d = _decide(pinned=True, **kwargs)
    assert (d.action, d.reason) == ("keep", "pinned")
    assert (d.idle_since, d.eligible_at, d.bytes) == (None, None, None)
    assert _decide(pinned=True, finishing=True, **kwargs).reason == "pinned"


def test_an_unmanaged_row_reads_unknown_even_when_pinned() -> None:
    assert _decide(in_area=False, pinned=True, facts=None).reason == "unknown"
    assert _decide(pinned=False, facts=_facts(), proof=PROVEN).reason == "merged"


def test_untrusted_or_unregistered_folder_keeps_untrusted() -> None:
    d = _decide(trusted=False, facts=None)
    assert (d.action, d.reason) == ("keep", "untrusted")


def test_a_live_viki_session_check_or_preview_keeps_live() -> None:
    d = _decide(live=True, facts=None)
    assert (d.action, d.reason) == ("keep", "live")


def test_a_git_lock_keeps_locked() -> None:
    d = _decide(locked=True, facts=None)
    assert (d.action, d.reason) == ("keep", "locked")


def test_a_gone_folder_removes_missing() -> None:
    d = _decide(present=False, facts=None)
    assert (d.action, d.reason) == ("remove", "missing")
    assert d.idle_since == "2026-11-05T20:00:00.000Z"  # the row's last change
    assert d.eligible_at == "2026-11-08T20:00:00.000Z"  # plus the 72h tier
    assert d.bytes is None


@pytest.mark.parametrize(
    ("branch", "idle"),
    [(AUTO_NAME, timedelta(hours=23)), ("main", timedelta(hours=71))],
    ids=["auto-24h", "named-72h"],
)
def test_a_gone_folder_inside_its_idle_window_keeps_recent(branch: str, idle: timedelta) -> None:
    """A folder moved or renamed by hand keeps its registration (and so `git worktree
    repair`) for the idle window its row would need for a removal."""
    d = _decide(row_branch=branch, present=False, facts=None, changed=NOW - idle)
    assert (d.action, d.reason) == ("keep", "recent")
    assert d.eligible_at is not None and d.bytes is None


@pytest.mark.parametrize(
    ("branch", "idle"),
    [(AUTO_NAME, timedelta(hours=24)), ("main", timedelta(hours=72))],
    ids=["auto-24h", "named-72h"],
)
def test_a_gone_folder_past_its_idle_window_removes_missing(branch: str, idle: timedelta) -> None:
    d = _decide(row_branch=branch, present=False, facts=None, changed=NOW - idle)
    assert (d.action, d.reason) == ("remove", "missing")


def test_a_gone_folder_with_no_last_change_keeps_unknown() -> None:
    d = _decide(present=False, facts=None, changed=None)
    assert (d.action, d.reason) == ("keep", "unknown")


def test_facts_none_keeps_unknown() -> None:
    d = _decide(facts=None)
    assert (d.action, d.reason) == ("keep", "unknown")


def test_unreadable_facts_keep_unknown() -> None:
    d = _decide(facts=Facts())  # readable=False by default
    assert (d.action, d.reason) == ("keep", "unknown")


def test_an_incomplete_walk_keeps_unknown_on_an_otherwise_removable_row() -> None:
    d = _decide(facts=_facts(bytes=None), proof=PROVEN)  # clean and proven: otherwise removed
    assert (d.action, d.reason) == ("keep", "unknown")


def test_an_incomplete_walk_keeps_unknown_on_an_otherwise_archivable_row() -> None:
    d = _decide(facts=_facts(changes=3, bytes=None))  # dirty otherwise archives it
    assert (d.action, d.reason) == ("keep", "unknown")


def test_an_auto_branch_idle_23h59m_stays_recent() -> None:
    activity = NOW - timedelta(hours=23, minutes=59)
    d = _decide(row_branch=AUTO_NAME, facts=_facts(branch=AUTO_NAME, activity=activity))
    assert (d.action, d.reason) == ("keep", "recent")
    assert d.idle_since is not None
    assert d.eligible_at is not None
    assert d.bytes == 1024


def test_an_auto_branch_idle_exactly_24h_is_no_longer_recent() -> None:
    activity = NOW - timedelta(hours=24)
    facts = _facts(branch=AUTO_NAME, activity=activity)
    d = _decide(row_branch=AUTO_NAME, facts=facts, proof=PROVEN)
    assert (d.action, d.reason) == ("remove", "merged")


def test_a_named_branch_idle_71h59m_stays_recent() -> None:
    activity = NOW - timedelta(hours=71, minutes=59)
    d = _decide(facts=_facts(activity=activity), proof=PROVEN)
    assert (d.action, d.reason) == ("keep", "recent")


def test_a_named_branch_idle_exactly_72h_is_no_longer_recent() -> None:
    activity = NOW - timedelta(hours=72)
    d = _decide(facts=_facts(activity=activity), proof=PROVEN)
    assert (d.action, d.reason) == ("remove", "merged")


def test_idle_since_and_eligible_at_are_stamped_like_now_iso() -> None:
    activity = datetime(2026, 11, 1, 3, 4, 5, 6000, tzinfo=UTC)
    d = _decide(facts=_facts(activity=activity))
    assert d.idle_since == "2026-11-01T03:04:05.006Z"
    assert d.eligible_at == "2026-11-04T03:04:05.006Z"  # +72h named tier


def test_a_submodule_signal_keeps_submodule() -> None:
    d = _decide(facts=_facts(submodule=True))
    assert (d.action, d.reason) == ("keep", "submodule")


def test_an_embedded_repo_keeps_embedded_repo() -> None:
    d = _decide(facts=_facts(embedded=True))
    assert (d.action, d.reason) == ("keep", "embedded_repo")


def test_worktree_refs_keep_worktree_refs() -> None:
    d = _decide(facts=_facts(worktree_refs=True))
    assert (d.action, d.reason) == ("keep", "worktree_refs")


def test_assume_unchanged_or_skip_worktree_entries_keep_hidden_changes() -> None:
    d = _decide(facts=_facts(hidden=True))
    assert (d.action, d.reason) == ("keep", "hidden_changes")


def test_unmerged_or_in_progress_keeps_in_progress() -> None:
    d = _decide(facts=_facts(unmerged=True))
    assert (d.action, d.reason) == ("keep", "in_progress")


def test_a_switched_branch_keeps_branch_changed() -> None:
    d = _decide(row_branch="main", facts=_facts(branch="other"))
    assert (d.action, d.reason) == ("keep", "branch_changed")


def test_a_detached_head_keeps_branch_changed() -> None:
    d = _decide(row_branch="main", facts=_facts(branch=None))
    assert (d.action, d.reason) == ("keep", "branch_changed")


def test_no_changes_and_nothing_unpushed_removes_merged_only_with_a_proof() -> None:
    d = _decide(facts=_facts(), proof=PROVEN)
    assert (d.action, d.reason) == ("remove", "merged")
    for proof in (None, NOT_PROVEN):  # pushed but not proven merged: archived, never removed
        d = _decide(facts=_facts(), proof=proof)
        assert (d.action, d.reason) == ("archive", "not_merged")


def test_untracked_file_exactly_at_the_cap_does_not_trigger() -> None:
    d = _decide(facts=_facts(changes=1, untracked_max=MAX_UNTRACKED_FILE))
    assert (d.action, d.reason) == ("archive", "dirty")


def test_untracked_file_one_byte_over_the_cap_keeps_large_untracked() -> None:
    d = _decide(facts=_facts(changes=1, untracked_max=MAX_UNTRACKED_FILE + 1))
    assert (d.action, d.reason) == ("keep", "large_untracked")


def test_untracked_total_exactly_at_the_cap_does_not_trigger() -> None:
    d = _decide(facts=_facts(changes=1, untracked_total=MAX_UNTRACKED_TOTAL))
    assert (d.action, d.reason) == ("archive", "dirty")


def test_untracked_total_one_byte_over_the_cap_keeps_large_untracked() -> None:
    d = _decide(facts=_facts(changes=1, untracked_total=MAX_UNTRACKED_TOTAL + 1))
    assert (d.action, d.reason) == ("keep", "large_untracked")


def test_changes_with_room_under_the_caps_archives_dirty() -> None:
    d = _decide(facts=_facts(changes=3))
    assert (d.action, d.reason) == ("archive", "dirty")


def test_unpushed_commits_with_no_changes_archives_unpushed() -> None:
    d = _decide(facts=_facts(unpushed=2))
    assert (d.action, d.reason) == ("archive", "unpushed")


@pytest.mark.parametrize(
    ("facts", "proof", "verdict"),
    [
        (_facts(changes=1), None, ("keep", "filtered")),
        (_facts(changes=1), PROVEN, ("keep", "filtered")),  # dirty: a proof removes nothing
        (_facts(unpushed=1), None, ("keep", "filtered")),
        (_facts(), None, ("keep", "filtered")),  # clean, not proven: it would be archived
        (_facts(changes=1, untracked_max=MAX_UNTRACKED_FILE + 1), None, ("keep", "filtered")),
        (_facts(), PROVEN, ("remove", "merged")),  # a removal stores nothing: needs no filter
        (_facts(unpushed=1), PROVEN, ("remove", "merged")),
        (_facts(changes=1, submodule=True), PROVEN, ("keep", "submodule")),  # earlier wins
    ],
    ids=[
        "dirty",
        "dirty-proven",
        "unpushed",
        "clean-unproven",
        "dirty-large",
        "clean-proven",
        "unpushed-proven",
        "submodule",
    ],
)
def test_a_tree_an_archive_could_not_hold_without_its_filter_is_kept(
    facts: Facts, proof: Proof | None, verdict: tuple[str, str]
) -> None:
    d = _decide(facts=replace(facts, filtered=True), proof=proof)
    assert (d.action, d.reason) == verdict


@pytest.mark.parametrize(
    ("facts", "proof", "verdict"),
    [
        (_facts(), PROVEN, ("remove", "merged")),
        (_facts(), Proof(kind="tree"), ("remove", "merged")),
        (_facts(), Proof(kind="pr", pr_number=9, pr_merged=True), ("remove", "merged")),
        (_facts(unpushed=3), Proof(kind="tree"), ("remove", "merged")),  # squash-merged
        (_facts(), replace(PROVEN, pr_number=7, pr_open=True), ("remove", "merged")),
        (_facts(), None, ("archive", "not_merged")),
        (_facts(), NOT_PROVEN, ("archive", "not_merged")),
        (_facts(unpushed=2), NOT_PROVEN, ("archive", "unpushed")),
        (_facts(), OPEN_PR, ("keep", "pr_open")),
        (_facts(unpushed=2), OPEN_PR, ("keep", "pr_open")),
        (_facts(changes=1), OPEN_PR, ("keep", "pr_open")),
        (_facts(changes=1), replace(PROVEN, pr_number=7, pr_open=True), ("keep", "pr_open")),
        (_facts(changes=1), PROVEN, ("archive", "dirty")),
        (_facts(changes=1, unpushed=2), PROVEN, ("archive", "dirty")),
        (replace(_facts(), filtered=True), OPEN_PR, ("keep", "pr_open")),
        (_facts(changes=1, untracked_max=MAX_UNTRACKED_FILE + 1), OPEN_PR, ("keep", "pr_open")),
        (
            _facts(changes=1, untracked_max=MAX_UNTRACKED_FILE + 1),
            PROVEN,
            ("keep", "large_untracked"),
        ),
    ],
    ids=[
        "clean-ancestor",
        "clean-tree",
        "clean-pr",
        "squash-unpushed-tree",
        "proven-with-open-pr",
        "clean-no-proof",
        "clean-not-proven",
        "unpushed-not-proven",
        "clean-pr-open",
        "unpushed-pr-open",
        "dirty-pr-open",
        "dirty-proven-pr-open",
        "dirty-proven",
        "dirty-unpushed-proven",
        "filtered-pr-open",
        "large-pr-open",
        "large-proven",
    ],
)
def test_a_tree_is_removed_only_when_clean_and_proven_and_kept_while_its_pr_is_open(
    facts: Facts, proof: Proof | None, verdict: tuple[str, str]
) -> None:
    d = _decide(facts=facts, proof=proof)
    assert (d.action, d.reason) == verdict
    assert (d.idle_since, d.eligible_at, d.bytes) == (
        "2026-11-05T20:00:00.000Z",
        "2026-11-08T20:00:00.000Z",
        1024,
    )


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        ({"in_area": False, "facts": None}, "unknown"),
        ({"pinned": True, "facts": _facts()}, "pinned"),
        ({"trusted": False, "facts": _facts()}, "untrusted"),
        ({"live": True, "facts": _facts()}, "live"),
        ({"copy": "bound", "facts": _facts()}, "bot_chat"),
        ({"locked": True, "facts": _facts()}, "locked"),
        ({"facts": None}, "unknown"),
        ({"facts": Facts()}, "unknown"),
        ({"facts": _facts(bytes=None)}, "unknown"),
        ({"facts": _facts(activity=NOW - timedelta(hours=1))}, "recent"),
        ({"facts": _facts(submodule=True)}, "submodule"),
        ({"facts": _facts(embedded=True)}, "embedded_repo"),
        ({"facts": _facts(worktree_refs=True)}, "worktree_refs"),
        ({"facts": _facts(hidden=True)}, "hidden_changes"),
        ({"facts": _facts(unmerged=True)}, "in_progress"),
        ({"facts": _facts(branch="other")}, "branch_changed"),
        ({"facts": _facts(branch=None)}, "branch_changed"),
    ],
    ids=[
        "unknown-area",
        "pinned",
        "untrusted",
        "live",
        "bot-chat",
        "locked",
        "no-facts",
        "unreadable",
        "walk-unfinished",
        "recent",
        "submodule",
        "embedded",
        "worktree-refs",
        "hidden",
        "in-progress",
        "switched",
        "detached",
    ],
)
@pytest.mark.parametrize(
    "proof",
    [PROVEN, replace(PROVEN, pr_number=7, pr_open=True), OPEN_PR],
    ids=["proven", "proven-pr-open", "pr-open"],
)
def test_every_earlier_keep_wins_over_a_proof_and_an_open_pr(
    kwargs: dict[str, Any], reason: str, proof: Proof
) -> None:
    d = _decide(proof=proof, **kwargs)
    assert (d.action, d.reason) == ("keep", reason)


def test_a_gone_folder_removes_missing_whatever_the_proof() -> None:
    for proof in (None, NOT_PROVEN, PROVEN, OPEN_PR):
        d = _decide(present=False, facts=None, proof=proof)
        assert (d.action, d.reason) == ("remove", "missing")


@pytest.mark.parametrize(
    ("present", "facts"),
    [(True, _facts()), (True, None), (False, None)],
    ids=["clean-idle", "unread", "gone"],
)
def test_a_bound_copy_is_kept_for_its_chat_when_nothing_runs_in_it(
    present: bool, facts: Facts | None
) -> None:
    d = _decide(copy="bound", present=present, facts=facts)
    assert (d.action, d.reason) == ("keep", "bot_chat")


def test_a_live_bound_copy_reads_live_and_an_untrusted_one_untrusted() -> None:
    assert _decide(copy="bound", live=True, facts=None).reason == "live"
    assert _decide(copy="bound", trusted=False, facts=None).reason == "untrusted"
    assert _decide(copy="bound", in_area=False, facts=None).reason == "unknown"


@pytest.mark.parametrize(
    ("facts", "proof", "verdict"),
    [
        (_facts(), PROVEN, ("remove", "merged")),
        (_facts(), None, ("archive", "not_merged")),
        (_facts(), OPEN_PR, ("keep", "pr_open")),
        (_facts(changes=2), None, ("archive", "dirty")),
        (_facts(unpushed=1), None, ("archive", "unpushed")),
    ],
    ids=["clean-proven", "clean-unproven", "clean-pr-open", "dirty", "unpushed"],
)
def test_a_released_copy_skips_only_the_idle_window(
    facts: Facts, proof: Proof | None, verdict: tuple[str, str]
) -> None:
    fresh = replace(facts, activity=NOW - timedelta(minutes=1))
    kept = _decide(facts=fresh, proof=proof)
    assert (kept.action, kept.reason) == ("keep", "recent")
    d = _decide(copy="released", facts=fresh, proof=proof)
    assert (d.action, d.reason) == verdict
    assert d.idle_since is not None and d.eligible_at is not None


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        ({"live": True, "facts": None}, "live"),
        ({"locked": True, "facts": None}, "locked"),
        ({"facts": None}, "unknown"),
        ({"facts": Facts()}, "unknown"),
        ({"facts": _facts(bytes=None)}, "unknown"),
        ({"facts": _facts(submodule=True)}, "submodule"),
        ({"facts": _facts(hidden=True)}, "hidden_changes"),
        ({"facts": _facts(branch="other")}, "branch_changed"),
        ({"facts": _facts(changes=1, untracked_max=MAX_UNTRACKED_FILE + 1)}, "large_untracked"),
    ],
)
def test_a_released_copy_keeps_every_other_guard(kwargs: dict[str, Any], reason: str) -> None:
    d = _decide(copy="released", **kwargs)
    assert (d.action, d.reason) == ("keep", reason)


@pytest.mark.parametrize(
    ("facts", "proof", "verdict"),
    [
        (_facts(), PROVEN, ("remove", "merged")),
        (_facts(), None, ("archive", "not_merged")),
        (_facts(), OPEN_PR, ("keep", "pr_open")),
        (_facts(changes=2), None, ("archive", "dirty")),
        (_facts(unpushed=1), None, ("archive", "unpushed")),
    ],
    ids=["clean-proven", "clean-unproven", "clean-pr-open", "dirty", "unpushed"],
)
def test_a_finishing_row_skips_only_the_idle_window(
    facts: Facts, proof: Proof | None, verdict: tuple[str, str]
) -> None:
    fresh = replace(facts, activity=NOW - timedelta(minutes=1))
    assert _decide(facts=fresh, proof=proof).reason == "recent"
    d = _decide(finishing=True, facts=fresh, proof=proof)
    assert (d.action, d.reason) == verdict
    assert d.idle_since is not None and d.eligible_at is not None


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        ({"in_area": False, "facts": None}, "unknown"),
        ({"trusted": False, "facts": None}, "untrusted"),
        ({"live": True, "facts": None}, "live"),
        ({"copy": "bound", "facts": None}, "bot_chat"),
        ({"locked": True, "facts": None}, "locked"),
        ({"facts": None}, "unknown"),
        ({"facts": _facts(bytes=None)}, "unknown"),
        ({"facts": _facts(submodule=True)}, "submodule"),
        ({"facts": _facts(hidden=True)}, "hidden_changes"),
        ({"facts": _facts(branch="other")}, "branch_changed"),
        ({"facts": _facts(changes=1, untracked_max=MAX_UNTRACKED_FILE + 1)}, "large_untracked"),
    ],
)
def test_a_finishing_row_keeps_every_other_guard(kwargs: dict[str, Any], reason: str) -> None:
    d = _decide(finishing=True, **kwargs)
    assert (d.action, d.reason) == ("keep", reason)


def test_a_finishing_row_whose_folder_is_gone_removes_missing() -> None:
    d = _decide(finishing=True, present=False, facts=None, changed=NOW)  # no idle window
    assert (d.action, d.reason) == ("remove", "missing")


def test_a_released_copy_whose_folder_is_gone_removes_missing() -> None:
    d = _decide(copy="released", present=False, facts=None, changed=NOW)  # no idle window
    assert (d.action, d.reason) == ("remove", "missing")


OWN = replace(PROVEN, own_work=True)


def test_own_merged_work_skips_the_idle_window_and_nothing_else_does() -> None:
    fresh = _facts(activity=NOW - timedelta(minutes=1))
    assert _decide(facts=fresh, proof=OWN).reason == "merged"
    for proof in (
        PROVEN,  # whether it made commits is not known
        replace(PROVEN, own_work=False),
        replace(OWN, pr_open=True),
        replace(NOT_PROVEN, own_work=True),
        None,
    ):
        assert _decide(facts=fresh, proof=proof).reason == "recent"
    assert _decide(facts=replace(fresh, changes=1), proof=OWN).reason == "recent"


@pytest.mark.parametrize(
    ("fact", "reason"),
    [
        ({"submodule": True}, "submodule"),
        ({"embedded": True}, "embedded_repo"),
        ({"worktree_refs": True}, "worktree_refs"),
        ({"hidden": True}, "hidden_changes"),
        ({"unmerged": True}, "in_progress"),
        ({"branch": "other"}, "branch_changed"),
        ({"readable": False}, "unknown"),
        ({"bytes": None}, "unknown"),
    ],
)
def test_own_merged_work_inside_the_window_keeps_every_other_guard(
    fact: dict[str, Any], reason: str
) -> None:
    fresh = replace(_facts(activity=NOW - timedelta(minutes=1)), **fact)
    d = _decide(facts=fresh, proof=OWN)
    assert (d.action, d.reason) == ("keep", reason)


def test_a_gone_folder_settles_at_once_only_for_own_merged_work() -> None:
    just_now = NOW - timedelta(minutes=1)
    gone: dict[str, Any] = {"present": False, "facts": None, "changed": just_now}
    d = _decide(**gone, proof=OWN)
    assert (d.action, d.reason) == ("remove", "missing")
    for proof in (None, PROVEN, replace(OWN, pr_open=True)):
        assert _decide(**gone, proof=proof).reason == "recent"
