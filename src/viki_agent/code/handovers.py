"""The work a chat hands to another agent, stored and followed.

The asking chat's agent calls a tool; the other chat is an ordinary chat of the other agent, a
worker without a worktree (`WorkerChats.start_beside`). A handover is one such chat, numbered in its
asking chat; an ask is one call, the first task or a follow-up. The table `handovers` holds one row
an ask: ids, times and codes. An asking chat's handovers are read once, at its first call, and kept
in memory from then on; the store follows.

`observe` takes every envelope of every session and ends an ask by the card watch's rule
(`card_run_watch._quiet`): its chat closed, or a turn ended and no turn, background agent or waiting
steer is left. It looks one loop step later, since a steer's end comes just before the turn that
runs it. The last turn gives the outcome. A stop that reaches the chat (`WorkerChats`) ends the ask
at once as `stopped`.

Stop in the asking chat (`turn.done` as `cancelled`) stops each chat that still works for it.
Closing the asking chat stops none, though its running turn ends as `cancelled` too (`closing`). A
chat that the app's own end closes in the middle of its work is `interrupted`: a follow-up can go on
with it at the next launch.

What ended after the reply that asked for it goes back to the asking chat by itself, or waits for
the user's `give` (`handover_returns`); a handover's newest ask is the one that can.

The work belongs to the chat, not to one agent's part of it. When the chat goes on with another
agent (`conversations/chat_parts.py`) its handovers are that session's from then on: the numbers go
on, a result comes back there, and the session that was left can close. The store moves them with
the message that makes the change; `move` follows it here, and moves them back when that message
never went out. An agent without the tools could not read a result, so none is sent to it: it waits
for the next one that has them.

A start or follow-up runs to its end even when its call is cancelled, so nothing is left half made;
a chat started for a call that is gone is then stopped. Every method but `views` and `recover` runs
on the event loop. Refusals carry codes only.

A handover of the role `review` reads a frozen copy of the folder (`WorkerChats.reading`). An ask of
it keeps when that copy was made, and before it ends, how many files of the folder have changed
since: until that is counted it is still `working`. What was stopped is not wanted, so nothing is
counted for it. Making a copy takes seconds, so a follow-up whose call is cancelled meanwhile is
stopped as a start is.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable, Coroutine, Mapping
from dataclasses import dataclass, field, replace
from typing import Any, Literal, cast

from viki_agent.code.handover_returns import Due, HandoverReturns
from viki_agent.code.worker_chats import CLOSE_S, Cleared, Role, WorkerChats, WorkerError
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.session import now_iso
from viki_agent.storage import SessionStore

log = logging.getLogger(__name__)

Outcome = Literal["finished", "failed", "limit", "stopped", "interrupted"]
State = Literal["working", "needs_user"] | Outcome

# A wait gives at most 16,000 characters of results; one more says the text was cut.
MAX_HELD_CHARS = 16_001
MAX_REASON_CHARS = 500  # of the error that ended a turn
MAX_MOVED = 20  # names of changed files in one answer
_OUTCOMES: Mapping[object, Outcome] = {
    "success": "finished",
    "cancelled": "stopped",
    "interrupted": "interrupted",
}
# `WorkerChats`' codes in the words of a handover; any other is `not_sent`.
_REFUSALS = {
    "workers_off": "off",
    "not_allowed": "not_allowed",
    "plan_mode": "plan_mode",
    "agent_unavailable": "agent_not_ready",
    "worker_unsupported": "cannot_take",
    "worker_mode_changed": "mode_changed",
    "workers_full": "full",
    "workers_used_up": "used_up",
    "workers_held": "held",
    "unknown_chat": "unknown_handover",
    "chat_busy": "busy",
    "chat_ended": "ended",
    "chat_missing": "ended",
    "invalid_input": "too_long",
    **{code: code for code in ("unknown_folder", "folder_lost")},
    # Why there is no copy to read (`review_copy`), as it is.
    **{code: code for code in ("no_history", "submodule", "too_large", "git_failed")},
}


@dataclass(frozen=True, kw_only=True)
class HandoverView:
    """One ask of a handover: a follow-up has the `number` and `child` of the first."""

    number: int  # h<number>
    call_id: str  # the ask's own tool call
    child: str  # the other chat's session id
    agent: AgentProvider
    state: State
    asked_at: str
    done_at: str | None
    given_at: str | None  # when a result last went to the asking chat
    resets_at: int | None = None  # epoch seconds, only for `limit`
    held: bool = False  # unread, in an idle chat, and nothing will bring it back by itself
    role: Role = "work"
    copied_at: str | None = None  # when the copy a review read was made
    # How many files of the folder had changed since then when the review ended; None while it
    # works and when it can't be told.
    moved: int | None = None
    # The error its last turn ended with, for `failed` and `limit`; "" for an earlier launch's.
    reason: str = ""


def asking_chats(store: SessionStore) -> dict[str, str]:
    """Each handed-over chat's asking chat, by session id. Blocks."""
    with store._connection() as connection:
        rows = connection.execute("SELECT child_session,parent_session FROM handovers").fetchall()
    return {child: parent for child, parent in rows}


