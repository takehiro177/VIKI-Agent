"""Tests for the picture's code lines: the worktree flags (conflict, merged, uncommitted, behind)
and the pull-request flags (checks failed, changes requested), each at its limit minus one and at
the limit, plus the order of every kind. Every time is a parameter, so nothing reads a clock. The
limits are written as numbers here on purpose: a changed constant must break a test."""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from typing import Any

import pytest

from tests.decision_loop.test_picture import (
    MONO,
    TODAY,
    WALL,
    card,
    flags,
    observation,
    pic,
    plan_of,
    terminal,
    vault_with,
    waiting,
    with_terminals,
)
from viki_agent.automation.brief import TaskItem
from viki_agent.automation.card_body import CardFacts
from viki_agent.automation.kanban import KanbanRead
from viki_agent.decision_loop import contracts, picture
from viki_agent.decision_loop.picture import Health, PullFacts, Readings, Tree, WorktreeLinks

UPDATED = WALL - timedelta(hours=1)


def tree(worktree_id: str = "w1", name: str = "feat-a", **changes: Any) -> Tree:
    return replace(Tree(worktree_id, "code-a", name, "ready"), **changes)


def links_with(*trees: Tree) -> WorktreeLinks:
    return WorktreeLinks(len(trees), {}, trees)


LINKS = links_with(tree())


def health(
    changes: int = 0,
    conflicts: int = 0,
    behind: int | None = 0,
    dirty_ago: float | None = None,
) -> Health:
    since = None if dirty_ago is None else MONO - dirty_ago
    return Health("code-a", changes, conflicts, behind, since)


def pull(**changes: Any) -> PullFacts:
    base = PullFacts("code-a", 12, "Neutral title", "OPEN", True, None, 0, 4, UPDATED)
    return replace(base, **changes)


def lines_of(readings: Readings, links: WorktreeLinks = LINKS) -> tuple[picture.PictureLine, ...]:
    return pic(links=links, readings=readings).lines


def healths(value: Health, worktree_id: str = "w1") -> Readings:
    return Readings(health={worktree_id: value})


def pulls(value: PullFacts, worktree_id: str = "w1", on: bool = True) -> Readings:
    return Readings(pulls={worktree_id: value}, pulls_on=on)


# ---- worktree flags ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("flag", "below", "at"),
    [
        pytest.param("conflict", healths(health()), healths(health(conflicts=1)), id="conflict-1"),
        pytest.param(
            "merged",
            pulls(pull(state="MERGED", head_matches=False)),
            pulls(pull(state="MERGED")),
            id="merged-head-matches",
        ),
        pytest.param(
            "uncommitted",
            healths(health(changes=3, dirty_ago=7199)),
            healths(health(changes=3, dirty_ago=7200)),
            id="uncommitted-7200s",
        ),
        pytest.param(
            "behind", healths(health(behind=9)), healths(health(behind=10)), id="behind-10"
        ),
    ],
)
def test_worktree_flags_at_their_limits(flag: str, below: Readings, at: Readings) -> None:
    assert lines_of(below) == ()
    assert flags(pic(links=LINKS, readings=at)) == [("w1", flag)]


def test_the_top_worktree_flag_follows_the_order() -> None:
    merged = pull(state="MERGED")
    both = Readings(
        health={"w1": health(conflicts=2, behind=30)}, pulls={"w1": merged}, pulls_on=True
    )
    assert flags(pic(links=LINKS, readings=both)) == [("w1", "conflict")]
    clean_and_behind = Readings(
        health={"w1": health(behind=30)}, pulls={"w1": merged}, pulls_on=True
    )
    assert flags(pic(links=LINKS, readings=clean_and_behind)) == [("w1", "merged")]
    dirty_and_behind = healths(health(changes=1, behind=30, dirty_ago=9000))
    assert flags(pic(links=LINKS, readings=dirty_and_behind)) == [("w1", "uncommitted")]
    fresh_and_behind = healths(health(changes=1, behind=30, dirty_ago=60))
    assert flags(pic(links=LINKS, readings=fresh_and_behind)) == [("w1", "behind")]


