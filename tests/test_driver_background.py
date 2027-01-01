"""The driver's background-agent count (`background.changed`): fixture replays and synthetic
frames; no native provider, transcript or vault access."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import re
from collections.abc import Callable
from typing import Any

import pytest

from tests.conversations.test_session import HANG_GUARD_S, fixture
from tests.test_driver_limits import Events, feed, limits, make_driver
from tests.test_driver_runs import task_notification, task_started, task_updated
from viki_agent.drivers.claude.driver import WAKE
from viki_agent.events import (
    BackgroundChanged,
    CommandsChanged,
    Error,
    SessionStarted,
    TextDelta,
    TurnDone,
    TurnStarted,
)

from replay import SID, init_frame, out, result_frame, text_delta, user_in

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


async def test_a_connectors_prompts_join_the_menu_when_claude_code_adds_them() -> None:
    driver, _, events = make_driver(fixture("profile-steer-fold"))
    try:
        started = await driver.open()
        await driver.send("synthetic")
        await until(events, lambda: count(events, CommandsChanged) == 1)
    finally:
        await driver.close()
    [changed] = [event for event in events if isinstance(event, CommandsChanged)]
    before, after = ({c.name for c in e.commands} for e in (started, changed))
    # The names a start frame of the same servers lists, which hold no space.
    assert after - before == {
        "mcp__claude_ai_Example_Notes__save-as-note",
        "mcp__claude_ai_Example_Notes__save-as-list",
    }
    assert before <= after


async def test_a_command_list_that_did_not_change_is_not_sent_again() -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        row = {"name": "added", "description": ""}
        frame = {"type": "system", "subtype": "commands_changed", "commands": [row, 3]}
        feed(spawner, frame, frame, text_delta("x"))
        await until(events, lambda: count(events, TextDelta) == 1)
        assert count(events, CommandsChanged) == 1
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
        feed(spawner, task_notification("a2", "blk2"), text_delta("y"))
        await until(events, lambda: count(events, TextDelta) == 2)
        assert first is not None and driver._hold not in (None, first)
        driver._enqueue_frame({"type": WAKE, "token": first}, 0)  # the first arming's timer
        feed(spawner, text_delta("z"))
        await until(events, lambda: count(events, TextDelta) == 3)
        assert marks(events) == [1, 2, "TurnDone", 1]
        driver._enqueue_frame({"type": WAKE, "token": driver._hold}, 0)
        await until(events, lambda: marks(events)[-1] == 0)
        assert marks(events) == [1, 2, "TurnDone", 1, 0]
        assert driver._hold is None and driver._wake is None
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
        [_, cleared] = [event for event in events if isinstance(event, BackgroundChanged)]
        assert cleared.data().get("process_exit") == "failed"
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
        assert marks(events) == [] and driver._hold is None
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
    ("task_type", "expected"),
    [
        ("local_agent", [1, "TurnDone"]),
        ("local_workflow", [1, "TurnDone"]),
        ("local_bash", [0, "TurnDone"]),  # listed as a shell, never counted
        (None, ["TurnDone"]),
    ],
)
async def test_only_agent_and_workflow_tasks_count(
    task_type: str | None, expected: list[object]
) -> None:
    driver, spawner, events = make_driver([user_in(), out(init_frame())])
    try:
        await driver.open()
        await driver.send("synthetic")
        frame = {**task_started("t1", "blk1"), "is_backgrounded": True}
        if task_type is not None:
            frame["task_type"] = task_type
        feed(spawner, frame, task_updated("t1", "running"), launched("blk1"), result_frame())
        await until(events, lambda: count(events, TurnDone) == 1)
        assert marks(events) == expected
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


STAMP = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z")


def shell(
    task_id: str, tool_use_id: str, *, backgrounded: bool = True, description: str = "npm run dev"
) -> dict[str, Any]:
    """The CLI's own task frame for a shell, in the captured shape (2.1.332)."""
    return {
        "type": "system",
        "subtype": "task_started",
        "task_id": task_id,
        "tool_use_id": tool_use_id,
        "description": description,
        "is_backgrounded": backgrounded,
        "task_type": "local_bash",
    }


