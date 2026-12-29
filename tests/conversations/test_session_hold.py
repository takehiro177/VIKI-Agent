"""Messages the running reply does not take: the session actor holds them and sends each as an
ordinary next message once that reply ends. Synthetic drivers only."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_session import (
    HANG_GUARD_S,
    Drivers,
    GatedDriver,
    Seen,
    eventually,
    gated,
    watch,
)
from tests.conversations.test_session_steer import (
    IMAGE,
    SENT,
    SteeringDriver,
    dropped,
    ended,
)
from viki_agent.conversations.chat_messages import from_chat
from viki_agent.conversations.stream_state import MAX_STEERS
from viki_agent.conversations.turn_parts import ExcerptPart
from viki_agent.drivers.base import StartError, SteerRefused
from viki_agent.drivers.claude.control import Launch
from viki_agent.events import Event, SteerEnded, TurnDone, Usage
from viki_agent.session import (
    CommandDispatchRejected,
    CommandDispatchResult,
    SessionActor,
    stopping_all,
)
from viki_agent.state import Prefs
from viki_agent.turn_input import TurnInput

from replay import SID

LOST = CommandDispatchResult("not_dispatched", "runtime_changed")


class RefusingDriver(SteeringDriver):
    """Takes no steer while `refuses`, and runs each message it is sent until `finish`."""

    def __init__(self, emit: Callable[[Event], None]) -> None:
        super().__init__(emit)
        self.refuses = True

    async def steer(self, turn: TurnInput, steer_id: str, /) -> None:
        await super().steer(turn, steer_id)
        if self.refuses:
            raise SteerRefused

    async def send(self, text: str) -> None:
        self.busy = True
        self.calls.append(f"send {text}")

    async def send_turn(self, turn: TurnInput) -> None:
        self.busy = True
        self.calls.append(f"send {turn.text} +{len(turn.attachments)}")

    async def interrupt(self) -> None:
        await super().interrupt()
        self.finish("cancelled")

    def finish(self, status: Any = "success") -> None:
        self.busy = False
        self.emit(TurnDone(status=status, usage=Usage()))

    @property
    def sent(self) -> list[str]:
        return [call.removeprefix("send ") for call in self.calls if call.startswith("send ")]


class RefusingDrivers(Drivers):
    def __call__(self, launch: Launch, prefs: Prefs, emit: Callable[[Event], None]) -> GatedDriver:
        driver = RefusingDriver(emit)
        self.made.append((driver, launch, prefs, emit))
        self.created.set()
        return driver

    def driver(self, index: int = 0) -> RefusingDriver:
        driver = self.made[index][0]
        assert isinstance(driver, RefusingDriver)
        return driver


class Chat:
    """A chat whose agent is at work, and the messages sent to it meanwhile."""

    def __init__(self, tmp_path: Path, drivers: Drivers | None = None) -> None:
        self.drivers = drivers or RefusingDrivers()
        self.actor: SessionActor = gated(tmp_path, self.drivers).create(SID)
        self.intents: list[str] = []
        self.waits: list[str] = []

    async def begin(self) -> tuple[SessionActor, Any, Seen]:
        assert await self.actor.start()
        driver = self.drivers.made[0][0]
        driver.busy = True
        return self.actor, driver, watch(self.actor)

    def send(
        self,
        turn: TurnInput | str,
        accepted: Callable[[], Awaitable[None]] | None = None,
    ) -> asyncio.Task[CommandDispatchResult]:
        value = TurnInput(turn) if isinstance(turn, str) else turn

        async def accept() -> TurnInput:
            if accepted is not None:
                await accepted()
            return value

        async def intent() -> None:
            self.intents.append(value.text)

        return asyncio.create_task(
            self.actor.send_command(
                expected_generation=self.actor.generation,
                accept=accept,
                dispatch_intent=intent,
                on_wait=lambda: self.waits.append(value.text),
            )
        )

    async def held(self, turn: TurnInput | str, **how: Any) -> asyncio.Task[CommandDispatchResult]:
        """Send it and return once it waits."""
        count = len(self.waits)
        task = self.send(turn, **how)
        await eventually(lambda: len(self.waits) > count or task.done())
        assert not task.done()
        return task


async def done(task: asyncio.Task[CommandDispatchResult]) -> CommandDispatchResult:
    return await asyncio.wait_for(task, HANG_GUARD_S)


def ids(actor: SessionActor) -> list[str]:
    return [
        item["data"]["steer_id"]
        for item in actor._stream.snapshot()["events"]
        if item["type"] == "steer.pending"
    ]


@pytest.mark.parametrize("images", [(), (IMAGE,)], ids=["text", "image"])
async def test_a_refused_message_waits_and_is_the_next_one(tmp_path: Path, images: Any) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    task = await chat.held(TurnInput("look at this", images))
    [steer_id] = driver.steers
    # One row, which says that it waits for the end; nothing says that it did not get there.
    assert seen.types == ["steer.pending", "steer.pending"]
    assert [event["data"].get("held", False) for event in seen] == [False, True]
    assert {event["data"]["steer_id"] for event in seen} == {steer_id}
    assert ids(actor) == [steer_id]
    assert actor.busy and driver.sent == []

    driver.finish()
    assert await done(task) == SENT
    assert driver.sent == ["look at this" + (" +1" if images else "")]
    assert seen.types[2:] == ["turn.done", "steer.ended", "user.message", "turn.started"]
    assert ended(seen) == [{"steer_id": steer_id, "outcome": "started"}]
    [message] = [event["data"] for event in seen if event["type"] == "user.message"]
    assert message["text"] == "look at this"
    assert len(message.get("attachments", [])) == len(images)
    # Its safety checks ran again, right before the write.
    assert chat.intents == ["look at this"] * 2
    driver.finish()
    assert not actor.busy and ids(actor) == [] and driver.sent == driver.sent[:1]
    await actor.close()


async def test_messages_go_out_one_reply_each_in_the_order_they_were_sent(tmp_path: Path) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    tasks = [await chat.held("0")]
    driver.refuses = False  # the agent would take one now, ahead of the one that waits
    for number in range(1, MAX_STEERS):
        tasks.append(await chat.held(str(number)))
    assert driver.steers == [seen[0]["data"]["steer_id"]]  # only the first was offered to it
    with pytest.raises(CommandDispatchRejected, match="turn_running"):
        await chat.send("one too many")
    with pytest.raises(CommandDispatchRejected, match="turn_running"):  # a caller that can't wait
        await actor.send_command(
            expected_generation=actor.generation, accept=_never, dispatch_intent=_never
        )
    assert len(ids(actor)) == MAX_STEERS

    for number, task in enumerate(tasks):
        driver.finish()
        assert await done(task) == SENT
        assert driver.sent == [str(n) for n in range(number + 1)]
    # Nothing waits any more, so the next message joins the reply again.
    assert await done(chat.send("joins")) == SENT
    assert driver.calls[-1] == "steer joins"
    await actor.close()


async def _never() -> Any:
    raise AssertionError("not asked")


async def test_a_held_message_stays_behind_the_steers_its_agent_has(tmp_path: Path) -> None:
    chat = Chat(tmp_path)
    actor, driver, _ = await chat.begin()
    driver.refuses = False
    assert await done(chat.send("first")) == SENT
    driver.refuses = True
    task = await chat.held("second")
    driver.finish()  # the agent starts the first one next
    await asyncio.sleep(0)
    assert driver.sent == [] and not task.done()
    driver.end(0, "started")
    assert await done(task) == SENT
    assert driver.sent == ["second"]
    await actor.close()


@pytest.mark.parametrize("then", ["another message", "stop"])
async def test_what_comes_between_the_end_of_the_reply_and_the_send_changes_nothing(
    tmp_path: Path, then: str
) -> None:
    chat = Chat(tmp_path)
    actor, driver, _ = await chat.begin()
    first = await chat.held("first")
    async with actor._lock:  # as while the user picks a model
        later = chat.send("later") if then == "another message" else None
        await asyncio.sleep(0)  # it is next at the lock, ahead of the one that waits
        driver.finish()
        await asyncio.sleep(0)
        if then == "stop":
            await actor.interrupt()
    assert await done(first) == SENT
    assert driver.sent == ["first"]
    if later is not None:
        assert not later.done()
        driver.finish()
        assert await done(later) == SENT
        assert driver.sent == ["first", "later"]
    await actor.close()


async def test_a_task_begun_in_stop_all_stops_one_chat_as_any_other_after_it(
    tmp_path: Path,
) -> None:
    chat = Chat(tmp_path)
    actor, driver, _ = await chat.begin()
    first = await chat.held("first")
    over = asyncio.Event()

    async def later() -> None:
        await over.wait()
        await actor.interrupt()

    with stopping_all():
        task = asyncio.create_task(later())
        await asyncio.sleep(0)
    over.set()
    await task
    assert await done(first) == SENT and driver.sent == ["first"]
    await actor.close()


async def test_stop_ends_the_reply_and_the_waiting_message_runs_next(tmp_path: Path) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    first, second = await chat.held("first"), await chat.held("second")
    await actor.interrupt()
    assert await done(first) == SENT
    assert driver.sent == ["first"] and not second.done()
    await actor.interrupt()
    assert await done(second) == SENT
    assert driver.sent == ["first", "second"]
    assert [event["outcome"] for event in ended(seen)] == ["started", "started"]
    await actor.close()


@pytest.mark.parametrize("at", ["waiting", "refusing", "accept", "relaunch"])
async def test_stop_all_lets_no_waiting_message_start_a_reply(tmp_path: Path, at: str) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()

    async def stop_all() -> None:  # as `DecisionLoopService.stop_missions`, in a chat it stops
        with stopping_all():
            await asyncio.create_task(actor.interrupt())

    if at == "refusing":
        gate, steer = asyncio.Event(), driver.steer

        async def slow(turn: TurnInput, steer_id: str, /) -> None:
            await gate.wait()
            await steer(turn, steer_id)

        driver.steer = slow
        task = chat.send("next")
        await seen.until("steer.pending", 1, HANG_GUARD_S)
        await stop_all()
        gate.set()
        assert await done(task) == LOST
    elif at == "accept":
        assert await done(chat.send("next", stop_all)) == LOST
    else:
        tasks = [await chat.held("next"), await chat.held("and then")]
        if at == "relaunch":
            await actor.set_effort("high")
            driver.close_gate.clear()
            driver.finish()
            await asyncio.wait_for(driver.closing.wait(), HANG_GUARD_S)
            await stop_all()
            driver.close_gate.set()
        else:
            await stop_all()
        assert {(await done(task)).status for task in tasks} == {"not_dispatched"}
        assert [end["outcome"] for end in ended(seen)] == ["dropped"] * 2
    calls = [call for made in chat.drivers.made for call in made[0].calls]
    assert not actor.busy and not [call for call in calls if call.startswith("send ")]
    assert "user.message" not in seen.types and "error" not in seen.types
    # It ends what was sent before it, not what the user types next.
    assert await done(chat.send("a new one")) == SENT
    await actor.close()


@pytest.mark.parametrize("loss", ["close", "crash"])
async def test_a_dropped_message_of_another_chat_says_where_it_came_from(
    tmp_path: Path, loss: str
) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    task = await chat.held(from_chat("Rebase.", "codex", "T3 plan"))
    if loss == "close":
        await actor.close()
    else:
        driver.crash([])
    assert (await done(task)).status == "not_dispatched"
    [end] = ended(seen)
    assert end["sent_from"] == {"agent": "codex", "title": "T3 plan"}
    await actor.close()


@pytest.mark.parametrize("during", ["accept", "intent"])
@pytest.mark.parametrize("what", ["stop", "end"])
async def test_a_reply_that_ends_under_a_message_does_not_lose_it(
    tmp_path: Path, during: str, what: str
) -> None:
    chat = Chat(tmp_path)
    actor, driver, _ = await chat.begin()
    actor.provider = "codex"  # its messages name the turn they join

    async def ends() -> None:
        if not driver.busy:
            return
        await (actor.interrupt() if what == "stop" else _finish(driver))

    if during == "accept":
        task = chat.send("late", ends)
    else:
        context = actor._with_root_context

        async def slow(text: str) -> str:
            await ends()
            return await context(text)

        actor._with_root_context = slow
        task = chat.send("late")
    assert await done(task) == SENT
    assert driver.sent == ["late"] and driver.steers == []
    await actor.close()


async def _finish(driver: RefusingDriver) -> None:
    driver.finish()


async def test_a_reply_that_ended_as_its_agent_refused_is_not_waited_for(tmp_path: Path) -> None:
    chat = Chat(tmp_path)
    actor, driver, _ = await chat.begin()
    driver.on_steer = lambda _id: driver.finish()  # the end came before the refusal
    assert await done(chat.send("too late")) == SENT
    assert driver.sent == ["too late"]
    await actor.close()


@pytest.mark.parametrize("loss", ["close", "crash", "window gone", "app exit"])
async def test_a_message_that_can_no_longer_be_sent_ends_dropped_once(
    tmp_path: Path, loss: str
) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    tasks = [await chat.held("one"), await chat.held("two")]
    waiting = ids(actor)
    if loss == "close":
        assert await actor.close()
    elif loss == "crash":
        driver.crash([])  # the turn ends first, so the first one is about to go
    elif loss == "window gone":
        actor.abandon("browser_gone")
    else:
        for task in tasks:
            task.cancel()
    results = await asyncio.gather(*tasks, return_exceptions=True)
    if loss == "app exit":
        assert all(isinstance(result, asyncio.CancelledError) for result in results)
        await actor.close()
    else:
        assert results == [LOST, LOST]
    assert ended(seen) == dropped(waiting)
    assert driver.sent == [] and not actor.busy and len(chat.drivers.made) == 1


async def test_what_waits_outlives_the_process_that_is_replaced_for_it(tmp_path: Path) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    first, second = await chat.held("first"), await chat.held("second")
    await actor.set_effort("high")  # takes a new process, like a changed folder
    driver.close_gate.clear()
    driver.finish()
    await asyncio.wait_for(driver.closing.wait(), HANG_GUARD_S)
    assert actor.busy and not actor.live  # no other sender takes the chat for idle now
    driver.close_gate.set()
    assert await done(first) == SENT
    replacement = chat.drivers.made[1][0]
    assert isinstance(replacement, RefusingDriver) and replacement.sent == ["first"]
    assert not second.done()
    replacement.finish()
    assert await done(second) == SENT
    assert replacement.sent == ["first", "second"] and driver.sent == []
    assert [event["outcome"] for event in ended(seen)] == ["started", "started"]
    await actor.close()


async def test_a_window_that_goes_during_the_relaunch_ends_what_waits_before_the_close(
    tmp_path: Path,
) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    task = await chat.held("first")
    waiting = ids(actor)
    await actor.set_effort("high")
    driver.close_gate.clear()
    driver.finish()
    await asyncio.wait_for(driver.closing.wait(), HANG_GUARD_S)
    actor.abandon("browser_gone")
    assert seen.types[-2:] == ["steer.ended", "session.closed"]
    driver.close_gate.set()
    assert (await done(task)).status == "not_dispatched"
    assert ended(seen) == dropped(waiting) and len(chat.drivers.made) == 1


@pytest.mark.parametrize("refused_by", ["its start", "the limit of open chats"])
async def test_when_the_next_process_does_not_start_all_that_waits_ends_dropped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, refused_by: str
) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    tasks = [await chat.held("one"), await chat.held("two")]
    waiting = ids(actor)
    await actor.set_effort("high")

    async def refused(self: RefusingDriver) -> Any:
        raise StartError("bad_request", "The folder is gone.")

    if refused_by == "its start":
        monkeypatch.setattr(RefusingDriver, "open", refused)
    else:
        actor._admit = lambda _actor: False
    driver.finish()
    results = await asyncio.wait_for(asyncio.gather(*tasks), HANG_GUARD_S)
    assert results == [CommandDispatchResult("not_dispatched", "start_failed"), LOST]
    assert sorted(ended(seen), key=lambda end: waiting.index(end["steer_id"])) == dropped(waiting)
    assert seen.types.count("error") == 1 and not actor.busy
    # Nobody tried again for the second.
    assert len(chat.drivers.made) == (2 if refused_by == "its start" else 1)


async def test_an_agent_without_steers_gets_the_message_next_too(tmp_path: Path) -> None:
    chat = Chat(tmp_path, Drivers())
    actor, driver, _ = await chat.begin()
    driver.release.set()
    task = await chat.held("go on")
    driver.busy = False
    actor._emit(TurnDone(status="success", usage=Usage()))
    assert await done(task) == SENT
    assert driver.calls[-1] == "send go on"
    await actor.close()


async def test_a_quoted_note_goes_out_as_it_was_when_the_message_was_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    reads: list[int] = []

    def resolve(*_args: Any) -> list[str]:
        reads.append(1)
        return [f"quoted {len(reads)}"]

    monkeypatch.setattr("viki_agent.session.resolve_excerpts", resolve)
    chat = Chat(tmp_path)
    actor, driver, _ = await chat.begin()
    actor._excerpt_vault = object()  # type: ignore[assignment]
    part = ExcerptPart(str(uuid.uuid4()), "note.md", 1, 2, "0" * 64)
    task = await chat.held(TurnInput("see", (), (part,)))
    driver.finish()
    assert await done(task) == SENT
    assert driver.sent == ["see\nquoted 1"] and reads == [1]
    await actor.close()


async def test_a_turn_of_the_agents_own_delays_the_message_again(tmp_path: Path) -> None:
    chat = Chat(tmp_path)
    actor, driver, seen = await chat.begin()
    task = await chat.held("after both")
    async with actor._lock:
        driver.finish()
        await asyncio.sleep(0)
        driver.busy = True  # Claude Code can begin a turn by itself
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert driver.sent == [] and not task.done() and ended(seen) == []
    driver.finish()
    assert await done(task) == SENT
    assert driver.sent == ["after both"]
    await actor.close()


async def test_a_close_for_a_turn_is_refused_while_a_message_waits(tmp_path: Path) -> None:
    chat = Chat(tmp_path)
    actor, driver, _ = await chat.begin()
    task = await chat.held("next")
    with pytest.raises(CommandDispatchRejected, match="runtime_changed"):
        await actor.close(expected_generation=actor.generation, expected_turn_id=actor._turn_id)
    assert not await actor.close(idle_only=True)
    driver.emit(SteerEnded(steer_id=ids(actor)[0], outcome="started"))  # not its to end
    assert not task.done() and actor.busy
    await actor.close()
    assert await done(task) == LOST
