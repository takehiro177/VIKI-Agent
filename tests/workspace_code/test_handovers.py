"""The work a chat hands to another agent (`code/handovers.py`): a real store and the real worker
service over `test_worker_chats`' fakes. The other chat's events are played with `observe`."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from dataclasses import replace
from functools import partial
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import _workspace
from tests.workspace_code.test_worker_chats import (
    CALLER,
    OTHER,
    PROJECT,
    STAMP,
    VAULT,
    FakeSession,
    Rig,
    insert,
    rows,
    tree_id,
    uid,
)
from viki_agent import storage
from viki_agent.code.handover_returns import AskingChat, HandoverReturns
from viki_agent.code.handovers import (
    MAX_HELD_CHARS,
    MAX_REASON_CHARS,
    HandoverRefused,
    Handovers,
    HandoverView,
)
from viki_agent.code.session_roots import NamedFolder
from viki_agent.code.worker_chats import (
    MSG_WORKER_FOLDER_LOST,
    AgentWorkers,
    Role,
    WorkerChats,
    handover_mode,
    worker_row,
)
from viki_agent.code.worker_read import row_view
from viki_agent.drivers import roster
from viki_agent.drivers.base import StartError
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.messaging.bot_fence import fence_reason
from viki_agent.session import FolderLost, WorkerLaunch
from viki_agent.state import AppState, Prefs
from viki_agent.storage import ProviderSessionRow, SessionRootRow, SessionStore, StateError

HANG_GUARD_S = 30.0  # a guard on waits that end in milliseconds, not a work bound


WORKERS: tuple[AgentProvider, ...] = tuple(
    agent for agent in CHAT_AGENTS if provider(agent).worker_modes is not None
)


class Chats(Rig):
    """All workers ready, an asking chat in auto mode, and the handovers."""

    def __init__(self, store: SessionStore, tmp_path: Path) -> None:
        super().__init__(store, tmp_path)
        self.ready = True
        self.transcripts: dict[str, str] = {}
        self.asked: list[str] = []  # whose transcript was read
        self.bindings: list[ProviderSessionRow] = []
        self.calls = 0
        self.asking: dict[str, AskingChat] = {}
        self.attended = True
        self.plan_known = True
        self.plans_asked: list[str] = []  # whose account's plan was asked for
        self.mode("auto")
        self.restart()

    def restart(self) -> None:
        """The app closes and starts again: no actor is held and memory is empty."""
        self.host.actors.clear()

        async def ready() -> bool:
            return self.ready

        def attach(agent: AgentProvider, session_id: str) -> FakeSession:
            binding = self.store.provider_session(session_id, agent)
            assert binding is not None
            self.bindings.append(binding)
            return self.host.open(session_id, profile=False, agent_cli=False)

        async def last_message(session_id: str) -> str:
            self.asked.append(session_id)
            return self.transcripts[session_id]

        accounts = [
            AgentWorkers(agent, "scope", ready, partial(attach, agent))
            for agent in WORKERS
            if provider(agent).own_account
        ]
        self.service: WorkerChats = self.make(*accounts)
        self.service.bind_hold(self.hold, lambda: self.stops, self.plan_of)
        self.returns = HandoverReturns(
            chat=lambda session_id: self.asking.get(session_id),
            held=lambda _chat, plan: self.settings.worker_mode == "off" or self.hold(plan=plan),
            stops=lambda: self.stops,
            attended=lambda: self.attended,
            sleep=self.join,
        )
        self.handovers = Handovers(
            self.store, self.service, last_message, self.returns, now=lambda: STAMP
        )
        self.handovers.recover()

    def plan_of(self, session_id: str) -> dict[str, object] | None:
        self.plans_asked.append(session_id)
        return {} if self.plan_known else None

    async def join(self, _seconds: float) -> None:
        """The wait before a return, which a test ends."""

    def mode(self, mode: str, caller: str = CALLER) -> None:
        """The asking chat's own mode, as the store holds it."""
        with self.store._connection(write=True) as connection:
            connection.execute(
                "INSERT OR REPLACE INTO sessions (session_id,mode,effort,model) VALUES (?,?,?,?)",
                (caller, mode, "medium", None),
            )

    def in_codex(self, mode: str) -> str:
        """An asking chat that runs in Codex."""
        self.store.create_provider_session("codex", OTHER, "scope", None, STAMP, mode=mode)
        return OTHER

    async def ask(
        self,
        agent: AgentProvider = "claude",
        *,
        caller: str = CALLER,
        model: str | None = None,
        effort: str | None = None,
        role: Role = "work",
        folder: str | None = None,
    ) -> HandoverView:
        self.calls += 1
        return await self.handovers.start(
            caller,
            f"toolu_{self.calls}",
            agent=agent,
            task="Write the tests.",
            model=model,
            effort=effort,
            role=role,
            folder=folder,
        )

    async def follow_up(self, number: int = 1, caller: str = CALLER) -> HandoverView:
        self.calls += 1
        return await self.handovers.follow_up(caller, f"toolu_{self.calls}", number, "And the docs")

    def emit(self, session_id: str, kind: str, *, closing: bool = False, **data: Any) -> None:
        """One event of a chat, with the actor's state as the event leaves it."""
        actor = self.host.actors.get(session_id)
        if actor is not None and kind in ("turn.started", "turn.done"):
            actor.busy = kind == "turn.started"
        self.handovers.observe(session_id, {"type": kind, "data": data}, closing=closing)

    def turn(self, session_id: str, text: str = "", status: str = "success") -> None:
        self.emit(session_id, "turn.started", turn_id="t")
        if text:
            self.emit(session_id, "text.done", block_id="b", text=text)
        self.emit(session_id, "turn.done", status=status)

    async def wait(self, *numbers: int, caller: str = CALLER) -> list[tuple[int, str, str]]:
        """Each handover's number, state and text."""
        async with asyncio.timeout(HANG_GUARD_S):
            found = await self.handovers.wait(caller, numbers or None)
        return [(view.number, view.state, text) for view, text in found]

    async def waiting(self, *numbers: int) -> asyncio.Task[list[tuple[int, str, str]]]:
        """A wait that has begun and has not returned."""
        task = asyncio.create_task(self.wait(*numbers))
        await self.settle()
        assert not task.done()
        return task

    async def settle(self) -> None:
        """Let the work the last events began run to its end."""
        async with asyncio.timeout(HANG_GUARD_S):
            await asyncio.sleep(0)
            while self.handovers._tasks:
                await asyncio.gather(*self.handovers._tasks, return_exceptions=True)
                await asyncio.sleep(0)

    async def refusal(self, attempt: Any) -> str:
        with pytest.raises(HandoverRefused) as caught:
            await attempt
        return caught.value.code

    def view(self, number: int = 1, caller: str = CALLER) -> HandoverView:
        return {view.number: view for view in self.handovers.views(caller)}[number]

    def stored(self) -> list[tuple[Any, ...]]:
        with self.store._connection() as connection:
            return connection.execute(
                "SELECT call_id,number,outcome,resets_at,given_at FROM handovers ORDER BY rowid"
            ).fetchall()