def tool_use(tool_use_id: str, name: str = "Bash", **tool_input: Any) -> dict[str, Any]:
    block = {"type": "tool_use", "id": tool_use_id, "name": name, "input": tool_input}
    message = {"id": f"msg_{tool_use_id}", "role": "assistant", "content": [block]}
    return {"type": "assistant", "message": message, "parent_tool_use_id": None, "session_id": SID}


def listed(events: Events) -> list[list[str]]:
    """Each background.changed frame's shells, by block id, in emit order."""
    return [
        [entry.block_id for entry in event.shells]
        for event in events
        if isinstance(event, BackgroundChanged)
    ]


def frames(events: Events) -> list[BackgroundChanged]:
    return [event for event in events if isinstance(event, BackgroundChanged)]


def counted(events: Events) -> set[int]:
    return {event.agents for event in events if isinstance(event, BackgroundChanged)}


async def settle(spawner: Any, events: Events, *frames: dict[str, Any]) -> None:
    """Feed frames, then a marker the pump reaches only after all of them."""
    seen = count(events, TextDelta)
    feed(spawner, *frames, text_delta("."))
    await until(events, lambda: count(events, TextDelta) == seen + 1)


async def started(script: list[Any] | None = None) -> tuple[Any, Any, Events]:
    driver, spawner, events = make_driver(script or [user_in(), out(init_frame())])
    await driver.open()
    await driver.send("synthetic")
    return driver, spawner, events


@pytest.mark.parametrize("status", ["completed", "stopped", "failed"])
async def test_a_backgrounded_shell_is_listed_until_its_notification(status: str) -> None:
    driver, spawner, events = await started()
    try:
        await settle(spawner, events, shell("b1", "toolu_b1"))
        frame = frames(events)[-1]
        assert isinstance(frame, BackgroundChanged) and frame.agents == 0
        (entry,) = frame.shells
        assert (entry.block_id, entry.description) == ("toolu_b1", "npm run dev")
        assert STAMP.fullmatch(entry.started_at)
        assert frame.data() == {"agents": 0, "shells": [dataclasses.asdict(entry)]}
        await settle(spawner, events, task_notification("b1", "toolu_b1", status))
        assert listed(events) == [["toolu_b1"], []]
        assert frames(events)[-1].data() == {"agents": 0}
        assert counted(events) == {0} and driver._hold is None
    finally:
        await driver.close()


@pytest.mark.parametrize("tool", ["Bash", "PowerShell"])
async def test_the_input_flag_lists_a_shell_its_start_frame_calls_foreground(tool: str) -> None:
    driver, spawner, events = await started()
    try:
        await settle(
            spawner,
            events,
            tool_use("toolu_b1", tool, command="npm run dev", run_in_background=True),
            shell("b1", "toolu_b1", backgrounded=False),
        )
        assert listed(events) == [["toolu_b1"]] and counted(events) == {0}
        assert "toolu_b1" not in driver._shell_inputs  # its start used it up
        assert not any(isinstance(event, Error) for event in events)
    finally:
        await driver.close()


async def test_a_foreground_shell_and_a_background_agent_are_not_listed() -> None:
    captured = [
        entry["frame"]
        for entry in fixture("profile-steer-stop-2.1.332")
        if entry["dir"] == "out"
        and (
            entry["frame"].get("task_type") == "local_bash"
            or (
                entry["frame"].get("type") == "assistant"
                and "toolu_01MVf1gkCKgeYqaKGzNn7P9U" in json.dumps(entry["frame"])
            )
        )
    ]
    assert [frame["type"] for frame in captured] == ["assistant", "system"]
    assert captured[1]["is_backgrounded"] is False
    driver, spawner, events = await started()
    try:
        await settle(
            spawner,
            events,
            *captured,
            tool_use("toolu_b2", "Bash", command="ls", run_in_background=False),
            shell("b2", "toolu_b2", backgrounded=False),
            # An Agent's own flag never makes a shell, even on a task naming its id.
            tool_use("toolu_a1", "Agent", prompt="look", run_in_background=True),
            shell("a1", "toolu_a1", backgrounded=False),
            agent("a2", "toolu_a2", is_backgrounded=True),
        )
        assert marks(events) == [1] and listed(events) == [[]]
    finally:
        await driver.close()


