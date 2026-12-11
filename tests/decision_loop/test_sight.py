"""Tests for the sight: the health and pull reads it starts as jobs, one per source at a time, held
by a manual `start` until the test resolves them; the reasons and TTLs on an injected `mono`; the
errors it keeps; the pull switch; the terminal sample; the card memo it delegates to; and
`close`. The limits are written as numbers here on purpose: a changed constant must break a test.
"""

from __future__ import annotations

import asyncio
import gc
import threading
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

import pytest

from tests.decision_loop.test_picture import MONO, chat
from viki_agent.automation.card_body import CardFacts
from viki_agent.automation.kanban import Card
from viki_agent.code.code_files import CodeError
from viki_agent.code.pulls import Check, ProjectRow, Pull, PullStatus
from viki_agent.code.terminal_live import TerminalRow
from viki_agent.decision_loop.card_reads import CardReads
from viki_agent.decision_loop.picture import (
    ChatFacts,
    Health,
    PullFacts,
    Readings,
    TerminalFacts,
    Tree,
    WorktreeLinks,
)
from viki_agent.decision_loop.sight import HEALTH_TTL_S, PULL_TTL_S, Sight

FOLDER = "ws-code"
OTHER = "ws-other"
UPDATED = "2026-12-09T11:00:00Z"
CARD_TIME = datetime(2026, 12, 9, 9, 0, tzinfo=UTC)
LINKS = WorktreeLinks(
    2,
    {"c1": "feat-a", "c2": "feat-b"},
    (Tree("w1", FOLDER, "feat-a", "ready"), Tree("w2", FOLDER, "feat-b", "ready")),
    {"c1": "w1", "c2": "w2"},
)


class Jobs:
    """A `start` that holds each job until the test runs it: `run` calls the work on the test's
    own thread and settles its future with the result or the exception."""

    def __init__(self) -> None:
        self.held: list[tuple[Callable[[], Any], asyncio.Future[Any]]] = []

    def __call__[T](self, work: Callable[[], T], /) -> asyncio.Future[T]:
        future: asyncio.Future[T] = asyncio.get_running_loop().create_future()
        self.held.append((work, future))
        return future

    def run(self, index: int = 0) -> None:
        work, future = self.held.pop(index)
        try:
            future.set_result(work())
        except Exception as exc:
            future.set_exception(exc)


def row(worktree_id: str = "w1", **changes: Any) -> dict[str, Any]:
    """One `CodeHealth.read` worktree row."""
    found: dict[str, Any] = {
        "worktree_id": worktree_id,
        "branch": "feat-a",
        "head_oid": "a" * 40,
        "changes": 0,
        "truncated": False,
        "conflicts": 0,
        "operation": None,
        "base_ahead": 0,
        "base_behind": 0,
        "remote": {"name": None, "state": "none", "ahead": None, "behind": None},
    }
    return found | changes


class HealthReads:
    """A `CodeHealth.read` stand-in: `rows` by worktree id (a clean row otherwise), or `error`."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.rows: dict[str, dict[str, Any]] = {}
        self.error: Exception | None = None

    def __call__(self, workspace_id: str, worktree_id: str) -> Mapping[str, Any]:
        self.calls.append((workspace_id, worktree_id))
        if self.error is not None:
            raise self.error
        found = self.rows.get(worktree_id, row(worktree_id))
        return {"workspace_id": workspace_id, "base": None, "main": None, "worktrees": [found]}


def pull(number: int = 7, **changes: Any) -> Pull:
    base = Pull(
        number=number,
        title="Add the feature",
        url=f"https://github.com/owner-a/repo-a/pull/{number}",
        state="OPEN",
        is_draft=False,
        review_decision="CHANGES_REQUESTED",
        head_ref_name="feat-a",
        head_ref_oid="a" * 40,
        updated_at=UPDATED,
        checks=(
            Check("lint", "check_run", "COMPLETED", "FAILURE", None),
            Check("unit", "check_run", "COMPLETED", "TIMED_OUT", None),
            Check("build", "check_run", "COMPLETED", "SUCCESS", None),
        ),
    )
    return replace(base, **changes)


class PullReads:
    """A `PullReader.project` stand-in: `rows` for every folder, or `error`."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.rows: tuple[ProjectRow, ...] = (
            ProjectRow("w1", PullStatus(pull(), (), True, None), None),
        )
        self.error: Exception | None = None

    def __call__(self, workspace_id: str) -> Sequence[ProjectRow]:
        self.calls.append(workspace_id)
        if self.error is not None:
            raise self.error
        return self.rows


