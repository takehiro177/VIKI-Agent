"""Card-run watch: bound runs end once quiet or closed and reopen on a new turn, thread ends wait
for the settle, a claim that starts no turn ends, routine bindings wait for their session's first
turn, app start ends live rows, and each store change notifies its workspace."""

from __future__ import annotations

import asyncio
import logging
import sqlite3
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from viki_agent.automation.kanban import card_key
from viki_agent.automation.routines import stamp
from viki_agent.messaging import card_runs
from viki_agent.messaging.card_run_watch import MAX_FOLDS, MAX_PENDING, CardRunWatch
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore

HANG_GUARD_S = 10.0  # a guard on writes that land in milliseconds, not a work bound
TINY_S = 0.01  # a settle or claim-start timer short enough to wait for
STAMP = stamp(datetime(2026, 11, 29, tzinfo=UTC))
WORKSPACE = str(uuid.uuid4())
REF = "kanban/card.md"
LIVE = ("live", None)
ENDED = ("ended", STAMP)
DATA: dict[str, dict[str, Any]] = {
    "turn.started": {"turn_id": "t"},
    "turn.done": {"status": "success"},
    "background.changed": {"agents": 0},
    "session.closed": {"reason": "requested"},
}


def _id() -> str:
    return str(uuid.uuid4())


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


