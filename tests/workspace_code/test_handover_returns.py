"""Work that ends after its reply comes back by itself (`code/handover_returns.py`), over
`test_handovers`' rig: a real store and worker service, the asking chat played by `Asker`."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_handovers import HANG_GUARD_S, Chats, patient_store
from tests.workspace_code.test_worker_chats import CALLER
from viki_agent.code.handover_returns import JOIN_S, MAX_RETURNS, AskingChat
from viki_agent.code.handovers import HandoverRefused
from viki_agent.conversations.handovers import returned
from viki_agent.session import CommandDispatchRejected
from viki_agent.state import AppState, Prefs


class Asker(Chats):
    """The asking chat is open and in its first turn. `send` asks its guards and emits its events
    in the order of `SessionActor.send`; `during` runs between its two guards."""

    def __init__(self, tmp_path: Path) -> None:
        self.joins: list[tuple[float, asyncio.Event]] = []
        super().__init__(AppState(tmp_path / "state.json", Prefs()).store, tmp_path)
        self.told: list[tuple[tuple[str, str], ...]] = []  # what each message named
        self.answer: bool | None = True
        self.during: Callable[[], object] = lambda: None
        self.open()

    def open(self) -> None:
        self.asking[CALLER] = AskingChat(
            agent="claude", generation="one", live=True, busy=True, waiting=False, interrupts=0,
            mode="auto", send=self.send, interrupt=self.interrupt,
        )  # fmt: skip

    def now(self, **changes: Any) -> None:
        self.asking[CALLER] = replace(self.asking[CALLER], **changes)

    def close(self) -> None:
        del self.asking[CALLER]
        self.emit(CALLER, "session.closed", reason="requested")

    def write(self) -> None:
        """A person's message, with its turn."""
        self.emit(CALLER, "user.message", text="Go on")
        self.begin()

    def begin(self) -> None:
        self.now(live=True, busy=True)
        self.emit(CALLER, "turn.started", turn_id="t")

    def end(self, status: str = "success") -> None:
        self.now(busy=False)
        self.emit(CALLER, "turn.done", status=status)

    async def send(
        self, text: str, *, expected_generation: str, current: Callable[[], bool]
    ) -> bool | None:
        def guard() -> None:
            chat = self.asking.get(CALLER)
            if chat is None or chat.generation != expected_generation or not current():
                raise CommandDispatchRejected("no_target")

        guard()
        self.during()
        await asyncio.sleep(0)
        guard()
        if self.answer is False:
            return False
        back = returned(text)
        assert back is not None
        self.emit(CALLER, "handover.returned", ended=back.ended)
        self.emit(CALLER, "turn.started", turn_id="r")
        guard()
        self.now(live=True, busy=True)
        self.told.append(back.ended)
        return self.answer

    async def interrupt(self) -> None:
        self.now(interrupts=self.asking[CALLER].interrupts + 1)
        self.end("cancelled")

    async def join(self, seconds: float) -> None:
        begun = (seconds, asyncio.Event())
        self.joins.append(begun)
        try:
            await begun[1].wait()
        finally:
            self.joins.remove(begun)

    async def joined(self) -> None:
        """Every join that has begun is over, and what it leads to is done."""
        await self.rest()
        for _, ended in self.joins:
            ended.set()
        await self.rest()

    async def rest(self) -> None:
        """Until nothing but a join is left to wait for."""
        async with asyncio.timeout(HANG_GUARD_S):
            await self.settle()
            while len(self.returns._tasks) != sum(not ended.is_set() for _, ended in self.joins):
                await self.settle()

    async def finish(self, number: int = 1) -> None:
        """The other chat's work ends."""
        self.turn(self.view(number).child, "Done.")
        await self.rest()

    def on_button(self) -> list[int]:
        return [view.number for view in self.handovers.views(CALLER) if view.held]

    async def ended_late(self) -> None:
        """One ask ended after the reply that made it."""
        await self.ask("codex")
        self.end()
        await self.finish()