def terminal(terminal_id: str = "t1", **changes: Any) -> TerminalRow:
    base = TerminalRow(
        terminal_id=terminal_id,
        workspace_id=FOLDER,
        worktree_id="w1",
        agent="shell",
        label="Shell 1",
        title="untrusted title",
        activity="working",
        failed=False,
        exit_code=None,
        ended=False,
        created_at="2026-12-09T10:00:00Z",
        cols=80,
        rows=24,
    )
    return replace(base, **changes)


def sight_with(
    jobs: Jobs, health: HealthReads | None = None, pulls: PullReads | None = None
) -> Sight:
    return Sight(health=health, pulls=pulls, start=jobs)


def step(
    sight: Sight,
    *,
    mono: float = MONO,
    chats: Sequence[ChatFacts] = (),
    links: WorktreeLinks = LINKS,
    pulls_on: bool = False,
    terminals_on: bool = False,
) -> Readings:
    return sight.step(
        mono=mono,
        chats=chats,
        links=links,
        pulls_on=pulls_on,
        terminals_on=terminals_on,
        cards={},
    )


def test_the_limits() -> None:
    assert HEALTH_TTL_S == 1800.0
    assert PULL_TTL_S == 600.0


async def test_no_reason_starts_no_health_read() -> None:
    jobs, health = Jobs(), HealthReads()
    sight = sight_with(jobs, health)
    no_reason = [
        (),
        [chat("c9")],  # tied to no tree
        [chat("c1", closed=True)],  # tied, closed and never ended a turn
    ]
    for chats in no_reason:
        step(sight, chats=chats)
    not_ready = WorktreeLinks(1, {}, (Tree("w1", FOLDER, "feat-a", "creating"),), {"c1": "w1"})
    step(sight, chats=[chat("c1")], links=not_ready)
    assert jobs.held == []
    assert health.calls == []


async def test_health_reasons_and_ttl() -> None:
    jobs, health = Jobs(), HealthReads()
    health.rows["w1"] = row(changes=2)
    sight = sight_with(jobs, health)
    open_chat = chat("c1")

    step(sight, chats=[open_chat])
    jobs.run()
    assert health.calls == [(FOLDER, "w1")]
    read = step(sight, mono=MONO + 1, chats=[open_chat])
    assert read.health == {"w1": Health(FOLDER, 2, 0, 0, MONO)}
    assert jobs.held == []

    # Fresh one second before the TTL: shown, not read again.
    read = step(sight, mono=MONO + 1799, chats=[open_chat])
    assert set(read.health) == {"w1"}
    assert jobs.held == []
    # At the TTL: hidden, and due again while the chat is open.
    read = step(sight, mono=MONO + 1800, chats=[open_chat])
    assert read.health == {}
    assert len(jobs.held) == 1
    jobs.run()
    step(sight, mono=MONO + 1801, chats=[open_chat])

    # A turn that ended before the last read began is no reason; one after it is.
    ended_before = chat("c1", turn_ended=MONO + 1799, closed=True)
    step(sight, mono=MONO + 1900, chats=[ended_before])
    assert jobs.held == []
    ended_after = chat("c1", turn_ended=MONO + 1850, closed=True)
    step(sight, mono=MONO + 1900, chats=[ended_after])
    assert len(jobs.held) == 1
    assert len(health.calls) == 2