def test_worktree_lines_carry_their_numbers_action_source_and_time() -> None:
    expected = contracts.ActionSpec("open_code", "Open in Code", False, workspace_id="code-a")
    (conflict,) = lines_of(healths(health(conflicts=2)))
    assert conflict == picture.PictureLine(
        "worktree", "w1", "conflict", "feat-a", None, "git", expected, count=2
    )
    (dirty,) = lines_of(healths(health(changes=5, dirty_ago=7300)))
    assert dirty == picture.PictureLine(
        "worktree",
        "w1",
        "uncommitted",
        "feat-a",
        WALL - timedelta(seconds=7300),
        "git",
        expected,
        count=5,
    )
    (behind,) = lines_of(healths(health(behind=12)))
    assert (behind.flag, behind.count, behind.since, behind.source) == ("behind", 12, None, "git")
    (merged,) = lines_of(pulls(pull(state="MERGED", number=31)))
    assert merged == picture.PictureLine(
        "worktree", "w1", "merged", "feat-a", UPDATED, "github", expected, number=31
    )


def test_a_worktree_line_opens_its_own_folder() -> None:
    other = links_with(tree("w2", "feat-b", workspace_id="code-b"))
    (line,) = lines_of(healths(health(conflicts=1), "w2"), other)
    assert line.action == contracts.ActionSpec(
        "open_code", "Open in Code", False, workspace_id="code-b"
    )


@pytest.mark.parametrize(
    "readings",
    [
        pytest.param(pulls(pull(state="OPEN")), id="open"),
        pytest.param(pulls(pull(state="CLOSED")), id="closed"),
        pytest.param(pulls(pull(state="MERGED", head_matches=False)), id="other-head"),
        pytest.param(pulls(pull(state="MERGED"), on=False), id="switch-off"),
        pytest.param(
            Readings(
                health={"w1": health(changes=2, dirty_ago=60)},
                pulls={"w1": pull(state="MERGED")},
                pulls_on=True,
            ),
            id="changes-left",
        ),
    ],
)
def test_a_pull_request_that_is_not_merged_into_a_clean_tree_does_not_say_merged(
    readings: Readings,
) -> None:
    assert [line for line in lines_of(readings) if line.flag == "merged"] == []


def test_a_merged_pull_request_needs_no_git_reading() -> None:
    assert flags(pic(links=LINKS, readings=pulls(pull(state="MERGED")))) == [("w1", "merged")]


@pytest.mark.parametrize(
    "readings",
    [
        pytest.param(healths(health(changes=3, dirty_ago=None)), id="unknown-dirty-time"),
        pytest.param(healths(health(behind=None)), id="unknown-behind"),
        pytest.param(healths(health(), "w-other"), id="another-tree"),
        pytest.param(Readings(), id="nothing-read"),
    ],
)
def test_a_reading_that_cannot_flag_makes_no_worktree_line(readings: Readings) -> None:
    assert lines_of(readings) == ()


def test_only_ready_trees_are_flagged() -> None:
    links = links_with(tree("w1", "feat-a", state="creating"), tree("w2", "feat-b"))
    readings = Readings(health={"w1": health(conflicts=1), "w2": health(conflicts=1)})
    assert [line.key for line in lines_of(readings, links)] == ["w2"]


def test_worktree_lines_are_oldest_first_unknown_times_last() -> None:
    links = links_with(tree("w1", "a"), tree("w2", "b"), tree("w3", "c"), tree("w4", "d"))
    readings = Readings(
        health={
            "w1": health(behind=20),
            "w2": health(changes=1, dirty_ago=8000),
            "w3": health(changes=1, dirty_ago=9000),
            "w4": health(conflicts=1),
        }
    )
    assert [line.key for line in lines_of(readings, links)] == ["w3", "w2", "w1", "w4"]


# ---- pull-request flags -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("flag", "below", "at"),
    [
        pytest.param("checks_failed", pull(failed=0), pull(failed=1), id="checks-failed-1"),
        pytest.param(
            "changes_requested",
            pull(review="APPROVED"),
            pull(review="CHANGES_REQUESTED"),
            id="changes-requested",
        ),
    ],
)
def test_pull_flags(flag: str, below: PullFacts, at: PullFacts) -> None:
    assert lines_of(pulls(below)) == ()
    assert [(line.kind, line.key, line.flag) for line in lines_of(pulls(at))] == [
        ("pull", "w1", flag)
    ]


def test_a_pull_line_carries_its_title_number_counts_worktree_action_and_time() -> None:
    (failed,) = lines_of(pulls(pull(failed=2, checks=5, number=44, review="CHANGES_REQUESTED")))
    assert failed == picture.PictureLine(
        "pull",
        "w1",
        "checks_failed",
        "Neutral title",
        UPDATED,
        "github",
        contracts.ActionSpec("open_code", "Open in Code", False, workspace_id="code-a"),
        worktree="feat-a",
        count=2,
        total=5,
        number=44,
    )
    (asked,) = lines_of(pulls(pull(review="CHANGES_REQUESTED")))
    assert (asked.flag, asked.count, asked.total, asked.number) == (
        "changes_requested",
        None,
        None,
        12,
    )
    (loose,) = lines_of(pulls(pull(failed=1), "w-gone"))
    assert (loose.key, loose.worktree) == ("w-gone", None)


