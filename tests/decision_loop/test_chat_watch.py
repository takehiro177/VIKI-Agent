"""Tests for the chat watch: recorded synthetic event sequences fold into the window's live state
and the facts the picture reads, odd shapes never raise, the bounds hold and the wake rule fires
once per flag change at most every 30 s. The loop rule's table runs tool events through the real
watch, and no command text is kept. Every time comes from an injected clock; the limits are
written as numbers on purpose, so a changed constant breaks a test."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from dataclasses import fields
from typing import Any

import pytest

from viki_agent import catalog
from viki_agent.decision_loop import chat_watch, picture
from viki_agent.decision_loop.chat_watch import ChatWatch
from viki_agent.decision_loop.picture import ChatFacts
from viki_agent.drivers.claude import mapper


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


def call(
    n: int,
    is_error: object,
    *,
    tool: str = "Bash",
    head: str = "uv",
    rest: str = "run pytest tests -q",
    parent_id: str = "",
) -> list[dict[str, Any]]:
    """Tool call `t<n>`: its start and its result."""
    row = {"head": head, "rest": rest, "tail": ""}
    return [
        env("tool.started", block_id=f"t{n}", tool=tool, row=row, parent_id=parent_id),
        env("tool.done", block_id=f"t{n}", is_error=is_error, summary="", preview="", tail=""),
    ]


def fail(n: int, **row: Any) -> list[dict[str, Any]]:
    return call(n, True, **row)


def ok(n: int, **row: Any) -> list[dict[str, Any]]:
    return call(n, False, **row)


def fails(count: int, first: int = 0, **row: Any) -> list[dict[str, Any]]:
    return [event for n in range(first, first + count) for event in fail(n, **row)]


def oks(count: int, first: int = 0, **row: Any) -> list[dict[str, Any]]:
    return [event for n in range(first, first + count) for event in ok(n, **row)]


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
        {"type": "tool.started", "data": {"block_id": "b", "tool": "Bash", "row": "uv run"}},
        {
            "type": "tool.started",
            "data": {"block_id": "b", "tool": "Bash", "row": {"head": 1}, "parent_id": ""},
        },
        {
            "type": "tool.started",
            "data": {"block_id": ["b"], "tool": "Bash", "row": {"head": "uv"}, "parent_id": ""},
        },
        {"type": "tool.started", "data": {"block_id": "b", "tool": ["Edit"], "row": None}},
        {"type": "tool.done", "data": {"block_id": "b", "is_error": "true"}},
        {"type": "tool.done", "data": {"block_id": ["b"], "is_error": True}},
        {"type": "steer.ended", "data": {"outcome": ["started"]}},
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
        "row_not_mapping",
        "head_not_text",
        "block_id_unhashable",
        "tool_not_text",
        "is_error_text",
        "done_block_id_unhashable",
        "steer_outcome_not_text",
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
    # One chat's loop record: failing commands and calls awaiting a result.
    assert chat_watch.MAX_LOOP_KEYS == 16
    watch = ChatWatch(monotonic=clock)
    watch.observe("c1", False, TURN)
    for n in range(10_000):  # distinct failing commands
        for event in fail(n, rest=f"run {n}"):
            watch.observe("c1", False, event)
    for n in range(10_000):  # starts that never get a result
        watch.observe("c1", False, fail(20_000 + n)[0])
    record = watch._chats["c1"]
    assert len(record.fails) == 16
    assert list(record.pending) == [f"t{n}" for n in range(29_984, 30_000)]  # the newest kept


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


# ---- the loop rule ----------------------------------------------------------------------------


def at(position: int) -> float:
    """The time `fold` gives the event at this 1-based position."""
    return 1_000.0 + position


CAT: dict[str, Any] = {"head": "cat", "rest": "log.txt"}
HEALTH: dict[str, Any] = {"head": "curl", "rest": "-sf http://localhost:9000/health"}
STEER_STARTED = env("steer.ended", steer_id="s1", outcome="started")
STEER_DROPPED = env("steer.ended", steer_id="s1", outcome="dropped")
_FOUR = [fail(n) for n in range(4)]
_CHECKS_POLL = [
    event
    for n in range(6)
    for event in fail(n, head="gh", rest="pr checks 1") + ok(10 + n, head="sleep", rest="60")
]

LOOPS = [
    pytest.param((TURN, *fails(4)), (at(9), at(9)), id="fails-4"),
    pytest.param((TURN, *fails(5)), (at(9), at(11)), id="fails-5"),
    pytest.param((TURN, *fails(3)), None, id="fails-3"),
    pytest.param(
        (TURN, *(pair[0] for pair in _FOUR), *(pair[1] for pair in _FOUR)),
        (at(9), at(9)),
        id="starts-before-results",
    ),
    pytest.param(
        (TURN, *[e for n in range(3) for e in fail(n) + ok(10 + n, **CAT)], *fail(3)),
        (at(15), at(15)),
        id="other-command-between",
    ),
    pytest.param(
        (
            TURN,
            *[e for n in range(3) for e in fail(n) + ok(10 + n, tool="Read", head="a.py", rest="")],
            *fail(3),
        ),
        (at(15), at(15)),
        id="read-between",
    ),
    *[
        pytest.param(
            (TURN, *fails(3), *ok(10, tool=tool, head="a.py", rest=""), *fails(3, first=20)),
            None,
            id=f"{tool.lower()}-between",
        )
        for tool in ("Edit", "Write", "MultiEdit", "NotebookEdit")
    ],
    pytest.param(
        (TURN, *fails(3), *ok(10, tool="Edit", head="a.py", parent_id="a1"), *fails(3, first=20)),
        None,
        id="subagent-edit-between",
    ),
    pytest.param((TURN, *fails(3), TURN, *fails(3, first=10)), None, id="new-turn"),
    pytest.param((TURN, *fails(4), done("error")), None, id="turn-end"),
    pytest.param((TURN, *fails(3), STEER_STARTED, *fails(3, first=10)), None, id="steer-started"),
    pytest.param((TURN, *fails(3), STEER_DROPPED, *fail(10)), (at(10), at(10)), id="steer-dropped"),
    pytest.param((TURN, *fails(4), CLOSED), None, id="closed"),
    pytest.param((TURN, *fails(6, parent_id="a1")), None, id="subagent-commands"),
    pytest.param((TURN, *fails(6, head="x" * 160, rest="")), None, id="head-at-the-cut"),
    pytest.param((TURN, *fails(6, rest="x" * 160)), None, id="rest-at-the-cut"),
    pytest.param((TURN, *fails(4, rest="x" * 159)), (at(9), at(9)), id="rest-under-the-cut"),
    pytest.param((TURN, *fails(6, head="", rest="")), None, id="empty-command"),
    pytest.param(
        (TURN, *oks(8, tool="PowerShell", head="Get-Content", rest="run.log -Tail 20")),
        None,
        id="success-poll",
    ),
    pytest.param(
        (TURN, *oks(6, head="sleep", rest="60 && gh pr checks 1")), None, id="success-poll-sleep"
    ),
    pytest.param((TURN, *_CHECKS_POLL), (at(15), at(23)), id="pending-checks-poll"),
    pytest.param((TURN, *fails(3, **HEALTH), *ok(10, **HEALTH)), None, id="probe-fails-3-then-ok"),
    pytest.param((TURN, *fails(2), *ok(5), *fails(2, first=10)), None, id="flaky"),
    pytest.param((TURN, *fails(4), *ok(10)), None, id="success-clears"),
    pytest.param((TURN, *fails(4), *ok(10, **CAT)), (at(9), at(9)), id="other-success-keeps"),
    pytest.param((TURN, *fails(2), *fails(2, first=10, tool="PowerShell")), None, id="other-shell"),
    pytest.param((TURN, *fails(3), *call(10, "true")), None, id="is-error-not-bool"),
    pytest.param((TURN, *fails(3), fail(10)[1]), None, id="result-without-start"),
]


@pytest.mark.parametrize(("events", "loop"), LOOPS)
def test_loop_rule(events: tuple[dict[str, Any], ...], loop: tuple[float, float] | None) -> None:
    facts = fold(*events)
    assert (facts.looping_since, facts.looping_last) == (loop or (None, None))


def test_a_fresh_failure_after_a_lapse_starts_a_new_since() -> None:
    clock = Clock(0.0)
    watch = ChatWatch(monotonic=clock)

    def run(t: float, *events: dict[str, Any]) -> tuple[float | None, float | None]:
        clock.now = t
        for event in events:
            watch.observe("c1", False, event)
        (facts,) = watch.snapshot()
        return facts.looping_since, facts.looping_last

    run(10.0, TURN)
    for n, t in enumerate((20.0, 30.0, 40.0)):
        assert run(t, *fail(n)) == (None, None)
    assert run(50.0, *fail(3)) == (50.0, 50.0)
    assert run(649.0, *fail(4)) == (50.0, 649.0)  # 599 s after the last: the same spell
    assert run(1_249.0, *fail(5)) == (1_249.0, 1_249.0)  # 600 s after: a new spell


def _strings(value: object) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, Mapping):
        for key, item in value.items():
            yield from _strings(key)
            yield from _strings(item)
    elif isinstance(value, (tuple, list, set, frozenset)):
        for item in value:
            yield from _strings(item)


def test_no_command_text_is_kept() -> None:
    marker = "marker-q7z"
    clock = Clock()
    watch = ChatWatch(monotonic=clock)
    row: dict[str, Any] = {"head": marker, "rest": f"--{marker} x"}
    for event in (TURN, *fails(5, **row), fail(9, **row)[0]):  # the last awaits its result
        clock.now += 1
        watch.observe("c1", False, event)
    record = watch._chats["c1"]
    assert record.pending  # a call still awaits its result
    kept = [s for f in fields(record) for s in _strings(getattr(record, f.name))]
    assert kept  # the walk reaches the record's text, such as the awaited call's id
    assert not [s for s in kept if marker in s]
    assert marker not in repr(record)
    (facts,) = watch.snapshot()
    assert facts.looping_since is not None
    assert marker not in repr(facts)


def test_the_loop_limits_follow_the_mapper_and_the_catalog() -> None:
    assert chat_watch.ROW_LIMIT == mapper.ROW_REST_LIMIT
    assert set(chat_watch._EDITS) == catalog.WRITE_TOOLS
    assert chat_watch._SHELLS == ("Bash", "PowerShell")
    assert (picture.LOOP_REPEATS, picture.LOOP_FRESH_S) == (4, 600)