async def test_a_closed_chat_is_no_ttl_reason() -> None:
    jobs, health = Jobs(), HealthReads()
    sight = sight_with(jobs, health)
    step(sight, chats=[chat("c1", turn_ended=MONO - 1, closed=True)])
    jobs.run()
    step(sight, mono=MONO + 1, chats=[chat("c1", turn_ended=MONO - 1, closed=True)])
    step(sight, mono=MONO + 5000, chats=[chat("c1", turn_ended=MONO - 1, closed=True)])
    assert jobs.held == []
    assert health.calls == [(FOLDER, "w1")]


async def test_never_read_trees_first_then_the_oldest_read() -> None:
    jobs, health = Jobs(), HealthReads()
    sight = sight_with(jobs, health)
    both = [chat("c1"), chat("c2")]
    step(sight, chats=both)
    jobs.run()
    step(sight, mono=MONO + 10, chats=both)
    jobs.run()
    assert health.calls == [(FOLDER, "w1"), (FOLDER, "w2")]
    # Both stale and both open: the one read first goes first.
    step(sight, mono=MONO + 5000, chats=both)
    jobs.run()
    assert health.calls[-1] == (FOLDER, "w1")


async def test_one_read_per_source_at_a_time() -> None:
    jobs, health, pulls = Jobs(), HealthReads(), PullReads()
    links = WorktreeLinks(
        3,
        {},
        (*LINKS.trees, Tree("w3", OTHER, "feat-c", "ready")),
        {"c1": "w1", "c2": "w2"},
    )
    sight = sight_with(jobs, health, pulls)
    both = [chat("c1"), chat("c2")]

    step(sight, chats=both, links=links, pulls_on=True)
    assert len(jobs.held) == 2  # one health read and one pull read
    for later in range(1, 4):
        step(sight, mono=MONO + later, chats=both, links=links, pulls_on=True)
    assert len(jobs.held) == 2

    jobs.run(0)  # the health read of w1
    step(sight, mono=MONO + 5, chats=both, links=links, pulls_on=True)
    assert len(jobs.held) == 2  # w2's health read; the pull read still holds its source
    for _ in range(2):
        jobs.run(0)
    step(sight, mono=MONO + 6, chats=both, links=links, pulls_on=True)
    assert len(jobs.held) == 1  # the other folder's pull read; both trees are read
    jobs.run(0)
    assert sorted(health.calls) == [(FOLDER, "w1"), (FOLDER, "w2")]
    assert sorted(pulls.calls) == [FOLDER, OTHER]


async def test_pull_ttl() -> None:
    jobs, pulls = Jobs(), PullReads()
    sight = sight_with(jobs, pulls=pulls)
    step(sight, pulls_on=True)
    jobs.run()
    read = step(sight, mono=MONO + 1, pulls_on=True)
    assert set(read.pulls) == {"w1"}
    step(sight, mono=MONO + 599, pulls_on=True)
    assert jobs.held == []
    step(sight, mono=MONO + 600, pulls_on=True)
    assert len(jobs.held) == 1
    assert pulls.calls == [FOLDER]


async def test_pulls_off_starts_nothing_and_drops_readings() -> None:
    jobs, health, pulls = Jobs(), HealthReads(), PullReads()
    sight = sight_with(jobs, health, pulls)
    # A git reason (an open tied chat) starts a health read but never a pull read.
    read = step(sight, chats=[chat("c1")])
    assert len(jobs.held) == 1
    jobs.run()
    assert pulls.calls == []
    assert read.pulls_on is False

    step(sight, mono=MONO + 1, pulls_on=True)
    jobs.run()
    read = step(sight, mono=MONO + 2, pulls_on=True)
    assert set(read.pulls) == {"w1"}
    assert read.pulls_on is True

    read = step(sight, mono=MONO + 3)
    assert read.pulls == {}
    assert read.pulls_on is False
    # The reading went with the switch: on again, the folder is read again at once.
    step(sight, mono=MONO + 4, pulls_on=True)
    assert len(jobs.held) == 1

    # A result that lands after the switch went off is dropped, even when it is on again.
    step(sight, mono=MONO + 5)
    jobs.run()
    read = step(sight, mono=MONO + 6, pulls_on=True)
    assert read.pulls == {}
    assert len(jobs.held) == 1  # read again, as never read
    assert len(pulls.calls) == 2