async def test_a_shell_without_a_tool_use_id_is_not_listed() -> None:
    driver, spawner, events = await started()
    try:
        frame = shell("b1", "")
        await settle(spawner, events, frame, {**frame, "task_id": "b2", "tool_use_id": None})
        assert listed(events) == []
    finally:
        await driver.close()


async def test_a_second_task_for_a_listed_tool_use_id_is_not_listed() -> None:
    # The window keys a row by the tool use id, so one id must list at most one shell.
    driver, spawner, events = await started()
    try:
        await settle(spawner, events, shell("b1", "toolu_b1"), shell("b2", "toolu_b1"))
        assert listed(events) == [["toolu_b1"]] and list(driver._shells) == ["b1"]
        await settle(spawner, events, task_notification("b1", "toolu_b1"))
        assert listed(events) == [["toolu_b1"], []]
        await settle(spawner, events, shell("b3", "toolu_b1"))
        assert listed(events)[-1] == ["toolu_b1"]
    finally:
        await driver.close()


@pytest.mark.parametrize(
    ("tool_use_id", "listed_shell"),
    [("t" * 128, True), ("t" * 129, False), ("é" * 65, False), ("é" * 64, True), (7, False)],
    ids=["128-chars", "129-chars", "130-bytes", "128-bytes", "not-a-string"],
)
async def test_a_tool_use_id_is_bounded_where_it_enters(
    tool_use_id: Any, listed_shell: bool
) -> None:
    driver, spawner, events = await started()
    try:
        frame = {**shell("b1", "x"), "tool_use_id": tool_use_id}
        await settle(spawner, events, frame)
        assert (len(driver._shells) == 1) is listed_shell
        assert listed(events) == ([[tool_use_id]] if listed_shell else [])
    finally:
        await driver.close()


async def test_a_flagged_call_with_a_too_long_id_is_not_remembered() -> None:
    driver, spawner, events = await started()
    try:
        long_id = "t" * 129
        await settle(spawner, events, tool_use(long_id, command="x", run_in_background=True))
        assert driver._shell_inputs == {}
        await settle(spawner, events, shell("b1", long_id, backgrounded=False))
        assert listed(events) == []
    finally:
        await driver.close()


@pytest.mark.parametrize("status", ["completed", "failed", "killed", "stopped"])
async def test_a_terminal_update_removes_a_shell(status: str) -> None:
    driver, spawner, events = await started()
    try:
        await settle(spawner, events, shell("b1", "toolu_b1"), task_updated("b1", "running"))
        assert listed(events) == [["toolu_b1"]]  # running is not an end, and no new frame
        await settle(spawner, events, task_updated("b1", status))
        assert listed(events) == [["toolu_b1"], []] and counted(events) == {0}
    finally:
        await driver.close()


async def test_the_process_end_drops_its_shells_before_the_error() -> None:
    driver, spawner, events = await started()
    try:
        await settle(
            spawner, events, shell("b1", "toolu_b1"), agent("a1", "blk1", is_backgrounded=True)
        )
        spawner.children[0].process.exit(1)
        await until(events, lambda: count(events, Error) == 1)
        assert marks(events, ENDS) == [0, 1, 0, "TurnDone", "Error"]
        assert listed(events) == [["toolu_b1"], ["toolu_b1"], []]
        assert driver._shells == {} and driver._shell_inputs == {}
    finally:
        await driver.close()