class HandoverRefused(RuntimeError):
    """A refused call; `code` names why."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(kw_only=True)
class _Ask:
    call_id: str
    asked_at: str
    done_at: str | None = None
    outcome: Outcome | None = None
    resets_at: int | None = None
    given_at: str | None = None
    copied_at: str | None = None
    moved: int | None = None
    counting: bool = False  # its work is over, and what changed since its copy is being counted
    stops: tuple[int, int] | None = None  # with `named`, what `handover_returns.Ask` says
    named: bool = False
    # What this process saw of it; an ask read from the store was not `seen`.
    seen: bool = False
    text: str = ""
    error: str = ""
    turned: bool = False
    status: object = None
    limited: bool = False
    limit_resets_at: int | None = None


@dataclass(kw_only=True, eq=False)
class _Child:
    parent: str
    number: int
    session_id: str
    agent: AgentProvider
    ask: _Ask
    role: Role = "work"
    running: bool = False
    background: int = 0
    steers: set[str] = field(default_factory=set)

    @property
    def quiet(self) -> bool:
        return not self.running and not self.background and not self.steers


@dataclass(eq=False)
class _Chat:
    """An asking chat: its handovers by number, its unread steers and the waits running in it."""

    children: dict[int, _Child] = field(default_factory=dict)
    asks: list[tuple[_Child, _Ask]] = field(default_factory=list)  # one a call, oldest first
    last: int = 0
    steers: set[str] = field(default_factory=set)
    waits: set[asyncio.Event] = field(default_factory=set)
    asker: str | None = None  # the session that made the newest ask, when that is known


class Handovers:
    """`last_message(session_id)` reads the other chat's last message from its transcript, for a
    result this process did not see; `returns` brings back what ends after its reply."""

    def __init__(
        self,
        store: SessionStore,
        workers: WorkerChats,
        last_message: Callable[[str], Awaitable[str]],
        returns: HandoverReturns,
        *,
        now: Callable[[], str] = now_iso,
    ) -> None:
        self._store = store
        self._workers = workers
        self._last_message = last_message
        self._returns = returns
        self._now = now
        self._chats: dict[str, _Chat] = {}
        self._children: dict[str, _Child] = {}
        self._moving: dict[str, str] = {}  # the session a chat is about to go on in, to its own
        self._tasks: set[asyncio.Task[Any]] = set()
        self._closed = False
        workers.bind_handovers(self._spare, self._stopped)
        returns.bind(self._due, self._reading)

    async def check(
        self,
        caller: str,
        *,
        agent: AgentProvider,
        task: str,
        role: Role = "work",
        folder: str | None = None,
    ) -> Cleared:
        """Refuse a start that cannot happen now; else what the owner must agree to."""
        try:
            return await self._workers.check_beside(caller, task, agent, role, folder)
        except WorkerError as exc:
            raise _refused(exc) from None

    async def works_in(self, caller: str, number: int, folder: str) -> bool:
        """Whether `folder` names the folder that the handover's chat runs in."""
        child = await self._child(caller, number)
        try:
            return await self._workers.works_in(caller, child.session_id, folder)
        except WorkerError as exc:
            raise _refused(exc) from None

    async def view(self, caller: str, number: int) -> HandoverView:
        """The handover's newest ask."""
        return self._view(await self._child(caller, number))

    async def start(
        self,
        caller: str,
        call_id: str,
        *,
        agent: AgentProvider,
        task: str,
        model: str | None,
        effort: str | None,
        role: Role = "work",
        folder: str | None = None,
    ) -> HandoverView:
        """Start a chat of `agent` and send it `task` as it is."""
        chat = await self._load(caller)
        chat.last += 1
        ask = self._new_ask(caller, call_id)
        child = _Child(
            parent=caller,
            number=chat.last,
            session_id=str(uuid.uuid4()),
            agent=agent,
            ask=ask,
            role=role,
        )
        self._children[child.session_id] = child
        started = self._spawn(self._start(chat, child, task, model, effort, folder))
        try:
            await asyncio.shield(started)
        except asyncio.CancelledError:
            self._workers.withdraw(child.session_id)
            self._spawn(self._abandon(started, child))
            raise
        return self._view(child)

    def _new_ask(self, caller: str, call_id: str) -> _Ask:
        stops = self._returns.count(caller)
        return _Ask(call_id=call_id, asked_at=self._now(), seen=True, stops=stops)

    async def _start(
        self,
        chat: _Chat,
        child: _Child,
        task: str,
        model: str | None,
        effort: str | None,
        folder: str | None,
    ) -> None:
        try:
            await self._insert(child)
            await self._workers.start_beside(
                child.parent,
                child.session_id,
                task,
                agent=child.agent,
                model=model,
                effort=effort,
                role=child.role,
                folder=folder,
            )
        except Exception as exc:
            del self._children[child.session_id]
            if chat.last == child.number:
                chat.last -= 1
            await self._write(self._delete, child.session_id, child.ask.call_id)
            raise _refused(exc) from None
        chat.children[child.number] = child
        chat.asks.append((child, child.ask))
        chat.asker = child.parent
        if (stored := self._copied(child, child.ask)) is not None:
            await stored

    async def _abandon(self, started: asyncio.Task[None], child: _Child) -> None:
        """Stop the chat of a start whose call was cancelled."""
        await asyncio.wait({started})
        if started.exception() is None:
            await self._workers.stop_owner(child.session_id)

    async def follow_up(self, caller: str, call_id: str, number: int, task: str) -> HandoverView:
        """Send `task` to a handover whose last ask is done, reopening its chat when closed."""
        child = await self._child(caller, number)
        if child.ask.outcome is None or not child.quiet:
            raise HandoverRefused("busy")
        before = child.ask
        child.ask = self._new_ask(caller, call_id)
        sending = self._spawn(self._follow_up(child, before, task))
        try:
            await asyncio.shield(sending)
        except asyncio.CancelledError:
            if child.role == "review" and not sending.done():
                self._workers.withdraw(child.session_id)
                self._spawn(self._workers.stop_owner(child.session_id))
            raise
        return self._view(child)

    async def _follow_up(self, child: _Child, before: _Ask, task: str) -> None:
        call_id = child.ask.call_id
        try:
            await self._insert(child)
            await self._workers.send(child.parent, child.session_id, task)
        except Exception as exc:
            if child.ask.stops is None:  # the asking chat was closed meanwhile
                before.stops = None
            child.ask = before
            self._wake(self._chats[child.parent])
            await self._write(self._delete, child.session_id, call_id)
            raise _refused(exc) from None
        chat = self._chats[child.parent]
        chat.asks.append((child, child.ask))
        chat.asker = child.parent
        if (stored := self._copied(child, child.ask)) is not None:
            await stored

    def _copied(self, child: _Child, ask: _Ask) -> asyncio.Task[None] | None:
        """Keep when the copy that this ask of a review reads was made, and return that write. A
        call is answered after it, as the window opens the chat at the answer and would have to
        wait for it."""
        if child.role != "review" or ask.copied_at is not None:
            return None
        ask.copied_at = self._workers.copied_at(child.session_id)
        return self._spawn(
            self._write(self._store_copied, child.session_id, ask.call_id, ask.copied_at)
        )

    async def moved(self, caller: str, number: int) -> list[str] | None:
        """The files that changed since the copy a review read was made, compared now, at most
        `MAX_MOVED`; None for ordinary work and when it can't be told."""
        child = await self._child(caller, number)
        if child.ask.copied_at is None:
            return None
        found = await self._workers.moved(child.session_id, child.ask.copied_at)
        return None if found is None else found[:MAX_MOVED]

    async def wait(
        self, caller: str, numbers: tuple[int, ...] | None, *, unread: bool = False
    ) -> list[tuple[HandoverView, str]]:
        """The named handovers once each is done, with the other chat's last message; for None,
        those not given yet, or all when each was. Sooner while a message of the owner's waits to
        be read here, at once when one already does (`unread`): one not done then has no text."""
        chat = await self._load(caller)
        if numbers is None:
            every = list(chat.children.values())
            chosen = [child for child in every if child.ask.given_at is None] or every
        else:
            chosen = [await self._child(caller, number) for number in dict.fromkeys(numbers)]
        changed = asyncio.Event()
        chat.waits.add(changed)
        try:
            while not (unread or chat.steers) and any(c.ask.outcome is None for c in chosen):
                changed.clear()
                await changed.wait()
            asks = [(child, child.ask) for child in chosen]
            texts = [await self._text(child, ask) for child, ask in asks]
            for child, ask in asks:
                if ask.outcome is not None:
                    ask.given_at = self._now()
                    self._spawn(
                        self._write(self._give, child.session_id, ask.call_id, ask.given_at)
                    )
        finally:
            chat.waits.discard(changed)
        return [
            (self._view(child, ask), text) for (child, ask), text in zip(asks, texts, strict=True)
        ]

    async def stop(self, caller: str, number: int) -> HandoverView:
        """Stop the handover's chat when it still works; one that is done stays as it is."""
        child = await self._child(caller, number)
        if child.ask.outcome is None:
            try:
                await self._workers.stop(caller, child.session_id)
            except WorkerError as exc:
                raise _refused(exc) from None
            self._stopped(child.session_id)  # its row had ended already
        return self._view(child)

    async def give(self, caller: str) -> None:
        """The user's **Give to this chat**: send the asking chat what it has not read."""
        await self._load(caller)
        refused = await asyncio.shield(self._spawn(self._returns.give(caller)))
        if refused is not None:
            raise HandoverRefused(refused)

    async def load(self, caller: str) -> None:
        """Read the chat's asks, for `has`."""
        await self._load(caller)

    def has(self, caller: str) -> bool:
        """Whether the chat handed work over, once its asks were read."""
        chat = self._chats.get(self._moving.get(caller, caller))
        return chat is not None and bool(chat.asks)

    async def prepare_move(self, source: str, target: str) -> bool:
        """The chat is about to go on in `target`, whose agent needs the tools from its start.
        Whether there is work to take over. `end_move` takes this back."""
        await self._load(source)
        self._moving[target] = source
        return self.has(target)

    def end_move(self, target: str) -> None:
        self._moving.pop(target, None)

    def move(self, source: str, target: str) -> None:
        """The store has given the chat's work to `target`. An ask that would have come back by
        itself still does; one made before a Stop, or by an earlier launch, waits for `give`."""
        present, now = self._returns.count(source), self._returns.count(target)
        self._chats[target] = self._chats.pop(source, None) or _Chat()
        for child in self._children.values():
            if child.parent == source:
                child.parent = target
                child.ask.stops = now if child.ask.stops == present else None
        self._returns.ended(target)

    def views(self, caller: str) -> list[HandoverView]:
        """The chat's asks, one for each call, oldest first. Reads the store, on the
        caller's thread, until the chat's first call here."""
        chat = self._chats.get(caller) or self._read(caller)
        waits = not self._returns.busy(caller) and self._readable(caller, chat)
        return [
            replace(
                self._view(child, ask),
                held=waits and _is_due(child, ask) and not self._returns.scheduled(caller, ask),
            )
            for child, ask in list(chat.asks)
        ]

    def observe(
        self, session_id: str, envelope: Mapping[str, Any], *, closing: bool = False
    ) -> None:
        """Every envelope of every session, on the loop; `closing` while that chat is being
        closed. Reads no store."""
        chat, child = self._chats.get(session_id), self._children.get(session_id)
        if (chat is None and child is None) or self._closed:
            return
        kind, data = envelope.get("type"), envelope.get("data") or {}
        if chat is not None:
            if kind == "steer.pending" and data.get("held"):
                # Its agent reads it only after this reply, so no call here has to end for it.
                chat.steers.discard(str(data.get("steer_id")))
            else:
                _steer(chat.steers, kind, data)
            if kind == "steer.pending":
                self._wake(chat)
            elif kind == "session.closed":
                chat.steers.clear()
                for own in self._children.values():
                    if own.parent == session_id:
                        own.ask.stops = None  # opened again, the chat counts its Stops from 0
            elif kind == "turn.done" and data.get("status") == "cancelled" and not closing:
                self._stop_all(session_id)
            self._returns.observe(session_id, kind, data)
        if child is not None:
            self._follow(child, kind, data, closing)

    def recover(self) -> None:
        """At launch, before any call: the asks an earlier run left open are `interrupted`."""
        try:
            with self._store._connection(write=True) as connection:
                connection.execute(
                    "UPDATE handovers SET done_at=?,outcome='interrupted' WHERE done_at IS NULL",
                    (self._now(),),
                )
        except Exception as exc:
            log.warning("handovers not recovered: %s", type(exc).__name__)

    async def close(self) -> None:
        """At shutdown, before the chats are closed: what still runs stays open in the store, for
        the next launch to mark `interrupted`; writes under way finish."""
        self._closed = True
        await self._returns.close(CLOSE_S)
        if self._tasks:
            await asyncio.wait(self._tasks, timeout=CLOSE_S)

    def _follow(self, child: _Child, kind: object, data: Mapping[str, Any], closing: bool) -> None:
        ask = child.ask
        _steer(child.steers, kind, data)
        match kind:
            case "turn.started":
                child.running = True
                ask.status, ask.limited, ask.limit_resets_at = None, False, None
                if ask.outcome is None:
                    ask.error = ""
                return
            case "text.done":
                over = ask.outcome is not None or ask.counting
                if not over and isinstance(text := data.get("text"), str) and text:
                    ask.text = text[:MAX_HELD_CHARS]
                return
            case "error":  # often right after its `turn.done`, still before `_end_if_quiet`
                if ask.outcome is None and isinstance(message := data.get("message"), str):
                    ask.error = message[:MAX_REASON_CHARS]
                return
            case "rate_limit":
                if data.get("status") == "rejected":
                    ask.limited = True
                    ask.limit_resets_at = data.get("resets_at") or None
                return
            case "turn.done":
                child.running, ask.turned, ask.status = False, True, data.get("status")
                if closing and ask.status == "cancelled":
                    return  # `session.closed` says who closed it
            case "background.changed":
                agents = data.get("agents")
                if child.background and not agents:
                    if data.get("process_exit") == "failed":
                        ask.status = "error"
                        ask.limited = False
                    elif data.get("process_exit") == "stopped":
                        ask.status = "cancelled"
                        if closing:
                            return  # session.closed distinguishes Stop from a lost window
                child.background = agents if type(agents) is int and agents > 0 else 0
            case "session.closed":
                if child.running or child.background:
                    ask.status = "cancelled"  # closed in the middle of a turn
                if ask.status == "cancelled" and data.get("reason") == "browser_gone":
                    ask.status = "interrupted"
                child.running, child.background, ask.turned = False, 0, True
                child.steers.clear()
            case "steer.ended":
                pass
            case _:
                return
        if ask.outcome is None and ask.turned and child.quiet:
            asyncio.get_running_loop().call_soon(self._end_if_quiet, child, ask)

    def _end_if_quiet(self, child: _Child, ask: _Ask) -> None:
        if ask.outcome is not None or ask.counting or not child.quiet:
            return
        outcome = _OUTCOMES.get(ask.status, "failed")
        resets_at = None
        if outcome == "failed" and ask.limited:
            outcome, resets_at = "limit", ask.limit_resets_at
        self._copied(child, ask)
        if ask.copied_at is None or outcome == "stopped":
            self._end(child, ask, outcome, resets_at)
        else:
            ask.counting = True
            self._spawn(self._count(child, ask, ask.copied_at, outcome, resets_at))

    async def _count(
        self,
        child: _Child,
        ask: _Ask,
        copied_at: str,
        outcome: Outcome,
        resets_at: int | None,
    ) -> None:
        """The end of a review, once it is known how many files changed since its copy."""
        found = await self._workers.moved(child.session_id, copied_at)
        if ask.outcome is None and not self._closed:  # no stop came first
            ask.moved = None if found is None else len(found)
            self._end(child, ask, outcome, resets_at)

    def _end(
        self, child: _Child, ask: _Ask, outcome: Outcome, resets_at: int | None = None
    ) -> None:
        ask.outcome, ask.done_at, ask.resets_at = outcome, self._now(), resets_at
        self._spawn(
            self._write(
                self._finish,
                child.session_id,
                ask.call_id,
                ask.done_at,
                outcome,
                ask.resets_at,
                ask.moved,
            )
        )
        if (chat := self._chats.get(child.parent)) is not None:
            self._wake(chat)
            self._returns.ended(child.parent)

    def _stopped(self, session_id: str) -> None:
        child = self._children.get(session_id)
        if child is not None and child.ask.outcome is None and not self._closed:
            self._end(child, child.ask, "stopped")

    def _stop_all(self, parent: str) -> None:
        for child in list(self._children.values()):
            if child.parent == parent and child.ask.outcome is None:
                self._workers.withdraw(child.session_id)
                self._spawn(self._workers.stop_owner(child.session_id))

    def _spare(self, session_id: str) -> bool:
        child = self._children.get(session_id)
        # One not read from the store yet had its last ask in an earlier run.
        return child is None or (child.ask.outcome is not None and child.quiet)

    def _due(self, session_id: str) -> list[Due]:
        chat = self._chats.get(session_id)
        if chat is None or not self._readable(session_id, chat):
            return []
        return [
            Due(ask, (f"h{child.number}", provider(child.agent).name, str(ask.outcome)))
            for child, ask in chat.asks
            if _is_due(child, ask)
        ]

    def _readable(self, session_id: str, chat: _Chat) -> bool:
        """Whether the chat's agent can read a result. One that asked itself can."""
        return chat.asker == session_id or self._returns.has_tools(session_id)

    def _reading(self, session_id: str) -> bool:
        chat = self._chats.get(session_id)
        return chat is not None and bool(chat.waits)

    @staticmethod
    def _wake(chat: _Chat) -> None:
        for wait in chat.waits:
            wait.set()

    def _view(self, child: _Child, ask: _Ask | None = None) -> HandoverView:
        ask = ask or child.ask  # the newest
        state: State | None = ask.outcome
        if state is None:
            session = self._workers.session(child.session_id)
            state = "needs_user" if session is not None and session.waiting else "working"
        return HandoverView(
            number=child.number,
            call_id=ask.call_id,
            child=child.session_id,
            agent=child.agent,
            state=state,
            asked_at=ask.asked_at,
            done_at=ask.done_at,
            given_at=ask.given_at,
            resets_at=ask.resets_at,
            role=child.role,
            copied_at=ask.copied_at,
            moved=ask.moved,
            reason=ask.error if ask.outcome in ("failed", "limit") else "",
        )

    async def _text(self, child: _Child, ask: _Ask) -> str:
        """The ask's last message. One seen to end badly without a word has none: the transcript
        would answer with an earlier ask's."""
        if ask.outcome is None or ask.text or (ask.seen and ask.outcome != "finished"):
            return "" if ask.outcome is None else ask.text
        try:
            return (await self._last_message(child.session_id))[:MAX_HELD_CHARS]
        except Exception as exc:
            log.warning("handover result not read: %s", type(exc).__name__)
            return ""

    async def _child(self, caller: str, number: int) -> _Child:
        child = (await self._load(caller)).children.get(number)
        if child is None:
            raise HandoverRefused("unknown_handover")
        return child

    async def _load(self, caller: str) -> _Chat:
        if (chat := self._chats.get(caller)) is not None:
            return chat
        try:
            read = await asyncio.to_thread(self._read, caller)
        except Exception as exc:
            raise _refused(exc) from None
        chat = self._chats.setdefault(caller, read)
        if chat is read:
            self._children.update({child.session_id: child for child in read.children.values()})
        return chat

    def _read(self, caller: str) -> _Chat:
        with self._store._connection() as connection:
            rows = connection.execute(
                "SELECT number,child_session,agent,call_id,asked_at,done_at,outcome,resets_at,"
                "given_at,copied_at,moved,(SELECT role FROM worker_chats w "
                "WHERE w.session_id=child_session) "
                "FROM handovers WHERE parent_session=? ORDER BY rowid",
                (caller,),
            ).fetchall()
            part = connection.execute("SELECT 1 FROM chat_parts WHERE session_id=?", (caller,))
            chat = _Chat(asker=caller if part.fetchone() is None else None)
        for (
            number,
            session_id,
            agent,
            call_id,
            asked_at,
            done_at,
            outcome,
            resets_at,
            given,
            copied_at,
            moved,
            role,
        ) in rows:
            # One still open is an earlier run's: a chat that asked in this run is in memory.
            ask = _Ask(
                call_id=call_id,
                asked_at=asked_at,
                done_at=done_at or self._now(),
                outcome=outcome or "interrupted",
                resets_at=resets_at,
                given_at=given,
                copied_at=copied_at,
                moved=moved,
            )
            child = chat.children.get(number)
            if child is None:
                child = chat.children[number] = _Child(
                    parent=caller,
                    number=number,
                    session_id=session_id,
                    agent=cast(AgentProvider, agent),
                    ask=ask,
                    role=role or "work",
                )
            child.ask = ask
            chat.last = max(chat.last, number)
            chat.asks.append((child, ask))
        return chat

    async def _insert(self, child: _Child) -> None:
        await asyncio.to_thread(self._add, child, child.ask)

    def _add(self, child: _Child, ask: _Ask) -> None:
        with self._store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO handovers (parent_session,call_id,number,child_session,agent,asked_at)"
                " VALUES (?,?,?,?,?,?)",
                (
                    child.parent, ask.call_id, child.number, child.session_id, child.agent,
                    ask.asked_at,
                ),
            )  # fmt: skip

    # An ask is found by the other chat: the one that asked may move meanwhile.

    def _delete(self, child: str, call_id: str) -> None:
        self._execute("DELETE FROM handovers WHERE child_session=? AND call_id=?", child, call_id)

    def _store_copied(self, child: str, call_id: str, copied_at: str | None) -> None:
        self._execute(
            "UPDATE handovers SET copied_at=? WHERE child_session=? AND call_id=?",
            copied_at, child, call_id,
        )  # fmt: skip

    def _finish(
        self,
        child: str,
        call_id: str,
        done_at: str,
        outcome: str,
        resets_at: int | None,
        moved: int | None,
    ) -> None:
        self._execute(
            "UPDATE handovers SET done_at=?,outcome=?,resets_at=?,moved=? "
            "WHERE child_session=? AND call_id=?",
            done_at, outcome, resets_at, moved, child, call_id,
        )  # fmt: skip

    def _give(self, child: str, call_id: str, given_at: str) -> None:
        self._execute(
            "UPDATE handovers SET given_at=? WHERE child_session=? AND call_id=?",
            given_at, child, call_id,
        )  # fmt: skip

    def _execute(self, sql: str, *params: object) -> None:
        with self._store._connection(write=True) as connection:
            connection.execute(sql, params)

    async def _write(self, write: Callable[..., None], *args: object) -> None:
        """A write nobody waits for: memory already holds it, so a failure is only logged."""
        try:
            await asyncio.to_thread(write, *args)
        except Exception as exc:
            log.warning("handover not stored: %s", type(exc).__name__)

    def _spawn[T](self, work: Coroutine[Any, Any, T]) -> asyncio.Task[T]:
        task = asyncio.get_running_loop().create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._ended)
        return task

    def _ended(self, task: asyncio.Task[Any]) -> None:
        self._tasks.discard(task)
        if not task.cancelled():
            task.exception()  # a refusal whose call is gone was heard by nobody


def _is_due(child: _Child, ask: _Ask) -> bool:
    """It ended and nobody read it. An ask that has a follow-up can no longer be read, and what
    was stopped is not wanted."""
    return ask is child.ask and ask.outcome not in (None, "stopped") and ask.given_at is None


def _steer(steers: set[str], kind: object, data: Mapping[str, Any]) -> None:
    if kind == "steer.pending":
        steers.add(str(data.get("steer_id")))
    elif kind == "steer.ended":
        steers.discard(str(data.get("steer_id")))


def _refused(exc: Exception) -> HandoverRefused:
    if isinstance(exc, HandoverRefused):
        return exc
    if isinstance(exc, WorkerError):
        return HandoverRefused(_REFUSALS.get(exc.code, "not_sent"))
    log.warning("handover not sent: %s", type(exc).__name__)
    return HandoverRefused("not_sent")