async def test_a_busy_gh_read_is_not_started_again_before_the_ttl() -> None:
    # Never read: five passes with `gh` busy run the read (and its git work) once.
    jobs, pulls = Jobs(), PullReads()
    pulls.error = CodeError("overloaded")
    sight = sight_with(jobs, pulls=pulls)
    for later in range(5):
        step(sight, mono=MONO + later, pulls_on=True)
        if jobs.held:
            jobs.run()
    assert pulls.calls == [FOLDER]

    # Read once, then busy: the earlier facts stay and the next read is a TTL after the busy one.
    jobs, pulls = Jobs(), PullReads()
    sight = sight_with(jobs, pulls=pulls)
    step(sight, pulls_on=True)
    jobs.run()
    pulls.error = CodeError("overloaded")
    step(sight, mono=MONO + 600, pulls_on=True)
    jobs.run()
    for later in (601, 900, 1199):
        read = step(sight, mono=MONO + later, pulls_on=True)
        assert set(read.pulls) == {"w1"}
        assert jobs.held == []
    pulls.error = None
    step(sight, mono=MONO + 1200, pulls_on=True)
    assert len(jobs.held) == 1
    assert pulls.calls == [FOLDER, FOLDER]


async def test_an_untrusted_folders_error_is_read_once_per_ttl() -> None:
    jobs, pulls = Jobs(), PullReads()
    pulls.error = CodeError("trust_required")
    sight = sight_with(jobs, pulls=pulls)
    step(sight, pulls_on=True)
    jobs.run()
    for later in (1, 300, 599):
        read = step(sight, mono=MONO + later, pulls_on=True)
        assert read.pulls == {}
    assert jobs.held == []
    step(sight, mono=MONO + 600, pulls_on=True)
    assert len(jobs.held) == 1
    assert pulls.calls == [FOLDER]


@pytest.mark.parametrize(
    "answer",
    [
        CodeError("trust_required"),
        OSError("gone"),
        {"worktrees": [row(error="git_failed")]},
        {"worktrees": [row(changes="2")]},
        {"worktrees": [row(changes=True)]},
        {"worktrees": [row(base_behind=1.5)]},
        {"worktrees": [row("w9")]},
        {"worktrees": None},
        [],
    ],
    ids=[
        "trust",
        "os-error",
        "row-error",
        "text-count",
        "bool-count",
        "float-behind",
        "other-row",
        "no-rows",
        "not-a-mapping",
    ],
)
async def test_a_health_error_waits_for_a_reason_or_the_ttl(answer: object) -> None:
    jobs = Jobs()

    def health(workspace_id: str, worktree_id: str) -> Any:
        if isinstance(answer, Exception):
            raise answer
        return answer

    sight = Sight(health=health, start=jobs)
    step(sight, chats=[chat("c1")])
    jobs.run()
    read = step(sight, mono=MONO + 1, chats=[chat("c1")])
    assert read.health == {}
    step(sight, mono=MONO + 1799, chats=[chat("c1")])
    assert jobs.held == []
    step(sight, mono=MONO + 1000, chats=[chat("c1", turn_ended=MONO + 1)])
    assert len(jobs.held) == 1


