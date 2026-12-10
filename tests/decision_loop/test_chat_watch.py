"""Tests for the chat watch: recorded synthetic event sequences fold into the window's live state
and the facts the picture reads, odd shapes never raise, the bounds hold and the wake rule fires
once per flag change at most every 30 s. Every time comes from an injected clock; the limits are
written as numbers on purpose, so a changed constant breaks a test."""

from __future__ import annotations

from typing import Any

import pytest

from viki_agent.decision_loop import chat_watch
from viki_agent.decision_loop.chat_watch import ChatWatch
from viki_agent.decision_loop.picture import ChatFacts


class Clock:
    def __init__(self, now: float = 1_000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def env(event_type: str, /, **data: Any) -> dict[str, Any]:
    return {"v": 1, "type": event_type, "session_id": "s", "seq": 1, "generation": "", "data": data}


def ask(tool_use_id: str = "q1") -> dict[str, Any]:
    return env("question.asked", tool_use_id=tool_use_id, questions=[])


def permit(tool_use_id: str = "p1", kind: str = "tool", agent: str = "") -> dict[str, Any]:
    return env("permission.requested", tool_use_id=tool_use_id, kind=kind, tool="Bash", agent=agent)


def done(status: str = "success", context_percent: int | None = None) -> dict[str, Any]:
    return env("turn.done", status=status, usage={}, context_percent=context_percent)


STARTED = env("session.started", model="model-a", mode="default", resumed=True)
TURN = env("turn.started", turn_id="t1")
CLOSED = env("session.closed", reason="requested")


def fold(*events: dict[str, Any], session_id: str = "c1") -> ChatFacts:
    clock = Clock()
    watch = ChatWatch(monotonic=clock)
    for event in events:
        clock.now += 1
        watch.observe(session_id, False, event)
    (facts,) = watch.snapshot()
    return facts


SEQUENCES = [
    ("question_needs", (STARTED, TURN, ask()), "needs"),
    ("plan_needs", (STARTED, TURN, permit(kind="plan")), "needs"),
    (
        "answered_works",
        (STARTED, TURN, ask(), env("request.answered", tool_use_id="q1")),
        "working",
    ),
    (
        "cancelled_card_works",
        (TURN, permit(), env("request.cancelled", tool_use_id="p1")),
        "working",
    ),
    ("running_turn_works", (STARTED, TURN), "working"),
    ("background_works", (STARTED, TURN, done(), env("background.changed", agents=1)), "working"),
    (
        "background_ends",
        (TURN, done(), env("background.changed", agents=1), env("background.changed", agents=0)),
        "done",
    ),
    ("failed_by_turn", (STARTED, TURN, done("error")), "failed"),
    (
        "failed_by_error",
        (STARTED, env("error", code="crashed", message="m", recoverable=False)),
        "failed",
    ),
    (
        "recoverable_error_ignored",
        (STARTED, env("error", code="internal", message="m", recoverable=True)),
        "ready",
    ),
    (
        "turn_start_clears_error",
        (env("error", code="crashed", message="m", recoverable=False), TURN),
        "working",
    ),
    ("done_by_turn", (STARTED, TURN, done()), "done"),
    ("cancelled_turn_ready", (STARTED, TURN, done("cancelled")), "ready"),
    ("own_card_ends_with_turn", (TURN, ask(), done()), "done"),
    ("agent_card_kept", (TURN, permit(agent="helper"), ask("q2"), done()), "needs"),
    ("closed_clears_cards", (TURN, permit(agent="helper"), done(), CLOSED), "done"),
    ("resumed_start_ready", (STARTED,), "ready"),
    ("unknown_type_ready", (env("text.delta", block_id="b", text="x"),), "ready"),
]


@pytest.mark.parametrize(
    ("events", "state"), [row[1:] for row in SEQUENCES], ids=[row[0] for row in SEQUENCES]
)
def test_events_fold_into_state(events: tuple[dict[str, Any], ...], state: str) -> None:
    assert fold(*events).state == state


def test_facts_follow_the_events() -> None:
    clock = Clock(100.0)
    watch = ChatWatch(monotonic=clock)

    def at(t: float, event: dict[str, Any]) -> None:
        clock.now = t
        watch.observe("c1", False, event)

    at(100.0, STARTED)
    at(101.0, TURN)
    at(102.0, permit("p1", agent="helper"))
    at(103.0, ask("q1"))
    (facts,) = watch.snapshot()
    assert facts.card_kind == "permission"
    assert facts.card_since == 102.0
    assert facts.turn_since == 101.0
    at(104.0, env("status", state="", mode="plan"))
    at(105.0, done("error", context_percent=85))
    at(106.0, done("success", context_percent=None))
    at(107.0, env("error", code="crashed", message="m", recoverable=False))
    (facts,) = watch.snapshot()
    assert facts == ChatFacts(
        session_id="c1",
        read_only=False,
        state="needs",
        card_kind="permission",
        card_since=102.0,
        turn_since=None,
        turn_result="success",
        turn_ended=106.0,
        last_event=107.0,
        context_percent=85,
        mode="plan",
        model="model-a",
        closed=False,
        error="crashed",
    )
    at(108.0, env("request.answered", tool_use_id="p1"))
    at(109.0, CLOSED)
    (facts,) = watch.snapshot()
    assert (facts.state, facts.card_kind, facts.card_since, facts.closed) == (
        "failed",
        None,
        None,
        True,
    )
    at(110.0, STARTED)
    (facts,) = watch.snapshot()
    assert (facts.closed, facts.error, facts.state) == (False, None, "done")


@pytest.mark.parametrize(
    "event",
    [
        {"type": "turn.done", "data": None},
        {"type": "turn.done", "data": {"status": 3, "context_percent": "80"}},
        {"type": "question.asked", "data": {"tool_use_id": 7}},
        {"type": "permission.requested", "data": {"tool_use_id": "p", "agent": ["x"]}},
        {"type": "background.changed", "data": {"agents": True}},
        {"type": "session.started", "data": {"model": 1, "mode": None}},
        {"type": "error", "data": {"code": None, "recoverable": False}},
        {"type": ["not", "hashable"], "data": {}},
        {"data": {}},
        {},
    ],
    ids=[
        "data_none",
        "done_wrong_fields",
        "question_no_id",
        "agent_not_text",
        "agents_bool",
        "start_wrong_fields",
        "error_no_code",
        "type_unhashable",
        "type_missing",
        "empty",
    ],
)
def test_wrong_shapes_never_raise(event: dict[str, Any]) -> None:
    watch = ChatWatch(monotonic=Clock())
    watch.observe("c1", False, event)
    (facts,) = watch.snapshot()
    assert facts.last_event == 1_000.0
    assert facts.state in ("ready", "needs", "failed")


def test_bounds() -> None:
    assert (chat_watch.MAX_CHATS, chat_watch.CLOSED_TTL_S) == (64, 1800)
    clock = Clock(0.0)
    watch = ChatWatch(monotonic=clock)
    for n in range(64):
        clock.now = float(n)
        watch.observe(f"c{n}", False, TURN)
    clock.now = 100.0
    watch.observe("c5", False, CLOSED)
    clock.now = 101.0
    watch.observe("new1", False, TURN)
    ids = {facts.session_id for facts in watch.snapshot()}
    assert len(ids) == 64
    assert "c5" not in ids  # a closed chat goes first, though others are staler
    assert {"c0", "new1"} <= ids
    clock.now = 102.0
    watch.observe("new2", False, TURN)
    ids = {facts.session_id for facts in watch.snapshot()}
    assert len(ids) == 64
    assert "c0" not in ids  # then the stalest
    assert {"c1", "new2"} <= ids


def test_closed_chats_leave_after_their_ttl() -> None:
    clock = Clock(0.0)
    watch = ChatWatch(monotonic=clock)
    watch.observe("c1", False, CLOSED)
    watch.observe("c2", False, TURN)
    clock.now = 1_799.0
    assert {f.session_id for f in watch.snapshot()} == {"c1", "c2"}
    clock.now = 1_800.0
    assert {f.session_id for f in watch.snapshot()} == {"c2"}


def test_a_closed_chat_started_again_stays() -> None:
    clock = Clock(0.0)
    watch = ChatWatch(monotonic=clock)
    watch.observe("c1", False, CLOSED)
    clock.now = 10.0
    watch.observe("c1", False, STARTED)
    clock.now = 5_000.0
    assert [f.session_id for f in watch.snapshot()] == ["c1"]


def test_wake_rule() -> None:
    assert chat_watch.WAKE_GAP_S == 30
    clock = Clock(1_000.0)
    watch = ChatWatch(monotonic=clock)
    wakes: list[float] = []
    watch.bind_wake(lambda: wakes.append(clock.now))

    def at(t: float, session_id: str, *events: dict[str, Any]) -> None:
        clock.now = t
        for event in events:
            watch.observe(session_id, False, event)

    at(1_000.0, "c1", TURN, done("error"))
    assert wakes == []  # not waking: dropped, the cadence covers it
    watch.waking = True
    at(1_001.0, "c2", TURN, done("error"))
    assert wakes == [1_001.0]
    at(1_030.0, "c3", TURN, done("error"))
    assert wakes == [1_001.0]  # 29 s after the last wake
    at(1_031.0, "c4", TURN, done("error"))
    assert wakes == [1_001.0, 1_031.0]
    at(1_100.0, "c4", env("error", code="crashed", message="m", recoverable=False))
    assert wakes == [1_001.0, 1_031.0]  # still failed: no flag changed
    at(1_200.0, "c4", TURN, ask(), env("background.changed", agents=1))
    assert wakes == [1_001.0, 1_031.0]  # not a task boundary
    at(1_300.0, "c5", TURN, done("success", context_percent=79))
    assert wakes == [1_001.0, 1_031.0]  # nothing flagged before or after
    at(1_400.0, "c5", TURN, done("success", context_percent=80))
    assert wakes == [1_001.0, 1_031.0, 1_400.0]  # context full
    at(1_500.0, "c6", env("error", code="crashed", message="m", recoverable=True))
    assert wakes == [1_001.0, 1_031.0, 1_400.0]
    at(1_501.0, "c6", env("error", code="crashed", message="m", recoverable=False))
    assert wakes == [1_001.0, 1_031.0, 1_400.0, 1_501.0]
    at(1_600.0, "c7", TURN, done("error"), CLOSED)
    at(1_700.0, "c8", TURN, CLOSED)
    assert wakes == [1_001.0, 1_031.0, 1_400.0, 1_501.0, 1_600.0]


def test_a_read_only_session_is_left_out_and_wakes_nothing() -> None:
    clock = Clock(0.0)
    watch = ChatWatch(monotonic=clock)
    wakes: list[float] = []
    watch.bind_wake(lambda: wakes.append(clock.now))
    watch.waking = True
    for n in range(chat_watch.MAX_CHATS):
        clock.now = float(n)
        watch.observe(f"c{n}", False, TURN)
    for n in range(10):  # VIKI's own runs, failing: no entry, so no chat is evicted, no wake
        clock.now = 100.0 + n
        watch.observe(f"run{n}", True, TURN)
        watch.observe(f"run{n}", True, done("error"))
        watch.observe(f"run{n}", True, env("error", code="crashed", message="m", recoverable=False))
    ids = {facts.session_id for facts in watch.snapshot()}
    assert ids == {f"c{n}" for n in range(chat_watch.MAX_CHATS)}
    assert wakes == []


def test_a_raising_wake_stays_inside() -> None:
    clock = Clock()
    watch = ChatWatch(monotonic=clock)
    calls: list[int] = []

    def wake() -> None:
        calls.append(1)
        raise RuntimeError("boom")

    watch.bind_wake(wake)
    watch.waking = True
    watch.observe("c1", False, TURN)
    watch.observe("c1", False, done("error"))
    assert calls == [1]
    (facts,) = watch.snapshot()
    assert facts.state == "failed"


def test_no_wake_bound_is_quiet() -> None:
    watch = ChatWatch(monotonic=Clock())
    watch.waking = True
    watch.observe("c1", False, done("error"))
    assert watch.snapshot()[0].state == "failed"