def patient_store(monkeypatch: pytest.MonkeyPatch) -> None:
    """The service writes the store from its own threads while a test reads it on the event loop,
    where the store hardly waits. A slow disk can hold the write lock for longer, which no test
    of this rig is about."""
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", HANG_GUARD_S)


@pytest.fixture
def chats(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Chats:
    patient_store(monkeypatch)
    return Chats(AppState(tmp_path / "state.json", Prefs()).store, tmp_path)


@pytest.mark.parametrize(("agent", "mode"), [("claude", "auto"), ("codex", "auto_review")])
async def test_a_task_starts_in_the_other_agent_and_its_last_message_comes_back(
    chats: Chats, agent: AgentProvider, mode: str
) -> None:
    started = await chats.ask(agent, model="example-model", effort="high")
    assert (started.number, started.state, started.agent) == (1, "working", agent)
    assert chats.actor(started.child).sent == ["Write the tests."]
    [worker] = rows(chats.store)
    assert worker[:4] == (started.child, CALLER, None, VAULT)
    if chats.bindings:
        stored = chats.store.get(started.child)
        assert stored is not None and stored["mode"] == mode
        assert chats.store.provider_preferences("codex", started.child) == ("example-model", "high")
    else:
        assert chats.order == [
            (
                "remember",
                started.child,
                {"new_session": True, "mode": mode, "model": "example-model", "effort": "high"},
            )
        ]

    waiting = await chats.waiting()
    chats.emit(started.child, "turn.started", turn_id="t")
    chats.emit(started.child, "text.done", block_id="a", text="I will look first.")
    chats.emit(started.child, "text.done", block_id="b", text="Four tests, all pass.")
    chats.emit(started.child, "turn.done", status="success")
    assert await waiting == [(1, "finished", "Four tests, all pass.")]
    assert chats.asked == []  # held, so the transcript was not raced
    assert (chats.view().done_at, chats.view().given_at) == (STAMP, STAMP)
    await chats.settle()
    assert chats.stored() == [("toolu_1", 1, "finished", None, STAMP)]


async def test_two_handovers_and_one_fails(chats: Chats) -> None:
    first, second = await chats.ask(), await chats.ask("codex")
    assert (first.number, second.number) == (1, 2)
    waiting = await chats.waiting()
    chats.turn(first.child, "Done.")
    await chats.settle()
    assert not waiting.done()
    assert await chats.wait(1) == [(1, "finished", "Done.")]
    chats.turn(second.child, "", "error")
    assert await waiting == [(1, "finished", "Done."), (2, "failed", "")]
    assert chats.asked == []


async def test_without_ids_a_result_that_was_read_does_not_come_back(chats: Chats) -> None:
    first, second = await chats.ask(), await chats.ask("codex")
    chats.turn(first.child, "Done.")
    assert await chats.wait(1) == [(1, "finished", "Done.")]
    waiting = await chats.waiting()
    chats.turn(second.child, "Done too.")
    assert await waiting == [(2, "finished", "Done too.")]
    # Nothing is left to read: an agent that lost them can have all again.
    assert await chats.wait() == [(1, "finished", "Done."), (2, "finished", "Done too.")]


async def test_another_claude_code_runs_on_the_asking_chats_account(chats: Chats) -> None:
    one, codex = await chats.ask(), await chats.ask("codex")
    made = [call for call in chats.host.calls if call[0] in ("account", "create")]
    assert made == [("account", one.child, f"account of {CALLER}"), ("create", one.child, False)]
    assert codex.child not in [call[1] for call in made]


async def test_a_codex_chat_chooses_no_claude_account(chats: Chats) -> None:
    child = (await chats.ask(caller=chats.in_codex("ask"))).child
    assert ("account", child, None) in chats.host.calls  # the folder's pick, as in a new chat


async def test_a_usage_limit_carries_its_reset(chats: Chats) -> None:
    child = (await chats.ask()).child
    chats.emit(child, "turn.started", turn_id="t")
    chats.emit(child, "rate_limit", status="allowed_warning", resets_at=5)
    chats.emit(child, "rate_limit", status="rejected", resets_at=1_800_000_000)
    chats.emit(child, "turn.done", status="error")
    assert await chats.wait() == [(1, "limit", "")]
    assert chats.view().resets_at == 1_800_000_000
    await chats.settle()
    assert chats.stored()[0][2:4] == ("limit", 1_800_000_000)


@pytest.mark.parametrize("limited", [False, True])
@pytest.mark.parametrize("last", ["error", "turn.done"])
async def test_work_that_failed_says_why(chats: Chats, limited: bool, last: str) -> None:
    child = (await chats.ask()).child
    chats.emit(child, "turn.started", turn_id="t")
    chats.emit(child, "error", message="An earlier trouble.")
    if limited:
        chats.emit(child, "rate_limit", status="rejected", resets_at=1_800_000_000)
    if last == "turn.done":
        chats.emit(child, "error", message="x" * (MAX_REASON_CHARS + 5))
        chats.emit(child, "turn.done", status="error")
    else:  # Codex names the error right after the turn's end
        chats.emit(child, "turn.done", status="error")
        chats.emit(child, "error", message="x" * (MAX_REASON_CHARS + 5))
    assert await chats.wait() == [(1, "limit" if limited else "failed", "")]
    assert chats.view().reason == "x" * MAX_REASON_CHARS
    chats.emit(child, "error", message="Of a later message.")
    assert chats.view().reason == "x" * MAX_REASON_CHARS


async def test_only_the_last_turns_error_is_a_reason(chats: Chats) -> None:
    one, two = (await chats.ask()).child, (await chats.ask("codex")).child
    chats.emit(one, "error", message="Before the turn.")
    chats.turn(one, status="error")
    chats.emit(two, "turn.started")
    chats.emit(two, "error", message="Got over it.")
    chats.emit(two, "turn.done", status="success")
    assert [entry[:2] for entry in await chats.wait()] == [(1, "failed"), (2, "finished")]
    assert chats.view().reason == chats.view(2).reason == ""


async def test_a_long_result_is_held_only_as_far_as_it_can_be_given(chats: Chats) -> None:
    chats.turn((await chats.ask()).child, "x" * (MAX_HELD_CHARS + 5))
    [(_, _, text)] = await chats.wait()
    assert len(text) == MAX_HELD_CHARS


async def test_a_background_agent_keeps_the_ask_open_past_its_turn(chats: Chats) -> None:
    child = (await chats.ask()).child
    waiting = await chats.waiting()
    chats.emit(child, "background.changed", agents=1)
    chats.turn(child, "One agent still runs.")
    await chats.settle()
    assert not waiting.done()
    chats.emit(child, "turn.started", turn_id="t2")
    chats.emit(child, "background.changed", agents=0)
    chats.emit(child, "text.done", block_id="c", text="All of it is done.")
    chats.emit(child, "turn.done", status="success")
    assert await waiting == [(1, "finished", "All of it is done.")]


async def test_a_message_the_owner_adds_in_the_other_chat_is_part_of_the_ask(chats: Chats) -> None:
    child = (await chats.ask()).child
    waiting = await chats.waiting()
    chats.emit(child, "turn.started", turn_id="t")
    chats.emit(child, "steer.pending", steer_id="s", text="Also the README")
    chats.emit(child, "turn.done", status="success")
    await chats.settle()
    assert not waiting.done()
    # The driver ends the steer in the same step, just before the turn that runs it.
    chats.emit(child, "steer.ended", steer_id="s", outcome="started")
    chats.turn(child, "README too.")
    assert await waiting == [(1, "finished", "README too.")]


@pytest.mark.parametrize(
    ("before", "state"), [((), "failed"), (("turn.started",), "stopped")], ids=["idle", "in a turn"]
)
async def test_closing_the_other_chat_ends_the_ask(
    chats: Chats, before: tuple[str, ...], state: str
) -> None:
    child = (await chats.ask()).child
    for kind in before:
        chats.emit(child, kind)
    chats.emit(child, "session.closed", reason="requested")
    assert await chats.wait() == [(1, state, "")]


@pytest.mark.parametrize(
    ("reason", "state"), [("requested", "stopped"), ("browser_gone", "interrupted")]
)
async def test_who_closed_a_chat_at_work_names_its_end(
    chats: Chats, reason: str, state: str
) -> None:
    """A close interrupts the turn first, so the cancelled turn alone does not tell."""
    child = (await chats.ask()).child
    chats.emit(child, "turn.started")
    chats.emit(child, "turn.done", closing=True, status="cancelled")
    await chats.settle()
    assert chats.view().state == "working"
    chats.emit(child, "session.closed", closing=True, reason=reason)
    assert await chats.wait() == [(1, state, "")]


async def test_a_request_to_the_owner_is_a_state_and_not_the_end(chats: Chats) -> None:
    child = (await chats.ask()).child
    waiting = await chats.waiting()
    chats.actor(child).waiting = True
    assert chats.view().state == "needs_user"
    chats.emit(child, "permission.requested", tool_use_id="x")
    await chats.settle()
    assert not waiting.done()
    chats.actor(child).waiting = False
    chats.turn(child, "Done.")
    assert await waiting == [(1, "finished", "Done.")]


async def test_the_wait_goes_on_for_a_message_the_running_reply_will_not_get(chats: Chats) -> None:
    child = (await chats.ask()).child
    waiting = await chats.waiting()
    for held in ({}, {"held": True}):  # its agent refused it at once
        chats.emit(CALLER, "steer.pending", steer_id="s", text="Then the README", **held)
    await chats.settle()
    assert not waiting.done()
    chats.turn(child, "Done.")
    assert await waiting == [(1, "finished", "Done.")]


async def test_the_wait_ends_when_the_owner_writes_in_the_asking_chat(chats: Chats) -> None:
    child = (await chats.ask()).child
    waiting = await chats.waiting()
    chats.emit(CALLER, "steer.pending", steer_id="s", text="Stop that")
    assert await waiting == [(1, "working", "")]
    assert chats.view().given_at is None
    assert await chats.wait() == [(1, "working", "")]  # not read yet, so no new wait begins
    chats.emit(CALLER, "steer.ended", steer_id="s", outcome="started")
    again = await chats.waiting()
    chats.turn(child, "Done.")
    assert await again == [(1, "finished", "Done.")]


async def test_a_cancelled_wait_leaves_nothing_behind(chats: Chats) -> None:
    child = (await chats.ask()).child
    waiting = await chats.waiting()
    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    assert not chats.handovers._chats[CALLER].waits
    chats.turn(child, "Done.")
    assert chats.view().given_at is None
    assert await chats.wait() == [(1, "finished", "Done.")]


async def test_stop_in_the_asking_chat_stops_what_still_works_for_it(chats: Chats) -> None:
    done, running = await chats.ask(), await chats.ask()
    chats.mode("auto", OTHER)
    other = await chats.ask(caller=OTHER)
    chats.turn(done.child, "Done.")
    await chats.settle()
    chats.emit(CALLER, "session.closed", reason="requested")
    chats.emit(CALLER, "turn.done", status="success")
    chats.emit(CALLER, "turn.done", closing=True, status="cancelled")  # its tab was closed
    await chats.settle()
    assert chats.view(2).state == "working"

    chats.emit(CALLER, "turn.done", status="cancelled")
    await chats.settle()
    assert [view.state for view in chats.handovers.views(CALLER)] == ["finished", "stopped"]
    assert chats.actor(running.child).interrupts == 1
    assert chats.actor(done.child).interrupts == 0
    assert chats.view(1, OTHER).state == "working" and chats.actor(other.child).interrupts == 0
    assert await chats.refusal(chats.follow_up(2)) == "ended"


async def test_stop_all_ends_the_ask_even_with_a_background_agent(chats: Chats) -> None:
    child = (await chats.ask()).child
    chats.emit(child, "background.changed", agents=1)
    waiting = await chats.waiting()
    assert await chats.service.stop_all() == 1
    assert await waiting == [(1, "stopped", "")]


async def test_the_agents_stop_ends_one_handover(chats: Chats) -> None:
    first, second = await chats.ask(), await chats.ask()
    stopped = await chats.handovers.stop(CALLER, 1)
    assert (stopped.number, stopped.state) == (1, "stopped")
    assert chats.host.get(first.child) is None
    assert chats.view(2).state == "working"
    chats.turn(second.child, "Done.")
    assert await chats.wait(2) == [(2, "finished", "Done.")]
    assert (await chats.handovers.stop(CALLER, 2)).state == "finished"
    assert chats.host.get(second.child) is not None
    assert await chats.refusal(chats.handovers.stop(CALLER, 3)) == "unknown_handover"


async def test_a_start_whose_call_is_cancelled_sends_nothing(chats: Chats) -> None:
    gate = chats.gate = threading.Event()
    attempt = asyncio.create_task(chats.ask())
    try:
        assert await asyncio.to_thread(chats.entered.wait, HANG_GUARD_S)
        attempt.cancel()
        with pytest.raises(asyncio.CancelledError):
            await attempt
    finally:
        gate.set()
    await chats.settle()
    assert not chats.host.actors and chats.handovers.views(CALLER) == [] and chats.stored() == []


async def test_three_at_once_and_a_finished_one_makes_room(chats: Chats) -> None:
    children = [(await chats.ask()).child for _ in range(3)]
    assert await chats.refusal(chats.ask()) == "full"
    assert len(chats.stored()) == 3 and len(rows(chats.store)) == 3
    first = chats.actor(children[0])
    first.busy = False  # its process is up and its turn has not begun
    assert await chats.refusal(chats.ask()) == "full"
    chats.turn(children[0], "Done.")
    await chats.settle()
    for state in ("busy", "waiting", "agents"):  # the owner goes on there
        setattr(first, state, True)
        assert await chats.refusal(chats.ask()) == "full", state
        setattr(first, state, False)
    assert (await chats.ask()).number == 4  # the refused calls took no number
    assert chats.host.get(children[0]) is None
    assert await chats.wait(1) == [(1, "finished", "Done.")]


@pytest.mark.parametrize("caller", [CALLER, OTHER])
async def test_three_that_ended_in_an_earlier_run_make_room(chats: Chats, caller: str) -> None:
    children = [(await chats.ask()).child for _ in range(3)]
    chats.restart()
    chats.mode("auto", caller)
    for child in children:
        chats.host.open(child).live = True  # the owner wrote there
        chats.actor(child).agents = 1
    assert await chats.refusal(chats.ask(caller=caller)) == "full"
    chats.actor(children[1]).agents = 0
    assert not (await chats.handovers.check(caller, agent="claude", task="Look.")).must_ask
    await chats.ask(caller=caller)
    assert [chats.host.get(child) is None for child in children] == [False, True, False]


async def test_a_finished_chat_that_is_only_shown_takes_no_place(chats: Chats) -> None:
    """The window holds the chat of every card on screen, and opens again each one that closes."""
    for number in range(1, 9):
        child = (await chats.ask()).child
        assert chats.view(number).state == "working"
        chats.turn(child, "Done.")
        await chats.settle()
        for shown in chats.handovers.views(CALLER):
            if chats.host.get(shown.child) is None:
                chats.host.open(shown.child)
    assert len(chats.host.actors) == 8
    assert sum(actor.live for actor in chats.host.actors.values()) == 3


async def test_a_follow_up_to_a_chat_that_is_only_shown_needs_a_place(chats: Chats) -> None:
    first = (await chats.ask()).child
    chats.turn(first, "Done.")
    await chats.settle()
    others = [(await chats.ask()).child for _ in range(3)]
    assert chats.host.get(first) is None  # closed for the last of them
    chats.host.open(first)
    assert await chats.refusal(chats.follow_up(1)) == "full"
    chats.turn(others[0], "Done.")
    await chats.settle()
    assert (await chats.follow_up(1)).state == "working"
    assert chats.host.get(others[0]) is None
    assert sum(actor.busy for actor in chats.host.actors.values()) == 3


async def test_a_chat_its_owner_goes_on_in_makes_room_when_it_is_done(chats: Chats) -> None:
    """Their message gives an older one its process back, so more than three can have one."""
    children: list[str] = []
    for _ in range(5):
        children.append((await chats.ask()).child)
        chats.turn(children[-1], "Done.")
        await chats.settle()
    for child in children[:2]:
        assert chats.host.get(child) is None
        assert await chats.host.open(child).send("One more question")
        chats.turn(child, "Yes.")
        await chats.settle()
    assert sum(actor.live for actor in chats.host.actors.values()) == 5
    assert (await chats.ask()).state == "working"
    assert [chats.host.get(child) is None for child in children] == [True, True, True, False, False]


async def test_a_follow_up_to_a_chat_with_a_process_needs_a_place_too(chats: Chats) -> None:
    first = (await chats.ask()).child
    chats.turn(first, "Done.")
    await chats.settle()
    for _ in range(3):
        await chats.ask()
    assert await chats.host.open(first).send("One more question")
    chats.turn(first, "Yes.")
    await chats.settle()
    check = chats.handovers.check(CALLER, agent="claude", task="Look.")
    assert await chats.refusal(check) == "full"
    assert await chats.refusal(chats.follow_up(1)) == "full"


async def test_a_chat_its_owner_just_wrote_in_stays_open(chats: Chats) -> None:
    first, _, _ = [(await chats.ask()).child for _ in range(3)]
    chats.turn(first, "Done.")
    await chats.settle()
    chats.host.before_close = lambda actor: setattr(actor, "busy", True)  # their message is first
    assert (await chats.ask()).state == "working"
    assert chats.host.get(first) is not None


async def test_decision_lists_handed_over_work_while_it_goes_on(chats: Chats) -> None:
    child = (await chats.ask()).child
    assert [row.session_id for row in chats.service.running()] == [child]
    chats.turn(child, "Done.")
    await chats.settle()
    assert chats.service.running() == [] and chats.host.get(child) is not None
    chats.emit(child, "turn.started", turn_id="t")  # the owner goes on there
    assert [row.session_id for row in chats.service.running()] == [child]


async def test_a_worker_in_a_worktree_is_never_closed_to_make_room(chats: Chats) -> None:
    for n in (1, 2, 3):
        chats.host.open(insert(chats.store, n)).live = True
    assert await chats.refusal(chats.ask()) == "full"


async def test_the_thirteenth_is_refused(chats: Chats) -> None:
    for n in range(1, 13):
        insert(chats.store, n)
    assert await chats.refusal(chats.ask()) == "used_up"
    assert chats.stored() == []


@pytest.mark.parametrize(
    ("agent", "change", "code"),
    [
        ("claude", lambda c: setattr(c.settings, "worker_mode", "off"), "off"),
        ("claude", lambda c: setattr(c, "held", True), "held"),
        ("codex", lambda c: setattr(c, "ready", False), "agent_not_ready"),
        ("codex", lambda c: c.mode("plan"), "plan_mode"),
        ("claude", lambda c: c.mode("dontAsk"), "plan_mode"),
        ("claude", lambda c: _rooted(c, lost=True), "not_sent"),
        ("claude", lambda c: setattr(c.host, "send_result", False), "not_sent"),
    ],
    ids=["off", "held", "not-ready", "plan", "unknown-mode", "folder", "unsent"],
)
async def test_a_refused_start_leaves_no_handover(
    chats: Chats, agent: AgentProvider, change: Callable[[Chats], object], code: str
) -> None:
    change(chats)
    if code in ("off", "held", "plan_mode"):  # the owner is not asked about these
        check = chats.handovers.check(CALLER, agent=agent, task="Write the tests.")
        assert await chats.refusal(check) == code
    assert await chats.refusal(chats.ask(agent)) == code
    assert chats.handovers.views(CALLER) == [] and chats.stored() == []
    assert not chats.host.actors


@pytest.mark.parametrize(
    ("setting", "mode", "asks"),
    [
        ("ask", "auto", True),
        ("auto", "auto", False),
        ("auto", "acceptEdits", True),
        ("auto", "manual", True),
    ],
)
async def test_the_owner_agrees_to_a_start_unless_the_chat_itself_runs_in_auto(
    chats: Chats, setting: str, mode: str, asks: bool
) -> None:
    chats.settings.worker_mode = setting
    chats.mode(mode)
    cleared = await chats.handovers.check(CALLER, agent="codex", task="Look.")
    assert cleared == (asks, None)
    assert not chats.host.actors


@pytest.mark.parametrize(
    ("mode", "agent", "setting", "given", "asks"),
    [
        ("ask", "claude", "auto", "manual", True),
        ("ask", "codex", "auto", "ask", True),
        ("auto_review", "claude", "auto", "auto", False),
        ("auto_review", "codex", "auto", "auto_review", False),
        ("auto_review", "claude", "ask", "manual", True),
        ("full_access", "claude", "auto", "auto", False),
        ("full_access", "codex", "auto", "auto_review", False),
        ("full_access", "codex", "ask", "ask", True),
    ],
)
async def test_a_codex_chat_hands_on_no_more_than_its_own_mode(
    chats: Chats, mode: str, agent: AgentProvider, setting: str, given: str, asks: bool
) -> None:
    chats.settings.worker_mode = setting
    caller = chats.in_codex(mode)
    assert (await chats.handovers.check(caller, agent=agent, task="Look.")).must_ask is asks
    child = (await chats.ask(agent, caller=caller)).child
    stored = chats.store.get(child)
    assert (stored["mode"] if stored else chats.state.modes[child]) == given
    chats.turn(child, "Done.")
    assert await chats.wait(caller=caller) == [(1, "finished", "Done.")]


async def test_a_start_that_finds_no_room_is_refused_before_the_owner_is_asked(
    chats: Chats,
) -> None:
    first, _, _ = [await chats.ask() for _ in range(3)]
    check = chats.handovers.check(CALLER, agent="claude", task="Look.")
    assert await chats.refusal(check) == "full"
    chats.turn(first.child, "Done.")
    await chats.settle()
    assert not (await chats.handovers.check(CALLER, agent="claude", task="Look.")).must_ask
    assert chats.actor(first.child)  # room is made by the start, not by the question


async def test_the_plan_pause_holds_only_an_agent_whose_plan_it_measures(chats: Chats) -> None:
    chats.plan_held = True
    assert await chats.refusal(chats.ask("claude")) == "held"
    child = (await chats.ask("codex")).child
    chats.store.bind_provider_thread("codex", child, "018d1234-7777-7999-8aaa-123456789012")
    chats.turn(child, "Done.")
    await chats.settle()
    assert (await chats.follow_up()).state == "working"
    chats.turn(child, "Done.")
    await chats.settle()
    chats.held = True  # Stop all
    assert await chats.refusal(chats.ask("codex")) == "held"
    assert await chats.refusal(chats.follow_up()) == "held"


async def test_a_handed_over_chat_is_held_by_the_plan_of_its_own_account(chats: Chats) -> None:
    child = (await chats.ask("claude")).child
    assert set(chats.plans_asked) == {CALLER}
    chats.turn(child, "Done.")
    await chats.settle()
    chats.plans_asked.clear()
    assert (await chats.follow_up()).state == "working"
    assert set(chats.plans_asked) == {child}


async def test_before_claude_code_reported_its_plan_a_codex_chat_asks_the_owner(
    chats: Chats,
) -> None:
    caller = chats.in_codex("auto_review")
    chats.plan_known, chats.plan_held = False, True  # no reading yet holds
    assert (await chats.handovers.check(caller, agent="claude", task="Look.")).must_ask
    assert not (await chats.handovers.check(caller, agent="codex", task="Look.")).must_ask
    child = (await chats.ask(caller=caller)).child
    chats.turn(child, "Done.")
    await chats.settle()
    assert (await chats.follow_up(caller=caller)).state == "working"
    assert await chats.refusal(chats.ask()) == "held"  # a Claude Code chat brings the reading

    chats.turn(child, "Done.")
    await chats.settle()
    chats.plan_known = True  # and it is over the pause
    check = chats.handovers.check(caller, agent="claude", task="Look.")
    assert await chats.refusal(check) == "held"
    assert await chats.refusal(chats.ask(caller=caller)) == "held"
    assert await chats.refusal(chats.follow_up(caller=caller)) == "held"
    chats.plan_known, chats.held = False, True  # Stop all
    assert await chats.refusal(chats.ask(caller=caller)) == "held"


@pytest.mark.parametrize("agent", WORKERS)
async def test_a_handed_over_chat_hands_over_nothing(chats: Chats, agent: AgentProvider) -> None:
    child = (await chats.ask(agent)).child
    assert await chats.refusal(chats.ask(caller=child)) == "not_allowed"


async def test_a_worker_and_a_bots_chat_on_codex_hand_over_nothing(
    chats: Chats, monkeypatch: pytest.MonkeyPatch
) -> None:
    caller = chats.in_codex("auto_review")
    with monkeypatch.context() as bot:
        bot.setattr(chats.store, "session_origin", lambda _session_id: "profile")
        assert await chats.refusal(chats.ask(caller=caller)) == "not_allowed"
    insert(chats.store, 1, session_id=caller)
    check = chats.handovers.check(caller, agent="claude", task="Look.")
    assert await chats.refusal(check) == "not_allowed"
    assert await chats.refusal(chats.ask(caller=caller)) == "not_allowed"


async def test_a_task_that_makes_no_turn_is_refused(chats: Chats) -> None:
    attempt = chats.handovers.start(
        CALLER, "toolu_1", agent="claude", task="x" * 10_000_000, model=None, effort=None
    )
    assert await chats.refusal(attempt) == "too_long"


async def test_a_follow_up_goes_to_the_same_chat_and_gives_its_own_result(chats: Chats) -> None:
    child = (await chats.ask()).child
    assert await chats.refusal(chats.follow_up()) == "busy"
    chats.turn(child, "First.")
    assert await chats.wait() == [(1, "finished", "First.")]

    again = await chats.follow_up()
    assert (again.number, again.child, again.state) == (1, child, "working")
    assert again.given_at is None
    assert chats.actor(child).sent == ["Write the tests.", "And the docs"]
    chats.turn(child, "Second.")
    assert await chats.wait() == [(1, "finished", "Second.")]
    await chats.settle()
    assert [row[:3] for row in chats.stored()] == [
        ("toolu_1", 1, "finished"),
        (again.call_id, 1, "finished"),
    ]
    assert len(rows(chats.store)) == 1
    assert await chats.refusal(chats.follow_up(2)) == "unknown_handover"
    assert await chats.refusal(chats.follow_up(1, OTHER)) == "unknown_handover"


async def test_every_call_keeps_its_own_state_after_a_follow_up(chats: Chats) -> None:
    child = (await chats.ask()).child
    chats.emit(child, "rate_limit", status="rejected", resets_at=1_800_000_000)
    chats.emit(child, "turn.done", status="error")
    await chats.wait()
    second = await chats.ask()
    again = await chats.follow_up()

    def calls() -> list[tuple[Any, ...]]:
        return [
            (view.call_id, view.number, view.state, view.resets_at, view.given_at)
            for view in chats.handovers.views(CALLER)
        ]

    first = ("toolu_1", 1, "limit", 1_800_000_000, STAMP)
    assert calls() == [
        first,
        (second.call_id, 2, "working", None, None),
        (again.call_id, 1, "working", None, None),
    ]
    chats.actor(child).waiting = True
    assert [call[2] for call in calls()] == ["limit", "working", "needs_user"]
    await chats.settle()
    chats.restart()
    kept = [first, (second.call_id, 2, "interrupted", None, None)]
    assert calls() == [*kept, (again.call_id, 1, "interrupted", None, None)]
    chats.transcripts = {child: "Half of it.", second.child: ""}
    assert await chats.wait(1) == [(1, "interrupted", "Half of it.")]
    assert calls()[0] == first and calls()[2][4] == STAMP


async def test_a_follow_up_reopens_a_closed_chat(chats: Chats) -> None:
    child = (await chats.ask()).child
    chats.turn(child, "First.")
    await chats.settle()
    await chats.host.close(child)
    chats.emit(child, "session.closed", reason="requested")
    await chats.follow_up()
    assert chats.host.calls[-1] == ("open", child, False, False)
    chats.turn(child, "", "error")
    assert await chats.wait() == [(1, "failed", "")]
    assert chats.asked == []


async def test_a_wait_on_a_follow_up_that_is_not_sent_ends(chats: Chats) -> None:
    child = (await chats.ask()).child
    chats.turn(child, "First.")
    await chats.settle()
    gate = chats.gate = threading.Event()  # the follow-up is held up on its way
    follow_up = asyncio.create_task(chats.refusal(chats.follow_up()))
    assert await asyncio.to_thread(chats.entered.wait, HANG_GUARD_S)
    wait = asyncio.create_task(chats.wait(1))
    await asyncio.sleep(0)
    chats.held = True  # Stop all
    gate.set()
    assert await follow_up == "held"
    assert await wait == [(1, "finished", "First.")]


async def test_a_follow_up_waits_for_the_owners_own_turn_there(chats: Chats) -> None:
    child = (await chats.ask()).child
    chats.turn(child, "First.")
    await chats.settle()
    chats.actor(child).busy = True
    assert await chats.refusal(chats.follow_up()) == "busy"
    assert chats.view().state == "finished" and len(chats.stored()) == 1


@pytest.mark.parametrize(("mode", "code"), [("manual", "mode_changed"), ("dontAsk", "plan_mode")])
async def test_a_follow_up_is_held_to_the_asking_chats_mode_of_now(
    chats: Chats, mode: str, code: str
) -> None:
    child = (await chats.ask()).child
    chats.turn(child, "First.")
    await chats.settle()
    chats.mode(mode)
    assert await chats.refusal(chats.follow_up()) == code
    assert chats.actor(child).sent == ["Write the tests."]


async def test_a_follow_up_is_held_to_a_codex_chats_mode_of_now(chats: Chats) -> None:
    caller = chats.in_codex("full_access")
    child = (await chats.ask(caller=caller)).child
    chats.turn(child, "First.")
    await chats.settle()
    chats.store.save_provider_mode("codex", caller, "ask")
    assert await chats.refusal(chats.follow_up(caller=caller)) == "mode_changed"
    chats.store.save_provider_mode("codex", caller, "auto_review")
    assert (await chats.follow_up(caller=caller)).state == "working"


@pytest.mark.parametrize(
    ("asking", "mode", "setting", "allowed"),
    [
        ("claude", "auto", "auto", True),
        ("claude", "manual", "auto", False),
        ("claude", "plan", "auto", False),
        ("claude", "auto", "ask", False),
        ("claude", "auto", "off", False),
        ("codex", "auto_review", "auto", True),
        ("codex", "full_access", "auto", True),
        ("codex", "ask", "auto", False),
        ("codex", "full_access", "ask", False),
    ],
)
async def test_a_later_start_works_without_questions_only_while_the_asking_chat_does(
    chats: Chats, asking: str, mode: str, setting: str, allowed: bool
) -> None:
    caller = CALLER if asking == "claude" else chats.in_codex("auto_review")
    claude, codex = (
        await chats.ask("claude", caller=caller),
        await chats.ask("codex", caller=caller),
    )
    if caller == CALLER:
        chats.mode(mode)
    else:
        chats.store.save_provider_mode("codex", caller, mode)
    chats.settings.worker_mode, chats.settings.default_mode = setting, "auto"
    launch = chats.service.spawn_guard(claude.child)
    assert isinstance(launch, WorkerLaunch) and launch.auto_allowed is allowed
    worker = worker_row(chats.store, codex.child)
    assert worker is not None
    chats.service.check_worker("codex", worker, "ask")  # the owner still answers each request
    if allowed:
        chats.service.check_worker("codex", worker, "auto_review")
        return
    with pytest.raises(StartError):
        chats.service.check_worker("codex", worker, "auto_review")


async def test_a_workers_modes_come_from_the_record(
    chats: Chats, monkeypatch: pytest.MonkeyPatch
) -> None:
    record = replace(
        CODEX,
        name="Sample",
        worker_modes={"ask": "ask", "auto": "guided"},
        modes={"ask": "ask", "guided": "auto", "full_access": "full"},
    )
    monkeypatch.setattr(roster, "CODEX", record)
    child = (await chats.ask("codex")).child
    stored = chats.store.get(child)
    assert stored is not None and stored["mode"] == "guided"
    chats.store.bind_provider_thread("codex", child, uid(800))
    chats.turn(child, "First.")
    await chats.settle()
    assert (await chats.follow_up()).state == "working"

    [worker] = rows(chats.store)
    chats.service.check_worker("codex", worker, "guided")
    with pytest.raises(StartError):
        chats.service.check_worker("codex", worker, "full_access")
    chats.settings.worker_mode = "ask"
    with pytest.raises(StartError):
        chats.service.check_worker("codex", worker, "guided")
    chats.settings.worker_mode = "auto"
    chats.mode("manual")
    with pytest.raises(StartError, match="Sample can't approve"):
        chats.service.check_worker("codex", worker, "guided")


async def test_a_mode_lowered_while_a_start_is_prepared_holds_it(chats: Chats) -> None:
    async def ready() -> bool:
        chats.mode("manual")  # during the look at Codex's account
        return True

    agents = dict(chats.service._agents)
    codex = agents["codex"]
    assert codex is not None
    agents["codex"] = replace(codex, ready=ready)
    chats.service._agents = agents
    assert await chats.refusal(chats.ask("codex")) == "mode_changed"
    assert rows(chats.store) == [] and not chats.host.actors


async def test_after_a_restart_open_work_is_interrupted_and_can_be_followed_up(
    chats: Chats,
) -> None:
    done, cut = await chats.ask(), await chats.ask()
    chats.turn(done.child, "Done.")
    await chats.settle()
    await chats.handovers.close()  # the app closes: the chats end only after this
    chats.emit(cut.child, "session.closed", reason="requested")
    chats.restart()
    assert [row[2] for row in chats.stored()] == ["finished", "interrupted"]
    assert [view.state for view in chats.handovers.views(CALLER)] == ["finished", "interrupted"]

    chats.transcripts = {done.child: "Done.", cut.child: "Half of it."}
    assert await chats.wait() == [(1, "finished", "Done."), (2, "interrupted", "Half of it.")]
    assert chats.asked == [done.child, cut.child]
    await chats.follow_up(2)
    chats.turn(cut.child, "The rest.")
    assert await chats.wait(2) == [(2, "finished", "The rest.")]
    assert (await chats.ask()).number == 3


async def test_work_an_earlier_run_left_open_is_never_waited_for(chats: Chats) -> None:
    await chats.ask()
    chats.restart()
    with chats.store._connection(write=True) as connection:  # as a failed `recover` leaves it
        connection.execute("UPDATE handovers SET done_at=NULL,outcome=NULL")
    assert await chats.wait() == [(1, "interrupted", "")]


async def test_an_unreadable_transcript_gives_the_state_without_text(chats: Chats) -> None:
    chats.turn((await chats.ask()).child, "Done.")
    await chats.settle()
    chats.restart()
    assert await chats.wait() == [(1, "finished", "")]


async def test_events_read_no_store(chats: Chats, monkeypatch: pytest.MonkeyPatch) -> None:
    await chats.ask()

    def refuse(**_kwargs: Any) -> Any:
        raise StateError("unavailable")

    monkeypatch.setattr(chats.store, "_connection", refuse)
    chats.emit(uid(900), "turn.done", status="cancelled")
    chats.emit(CALLER, "turn.done", status="success")
    assert chats.view().state == "working" and not chats.handovers._tasks


@pytest.mark.parametrize(
    ("mode", "agent", "setting", "expected"),
    [
        ("plan", "claude", "auto", "plan"),
        ("plan", "codex", "auto", None),
        ("default", "claude", "auto", "manual"),
        ("manual", "codex", "auto", "ask"),
        ("acceptEdits", "claude", "auto", "acceptEdits"),
        ("acceptEdits", "codex", "auto", "ask"),
        ("acceptEdits", "claude", "ask", "manual"),
        ("auto", "claude", "auto", "auto"),
        ("auto", "codex", "auto", "auto_review"),
        ("auto", "codex", "ask", "ask"),
        ("auto", "claude", "off", None),
        ("bypassPermissions", "claude", "auto", None),
    ],
)
def test_the_mode_is_the_lower_of_the_asking_chat_and_the_setting(
    mode: str, agent: AgentProvider, setting: str, expected: str | None
) -> None:
    assert handover_mode("claude", mode, agent, setting) == expected


def test_full_access_is_never_handed_on() -> None:
    for asking in CHAT_AGENTS:
        for mode in provider(asking).modes:
            for agent in CHAT_AGENTS:
                given = handover_mode(asking, mode, agent, "auto")
                assert given is None or provider(agent).modes[given] != "full"
    assert handover_mode("codex", "full_access", "claude", "auto") == "auto"


def _rooted(chats: Chats, *, lost: bool = False) -> Path:
    """The asking chat runs in a project; `lost`: its folder is gone."""
    root = chats.tmp_path / "project"
    with chats.store._connection(write=True) as connection:
        row = _workspace(PROJECT, kind="code")
        connection.execute(
            f"INSERT INTO workspaces ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
            tuple(row.values()),
        )
    chats.store.put_session_root(
        {
            "session_id": CALLER,
            "workspace_id": PROJECT,
            "worktree_id": None,
            "display_root": str(root),
            "created_at": STAMP,
        }
    )
    chats.roots.folders[str(root)] = NamedFolder(PROJECT, None, root)

    async def continue_in(source_id: str, target_id: str) -> object:
        source = chats.store.get_session_root(source_id)
        if lost or source is None:
            raise OSError("synthetic missing folder")
        return chats.store.put_session_root({**source, "session_id": target_id})

    chats.roots.continue_in = continue_in
    return root


def _runs_in(chats: Chats, child: str, tree: str, *beside: str) -> None:
    """Record the worktree a chat runs in, and the others of a task across folders."""
    row: SessionRootRow = {
        "session_id": child,
        "workspace_id": PROJECT,
        "worktree_id": tree,
        "display_root": str(chats.tmp_path / tree),
        "created_at": STAMP,
    }
    if beside:
        row["additional_roots"] = [
            {
                "workspace_id": uid(900 + n),
                "display_root": str(chats.tmp_path / other),
                "physical_id": "synthetic",
                "worktree_id": other,
            }
            for n, other in enumerate(beside)
        ]
    chats.store.put_session_root(row)


async def test_the_other_chat_runs_in_the_asking_chats_folder(chats: Chats) -> None:
    root = _rooted(chats)
    child = (await chats.ask("codex")).child
    assert chats.bindings[0]["rooted"]
    launch = chats.service.spawn_guard(child)
    assert isinstance(launch, WorkerLaunch) and launch.fence.roots.cwd == root
    [worker] = rows(chats.store)
    chats.service.check_worker("codex", worker, "auto_review")
    chats.settings.worker_mode = "ask"
    with pytest.raises(StartError):
        chats.service.check_worker("codex", worker, "auto_review")
    assert row_view(worker, chats.actor(child), None)["worktree_id"] is None


@pytest.mark.parametrize("agent", WORKERS)
async def test_the_other_chat_gets_the_asking_chats_other_folders(
    chats: Chats, agent: AgentProvider
) -> None:
    chats.roots.others = (chats.tmp_path / "shared",)
    launch = chats.service.spawn_guard((await chats.ask(agent)).child)
    assert isinstance(launch, WorkerLaunch)
    assert (launch.fence.roots.cwd, launch.fence.roots.beside) == (
        chats.vaults.root,
        chats.roots.others,
    )


@pytest.mark.parametrize("agent", WORKERS)
async def test_work_for_one_folder_is_recorded_there(chats: Chats, agent: AgentProvider) -> None:
    tree = NamedFolder(PROJECT, tree_id(1), chats.tmp_path / "tree")
    found = str(tree.path)
    chats.roots.folders = {"in the tree": tree, found: tree, "vault": None}
    check = chats.handovers.check
    checked = await check(CALLER, agent=agent, task="Look.", folder="in the tree")
    assert checked.folder == tree.path
    assert (await check(CALLER, agent=agent, task="Look.", folder="vault")).folder is None
    child = (await chats.ask(agent, folder=found)).child
    assert ("prepare", child, PROJECT, tree_id(1)) in chats.order


@pytest.mark.parametrize("now", [None, NamedFolder(PROJECT, None, Path("project"))])
async def test_a_folder_that_went_after_the_owner_agreed_starts_nothing(
    chats: Chats, now: NamedFolder | None
) -> None:
    """The worktree was removed meanwhile: its path now lies in the project, or in the vault."""
    agreed = str(chats.tmp_path / "tree")
    chats.roots.folders = {agreed: now}
    assert await chats.refusal(chats.ask("codex", folder=agreed)) == "unknown_folder"
    assert chats.handovers.views(CALLER) == [] and rows(chats.store) == []


@pytest.mark.parametrize("agent", WORKERS)
@pytest.mark.parametrize("now", [None, NamedFolder(PROJECT, None, Path("project"))])
async def test_a_chat_loses_the_one_folder_it_was_given_with_the_chat_that_asked(
    chats: Chats, agent: AgentProvider, now: NamedFolder | None
) -> None:
    """Its project is no longer shared, say; or that path is now part of another folder."""
    path = str(chats.tmp_path / tree_id(1))
    tree = NamedFolder(PROJECT, tree_id(1), Path(path))
    chats.roots.folders = {path: tree}
    child = (await chats.ask(agent, folder=path)).child
    if provider(agent).own_account:
        chats.store.bind_provider_thread(agent, child, "thread")
    _runs_in(chats, child, tree_id(1))
    [worker] = rows(chats.store)
    checks = [
        lambda: chats.service.spawn_guard(child),
        lambda: chats.service.check_worker("codex", worker, "auto_review"),
    ]
    for check in checks:
        check()
    chats.turn(child, "Done.")
    await chats.settle()
    chats.roots.folders = {} if now is None else {path: now}
    for check in checks:
        with pytest.raises(FolderLost, match=MSG_WORKER_FOLDER_LOST):
            check()
    actor = chats.actor(child)
    assert await chats.refusal(chats.follow_up(1)) == "folder_lost"
    assert len(actor.sent) == 1
    assert chats.host.get(child) is None  # its process could still change the folder
    chats.roots.folders = {path: tree}
    assert (await chats.follow_up(1)).state == "working"


async def test_a_folder_the_asking_chat_cannot_change_is_refused(chats: Chats) -> None:
    check = chats.handovers.check(CALLER, agent="codex", task="Look.", folder="elsewhere")
    assert await chats.refusal(check) == "unknown_folder"
    assert await chats.refusal(chats.ask("codex", folder="elsewhere")) == "unknown_folder"
    assert chats.handovers.views(CALLER) == [] and rows(chats.store) == []


async def test_a_handover_says_whether_it_works_in_a_folder(chats: Chats) -> None:
    root = _rooted(chats)
    chats.roots.folders = {
        "project": NamedFolder(PROJECT, None, root),
        "tree": NamedFolder(PROJECT, tree_id(1), chats.tmp_path / "tree"),
    }
    await chats.ask()
    assert await chats.handovers.works_in(CALLER, 1, "project")
    assert not await chats.handovers.works_in(CALLER, 1, "tree")
    assert await chats.refusal(chats.handovers.works_in(CALLER, 1, "x")) == "unknown_folder"
    assert await chats.refusal(chats.handovers.works_in(CALLER, 2, "tree")) == "unknown_handover"


async def test_a_worktree_that_is_about_to_go_loses_the_chats_that_are_done_there(
    chats: Chats, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not one that still works there, nor a worker that chat started in a worktree of its own."""
    done, works = [(await chats.ask()).child for _ in range(2)]
    worker = (await chats.start(1)).session_id
    for child in (done, worker):
        chats.turn(child, "Done.")
    await chats.settle()
    for child in (done, works, worker, CALLER):
        _runs_in(chats, child, tree_id(1))
    await chats.service.leave(tree_id(2))

    def busy(worktree_id: str) -> list[str]:
        raise StateError("busy")

    with monkeypatch.context() as store:
        store.setattr(chats.store, "sessions_using_worktree", busy)
        await chats.service.leave(tree_id(1))
    assert all(chats.host.get(child) for child in (done, works, worker))
    await chats.service.leave(tree_id(1))
    left = [chats.host.get(child) is None for child in (done, works, worker)]
    assert left == [True, False, False]


@pytest.mark.parametrize("how", ["stopped", "across folders"])
async def test_every_chat_that_is_done_leaves_the_worktree(chats: Chats, how: str) -> None:
    """One the owner stopped keeps its process, and a task has worktrees beside its own."""
    child = (await chats.ask()).child
    if how == "stopped":
        _runs_in(chats, child, tree_id(1))
        assert await chats.service.stop_owner(child)
    else:
        _runs_in(chats, child, tree_id(2), tree_id(1))
    chats.emit(child, "turn.done", status="cancelled" if how == "stopped" else "success")
    await chats.settle()
    assert chats.actor(child).live
    await chats.service.leave(tree_id(1))
    assert chats.host.get(child) is None


async def test_in_the_vault_the_other_chat_writes_notes_and_no_protected_place(
    chats: Chats,
) -> None:
    vault, data = chats.vaults.root, chats.tmp_path / "data"
    home = chats.tmp_path / "agent-home"
    chats.service._claude_homes = (home,)
    child = (await chats.ask()).child
    launch = chats.service.spawn_guard(child)
    assert isinstance(launch, WorkerLaunch) and launch.fence.roots.cwd == vault
    roots = launch.fence.roots

    def refused(path: Path) -> bool:
        tool_input = {"file_path": str(path), "content": "x"}
        return fence_reason("Write", tool_input, roots, tainted=False, worker=True) is not None

    assert not refused(vault / "notes" / "Plan.md")
    for place in (
        vault / "bot-memory" / "a.md",
        vault / "memory" / "a.md",
        vault / ".git" / "config",
        data / "app.sqlite3",
        home / "skills" / "a.md",
        chats.tmp_path / "elsewhere" / "a.md",
    ):
        assert refused(place), place


async def test_a_chat_of_another_vault_does_not_start_in_this_one(chats: Chats) -> None:
    child = (await chats.ask()).child
    chats.vaults.active = replace(chats.vaults.active, workspace_id=uid(77))
    with pytest.raises(StartError):
        chats.service.spawn_guard(child)


async def test_a_worker_in_a_worktree_is_no_handover(chats: Chats) -> None:
    await chats.ask()
    assert (await chats.start(1)).worktree_id == tree_id(1)
    assert [view.number for view in chats.handovers.views(CALLER)] == [1]


def test_an_agent_with_its_own_account_works_in_its_worker_modes_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    edits = replace(
        provider("codex"),
        modes={"ask": "ask", "accept_edits": "edits", "auto_review": "auto"},
    )
    monkeypatch.setattr(roster, "CODEX", edits)
    for mode in provider("claude").modes:
        given = handover_mode("claude", mode, "codex", "auto")
        assert given in (None, "ask", "auto_review"), mode
    assert handover_mode("claude", "acceptEdits", "codex", "auto") == "ask"


@pytest.mark.parametrize(
    ("exit_kind", "reason", "state"),
    [
        ("failed", "", "failed"),
        ("stopped", "requested", "stopped"),
        ("stopped", "browser_gone", "interrupted"),
        (None, "", "finished"),
    ],
)
async def test_a_background_workers_end(
    chats: Chats, exit_kind: str | None, reason: str, state: str
) -> None:
    child = (await chats.ask()).child
    chats.emit(child, "background.changed", agents=1)
    chats.turn(child)
    chats.emit(child, "background.changed", agents=0, process_exit=exit_kind, closing=bool(reason))
    if reason:
        await chats.settle()
        chats.emit(child, "session.closed", closing=True, reason=reason)
    elif exit_kind:
        chats.emit(child, "error", code="crashed", message="Worker exited.")
    assert await chats.wait() == [(1, state, "")]
    assert chats.view().reason == ("Worker exited." if state == "failed" else "")