async def test_dirty_since_carries_while_changes_stay() -> None:
    jobs, health = Jobs(), HealthReads()
    sight = sight_with(jobs, health)

    def read_at(mono: float, changes: int) -> Health:
        health.rows["w1"] = row(changes=changes)
        step(sight, mono=mono, chats=[chat("c1", turn_ended=mono - 0.5)])
        jobs.run()
        return step(sight, mono=mono + 0.25).health["w1"]

    assert read_at(MONO, 2).dirty_since == MONO
    assert read_at(MONO + 100, 3).dirty_since == MONO
    assert read_at(MONO + 200, 0).dirty_since is None
    assert read_at(MONO + 300, 1).dirty_since == MONO + 300


async def test_a_failed_read_keeps_the_dirty_clock() -> None:
    jobs, health = Jobs(), HealthReads()
    sight = sight_with(jobs, health)
    health.rows["w1"] = row(changes=2)

    def read_at(mono: float) -> Readings:
        step(sight, mono=mono, chats=[chat("c1", turn_ended=mono - 0.5)])
        jobs.run()
        return step(sight, mono=mono + 0.25)

    assert read_at(MONO).health["w1"].dirty_since == MONO
    health.error = CodeError("git_timeout")
    assert read_at(MONO + 3600).health == {}
    health.error = None
    assert read_at(MONO + 3700).health["w1"].dirty_since == MONO
    # A clean reading ends the clock, even with a failed read before it.
    health.error = CodeError("git_timeout")
    read_at(MONO + 3800)
    health.error = None
    health.rows["w1"] = row(changes=0)
    assert read_at(MONO + 3900).health["w1"].dirty_since is None
    health.rows["w1"] = row(changes=1)
    assert read_at(MONO + 4000).health["w1"].dirty_since == MONO + 4000


async def test_pull_facts_map_each_row_with_a_pull_and_prune_to_ready_trees() -> None:
    jobs, pulls = Jobs(), PullReads()
    pulls.rows = (
        ProjectRow("w1", PullStatus(pull(), (), True, None), None),
        ProjectRow(
            "w2",
            PullStatus(pull(9, checks=(), review_decision=None, updated_at=None), (), False, None),
            None,
        ),
        ProjectRow("w3", PullStatus(pull(11), (), True, None), None),  # not a ready tree here
        ProjectRow("w4", PullStatus(None, (), False, None), None),
        ProjectRow("w5", None, "not_github"),
    )
    sight = sight_with(jobs, pulls=pulls)
    step(sight, pulls_on=True)
    jobs.run()
    read = step(sight, mono=MONO + 1, pulls_on=True)
    assert read.pulls == {
        "w1": PullFacts(
            FOLDER,
            7,
            "Add the feature",
            "OPEN",
            True,
            "CHANGES_REQUESTED",
            2,
            3,
            datetime(2026, 12, 9, 11, 0, tzinfo=UTC),
        ),
        "w2": PullFacts(FOLDER, 9, "Add the feature", "OPEN", False, None, 0, 0, None),
    }
    # The folder leaves the links: its reading goes, and it is read again when it is back.
    assert step(sight, mono=MONO + 2, links=WorktreeLinks(0, {}), pulls_on=True).pulls == {}
    step(sight, mono=MONO + 3, pulls_on=True)
    assert len(jobs.held) == 1


async def test_a_tree_that_is_no_longer_ready_leaves_the_health_readings() -> None:
    jobs, health = Jobs(), HealthReads()
    sight = sight_with(jobs, health)
    step(sight, chats=[chat("c1")])
    jobs.run()
    assert set(step(sight, mono=MONO + 1).health) == {"w1"}
    removing = WorktreeLinks(1, {}, (Tree("w1", FOLDER, "feat-a", "removing"),), {})
    assert step(sight, mono=MONO + 2, links=removing).health == {}
    assert step(sight, mono=MONO + 3).health == {}


