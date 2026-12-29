"""One admitted native attempt per durable command; HTTP clients do not own its lifetime."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Set
from dataclasses import replace
from functools import partial
from typing import TYPE_CHECKING, Any

from anyio.to_thread import run_sync

from viki_agent.conversations.chat_parts import ChatChanged, ChatParts, PartChange
from viki_agent.conversations.chat_reader import ChatReader
from viki_agent.conversations.commands import (
    CommandError,
    CommandInput,
    CommandPage,
    CommandRecord,
    CommandService,
    CommandSummary,
    TerminalState,
)
from viki_agent.conversations.continuation import Continuation, missed_by, quote
from viki_agent.events import ChatPart
from viki_agent.session import CommandDispatchRejected, SessionActor, SessionManager
from viki_agent.turn_input import TurnInput

if TYPE_CHECKING:
    from viki_agent.code.handovers import Handovers

log = logging.getLogger(__name__)

MAX_COMMAND_RUNS = 64
# A slow provider must not keep the HTTP response open for its entire startup.
CONTINUATION_RECEIPT_WAIT_S = 0.75
# How long the chat that is quoted may take to be read, a second time included.
QUOTE_READ_S = 8.0


async def storage_call[T](call: Callable[[], T], observe: Callable[[T], None] | None = None) -> T:
    """Observe a commit even if shutdown cancels its waiter while the thread is writing.

    Cancellation is delivered after the result observer updates the attempt's durable phase.
    A second cancellation must not abandon the first write or race its final status write.
    """
    worker = asyncio.create_task(run_sync(call))
    cancelled = False
    while True:
        try:
            result = await asyncio.shield(worker)
            break
        except asyncio.CancelledError:
            if worker.cancelled():
                raise
            cancelled = True
    if observe is not None:
        observe(result)
    if cancelled:
        raise asyncio.CancelledError
    return result


def _observe_exception(future: asyncio.Future[Any]) -> None:
    # A disconnected caller may never retrieve its receipt. Never log submitted text or
    # storage exceptions; authenticated lookup is the recovery channel.
    if not future.cancelled():
        future.exception()


def _part(actor: SessionActor) -> ChatPart:
    return ChatPart(session_id=actor.session_id, provider=actor.provider, model=None)


class CommandRunner:
    """`chats` and `parts` serve a send that changes the agent (`continuation`)."""

    def __init__(
        self,
        service: CommandService,
        manager: SessionManager,
        chats: ChatReader | None = None,
        parts: ChatParts | None = None,
    ) -> None:
        self.service = service
        self.manager = manager
        self._chats = chats
        self._parts = parts
        self._handovers: Handovers | None = None
        self._jobs: dict[asyncio.Task[None], CommandInput] = {}
        self._owned: set[str] = set()
        self._closing = False

    def bind_handovers(self, handovers: Handovers) -> None:
        """Bind what follows the work a chat handed over when the chat changes its agent."""
        self._handovers = handovers

    async def submit(
        self,
        value: CommandInput,
        *,
        admitted: Callable[[], bool] | None = None,
        finished: Callable[[TerminalState], None] | None = None,
        continuation: Continuation | None = None,
        revalidate: Callable[[bool], bool] | None = None,
    ) -> tuple[CommandRecord, bool]:
        if self._closing:
            raise CommandDispatchRejected("closing")
        if len(self._jobs) >= MAX_COMMAND_RUNS:
            raise CommandDispatchRejected("overloaded")
        receipt: asyncio.Future[tuple[CommandRecord, bool]] = (
            asyncio.get_running_loop().create_future()
        )
        receipt.add_done_callback(_observe_exception)
        job = asyncio.create_task(
            self._attempt(value, receipt, admitted, finished, continuation, revalidate)
        )
        self._jobs[job] = value

        def done(task: asyncio.Task[None]) -> None:
            self._jobs.pop(task, None)
            if not receipt.done():
                # Cancellation before the coroutine's first step skips its finally block.
                # The runner must still settle the HTTP waiter so shutdown can drain it.
                receipt.set_exception(
                    CommandDispatchRejected("closing")
                    if task.cancelled()
                    else CommandError("unavailable")
                )
            _observe_exception(task)

        job.add_done_callback(done)
        # A vanished HTTP client cannot cancel an accepted send or release its run slot.
        record, created = await asyncio.shield(receipt)
        if continuation is not None and created:
            # Return a quick start refusal to the original tab when possible. Waiting on
            # this job must not cancel it on timeout or on an HTTP disconnect.
            done_jobs, _ = await asyncio.wait({job}, timeout=CONTINUATION_RECEIPT_WAIT_S)
            if done_jobs:
                record = await self.get(value.command_id)
        return record, created

    async def _attempt(
        self,
        value: CommandInput,
        receipt: asyncio.Future[tuple[CommandRecord, bool]],
        admitted: Callable[[], bool] | None = None,
        finished: Callable[[TerminalState], None] | None = None,
        continuation: Continuation | None = None,
        revalidate: Callable[[bool], bool] | None = None,
    ) -> None:
        accepted = False
        intent = False
        marked = False  # the row says dispatching, which it takes once
        status: TerminalState = "not_dispatched"
        reason = "internal"
        context = ""
        quoted_turns: int | None = None
        change: PartChange | None = None
        recorded = False

        def accepted_receipt(result: tuple[CommandRecord, bool]) -> None:
            nonlocal accepted
            record, accepted = result
            if accepted:
                self._owned.add(value.command_id)
            else:
                record = self._recover(record)
            if not receipt.done():
                receipt.set_result((record, accepted))

        async def accept() -> TurnInput | None:
            if self._closing:
                raise CommandDispatchRejected("closing")
            await check_target()
            if (
                change is None
                and self._parts is not None
                and await run_sync(self._parts.left, value.session_id)
            ):
                # Another window can still show the part the chat has left.
                raise CommandDispatchRejected("stale_generation")
            if (
                change is not None
                and actor is not None
                and self._handovers is not None
                and await self._handovers.prepare_move(change.source.session_id, value.session_id)
            ):
                actor.need_app_tools()

            def commit() -> tuple[CommandRecord, bool]:
                if context:
                    return self.service.accept(value, context=context)
                return self.service.accept(value)

            record, created = await storage_call(commit, accepted_receipt)
            await check_target()
            if not created:
                return None
            if not context:
                return record.turn_input
            # The exact quotation checked before acceptance goes to the driver only.
            return replace(record.turn_input, text=record.text + context)

        def committed_intent(_record: CommandRecord) -> None:
            nonlocal intent, marked, recorded
            intent = marked = True
            if change is not None:
                recorded = True
                self._move_work(change.source, change.target)

        def on_wait() -> None:
            # Certainly not sent, however long it waits. The row keeps the phase it has.
            nonlocal intent
            intent = False

        async def dispatch_intent() -> None:
            nonlocal intent
            await check_target()
            if marked:  # it waited since
                intent = True
                return
            mark = partial(self.service.mark_dispatching, value.command_id)
            if change is not None:
                source = self.manager.get(change.source.session_id)
                assert source is not None and actor is not None  # `check_target`, just now
                change.at(source.model, actor.model)
                mark = partial(mark, change)
            try:
                await storage_call(mark, committed_intent)
            except ChatChanged:
                raise CommandDispatchRejected("stale_generation") from None
            try:
                await check_target()
            except CommandDispatchRejected:
                # Refused before the driver call, synchronously: the native send never ran,
                # so this attempt is certainly not_dispatched, not unknown.
                intent = False
                raise

        async def check_target() -> None:
            # Some automatic requests depend on a file or project grant. Re-read
            # those off the loop after waits, under the same actor lock as acceptance
            # and driver dispatch. The outbox can already have charged an accepted id.
            if revalidate is not None and not await storage_call(partial(revalidate, accepted)):
                raise CommandDispatchRejected("no_target")
            if admitted is not None and not admitted():
                raise CommandDispatchRejected("no_target")
            if continuation is not None:
                source = self.manager.get(continuation.session_id)
                if (
                    actor is None
                    or source is None
                    or change is None
                    or not source.can_continue_to(actor, continuation, used=change.used)
                    or quoted_turns not in (None, source.turns)
                ):
                    raise CommandDispatchRejected("stale_generation")
            if self.manager.get(value.session_id) is not actor:
                raise CommandDispatchRejected("stale_generation")

        try:
            existing = await storage_call(lambda: self.service.lookup(value))
            if existing is not None:
                receipt.set_result((self._recover(existing), False))
                return
            actor = self.manager.get(value.session_id)
            if actor is None:
                raise CommandDispatchRejected("no_target")
            if continuation is not None:
                change = await self._change(continuation, actor)
                await check_target()
                if not await self.manager.same_chat_root(continuation.session_id, value.session_id):
                    raise CommandDispatchRejected("no_target")
                context, quoted_turns = await self._quote(change, check_target)
                await check_target()
            try:
                result = await actor.send_command(
                    expected_generation=value.generation,
                    accept=accept,
                    dispatch_intent=dispatch_intent,
                    on_wait=on_wait,
                )
            finally:
                if self._handovers is not None:
                    self._handovers.end_move(value.session_id)
            if result.status != "duplicate":
                status, reason = result.status, result.reason or "internal"
        except asyncio.CancelledError:
            status, reason = ("unknown" if intent else "not_dispatched"), "cancelled"
            if not receipt.done():
                receipt.set_exception(CommandDispatchRejected("closing"))
        except CommandDispatchRejected as exc:
            status = "unknown" if intent else "not_dispatched"
            reason = "runtime_changed"
            if not receipt.done():
                try:
                    # Two initial lookups can both miss before one caller commits. The
                    # second then waits on the actor lock and sees busy/closed/replaced.
                    # Recover the winner's receipt before refusing a duplicate admission.
                    existing = await storage_call(lambda: self.service.lookup(value))
                    if existing is not None:
                        receipt.set_result((self._recover(existing), False))
                    else:
                        receipt.set_exception(exc)
                except Exception as failure:
                    receipt.set_exception(failure)
        except Exception as exc:
            status = "unknown" if intent else "not_dispatched"
            if not receipt.done():
                receipt.set_exception(exc)
        finally:
            if not receipt.done():
                receipt.set_exception(CommandError("unavailable"))
            if accepted:
                back = change if recorded and status == "not_dispatched" else None

                def taken_back(_record: CommandRecord) -> None:
                    if back is not None:
                        self._move_work(back.target, back.source)

                try:
                    await storage_call(
                        partial(self.service.finish, value.command_id, status, reason, back),
                        taken_back,
                    )
                except Exception as exc:
                    # The persisted phase is still recoverable. An inactive nonterminal
                    # record is projected as unknown below; it is never put back on a queue.
                    log.warning("message end not stored: %s", type(exc).__name__)
                finally:
                    self._owned.discard(value.command_id)
                    if finished is not None:
                        finished(status)

    async def _change(self, continuation: Continuation, actor: SessionActor) -> PartChange:
        """What the store says of the chat and of the session it goes on in. The rest is asked in
        memory, again and again until the write."""
        source = self.manager.get(continuation.session_id)
        if source is not None and self._parts is not None:
            change = await run_sync(self._parts.change, _part(source), _part(actor))
            if change is not None:
                return change
        raise CommandDispatchRejected("stale_generation")

    def _move_work(self, source: ChatPart, target: ChatPart) -> None:
        if self._handovers is not None:
            self._handovers.move(source.session_id, target.session_id)

    async def chat_parts(self, session_id: str) -> tuple[ChatPart, ...]:
        """The parts of the chat that has this session, oldest first."""
        assert self._parts is not None
        return await run_sync(self._parts.chat, session_id)

    async def chat_after(
        self, command_id: str, continuation: Continuation, session_id: str
    ) -> tuple[ChatPart, ...]:
        """The parts of the chat once this send has changed its agent."""
        assert self._parts is not None
        return await run_sync(self._parts.after, command_id, continuation.session_id, session_id)

    async def _quote(
        self, change: PartChange, check: Callable[[], Awaitable[None]]
    ) -> tuple[str, int]:
        """What the next agent has not seen of the chat, and at which of the source's turns it was
        read."""
        clock = asyncio.get_running_loop()
        deadline = clock.time() + QUOTE_READ_S
        for _ in range(2):  # Once more when the chat went on while it was read.
            await check()
            source = self.manager.get(change.source.session_id)
            if source is None or self._chats is None:
                break
            turns = source.turns
            entries = await self._chats.messages(source, deadline - clock.time())
            missed = missed_by(change.target.provider, entries) if change.back else entries
            text = await run_sync(quote, missed)
            if source.turns == turns:
                if not entries:
                    raise CommandError("context_unavailable")
                return text, turns
        raise CommandDispatchRejected("stale_generation")

    def _recover[Told: CommandSummary](self, record: Told, owned: Set[str] = frozenset()) -> Told:
        """A message that nobody sends any more has no known end. `owned` are those on their way
        when the read began: one that ended meanwhile was read just before its last write."""
        if (
            record.state in {"accepted", "dispatching"}
            and record.command_id not in self._owned
            and record.command_id not in owned
        ):
            return replace(record, state="unknown", reason="internal")
        return record

    async def get(self, command_id: str) -> CommandRecord:
        owned = frozenset(self._owned)
        record = await storage_call(lambda: self.service.get(command_id))
        return self._recover(record, owned)

    async def list(
        self, *, after: str | None = None, limit: int = 50, newest: bool = False
    ) -> CommandPage:
        read = self.service.recent if newest else self.service.list
        owned = frozenset(self._owned)
        page = await storage_call(lambda: read(after=after, limit=limit))
        return replace(page, commands=[self._recover(row, owned) for row in page.commands])

    async def find_draft_command(self, session_id: str, draft_revision: int) -> CommandSummary:
        owned = frozenset(self._owned)
        summary = await storage_call(
            lambda: self.service.find_draft_command(session_id, draft_revision)
        )
        return self._recover(summary, owned)

    async def _stop_jobs(self, jobs: list[asyncio.Task[None]]) -> None:
        for job in jobs:
            if not job.done() and not job.cancelling():
                job.cancel()
        if jobs:
            waiter = asyncio.gather(*jobs, return_exceptions=True)
            cancelled = False
            while True:
                try:
                    await asyncio.shield(waiter)
                    break
                except asyncio.CancelledError:
                    if waiter.cancelled():
                        raise
                    cancelled = True
            if cancelled:
                raise asyncio.CancelledError

    async def stop(self, value: CommandInput) -> None:
        await self._stop_jobs([job for job, submitted in self._jobs.items() if submitted == value])

    async def close(self) -> None:
        self._closing = True
        await self._stop_jobs(list(self._jobs))