@pytest.mark.parametrize("state", ["CLOSED", "MERGED"])
def test_only_open_pull_requests_are_flagged(state: str) -> None:
    lines = lines_of(pulls(pull(state=state, failed=3, review="CHANGES_REQUESTED")))
    assert [line.kind for line in lines] == (["worktree"] if state == "MERGED" else [])


def test_pull_lines_and_the_pull_count_follow_the_switch() -> None:
    readings = pulls(pull(failed=1))
    assert pic(links=LINKS, readings=readings).counts["pulls"] == 1
    off = pic(links=LINKS, readings=pulls(pull(failed=1), on=False))
    assert off.lines == ()
    assert off.counts["pulls"] == 0


def test_the_pull_count_is_of_open_pull_requests_whether_or_not_flagged() -> None:
    readings = Readings(
        pulls={
            "w1": pull(),
            "w2": pull(state="MERGED"),
            "w3": pull(state="CLOSED"),
            "w4": pull(failed=1),
        },
        pulls_on=True,
    )
    result = pic(readings=readings)
    assert result.counts["pulls"] == 2
    assert [line.key for line in result.lines] == ["w4"]


def test_pull_lines_are_oldest_first_unknown_times_last() -> None:
    readings = Readings(
        pulls={
            "w1": pull(failed=1, updated=UPDATED),
            "w2": pull(failed=1, updated=UPDATED - timedelta(hours=3)),
            "w3": pull(failed=1, updated=None),
            "w4": pull(failed=1, updated=UPDATED),
        },
        pulls_on=True,
    )
    assert [line.key for line in lines_of(readings)] == ["w2", "w1", "w4", "w3"]


# ---- order and caps ---------------------------------------------------------------------------


def test_lines_come_in_the_kind_order() -> None:
    links = links_with(tree("w1", "feat-a"), tree("w2", "feat-b"))
    readings = Readings(
        health={"w1": health(conflicts=1)},
        pulls={"w2": pull(failed=1)},
        pulls_on=True,
        cards={"kanban/a.md": CardFacts(True, "Which one?", None, None, None)},
        terminals=(terminal("t1", "failed"),),
        terminal_count=1,
    )
    obs = observation(
        kanban=KanbanRead((card("kanban/a.md", "blocked"),), (), True),
        checks=contracts.CheckLook((contracts.CheckFolder("code-a", "alpha", "h1", "failed"),)),
        vault=vault_with(TaskItem("t/tasks.md", 3, "Do it", TODAY - timedelta(days=1))),
    )
    result = pic(
        (waiting(700),), obs=obs, links=links, readings=readings, plan=plan_of(five_hour=0.9)
    )
    assert [line.kind for line in result.lines] == list(picture.KINDS)
    assert {line.source for line in result.lines} == set(picture.SOURCES)
    for line in result.lines:
        assert line.flag in picture.FLAGS[line.kind]
    assert result.counts == {
        "chats": 1,
        "terminals": 1,
        "worktrees": 2,
        "pulls": 1,
        "cards": 1,
        "checks": 1,
        "approvals": 0,
        "tasks": 1,
    }


def test_each_new_kind_is_cut_to_five_lines() -> None:
    names = [f"w{n}" for n in range(8)]
    links = links_with(*(tree(name, f"feat-{name}") for name in names))
    readings = Readings(
        health={name: health(conflicts=1) for name in names},
        pulls={name: pull(failed=1) for name in names},
        pulls_on=True,
        terminals=tuple(terminal(f"t{n}", "failed") for n in range(8)),
        terminal_count=8,
    )
    result = pic(links=links, readings=readings)
    kinds = [line.kind for line in result.lines]
    assert [kinds.count(kind) for kind in ("terminal", "pull", "worktree")] == [5, 5, 5]
    assert result.counts["terminals"] == 8
    assert result.counts["pulls"] == 8
    assert result.counts["worktrees"] == 8


def test_no_readings_leave_the_slice_one_picture_unchanged() -> None:
    plain = pic((waiting(700),), links=LINKS)
    assert plain == pic((waiting(700),), links=LINKS, readings=Readings(), plan=None)
    assert [line.kind for line in plain.lines] == ["chat"]
    assert pic(readings=with_terminals()).lines == ()