@pytest.fixture
def chat(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Asker:
    patient_store(monkeypatch)
    return Asker(tmp_path)


# ---- by itself ---------------------------------------------------------------------------------


async def test_work_that_ends_after_the_reply_starts_one_turn(chat: Asker) -> None:
    await chat.ended_late()
    assert [seconds for seconds, _ in chat.joins] == [JOIN_S]
    assert chat.told == [] and chat.on_button() == []  # it is on its way
    await chat.joined()
    assert chat.told == [(("h1", "finished"),)]
    assert await chat.wait() == [(1, "finished", "Done.")]
    chat.end()
    await chat.joined()
    assert len(chat.told) == 1 and chat.on_button() == []


async def test_two_ends_within_the_join_share_a_message(chat: Asker) -> None:
    await chat.ask("codex")
    await chat.ask("codex")
    chat.end()
    await chat.finish(1)
    await chat.finish(2)
    await chat.joined()
    assert chat.told == [(("h1", "finished"), ("h2", "finished"))]


async def test_an_end_during_another_reply_comes_after_it(chat: Asker) -> None:
    await chat.ask("codex")
    chat.end()
    chat.write()
    await chat.finish()
    await chat.joined()
    assert chat.told == [] and chat.on_button() == []  # the reply may still read it
    chat.end()
    await chat.joined()
    assert chat.told == [(("h1", "finished"),)]


async def test_an_end_while_the_message_is_written_gets_its_own(chat: Asker) -> None:
    await chat.ask("codex")
    second = await chat.ask("codex")
    chat.end()
    await chat.finish()
    chat.during = lambda: chat.turn(second.child, "Done.")
    await chat.joined()
    chat.during = lambda: None
    assert chat.told == [(("h1", "finished"),)]
    chat.end()
    await chat.joined()
    await chat.joined()
    assert chat.told == [(("h1", "finished"),), (("h2", "finished"),)]


async def test_a_result_the_agent_does_not_read_starts_no_second_turn(chat: Asker) -> None:
    await chat.ended_late()
    await chat.joined()
    chat.end()
    await chat.joined()
    assert len(chat.told) == 1
    assert chat.on_button() == [1]  # the button has it


async def test_what_was_read_stopped_or_followed_up_does_not_come_back(chat: Asker) -> None:
    for _ in range(3):
        await chat.ask("codex")
    chat.store.bind_codex_thread(chat.view(3).child, "018d1234-7777-7999-8aaa-123456789012")
    await chat.finish(1)
    await chat.wait(1)
    await chat.handovers.stop(CALLER, 2)
    await chat.finish(3)
    await chat.follow_up(3)
    chat.end()
    await chat.joined()
    assert chat.told == [] and chat.on_button() == []


async def test_a_call_that_waits_for_the_result_gets_it_alone(chat: Asker) -> None:
    """A background agent of the asking chat can wait after the reply has ended."""
    await chat.ask("codex")
    await chat.ask("codex")
    waiting = await chat.waiting()
    chat.end()
    await chat.finish(1)
    await chat.joined()
    assert chat.told == [] and chat.on_button() == []
    await chat.finish(2)
    assert await waiting == [(1, "finished", "Done."), (2, "finished", "Done.")]
    await chat.joined()
    assert chat.told == [] and chat.on_button() == []


# ---- the gate ----------------------------------------------------------------------------------


GATES: dict[str, Callable[[Asker], object]] = {
    "off": lambda c: setattr(c.settings, "worker_mode", "off"),
    "plan pause": lambda c: setattr(c, "plan_held", True),
    "stop all": lambda c: setattr(c, "stops", 1),
    "no window": lambda c: setattr(c, "attended", False),
    "no process": lambda c: c.now(live=False),
    "unknown mode": lambda c: c.now(mode="bypassPermissions"),
    "no mode": lambda c: c.now(mode=""),
    "full access": lambda c: c.now(agent="codex", mode="full_access"),
    "stopped": lambda c: c.now(interrupts=1),
}


@pytest.mark.parametrize("change", GATES.values(), ids=GATES)
async def test_a_refused_gate_leaves_the_result_to_the_button(
    chat: Asker, change: Callable[[Asker], object]
) -> None:
    await chat.ended_late()
    change(chat)
    await chat.joined()
    assert chat.told == [] and chat.on_button() == [1]
    assert not chat.returns._tasks  # nothing tries again on a timer
    await chat.handovers.give(CALLER)
    assert chat.told == [(("h1", "finished"),)] and chat.on_button() == []


@pytest.mark.parametrize("mode", ["ask", "auto_review"])
async def test_the_plan_pause_does_not_hold_a_turn_that_codex_makes(chat: Asker, mode: str) -> None:
    chat.now(agent="codex", mode=mode)
    await chat.ended_late()
    chat.plan_held = True
    await chat.joined()
    assert chat.told == [(("h1", "finished"),)]


@pytest.mark.parametrize("status", ["error", "cancelled"])
async def test_a_turn_that_did_not_end_well_leaves_it_to_the_button(
    chat: Asker, status: str
) -> None:
    await chat.ask("codex")
    await chat.finish()
    await chat.joined()
    chat.end(status)
    assert not chat.joins and chat.on_button() == [1]
    await chat.handovers.give(CALLER)
    assert chat.told == [(("h1", "finished"),)]


async def test_what_had_ended_at_a_stop_waits_for_the_button_from_then_on(chat: Asker) -> None:
    await chat.ask("codex")
    await chat.finish()
    await chat.interrupt()
    chat.write()
    await chat.ask("codex")
    chat.end()
    await chat.finish(2)
    assert chat.on_button() == [1]
    await chat.joined()
    assert chat.told == [(("h2", "finished"),)]
    chat.end()
    await chat.joined()
    assert chat.on_button() == [1, 2]
    await chat.handovers.give(CALLER)
    assert chat.told[1:] == [(("h1", "finished"), ("h2", "finished"))]


@pytest.mark.parametrize(
    ("stopped", "then"),
    [
        ("in the reply", "its own turn"),
        ("in the reply", "a person writes"),
        ("in the reply", "opened again"),
        ("as the reply ended", "its own turn"),
        ("as the reply ended", "a person writes"),
        ("as the reply ended", "opened again"),
        ("before the work ended", "its own turn"),
        ("before the work ended", "opened again"),
    ],
)
async def test_what_was_asked_for_before_a_stop_waits_for_the_button(
    chat: Asker, stopped: str, then: str
) -> None:
    await chat.ask("codex")
    if stopped == "before the work ended":
        await chat.interrupt()
        await chat.finish()
        assert chat.view(1).state == "finished"  # the stop reached it too late
    else:
        await chat.finish()
        if stopped == "in the reply":
            await chat.interrupt()
        else:
            chat.end()
            chat.now(interrupts=1)
    if then == "opened again":
        chat.close()
        chat.open()
    if then == "its own turn":  # Claude Code's, for a background agent that has ended
        chat.begin()
    else:
        chat.write()
    chat.end()
    await chat.joined()
    assert chat.told == [] and chat.on_button() == [1]


async def test_a_card_that_waits_holds_both(chat: Asker) -> None:
    await chat.ended_late()
    chat.now(waiting=True)
    await chat.joined()
    assert chat.told == [] and chat.on_button() == [1]
    with pytest.raises(HandoverRefused, match="busy"):
        await chat.handovers.give(CALLER)
    chat.now(waiting=False)
    await chat.handovers.give(CALLER)
    assert len(chat.told) == 1


async def test_the_next_good_end_of_a_turn_asks_the_gate_again(chat: Asker) -> None:
    await chat.ended_late()
    chat.attended = False
    await chat.joined()
    chat.attended = True
    chat.write()
    chat.end()
    await chat.joined()
    assert chat.told == [(("h1", "finished"),)]


async def test_a_stop_all_keeps_older_work_back_and_not_newer(chat: Asker) -> None:
    await chat.ended_late()
    chat.stops = 1
    await chat.joined()
    chat.write()
    await chat.ask("codex")
    chat.end()
    await chat.finish(2)
    assert chat.on_button() == [1]
    await chat.joined()
    assert chat.told == [(("h2", "finished"),)]


async def test_stop_all_ends_only_a_reply_that_came_by_itself(chat: Asker) -> None:
    await chat.ended_late()
    await chat.joined()
    assert chat.asking[CALLER].busy
    chat.stops = 1
    await chat.returns.stop_all()
    assert not chat.asking[CALLER].busy and chat.on_button() == [1]

    await chat.handovers.give(CALLER)  # a person's own act
    await chat.returns.stop_all()
    assert chat.asking[CALLER].busy and chat.asking[CALLER].interrupts == 1
    chat.end()
    chat.write()
    await chat.returns.stop_all()
    assert chat.asking[CALLER].busy


async def test_a_message_that_was_refused_leaves_nothing_to_stop(chat: Asker) -> None:
    chat.answer = False
    await chat.ended_late()
    await chat.joined()
    chat.write()
    await chat.returns.stop_all()
    assert chat.asking[CALLER].busy


async def test_the_eleventh_turn_waits_for_a_person(chat: Asker) -> None:
    for number in range(1, MAX_RETURNS + 3):
        if number > 1:
            chat.begin()
        await chat.ask("codex")
        chat.end()
        await chat.finish(number)
        await chat.joined()
        if number == MAX_RETURNS + 1:
            assert len(chat.told) == MAX_RETURNS and chat.on_button() == [number]
            chat.write()
        if number <= MAX_RETURNS + 1:
            await chat.wait(number)
            chat.end()
            await chat.joined()
    assert chat.told[MAX_RETURNS:] == [((f"h{MAX_RETURNS + 2}", "finished"),)]


async def test_the_button_counts_as_a_person(chat: Asker) -> None:
    await chat.ended_late()
    chat.returns._chats[CALLER].returns = MAX_RETURNS
    await chat.joined()
    assert chat.on_button() == [1]
    await chat.handovers.give(CALLER)
    await chat.wait(1)
    await chat.ask("codex")
    chat.end()
    await chat.finish(2)
    await chat.joined()
    assert chat.told[1:] == [(("h2", "finished"),)]


# ---- what falls between two steps --------------------------------------------------------------


async def test_the_owner_writes_in_the_join(chat: Asker) -> None:
    await chat.ended_late()
    chat.write()
    await chat.joined()
    assert chat.told == []
    chat.end()
    await chat.joined()
    assert chat.told == [(("h1", "finished"),)]


async def test_a_chat_closed_in_the_join_leaves_nothing_behind(chat: Asker) -> None:
    await chat.ended_late()
    chat.close()
    await chat.rest()
    assert not chat.returns._tasks and not chat.returns._chats
    assert chat.told == [] and chat.on_button() == [1]
    with pytest.raises(HandoverRefused, match="unavailable"):
        await chat.handovers.give(CALLER)
    chat.open()
    chat.now(live=False, busy=False, generation="two")
    await chat.handovers.give(CALLER)  # its process starts for it
    assert chat.told == [(("h1", "finished"),)]


async def test_a_follow_up_refused_as_the_chat_closes_leaves_it_to_the_button(chat: Asker) -> None:
    await chat.ask("claude")
    await chat.finish()
    chat.service.withdraw(chat.view(1).child)  # so that the follow-up is refused
    insert = chat.handovers._insert

    async def closed_meanwhile(child: Any) -> None:
        await insert(child)
        chat.close()

    chat.handovers._insert = closed_meanwhile  # type: ignore[method-assign]
    await chat.refusal(chat.follow_up(1))
    chat.open()
    chat.write()
    chat.end()
    await chat.joined()
    assert chat.told == [] and chat.on_button() == [1]


async def test_a_chat_that_was_closed_waits_for_the_button(chat: Asker) -> None:
    await chat.ended_late()
    chat.close()
    chat.open()
    chat.write()
    chat.end()
    await chat.joined()
    assert chat.told == [] and chat.on_button() == [1]


@pytest.mark.parametrize("change", GATES.values(), ids=GATES)
async def test_the_gate_is_asked_again_inside_the_send(
    chat: Asker, change: Callable[[Asker], object], request: pytest.FixtureRequest
) -> None:
    await chat.ended_late()
    chat.during = lambda: change(chat)
    await chat.joined()
    # The settings are read before the send; a process `send` replaces is no reason to stop.
    passes = request.node.callspec.id in ("off", "plan pause", "no process")
    assert len(chat.told) == (1 if passes else 0)
    assert chat.on_button() == ([] if passes else [1])


async def test_a_message_that_was_not_sent_comes_after_the_next_reply(chat: Asker) -> None:
    await chat.ended_late()
    chat.answer = False
    await chat.joined()
    assert chat.told == [] and chat.on_button() == [1]
    chat.answer = True
    chat.write()
    chat.end()
    await chat.joined()
    assert chat.told == [(("h1", "finished"),)]


async def test_a_message_that_may_have_been_sent_is_not_repeated(chat: Asker) -> None:
    await chat.ended_late()
    chat.answer = None
    await chat.joined()
    chat.end()
    await chat.joined()
    assert len(chat.told) == 1 and chat.on_button() == [1]


async def test_the_apps_end_in_the_join_starts_nothing_and_the_next_launch_holds_it(
    chat: Asker,
) -> None:
    await chat.ended_late()
    await chat.handovers.close()
    assert not chat.returns._tasks and chat.told == []

    chat.restart()
    assert chat.on_button() == [1]  # from the store alone
    chat.now(live=False, busy=False)
    chat.write()
    await chat.ask("codex")
    chat.end()
    await chat.joined()
    assert chat.told == []  # an earlier launch may have brought it back already
    await chat.handovers.give(CALLER)
    assert chat.told == [(("h1", "finished"),)]


async def test_work_the_apps_end_cut_off_waits_for_the_button(chat: Asker) -> None:
    await chat.ask("codex")
    chat.end()
    chat.restart()
    assert chat.on_button() == [1] and not chat.returns._tasks
    chat.now(live=False)
    await chat.handovers.give(CALLER)
    assert chat.told == [(("h1", "interrupted"),)]


# ---- the button --------------------------------------------------------------------------------


async def test_the_button_refuses_what_it_cannot_do(chat: Asker) -> None:
    async def refusal() -> str:
        return await chat.refusal(chat.handovers.give(CALLER))

    assert await refusal() == "nothing_held"
    await chat.ask("codex")
    assert await refusal() == "nothing_held"
    await chat.finish()
    assert await refusal() == "busy"  # the reply still runs
    chat.end("cancelled")
    chat.answer = False
    assert await refusal() == "unavailable"
    assert chat.on_button() == [1]


async def test_two_clicks_and_the_join_send_one_message(chat: Asker) -> None:
    await chat.ended_late()
    first, second = await asyncio.gather(
        chat.handovers.give(CALLER), chat.handovers.give(CALLER), return_exceptions=True
    )
    assert first is None and isinstance(second, HandoverRefused) and second.code == "busy"
    chat.end()
    await chat.joined()
    assert len(chat.told) == 1
