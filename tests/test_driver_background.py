"""The driver's background-agent count (`background.changed`): fixture replays and synthetic
frames; no native provider, transcript or vault access."""

from __future__ import annotations

import asyncio
import dataclasses
from collections.abc import Callable
from typing import Any

import pytest

from tests.conversations.test_session import HANG_GUARD_S, fixture
from tests.test_driver_limits import Events, feed, limits, make_driver
from tests.test_driver_runs import task_notification, task_started, task_updated
from viki_agent.drivers.claude.driver import WAKE
from viki_agent.events import (
    BackgroundChanged,
    Error,
    SessionStarted,
    TextDelta,
    TurnDone,
    TurnStarted,
)

from replay import init_frame, out, result_frame, text_delta, user_in

TURNS = (BackgroundChanged, TurnStarted, TurnDone)
ENDS = (BackgroundChanged, TurnDone, Error)


def agent(task_id: str, tool_use_id: str, **fields: Any) -> dict[str, Any]:
    return {**task_started(task_id, tool_use_id), "task_type": "local_agent", **fields}


def launched(tool_use_id: str) -> dict[str, Any]:
    """The Agent tool's result for an agent it started in the background."""
    block = {"type": "tool_result", "tool_use_id": tool_use_id, "content": "Async agent launched"}
    return {
        "type": "user",
        "message": {"role": "user", "content": [block]},
        "parent_tool_use_id": None,
        "tool_use_result": {"isAsync": True, "status": "async_launched"},
    }


def marks(events: Events, kinds: tuple[type, ...] = TURNS) -> list[object]:
    """Counts (as ints) and the other kinds (by class name), in emit order."""
    return [
        event.agents if isinstance(event, BackgroundChanged) else type(event).__name__
        for event in events
        if isinstance(event, kinds)
    ]


def count(events: Events, kind: type) -> int:
    return sum(isinstance(event, kind) for event in events)


async def until(events: Events, settled: Callable[[], bool]) -> None:
    """Wait for something the pump settles in milliseconds; the guard only catches a hang."""
    async with asyncio.timeout(HANG_GUARD_S):
        while not settled():
            events.changed.clear()
            await events.changed.wait()


async def test_the_fixture_counts_its_agent_until_the_continuation_turn_has_started() -> None:
    driver, _, events = make_driver(fixture("background-agent"))
    try:
        await driver.open()
        await driver.send("Launch an Explore agent in the background")
        await until(events, lambda: count(events, TurnDone) == 2)
        # The first turn ends while the agent runs. Its completion wakes the continuation turn
        # after about two seconds of hooks; the count holds through that gap.
        assert marks(events) == [1, "TurnDone", "TurnStarted", 0, "TurnDone"]
    finally:
        await driver.close()


async def test_a_foreground_agent_never_counts() -> None:
    driver, _, events = make_driver(fixture("subagent-explore"))
    try:
        await driver.open()
        await driver.send("Find the daily note template")
        await until(events, lambda: count(events, TurnDone) == 1)
    finally:
        await driver.close()
    assert marks(events) == ["TurnDone"]  # nor at the exit


async def test_a_finished_agent_holds_the_count_until_the_turn_it_wakes() -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=True), result_frame())
        await until(events, lambda: count(events, TurnDone) == 1)
        feed(spawner, task_updated("a1", "completed"), task_notification("a1", "blk1"))
        feed(spawner, text_delta("x"))
        await until(events, lambda: count(events, TextDelta) == 1)
        assert marks(events) == [1, "TurnDone"]  # held: the grace is 15 s
        feed(spawner, init_frame())  # system/init while idle: the CLI's own turn
        await until(events, lambda: count(events, TurnStarted) == 1)
        assert marks(events) == [1, "TurnDone", "TurnStarted", 0]
    finally:
        await driver.close()


@pytest.mark.parametrize("during_turn", [False, True])
async def test_a_hold_no_turn_follows_ends_after_the_grace(during_turn: bool) -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    driver._config = dataclasses.replace(driver._config, wake_grace_s=0.01)
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=True))
        if during_turn:  # it settles before its turn's result: the grace starts at the turn's end
            feed(spawner, task_notification("a1", "blk1"), text_delta("x"))
            await until(events, lambda: count(events, TextDelta) == 1)
            assert driver._wake is None and marks(events) == [1]
        feed(spawner, result_frame())
        await until(events, lambda: count(events, TurnDone) == 1)
        if not during_turn:
            feed(spawner, task_notification("a1", "blk1"))
        await until(events, lambda: marks(events)[-1] == 0)
        assert marks(events) == [1, "TurnDone", 0]
    finally:
        await driver.close()


