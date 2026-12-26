"""The work a chat handed over when the chat goes on with another agent: it belongs to the chat, so
the agent that has the chat now owns it. The rig of `test_handovers`, with the change recorded as
the send that makes it does (`CommandRunner`), and each asking session played by `Talk`."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_handovers import Chats, patient_store
from tests.workspace_code.test_worker_chats import CALLER, STAMP, rows, uid
from viki_agent.code.handover_returns import AskingChat
from viki_agent.code.handovers import HandoverRefused
from viki_agent.code.worker_chats import MAX_WORKERS_PER_CHAT, worker_row
from viki_agent.conversations.chat_parts import ChatParts, PartChange
from viki_agent.conversations.handovers import returned
from viki_agent.drivers.base import StartError
from viki_agent.drivers.provider import AgentProvider
from viki_agent.events import ChatPart
from viki_agent.session import CommandDispatchRejected
from viki_agent.state import AppState, Prefs

NEXT, THIRD = uid(21), uid(22)
FIRST_DONE = (("h1", "finished"),)


class Talk(Chats):
    """One chat, whose sessions are open and end their turns well."""

    def __init__(self, tmp_path: Path) -> None:
        self.told: list[tuple[str, tuple[tuple[str, str], ...]]] = []  # who got which message
        self.during: Callable[[], object] = lambda: None  # between the guards of a send
        super().__init__(AppState(tmp_path / "state.json", Prefs()).store, tmp_path)
        self.parts = ChatParts(self.store, "scope", lambda sessions: sessions)
        for session_id in (CALLER, NEXT, THIRD):
            self.open(session_id)

    def open(self, session_id: str, agent: AgentProvider = "claude") -> None:
        async def send(
            text: str, *, expected_generation: str, current: Callable[[], bool]
        ) -> bool | None:
            for step in (self.during, lambda: None):
                if not current():
                    raise CommandDispatchRejected("no_target")
                step()
                await asyncio.sleep(0)
            back = returned(text)
            assert back is not None
            self.told.append((session_id, back.ended))
            self.begin(session_id)
            return True

        async def interrupt() -> None: ...

        self.mode("auto", session_id)
        self.asking[session_id] = AskingChat(
            agent=agent, generation=session_id, live=True, busy=False, waiting=False, interrupts=0,
            mode="auto", send=send, interrupt=interrupt,
        )  # fmt: skip

    def now(self, session_id: str, **changes: Any) -> None:
        self.asking[session_id] = replace(self.asking[session_id], **changes)

    def begin(self, session_id: str) -> None:
        self.now(session_id, busy=True)
        self.emit(session_id, "user.message", text="Go on")
        self.emit(session_id, "turn.started", turn_id="t")

    def end(self, session_id: str, status: str = "success") -> None:
        self.now(session_id, busy=False)
        self.emit(session_id, "turn.done", status=status)

    async def reply(self, session_id: str) -> None:
        """A message of the user there and the agent's whole answer."""
        self.begin(session_id)
        self.end(session_id)
        await self.rest()

    async def rest(self) -> None:
        """Until nothing is on its way any more."""
        await self.settle()
        while self.returns._tasks:
            await asyncio.gather(*self.returns._tasks, return_exceptions=True)
            await self.settle()

    async def go_on(self, source: str, target: str) -> PartChange:
        """The user's message goes to the next agent, up to its write."""
        await self.handovers.prepare_move(source, target)
        change = self.parts.change(*(ChatPart(session_id=x, provider="claude", model=None)
                                     for x in (source, target)))  # fmt: skip
        assert change is not None
        with self.store._connection(write=True) as connection:
            change.record(connection, str(uuid.uuid4()), STAMP)
        self.handovers.move(source, target)
        self.handovers.end_move(target)
        return change

    def take_back(self, change: PartChange) -> None:
        with self.store._connection(write=True) as connection:
            change.take_back(connection)
        self.handovers.move(change.target.session_id, change.source.session_id)

    def owners(self) -> set[str]:
        with self.store._connection() as connection:
            found = connection.execute("SELECT DISTINCT parent_session FROM handovers").fetchall()
        return {owner for (owner,) in found} | {row.parent_session for row in rows(self.store)}

    def on_button(self, session_id: str) -> list[int]:
        return [view.number for view in self.handovers.views(session_id) if view.held]