async def test_terminals_are_sampled_with_their_first_seen_time() -> None:
    rows = [
        terminal("t1", activity="waiting"),
        terminal("t2", ended=True, failed=True, exit_code=1),
        terminal("t3", activity="waiting", ended=True),
        terminal("t4"),
    ]
    sight = Sight(terminals=lambda: rows, start=Jobs())
    read = step(sight, terminals_on=True)
    assert read.terminal_count == 4
    assert read.terminals == (
        TerminalFacts("t1", FOLDER, "w1", "Shell 1", "waiting", MONO),
        TerminalFacts("t2", FOLDER, "w1", "Shell 1", "failed", MONO),
    )
    read = step(sight, mono=MONO + 50, terminals_on=True)
    assert [t.since for t in read.terminals] == [MONO, MONO]

    rows[0] = terminal("t1", ended=True, failed=True)  # a new flag starts its own time
    read = step(sight, mono=MONO + 60, terminals_on=True)
    assert [(t.terminal_id, t.flag, t.since) for t in read.terminals] == [
        ("t1", "failed", MONO + 60),
        ("t2", "failed", MONO),
    ]

    read = step(sight, mono=MONO + 70)
    assert (read.terminals, read.terminal_count) == ((), 0)
    read = step(sight, mono=MONO + 80, terminals_on=True)
    assert {t.since for t in read.terminals} == {MONO + 80}


async def test_cards_delegate_to_the_memo() -> None:
    bare = Sight(start=Jobs())
    waiting = [Card(ref="kanban/a.md", title="a", status="review", tags=(), changed=CARD_TIME)]
    assert bare.cards_due("scope-one", waiting) == ()
    assert bare.read_cards("scope-one", (("kanban/a.md", CARD_TIME),)) == {}
    assert step(bare).cards == {}

    memo = CardReads(lambda scope, ref: "## Needs you\nShip it today?\n- A. Yes: now\n")
    sight = Sight(cards=memo, start=Jobs())
    due = sight.cards_due("scope-one", waiting)
    assert due == (("kanban/a.md", CARD_TIME),)
    found = sight.read_cards("scope-one", due)
    read = sight.step(
        mono=MONO, chats=(), links=LINKS, pulls_on=False, terminals_on=False, cards=found
    )
    facts = CardFacts(asks=True, question="Ship it today?", done=None, total=None, verdict=None)
    assert read.cards == {"kanban/a.md": facts}
    assert sight.cards_due("scope-one", waiting) == ()


async def test_close() -> None:
    jobs, health, pulls = Jobs(), HealthReads(), PullReads()
    sight = sight_with(jobs, health, pulls)
    step(sight, chats=[chat("c1")], pulls_on=True)
    futures = [future for _, future in jobs.held]
    assert len(futures) == 2

    sight.close()
    assert all(future.cancelled() for future in futures)
    await sight.settle()
    step(sight, mono=MONO + 5000, chats=[chat("c1", turn_ended=MONO + 1)], pulls_on=True)
    assert len(jobs.held) == 2  # the two from before the close; nothing new
    assert health.calls == [] and pulls.calls == []


async def test_a_failed_job_never_harvested_leaves_no_unretrieved_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    jobs, health = Jobs(), HealthReads()
    health.error = OSError("gone")
    sight = sight_with(jobs, health)
    step(sight, chats=[chat("c1")])
    _, future = jobs.held[0]
    jobs.run()
    await asyncio.sleep(0)  # one loop turn, so the done callback runs
    health.error = None  # its traceback holds the future
    del future, sight
    gc.collect()
    assert "never retrieved" not in caplog.text


async def test_in_thread_runs_a_read_on_a_worker_thread() -> None:
    threads: list[int] = []

    def health(workspace_id: str, worktree_id: str) -> Mapping[str, Any]:
        threads.append(threading.get_ident())
        return {"worktrees": [row()]}

    sight = Sight(health=health)
    step(sight, chats=[chat("c1")])
    await sight.settle()
    read = step(sight, mono=MONO + 1, chats=[chat("c1")])
    assert set(read.health) == {"w1"}
    assert threads and threads[0] != threading.get_ident()