async def test_an_agent_ending_beside_a_shell_keeps_the_shell_and_holds_only_the_count() -> None:
    driver, spawner, events = await started()
    try:
        await settle(
            spawner, events, agent("a1", "blk1", is_backgrounded=True), shell("b1", "toolu_b1")
        )
        await settle(spawner, events, task_notification("a1", "blk1"), result_frame())
        await settle(spawner, events, init_frame())  # the continuation turn ends the hold
        assert marks(events) == [1, 1, "TurnDone", "TurnStarted", 0]
        assert listed(events) == [[], ["toolu_b1"], ["toolu_b1"]]
    finally:
        await driver.close()


@pytest.mark.parametrize(
    ("description", "expected"),
    [
        ("  npm run\n dev\t--port 5173  ", "npm run dev --port 5173"),
        ("x" * 160, "x" * 160),
        ("y" * 161, "y" * 159 + "…"),
        ("z\n" * 200, ("z " * 80)[:159] + "…"),
        ("", ""),
    ],
    ids=["flattened", "exactly-160", "cut-at-161", "many-lines", "empty"],
)
async def test_a_description_is_one_line_of_at_most_160_characters(
    description: str, expected: str
) -> None:
    driver, spawner, events = await started()
    try:
        await settle(spawner, events, shell("b1", "toolu_b1", description=description))
        (entry,) = driver._shells.values()
        assert entry.description == expected and len(entry.description) <= 160
    finally:
        await driver.close()


async def test_eleven_shells_list_the_newest_ten_in_start_order() -> None:
    driver, spawner, events = await started()
    try:
        await settle(spawner, events, *[shell(f"b{n}", f"toolu_{n}") for n in range(1, 12)])
        assert listed(events)[-1] == [f"toolu_{n}" for n in range(2, 12)]
        await settle(spawner, events, task_notification("b5", "toolu_5"))
        # The oldest still runs, so it comes back once a newer one ends.
        assert listed(events)[-1] == [f"toolu_{n}" for n in (1, 2, 3, 4, 6, 7, 8, 9, 10, 11)]
        await settle(spawner, events, task_notification("b1", "toolu_1"))
        assert listed(events)[-1] == [f"toolu_{n}" for n in (2, 3, 4, 6, 7, 8, 9, 10, 11)]
        assert all(len(shells) <= 10 for shells in listed(events)) and counted(events) == {0}
    finally:
        await driver.close()


async def test_the_remembered_shells_and_tool_ids_keep_the_newest_64() -> None:
    driver, spawner, events = await started()
    try:
        await settle(spawner, events, *[shell(f"b{n}", f"toolu_{n}") for n in range(65)])
        assert len(driver._shells) == 64 and "b0" not in driver._shells
        flagged = [tool_use(f"toolu_f{n}", command="x", run_in_background=True) for n in range(65)]
        await settle(spawner, events, *flagged)
        assert len(driver._shell_inputs) == 64 and "toolu_f0" not in driver._shell_inputs
        await settle(
            spawner,
            events,
            task_notification("b64", "toolu_64"),
            shell("f0", "toolu_f0", backgrounded=False),  # its tool id was forgotten
            shell("f1", "toolu_f1", backgrounded=False),
        )
        assert "f0" not in driver._shells and "f1" in driver._shells
    finally:
        await driver.close()


async def test_no_frame_goes_out_when_the_list_did_not_change() -> None:
    driver, spawner, events = await started()
    try:
        await settle(spawner, events, shell("b1", "toolu_b1", description="first"))
        before = driver._shells["b1"]
        await settle(
            spawner,
            events,
            shell("b1", "toolu_b1", description="again"),  # a repeat start keeps the entry
            task_notification("other", "toolu_x"),
            task_updated("b1", "running"),
            result_frame(),
        )
        assert driver._shells["b1"] is before and before.description == "first"
        assert listed(events) == [["toolu_b1"]]
    finally:
        await driver.close()


async def test_an_end_that_arrives_before_its_start_lists_nothing() -> None:
    driver, spawner, events = await started()
    try:
        await settle(
            spawner,
            events,
            task_notification("b1", "toolu_b1"),
            shell("b1", "toolu_b1"),
            task_updated("b2", "killed"),
            shell("b2", "toolu_b2"),
        )
        assert listed(events) == [] and driver._shells == {}
    finally:
        await driver.close()