@pytest.fixture
def chat(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Talk:
    patient_store(monkeypatch)
    return Talk(tmp_path)


# ---- it comes to the agent that has the chat now -------------------------------------------------


async def test_work_that_ends_after_the_change_comes_to_the_new_agent_once(chat: Talk) -> None:
    child = (await chat.ask()).child
    await chat.reply(CALLER)
    await chat.go_on(CALLER, NEXT)
    await chat.reply(NEXT)
    chat.turn(child, "Done.")
    await chat.rest()
    assert chat.told == [(NEXT, FIRST_DONE)]
    assert await chat.wait(1, caller=NEXT) == [(1, "finished", "Done.")]
    chat.end(NEXT)
    await chat.reply(NEXT)
    assert len(chat.told) == 1
    # The store says the same, for the next launch.
    await chat.settle()
    assert chat.owners() == {NEXT}
    assert chat.stored() == [("toolu_1", 1, "finished", None, STAMP)]


async def test_work_that_ended_in_the_message_that_changes_the_agent_comes_after_it(
    chat: Talk,
) -> None:
    child = (await chat.ask()).child
    await chat.reply(CALLER)
    await chat.go_on(CALLER, NEXT)
    chat.begin(NEXT)
    chat.turn(child, "Done.")
    await chat.rest()
    assert chat.told == []  # the reply may still read it
    chat.end(NEXT)
    await chat.rest()
    assert chat.told == [(NEXT, FIRST_DONE)]


async def test_a_message_on_its_way_to_the_old_agent_is_not_sent(chat: Talk) -> None:
    """Both sessions count no Stop, so their counts are the same."""
    child = (await chat.ask()).child
    await chat.handovers.prepare_move(CALLER, NEXT)
    chat.end(CALLER)
    chat.during = lambda: chat.handovers.move(CALLER, NEXT)
    chat.turn(child, "Done.")
    await chat.rest()
    chat.during = lambda: None
    assert chat.told == []
    await chat.reply(NEXT)
    assert chat.told == [(NEXT, FIRST_DONE)]


async def test_the_old_session_closing_touches_none_of_it(chat: Talk) -> None:
    child = (await chat.ask()).child
    await chat.reply(CALLER)
    await chat.go_on(CALLER, NEXT)
    del chat.asking[CALLER]
    chat.emit(CALLER, "turn.done", status="cancelled")
    chat.emit(CALLER, "session.closed", reason="requested")
    await chat.reply(NEXT)
    assert chat.view(caller=NEXT).state == "working"
    chat.turn(child, "Done.")
    await chat.rest()
    assert chat.told == [(NEXT, FIRST_DONE)]


async def test_stop_in_the_new_part_stops_it(chat: Talk) -> None:
    child = (await chat.ask()).child
    await chat.go_on(CALLER, NEXT)
    chat.begin(NEXT)
    chat.end(NEXT, "cancelled")
    await chat.rest()
    assert chat.actor(child).interrupts == 1
    assert chat.view(caller=NEXT).state == "stopped"


@pytest.mark.parametrize("stopped", ["the chat", "everything"])
async def test_what_only_the_button_could_bring_still_waits_for_it(
    chat: Talk, stopped: str
) -> None:
    """A Stop after the ask was made, before the change."""
    child = (await chat.ask()).child
    if stopped == "the chat":
        chat.now(CALLER, interrupts=1)
    else:
        chat.stops += 1
    await chat.go_on(CALLER, NEXT)
    await chat.reply(NEXT)
    chat.turn(child, "Done.")
    await chat.rest()
    await chat.reply(NEXT)
    assert chat.told == [] and chat.on_button(NEXT) == [1]
    await chat.handovers.give(NEXT)
    assert chat.told == [(NEXT, FIRST_DONE)]


async def test_a_change_that_is_taken_back_leaves_it_with_the_first_agent(chat: Talk) -> None:
    child = (await chat.ask()).child
    await chat.reply(CALLER)
    before = chat.stored(), rows(chat.store)
    chat.take_back(await chat.go_on(CALLER, NEXT))
    assert (chat.stored(), rows(chat.store)) == before
    assert not chat.handovers.has(NEXT) and chat.handovers.views(NEXT) == []
    chat.turn(child, "Done.")
    await chat.rest()  # that agent is idle, so it need not wait for a message
    assert chat.told == [(CALLER, FIRST_DONE)]


# ---- one numbering and one limit -----------------------------------------------------------------


async def test_the_numbers_go_on_over_three_changes(chat: Talk) -> None:
    order = [CALLER, NEXT, CALLER, THIRD]
    children = []
    for at, session_id in enumerate(order):
        children.append((await chat.ask(caller=session_id)).child)
        if at:  # only so many chats may work at one time
            chat.turn(children[at], "Done.")
            await chat.rest()
        if at + 1 < len(order):
            await chat.go_on(session_id, order[at + 1])
    views = chat.handovers.views(THIRD)
    assert [(view.number, view.child) for view in views] == list(enumerate(children, 1))
    assert chat.owners() == {THIRD}
    for session_id in (CALLER, NEXT):
        assert chat.handovers.views(session_id) == []
        assert await chat.refusal(chat.handovers.view(session_id, 1)) == "unknown_handover"
    # The first agent's own work goes on in the hands of the fourth part.
    chat.turn(children[0], "Done.")
    assert await chat.wait(1, caller=THIRD) == [(1, "finished", "Done.")]
    again = await chat.follow_up(1, caller=THIRD)
    assert (again.number, chat.actor(children[0]).sent[-1]) == (1, "And the docs")

    chat.restart()  # the next launch reads the same from the store
    views = chat.handovers.views(THIRD)
    assert [view.number for view in views] == [1, 2, 3, 4, 1]


async def test_the_limit_counts_the_chat_and_not_one_agents_part(chat: Talk) -> None:
    for number in range(MAX_WORKERS_PER_CHAT):
        chat.turn((await chat.ask()).child, f"Done {number}.")
        await chat.rest()
    await chat.go_on(CALLER, NEXT)
    assert await chat.refusal(chat.ask(caller=NEXT)) == "used_up"


# ---- the worker checks go by the chat's agent of now ---------------------------------------------


async def test_a_running_worker_is_judged_by_the_agent_that_has_the_chat_now(chat: Talk) -> None:
    child = (await chat.ask("codex")).child
    attached = worker_row(chat.store, child)
    assert attached is not None  # what a Codex worker's session keeps from its start
    await chat.go_on(CALLER, NEXT)
    chat.service.check_codex(attached, "auto_review")
    chat.mode("manual", CALLER)  # the first agent's mode says nothing any more
    chat.service.check_codex(attached, "auto_review")
    chat.mode("manual", NEXT)
    with pytest.raises(StartError):
        chat.service.check_codex(attached, "auto_review")


# ---- an agent without the tools ------------------------------------------------------------------


async def test_results_wait_for_an_agent_that_can_read_them(chat: Talk) -> None:
    """A Codex chat from before these tools: it gets no message that it cannot act on."""
    chat.now(NEXT, tools=False)
    child = (await chat.ask()).child
    await chat.go_on(CALLER, NEXT)
    chat.turn(child, "Done.")
    await chat.reply(NEXT)
    assert chat.told == [] and chat.on_button(NEXT) == []
    assert chat.view(caller=NEXT).state == "finished"  # the card shows it
    with pytest.raises(HandoverRefused, match="nothing_held"):
        await chat.handovers.give(NEXT)
    await chat.go_on(NEXT, THIRD)
    await chat.reply(THIRD)
    assert chat.told == [(THIRD, FIRST_DONE)]


async def test_an_agent_that_hands_work_over_itself_can_read_the_result(chat: Talk) -> None:
    chat.now(CALLER, tools=False)  # nothing said that its thread has them
    child = (await chat.ask()).child
    await chat.reply(CALLER)
    chat.turn(child, "Done.")
    await chat.rest()
    assert chat.told == [(CALLER, FIRST_DONE)]


# ---- before the message is out -------------------------------------------------------------------


async def test_the_next_agent_gets_the_tools_before_the_work_is_its_own(chat: Talk) -> None:
    """Its process starts before the change is written (`HandoverTools.refresh`)."""
    assert not await chat.handovers.prepare_move(CALLER, NEXT)
    await chat.ask()
    assert await chat.handovers.prepare_move(CALLER, NEXT)
    await chat.handovers.load(NEXT)
    assert chat.handovers.has(NEXT) and chat.handovers.views(NEXT) == []
    chat.handovers.end_move(NEXT)  # the message was refused
    assert not chat.handovers.has(NEXT) and chat.handovers.has(CALLER)
