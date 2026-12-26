"""Bringing back work that ended after the reply that asked for it.

`Handovers` owns the asks and says when one ended and what happens in the asking chat. An ask that
ended and was not read is due. When one ends, or the asking chat's turn ends well with one left, the
app waits `JOIN_S`, so that several ends share a message, then asks its gate and sends the chat one
message that names them: a turn the user did not type. Every line of the gate that needs no wait is
asked again inside `SessionActor.send`, right before the write.

An ask starts at most one such turn by itself. One made before a Stop or before the chat was closed
starts none, nor does one that an earlier launch made: the store does not say whether a message
already named it. What stays unread waits for the user's
**Give to this chat** (`give`), which asks only whether the chat is open and idle. Stop all ends a
turn this service started by itself (`stop_all`), as it ends every start of the app's own.

One task a chat, and only while its message is on its way; closing the chat or the app ends it.
Everything runs on the event loop but `busy`, `has_tools` and `scheduled`, which only read memory.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, NamedTuple, Protocol

from viki_agent.conversations.handovers import handed_back
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.session import CommandDispatchRejected

log = logging.getLogger(__name__)

JOIN_S = 2.0
MAX_RETURNS = 10  # turns the app may start in a chat since the last message a person sent there
Refusal = Literal["nothing_held", "busy", "unavailable"]


class Send(Protocol):
    def __call__(
        self, text: str, *, expected_generation: str, current: Callable[[], bool]
    ) -> Awaitable[bool | None]: ...


@dataclass(frozen=True, kw_only=True)
class AskingChat:
    """An open chat as it is now."""

    agent: AgentProvider
    generation: str
    live: bool
    busy: bool
    waiting: bool  # a card of it waits for an answer
    interrupts: int  # how often it was stopped
    mode: str
    send: Send
    interrupt: Callable[[], Awaitable[None]]
    tools: bool = True  # its agent can read a result, as far as the app knows


class Ask(Protocol):
    given_at: str | None
    stops: tuple[int, int] | None  # `count` when it was made; None: only the button brings it
    named: bool  # a return message named it


class Due(NamedTuple):
    ask: Ask
    ended: tuple[str, str, str]  # as `handed_back` takes it


@dataclass(eq=False)
class _Chat:
    succeeded: bool = False  # its last turn
    returns: int = 0
    by_itself: bool = False  # its turn, or the one being sent, is this service's own start
    sending: bool = False
    again: bool = False  # something ended since the task last looked
    task: asyncio.Task[None] | None = None


class HandoverReturns:
    """`chat` answers an open chat, None for one that is closed or closing; `held` blocks and says
    whether **Hand work to other agents** is Off or a Stop all holds a turn, and with True the plan
    pause too; `stops` counts the Stop alls of this launch."""

    def __init__(
        self,
        *,
        chat: Callable[[str], AskingChat | None],
        held: Callable[[bool], bool],
        stops: Callable[[], int],
        attended: Callable[[], bool],
        sleep: Callable[[float], Awaitable[object]] = asyncio.sleep,
    ) -> None:
        self._chat = chat
        self._held = held
        self._stops = stops
        self._attended = attended
        self._sleep = sleep
        self._chats: dict[str, _Chat] = {}
        self._tasks: set[asyncio.Task[None]] = set()
        self._closed = False
        self._due: Callable[[str], Sequence[Due]] = lambda _session_id: ()
        self._reading: Callable[[str], bool] = lambda _session_id: False

    def bind(self, due: Callable[[str], Sequence[Due]], reading: Callable[[str], bool]) -> None:
        """Bind a chat's due asks, oldest first, and whether a call there waits for a result."""
        self._due = due
        self._reading = reading

    def count(self, session_id: str) -> tuple[int, int]:
        """The Stop alls of this launch and the Stops in this chat, for a new ask's `stops`."""
        asking = self._chat(session_id)
        return self._stops(), 0 if asking is None else asking.interrupts

    def ended(self, session_id: str) -> None:
        """An ask of this chat ended or came to it, or its turn ended."""
        if self._closed or self._chat(session_id) is None or not self._own(session_id):
            return
        chat = self._chats.setdefault(session_id, _Chat())
        chat.again = True
        if chat.task is None:
            chat.task = asyncio.get_running_loop().create_task(self._run(session_id, chat))
            self._tasks.add(chat.task)
            chat.task.add_done_callback(self._tasks.discard)

    def has_tools(self, session_id: str) -> bool:
        asking = self._chat(session_id)
        return asking is None or asking.tools

    def observe(self, session_id: str, kind: object, data: Mapping[str, Any]) -> None:
        """An event of an asking chat."""
        if kind == "session.closed":
            chat = self._chats.pop(session_id, None)
            if chat is not None and chat.task is not None and not chat.sending:
                chat.task.cancel()
            return
        if kind not in ("turn.done", "user.message"):
            return
        asking = self._chat(session_id)
        if asking is None:
            return
        chat = self._chats.setdefault(session_id, _Chat())
        if kind == "user.message":
            chat.returns = 0
        else:
            chat.by_itself = False
            chat.succeeded = data.get("status") == "success"
            if chat.succeeded:
                self.ended(session_id)

    def busy(self, session_id: str) -> bool:
        asking = self._chat(session_id)
        return (asking is not None and asking.busy) or self._reading(session_id)

    def scheduled(self, session_id: str, ask: Ask) -> bool:
        """Whether a message that names this ask is on its way."""
        chat = self._chats.get(session_id)
        if chat is None:
            return False
        by_itself = chat.task is not None and self._by_itself(session_id, ask)
        return chat.sending or (by_itself and self._open(session_id, chat))

    async def give(self, session_id: str) -> Refusal | None:
        """The user's own act: send the chat its due asks now. None once they are sent."""
        due = self._due(session_id)
        if not due:
            return "nothing_held"
        asking = self._chat(session_id)
        if asking is None or self._closed:
            return "unavailable"
        chat = self._chats.setdefault(session_id, _Chat())
        if chat.sending or not self._idle(session_id):
            return "busy"

        def current() -> bool:
            return self._unread(session_id, due) and self._idle(session_id)

        try:
            sent = await self._send(chat, asking, due, current)
        except CommandDispatchRejected as exc:
            busy = exc.code == "turn_running" or self.busy(session_id)
            return "busy" if busy else "unavailable"
        if sent is False:
            return "unavailable"
        chat.returns = 0
        return None

    async def stop_all(self) -> None:
        """The user's Stop all, already counted in `stops`. A turn a person started goes on."""
        for session_id, chat in list(self._chats.items()):
            asking = self._chat(session_id)
            if chat.by_itself and asking is not None:
                try:
                    await asking.interrupt()
                except Exception as exc:
                    log.warning("handover reply not stopped: %s", type(exc).__name__)

    async def close(self, timeout_s: float) -> None:
        """At shutdown: nothing starts from here; a message being written is finished."""
        self._closed = True
        for chat in self._chats.values():
            if chat.task is not None and not chat.sending:
                chat.task.cancel()
        if self._tasks:
            _, late = await asyncio.wait(self._tasks, timeout=timeout_s)
            for task in late:
                task.cancel()
        self._chats.clear()

    # --- one chat's message

    async def _run(self, session_id: str, chat: _Chat) -> None:
        try:
            while chat.again and not self._closed:
                await self._sleep(JOIN_S)
                chat.again = False
                await self._return(session_id, chat)
        except Exception as exc:
            log.warning("handover not returned: %s", type(exc).__name__)
        finally:
            chat.task = None

    async def _return(self, session_id: str, chat: _Chat) -> None:
        asking = self._chat(session_id)
        if asking is None or not self._open(session_id, chat):
            return
        if not self._own(session_id) or await asyncio.to_thread(
            self._held, provider(asking.agent).plan_pause
        ):
            return
        due = self._own(session_id)  # with what ended meanwhile
        if not due or chat.sending:
            return
        entered = False

        def current() -> bool:
            # `send` itself may replace the process, for a new effort or folder; one that ended
            # before `send` began is not started again.
            nonlocal entered
            first, entered = not entered, True
            count = self.count(session_id)
            return (
                self._open(session_id, chat, live=first)
                and self._unread(session_id, due)
                and all(ask.stops == count for ask, _ended in due)
            )

        chat.by_itself = True  # until `turn.done`, which may come before `send` returns
        sent: bool | None = False
        try:
            sent = await self._send(chat, asking, due, current)
        except CommandDispatchRejected:
            return
        finally:
            if sent is False:
                chat.by_itself = False
        if sent is not False:
            chat.returns += 1

    async def _send(
        self, chat: _Chat, asking: AskingChat, due: Sequence[Due], current: Callable[[], bool]
    ) -> bool | None:
        """Named before the write, since the turn may end before `send` returns; an unknown end
        stays named, so nothing is said twice."""
        new = [ask for ask, _ended in due if not ask.named]
        for ask in new:
            ask.named = True
        chat.sending = True
        sent: bool | None = None
        try:
            sent = await asking.send(
                handed_back([ended for _ask, ended in due]),
                expected_generation=asking.generation,
                current=current,
            )
        except CommandDispatchRejected:
            sent = False
            raise
        finally:
            chat.sending = False
            if sent is False:
                for ask in new:
                    ask.named = False
        return sent

    # --- the gate, from memory

    def _open(self, session_id: str, chat: _Chat, *, live: bool = True) -> bool:
        now = self._chat(session_id)
        return (
            now is not None
            and (now.live or not live)
            and self._idle(session_id)
            and self._attended()
            and chat.succeeded
            and chat.returns < MAX_RETURNS
            and provider(now.agent).modes.get(now.mode, "full") != "full"
        )

    def _idle(self, session_id: str) -> bool:
        asking = self._chat(session_id)
        return (
            not self._closed
            and asking is not None
            and not asking.waiting
            and not self.busy(session_id)
        )

    def _own(self, session_id: str) -> list[Due]:
        return [due for due in self._due(session_id) if self._by_itself(session_id, due.ask)]

    def _by_itself(self, session_id: str, ask: Ask) -> bool:
        return not ask.named and ask.stops == self.count(session_id)

    def _unread(self, session_id: str, due: Sequence[Due]) -> bool:
        """Nobody read them, and they are still this session's."""
        left = [ask for ask, _ended in self._due(session_id)]
        return all(any(ask is one for one in left) for ask, _ended in due)