class Notes:
    """The watch's notify: each workspace id it was called with, in order."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.changed = asyncio.Event()

    def __call__(self, workspace_id: str) -> None:
        self.calls.append(workspace_id)
        self.changed.set()

    async def until(self, count: int) -> None:
        """Wait for the count-th call; the guard only catches a hang."""
        async with asyncio.timeout(HANG_GUARD_S):
            while len(self.calls) < count:
                self.changed.clear()
                await self.changed.wait()


def make(
    store: SessionStore, *, settle_s: float = 10.0, claim_start_s: float = 120.0
) -> tuple[CardRunWatch, Notes]:
    notes = Notes()
    watch = CardRunWatch(
        store, notify=notes, now=lambda: STAMP, settle_s=settle_s, claim_start_s=claim_start_s
    )
    return watch, notes


def seed(
    store: SessionStore,
    *,
    kind: str = "task",
    ref: str = REF,
    workspace_id: str = WORKSPACE,
    state: str = "live",
    session_id: str | None = None,
) -> tuple[str, str]:
    """A card_runs row as its binder leaves it, written straight through SQLite: (run, session)."""
    run_id, session_id = _id(), session_id or _id()
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO card_runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                run_id,
                workspace_id,
                _id(),
                session_id,
                _id() if kind == "thread" else None,
                card_key(workspace_id, ref),
                ref,
                kind,
                "a" * 64 if kind in ("check", "fix") else None,
                state,
                STAMP,
                None if state == "live" else STAMP,
            ),
        )
    return run_id, session_id


def add_bot(store: SessionStore) -> tuple[str, str]:
    """A Bot row: (its profile id, its workspace id)."""
    profile_id, workspace_id = _id(), _id()
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO bots (bot_id,profile_id,workspace_id,chat_session_id,request_hash,"
            "state_revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
            (_id(), profile_id, workspace_id, _id(), "a" * 64, 1, STAMP, STAMP),
        )
    return profile_id, workspace_id


def row(store: SessionStore, run_id: str) -> tuple[str, str | None]:
    with store._connection() as connection:
        state, ended_at = connection.execute(
            "SELECT state,ended_at FROM card_runs WHERE run_id=?", (run_id,)
        ).fetchone()
    return state, ended_at


def runs_of(store: SessionStore, session_id: str) -> list[tuple[str, str]]:
    with store._connection() as connection:
        rows = connection.execute(
            "SELECT kind,state FROM card_runs WHERE session_id=?", (session_id,)
        ).fetchall()
    return [(kind, state) for kind, state in rows]


def envelope(kind: str, **data: Any) -> dict[str, Any]:
    return {"v": 2, "type": kind, "session_id": "", "seq": 1, "generation": "", "data": data}


def feed(watch: CardRunWatch, session_id: str, *kinds: str) -> None:
    """Observe each kind with plain data: a successful turn, no background agent."""
    for kind in kinds:
        watch.observe(session_id, envelope(kind, **DATA.get(kind, {})))


def steer(watch: CardRunWatch, session_id: str, outcome: str | None) -> None:
    """A steer waits (`None`), or ends with `outcome`."""
    if outcome is None:
        watch.observe(session_id, envelope("steer.pending", steer_id="s1", text=""))
    else:
        watch.observe(session_id, envelope("steer.ended", steer_id="s1", outcome=outcome))


async def drained(watch: CardRunWatch) -> None:
    """Let every write the watch has queued finish; its timers keep waiting. A finished task
    can sit in the set until its discard callback runs, and gathering only finished tasks never
    yields to let it, so only unfinished ones are awaited."""
    async with asyncio.timeout(HANG_GUARD_S):
        while running := [task for task in watch._tasks if not task.done()]:
            await asyncio.gather(*running)


def timer(watch: CardRunWatch, session_id: str) -> asyncio.TimerHandle:
    run = watch._sessions[session_id].run
    assert run is not None and run.timer is not None
    return run.timer


def spy_set_live(monkeypatch: pytest.MonkeyPatch) -> list[bool]:
    """Each state the watch writes, in order; the writes still happen."""
    calls: list[bool] = []
    set_live = card_runs.set_live

    def spy(connection: sqlite3.Connection, run_id: str, live: bool, now: str) -> bool:
        calls.append(live)
        return set_live(connection, run_id, live, now)

    monkeypatch.setattr(card_runs, "set_live", spy)
    return calls


# --- ends, settles and reopens


async def test_a_task_run_ends_at_once_when_its_session_is_quiet_after_a_turn(
    store: SessionStore,
) -> None:
    run_id, session = seed(store)
    watch, notes = make(store)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    feed(watch, session, "turn.started")
    watch.observe(session, envelope("background.changed", agents=1))
    feed(watch, session, "turn.done")  # an agent still runs in the background
    steer(watch, session, None)
    feed(watch, session, "background.changed")  # a steer still waits
    await drained(watch)
    assert row(store, run_id) == LIVE
    steer(watch, session, "dropped")
    await notes.until(2)
    assert row(store, run_id) == ENDED
    assert notes.calls == [WORKSPACE, WORKSPACE]  # tracked, then ended


async def test_a_thread_end_waits_for_settle_and_is_cancelled_by_a_new_turn(
    store: SessionStore,
) -> None:
    run_id, session = seed(store, kind="thread")
    watch, notes = make(store, settle_s=TINY_S)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="thread")
    feed(watch, session, "turn.started", "turn.done")
    await drained(watch)
    assert row(store, run_id) == LIVE and notes.calls == [WORKSPACE]  # it waits out the settle
    settle = timer(watch, session)
    feed(watch, session, "turn.started")  # the thread turns again first
    assert settle.cancelled()
    await drained(watch)
    assert row(store, run_id) == LIVE
    feed(watch, session, "turn.done")
    await notes.until(2)
    assert row(store, run_id) == ENDED


async def test_an_ended_run_reopens_on_a_new_turn(store: SessionStore) -> None:
    run_id, session = seed(store)
    watch, notes = make(store)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    feed(watch, session, "turn.started", "turn.done")
    await notes.until(2)
    assert row(store, run_id) == ENDED
    feed(watch, session, "turn.started")
    await notes.until(3)
    assert row(store, run_id) == LIVE


async def ended_then_bound_again(store: SessionStore) -> tuple[CardRunWatch, Notes, str, str]:
    """A thread run its settle ended, whose row a replayed bind then reopened (as the server's
    `card_run` does) before tracking it again: (watch, notes, run id, session id)."""
    run_id, session = seed(store, kind="thread")
    watch, notes = make(store, settle_s=TINY_S)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="thread")
    feed(watch, session, "turn.started", "turn.done")
    await notes.until(2)
    await drained(watch)
    assert row(store, run_id) == ENDED
    with store._connection(write=True) as connection:
        assert card_runs.set_live(connection, run_id, True, STAMP)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="thread")
    assert notes.calls == [WORKSPACE] * 3  # watched as live again, and its vault told
    return watch, notes, run_id, session


async def test_a_run_bound_again_after_its_end_is_ended_by_its_sessions_close(
    store: SessionStore,
) -> None:
    watch, notes, run_id, session = await ended_then_bound_again(store)
    feed(watch, session, "session.closed")  # no turn followed the bind
    await notes.until(4)
    await drained(watch)
    assert row(store, run_id) == ENDED
    assert session not in watch._sessions


async def test_a_run_bound_again_after_its_end_turns_and_ends_again(store: SessionStore) -> None:
    watch, notes, run_id, session = await ended_then_bound_again(store)
    settle = timer(watch, session)  # its session is still quiet after the earlier turn
    feed(watch, session, "turn.started")
    assert settle.cancelled()
    await drained(watch)
    assert row(store, run_id) == LIVE and len(notes.calls) == 3
    feed(watch, session, "turn.done")
    await notes.until(4)
    assert row(store, run_id) == ENDED


async def test_tracking_a_run_held_as_live_again_changes_nothing(store: SessionStore) -> None:
    run_id, session = seed(store, kind="thread")
    watch, notes = make(store, settle_s=TINY_S)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="thread")
    feed(watch, session, "turn.started", "turn.done")
    settle = timer(watch, session)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="thread")  # a replay
    assert notes.calls == [WORKSPACE]
    assert timer(watch, session) is settle and not settle.cancelled()
    await notes.until(2)
    assert row(store, run_id) == ENDED


async def test_a_run_taken_over_is_not_reopened_and_not_retried(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id, session = seed(store, kind="thread")
    calls = spy_set_live(monkeypatch)
    watch, notes = make(store, settle_s=TINY_S)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="thread")
    # The thread's next member binds the same card: its take-over ends this run in the store.
    with store._connection(write=True) as connection:
        connection.execute(
            "UPDATE card_runs SET state='ended',ended_at=? WHERE run_id=?", (STAMP, run_id)
        )
    holder, _ = seed(store, kind="thread")
    feed(watch, session, "turn.started", "turn.done")
    await notes.until(2)  # its end, already so in the store
    feed(watch, session, "turn.started")  # reopening is refused while the holder is live
    await drained(watch)
    feed(watch, session, "turn.done", "turn.started")
    await drained(watch)
    assert calls == [False, True]
    assert row(store, run_id) == ENDED and row(store, holder) == LIVE
    assert notes.calls == [WORKSPACE, WORKSPACE]


async def test_an_end_undone_before_its_write_runs_writes_nothing(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id, session = seed(store)
    calls = spy_set_live(monkeypatch)
    watch, notes = make(store)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    feed(watch, session, "turn.started")
    steer(watch, session, None)
    feed(watch, session, "turn.done")
    # Claude Code reads the steer as its next turn: the steer ends and that turn starts back to
    # back, so the session is quiet only between the two, before any write runs.
    steer(watch, session, "started")
    feed(watch, session, "turn.started")
    await drained(watch)
    assert calls == [] and notes.calls == [WORKSPACE]
    assert row(store, run_id) == LIVE


@pytest.mark.parametrize("kind", ["task", "thread"])
async def test_a_closed_session_ends_its_run_and_drops_its_fold(
    store: SessionStore, kind: str
) -> None:
    run_id, session = seed(store, kind=kind)
    watch, notes = make(store, settle_s=TINY_S)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind=kind)
    feed(watch, session, "turn.started", "session.closed")
    await notes.until(2)  # a thread run's end after the settle, a task run's at once
    await drained(watch)
    assert row(store, run_id) == ENDED
    assert session not in watch._sessions


@pytest.mark.parametrize("kind", ["task", "thread"])
@pytest.mark.parametrize("bound", ["before its turn", "after its close"])
async def test_a_run_tracked_after_its_session_closed_ends_at_once(
    store: SessionStore, kind: str, bound: str
) -> None:
    watch, notes = make(store, settle_s=60.0)  # so a thread end that waited would never come
    session = _id()
    run_id = seed(store, kind=kind, session_id=session)[0] if bound == "before its turn" else ""
    feed(watch, session, "turn.started", "turn.done", "session.closed")  # a fast turn, retired
    if not run_id:
        await drained(watch)  # the turn's lookup found no run yet
        run_id = seed(store, kind=kind, session_id=session)[0]  # the bind commits late
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind=kind)
    await drained(watch)
    assert row(store, run_id) == ENDED and notes.calls == [WORKSPACE] * 2
    assert session not in watch._sessions


async def test_a_session_already_quiet_when_its_run_is_tracked_ends_it_at_once(
    store: SessionStore,
) -> None:
    run_id, session = seed(store)
    watch, notes = make(store)
    feed(watch, session, "turn.started", "turn.done")  # a short turn, done before its bind landed
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    await notes.until(2)
    assert row(store, run_id) == ENDED


async def test_the_background_count_holds_across_session_started(store: SessionStore) -> None:
    run_id, session = seed(store)
    watch, notes = make(store)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    feed(watch, session, "turn.started")
    watch.observe(session, envelope("background.changed", agents=1))
    feed(watch, session, "turn.done", "session.started")  # a model switch re-announces it
    await drained(watch)
    assert row(store, run_id) == LIVE
    feed(watch, session, "background.changed")
    await notes.until(2)
    assert row(store, run_id) == ENDED


# --- claims


async def test_a_claim_that_never_turns_ends(store: SessionStore) -> None:
    run_id, session = seed(store, kind="check")
    watch, notes = make(store, claim_start_s=TINY_S)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="check", claimed=True)
    await notes.until(2)  # tracked, then ended: its thread never started a turn
    assert row(store, run_id) == ENDED


async def test_a_claim_whose_session_turns_in_time_ends_with_its_turn(
    store: SessionStore,
) -> None:
    run_id, session = seed(store, kind="fix")
    watch, notes = make(store, claim_start_s=TINY_S)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="fix", claimed=True)
    claim = timer(watch, session)
    feed(watch, session, "turn.started")
    assert claim.cancelled()
    await drained(watch)
    assert row(store, run_id) == LIVE
    feed(watch, session, "turn.done")
    await notes.until(2)
    assert row(store, run_id) == ENDED


# --- routine bindings


async def test_a_routine_binding_waits_for_its_sessions_first_turn(store: SessionStore) -> None:
    profile_id, workspace_id = add_bot(store)
    session = _id()
    watch, notes = make(store)
    watch.pend(session, workspace_id, profile_id, REF)
    feed(watch, session, "background.changed")  # not a turn: nothing is written yet
    await drained(watch)
    assert runs_of(store, session) == [] and notes.calls == []
    feed(watch, session, "turn.started")
    await notes.until(1)
    assert runs_of(store, session) == [("routine", "live")]
    feed(watch, session, "turn.done")
    await notes.until(2)
    assert runs_of(store, session) == [("routine", "ended")]
    assert notes.calls == [workspace_id, workspace_id]


@pytest.mark.parametrize("case", ["no_bot", "card_held"])
async def test_a_routine_binding_that_cannot_bind_leaves_the_run_unbound(
    store: SessionStore, case: str
) -> None:
    profile_id, workspace_id = add_bot(store)
    if case == "no_bot":
        profile_id = _id()
    else:
        seed(store, workspace_id=workspace_id)  # another live run holds the card
    session = _id()
    watch, notes = make(store)
    watch.pend(session, workspace_id, profile_id, REF)
    feed(watch, session, "turn.started", "turn.done")
    await drained(watch)
    assert runs_of(store, session) == [] and notes.calls == []


async def test_pending_bindings_keep_the_newest_and_go_with_their_session(
    store: SessionStore,
) -> None:
    watch, _ = make(store)
    sessions = [_id() for _ in range(MAX_PENDING + 1)]
    for session in sessions:
        watch.pend(session, WORKSPACE, _id(), REF)
    assert list(watch._pending) == sessions[1:]  # the oldest made room
    feed(watch, sessions[1], "session.closed")
    assert list(watch._pending) == sessions[2:]


# --- sessions the watch had forgotten


async def test_a_session_continued_after_its_close_reopens_its_run_and_is_watched(
    store: SessionStore,
) -> None:
    run_id, session = seed(store)
    watch, notes = make(store)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    feed(watch, session, "turn.started", "session.closed")  # its window went away mid-turn
    await drained(watch)
    assert row(store, run_id) == ENDED and session not in watch._sessions
    feed(watch, session, "turn.started")  # the owner opens that chat again and goes on
    await drained(watch)
    assert row(store, run_id) == LIVE and notes.calls == [WORKSPACE] * 3
    feed(watch, session, "turn.done")
    await drained(watch)
    assert row(store, run_id) == ENDED and notes.calls == [WORKSPACE] * 4


async def test_a_session_continued_after_a_restart_reopens_its_run_and_is_watched(
    store: SessionStore,
) -> None:
    run_id, session = seed(store, kind="check")
    watch, notes = make(store)  # the next app start's watch
    await watch.reconcile()
    assert row(store, run_id) == ENDED and notes.calls == [WORKSPACE]
    feed(watch, session, "turn.started")  # the owner goes on in that Checker chat
    await drained(watch)
    assert row(store, run_id) == LIVE and notes.calls == [WORKSPACE] * 2
    feed(watch, session, "turn.done")
    await drained(watch)
    assert row(store, run_id) == ENDED and notes.calls == [WORKSPACE] * 3


async def test_a_continued_session_whose_card_another_run_holds_stays_ended(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id, session = seed(store, state="ended")
    holder, _ = seed(store)  # a Resume started another task thread on the card meanwhile
    calls = spy_set_live(monkeypatch)
    watch, notes = make(store)
    feed(watch, session, "turn.started", "turn.done", "turn.started")
    await drained(watch)
    assert calls == [True]  # one reopen asked and refused, not one per turn
    assert row(store, run_id) == ENDED and row(store, holder) == LIVE and notes.calls == []


async def test_an_unbound_session_is_looked_up_once_per_fold(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    watch, notes = make(store)
    looked: list[str] = []
    find = watch._find

    def spy(session_id: str, now: str) -> tuple[str, str, str] | None:
        looked.append(session_id)
        return find(session_id, now)

    monkeypatch.setattr(watch, "_find", spy)
    session = _id()
    feed(watch, session, "turn.started", "turn.done", "turn.started", "turn.done")
    await drained(watch)
    assert looked == [session]
    feed(watch, session, "session.closed", "turn.started")  # its fold goes, and a new one comes
    await drained(watch)
    assert looked == [session, session] and notes.calls == []


# --- bounds, start and shutdown


async def test_the_closed_sessions_remembered_keep_the_newest(store: SessionStore) -> None:
    watch, _ = make(store)
    sessions = [_id() for _ in range(MAX_FOLDS + 1)]
    for session in sessions:
        feed(watch, session, "session.closed")
    assert list(watch._gone) == sessions[1:]  # the oldest made room
    feed(watch, sessions[1], "turn.started")  # that chat runs again, so it is not closed now
    await drained(watch)
    assert list(watch._gone) == sessions[2:]


async def test_a_full_watch_drops_the_oldest_untracked_fold_and_keeps_live_runs(
    store: SessionStore, caplog: pytest.LogCaptureFixture
) -> None:
    watch, _ = make(store)
    for _ in range(MAX_FOLDS - 1):
        watch.track(_id(), run_id=_id(), workspace_id=WORKSPACE, kind="task")
    first, second, third = _id(), _id(), _id()
    feed(watch, first, "turn.started")
    feed(watch, second, "turn.started")  # the oldest fold with no live run makes room
    assert first not in watch._sessions and second in watch._sessions
    assert len(watch._sessions) == MAX_FOLDS
    watch.track(second, run_id=_id(), workspace_id=WORKSPACE, kind="task")
    with caplog.at_level(logging.WARNING):  # every fold now holds a live run
        feed(watch, third, "turn.started")
        watch.track(third, run_id=_id(), workspace_id=WORKSPACE, kind="task")
    assert third not in watch._sessions and len(watch._sessions) == MAX_FOLDS
    assert "card run not watched" in caplog.text


async def test_reconcile_ends_every_live_row_and_notifies_each_workspace(
    store: SessionStore,
) -> None:
    other = _id()
    live = [
        seed(store, ref="kanban/a.md")[0],
        seed(store, ref="kanban/b.md")[0],
        seed(store, workspace_id=other)[0],
    ]
    ended, _ = seed(store, ref="kanban/c.md", state="ended")
    watch, notes = make(store)
    await watch.reconcile()
    assert sorted(notes.calls) == sorted([WORKSPACE, other])
    assert [row(store, run_id) for run_id in [*live, ended]] == [ENDED] * 4


async def test_close_cancels_timers_drops_waiting_writes_and_stops_watching(
    store: SessionStore,
) -> None:
    settling, settle_session = seed(store, kind="thread", ref="kanban/a.md")
    ending, end_session = seed(store, ref="kanban/b.md")
    watch, notes = make(store, settle_s=TINY_S)
    watch.track(settle_session, run_id=settling, workspace_id=WORKSPACE, kind="thread")
    watch.track(end_session, run_id=ending, workspace_id=WORKSPACE, kind="task")
    feed(watch, settle_session, "turn.started", "turn.done")
    settle = timer(watch, settle_session)
    feed(watch, end_session, "turn.started", "turn.done")  # its end's write is queued, not run
    await watch.close()
    assert settle.cancelled()
    feed(watch, end_session, "turn.started", "turn.done")
    watch.track(_id(), run_id=_id(), workspace_id=WORKSPACE, kind="task")
    await drained(watch)
    assert row(store, settling) == LIVE and row(store, ending) == LIVE  # left for reconcile
    assert notes.calls == [WORKSPACE, WORKSPACE]


async def test_close_lets_a_write_in_its_store_call_finish_without_its_notify(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id, session = seed(store)
    entered, release = threading.Event(), threading.Event()
    set_live = card_runs.set_live

    def held(connection: sqlite3.Connection, run_id: str, live: bool, now: str) -> bool:
        entered.set()
        release.wait(HANG_GUARD_S)
        return set_live(connection, run_id, live, now)

    monkeypatch.setattr(card_runs, "set_live", held)
    watch, notes = make(store)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    feed(watch, session, "turn.started", "turn.done")
    assert await asyncio.to_thread(entered.wait, HANG_GUARD_S)
    closing = asyncio.create_task(watch.close())
    await asyncio.sleep(0)  # close cancels the write while it is in its store call
    release.set()
    await asyncio.wait_for(closing, HANG_GUARD_S)
    assert row(store, run_id) == ENDED and notes.calls == [WORKSPACE]


# --- failures are logged, never raised


async def test_a_failed_write_is_logged_and_leaves_the_row(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    run_id, session = seed(store)

    def broken(connection: sqlite3.Connection, run_id: str, live: bool, now: str) -> bool:
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(card_runs, "set_live", broken)
    watch, notes = make(store)
    watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
    with caplog.at_level(logging.WARNING):
        feed(watch, session, "turn.started", "turn.done")
        await drained(watch)
    assert row(store, run_id) == LIVE and notes.calls == [WORKSPACE]
    assert "card run not written: StateError" in caplog.text


async def test_a_failed_notify_is_logged_and_the_write_stands(
    store: SessionStore, caplog: pytest.LogCaptureFixture
) -> None:
    run_id, session = seed(store)

    def notify(workspace_id: str) -> None:
        raise RuntimeError("no subscriber")

    watch = CardRunWatch(store, notify=notify, now=lambda: STAMP)
    with caplog.at_level(logging.WARNING):
        watch.track(session, run_id=run_id, workspace_id=WORKSPACE, kind="task")
        feed(watch, session, "turn.started", "turn.done")
        await drained(watch)
    assert row(store, run_id) == ENDED
    assert caplog.text.count("Kanban not told of a card run: RuntimeError") == 2


def test_observe_logs_instead_of_raising(
    store: SessionStore, caplog: pytest.LogCaptureFixture
) -> None:
    watch = CardRunWatch(store, notify=lambda workspace_id: None, now=lambda: STAMP)
    session = _id()
    watch.track(session, run_id=_id(), workspace_id=WORKSPACE, kind="task")
    with caplog.at_level(logging.WARNING):
        watch.observe(session, {"type": ["turn.done"]})  # not a string
        watch.observe(session, {"type": "background.changed", "data": [1]})  # not an object
        feed(watch, session, "turn.done")  # its end needs a running event loop; none runs here
    assert caplog.text.count("card run watch failed") == 3