async def test_a_wake_clears_only_the_hold_it_was_armed_for() -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=True))
        feed(spawner, agent("a2", "blk2", is_backgrounded=True), result_frame())
        await until(events, lambda: count(events, TurnDone) == 1)
        feed(spawner, task_notification("a1", "blk1"), text_delta("x"))
        await until(events, lambda: count(events, TextDelta) == 1)
        first = driver._hold
        feed(spawner, task_notification("a2", "blk2"), text_delta("y"))  # arms it again
        await until(events, lambda: count(events, TextDelta) == 2)
        assert first is not None and driver._hold not in (None, first)
        driver._enqueue_frame({"type": WAKE, "token": first}, 0)  # the first arming's timer
        feed(spawner, text_delta("z"))
        await until(events, lambda: count(events, TextDelta) == 3)
        assert marks(events) == [1, 2, "TurnDone", 1]
        driver._enqueue_frame({"type": WAKE, "token": driver._hold}, 0)
        await until(events, lambda: marks(events)[-1] == 0)
        assert marks(events) == [1, 2, "TurnDone", 1, 0]
        assert driver._hold is None and driver._wake is None  # its own timer is cancelled
    finally:
        await driver.close()


@pytest.mark.parametrize("held", [False, True])
async def test_an_exit_drops_the_count_to_zero_before_its_error(held: bool) -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=True))
        if held:
            feed(spawner, result_frame(), task_notification("a1", "blk1"))
        feed(spawner, text_delta("x"))
        await until(events, lambda: count(events, TextDelta) == 1)
        spawner.children[0].process.exit(1)  # the CLI dies on its own
        await until(events, lambda: count(events, Error) == 1)
        assert marks(events, ENDS) == (
            [1, "TurnDone", 0, "Error"] if held else [1, 0, "TurnDone", "Error"]
        )
        assert driver._wake is None
    finally:
        await driver.close()


async def test_an_overflow_drops_the_count_to_zero_before_its_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    limits(monkeypatch, count=4)
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=True))
        await until(events, lambda: count(events, BackgroundChanged) == 1)
        feed(spawner, *[text_delta("x")] * 8)
        await until(events, lambda: count(events, Error) == 1)
        assert marks(events, ENDS) == [1, 0, "TurnDone", "Error"]
    finally:
        await driver.close()


async def test_an_agent_still_running_as_its_turn_ends_counts_before_turn_done() -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=False), text_delta("x"))
        await until(events, lambda: count(events, TextDelta) == 1)
        assert marks(events) == []  # a foreground agent while its turn runs
        feed(spawner, result_frame())
        await until(events, lambda: count(events, TurnDone) == 1)
        assert marks(events) == [1, "TurnDone"]
        feed(spawner, task_notification("a1", "blk1"), init_frame())
        await until(events, lambda: count(events, TurnStarted) == 1)
        assert marks(events) == [1, "TurnDone", "TurnStarted", 0]
    finally:
        await driver.close()


async def test_an_async_launched_tool_result_puts_its_agent_in_the_background() -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1"), text_delta("x"))
        await until(events, lambda: count(events, TextDelta) == 1)
        assert marks(events) == []
        feed(spawner, launched("blk2"), launched("blk1"), text_delta("y"))
        await until(events, lambda: count(events, TextDelta) == 2)
        assert marks(events) == [1]
    finally:
        await driver.close()


@pytest.mark.parametrize("signal", ["task_started", "task_updated"])
async def test_a_resumed_agent_runs_in_the_background(signal: str) -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=False), task_updated("a1", "stopped"))
        feed(spawner, task_updated("other", "running"), text_delta("x"))
        await until(events, lambda: count(events, TextDelta) == 1)
        assert marks(events) == [] and driver._hold is None  # a foreground agent's end holds none
        resume = (
            agent("a1", "blk1", is_backgrounded=False)
            if signal == "task_started"
            else task_updated("a1", "running")
        )
        feed(spawner, resume, text_delta("y"))
        await until(events, lambda: count(events, TextDelta) == 2)
        assert marks(events) == [1]
    finally:
        await driver.close()


@pytest.mark.parametrize(
    ("task_type", "counted"),
    [("local_agent", True), ("local_workflow", True), ("local_bash", False), (None, False)],
)
async def test_only_agent_and_workflow_tasks_count(task_type: str | None, counted: bool) -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        frame = {**task_started("t1", "blk1"), "is_backgrounded": True}
        if task_type is not None:
            frame["task_type"] = task_type
        feed(spawner, frame, task_updated("t1", "running"), launched("blk1"), result_frame())
        await until(events, lambda: count(events, TurnDone) == 1)
        assert marks(events) == ([1, "TurnDone"] if counted else ["TurnDone"])
    finally:
        await driver.close()


async def test_a_model_switch_sends_no_count_of_its_own() -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        feed(spawner, agent("a1", "blk1", is_backgrounded=True), result_frame())
        await until(events, lambda: count(events, TurnDone) == 1)
        await driver.set_model("sonnet")
        # Readers keep the count across session.started, so the switch changes nothing in it.
        assert marks(events, (BackgroundChanged, SessionStarted)) == [1, "SessionStarted"]
    finally:
        await driver.close()
