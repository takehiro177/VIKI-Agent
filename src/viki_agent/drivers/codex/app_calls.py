"""The app's own tools in one Codex process: what the thread is told of them, and each call.

Codex sends `item/tool/call` and waits. It never takes the request back: when nobody waits for the
answer any more, only the tool's item ends, or the turn. So the driver ends each call here, and an
ended call writes nothing.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable

from viki_agent.drivers.app_tools import (
    MSG_FAILED,
    MSG_NOT_OFFERED,
    MSG_NOT_OWN,
    AppToolAnswer,
    AppToolCall,
    AppToolCard,
    AppTools,
)
from viki_agent.drivers.codex.transport import Object, Reply
from viki_agent.events import Event, PermissionRequested, RequestAnswered, RequestCancelled

log = logging.getLogger(__name__)

# A card's text, in characters, as in Claude Code's driver: one that is longer is a no.
CARD_TEXT_LIMIT = 16_000


class AppCalls:
    def __init__(self, tools: AppTools | None, emit: Callable[[Event], None]) -> None:
        self._tools = tools
        self._emit = emit
        # Both by call id, which is also the id of the call's row and of its card.
        self._running: dict[str, asyncio.Task[AppToolAnswer]] = {}
        self._cards: dict[str, asyncio.Future[bool]] = {}

    def dynamic_tools(self) -> list[Object]:
        """For `thread/start`. The thread keeps them: `thread/resume` takes none."""
        return [
            {
                "type": "function",
                "name": tool.name,
                "description": tool.description,
                "inputSchema": dict(tool.schema),
            }
            for tool in (self._tools.tools if self._tools is not None else ())
        ]

    def request(self, call: AppToolCall, *, own: bool) -> Object | Reply:
        """The answer to one request; `own`: it comes from the chat's own agent, in its turn."""
        if self._tools is None:
            return _result(AppToolAnswer(MSG_NOT_OFFERED, ok=False))
        if not own or not call.call_id or call.call_id in self._running:
            return _result(AppToolAnswer(MSG_NOT_OWN, ok=False))
        # Started here and not by the reply, so that a turn that ends first finds it.
        task = asyncio.create_task(self._run(self._tools, call))
        self._running[call.call_id] = task
        return lambda: self._reply(call.call_id, task)

    async def _run(self, tools: AppTools, call: AppToolCall) -> AppToolAnswer:
        try:
            return await tools.call(call, lambda card: self._ask(call.call_id, card))
        except Exception as error:
            log.warning("app tool failed: %s", type(error).__name__)
            return AppToolAnswer(MSG_FAILED, ok=False)

    async def _reply(self, call_id: str, task: asyncio.Task[AppToolAnswer]) -> Object:
        await asyncio.wait({task})
        if self._running.get(call_id) is not task:
            raise asyncio.CancelledError  # `end` was here: write nothing
        del self._running[call_id]
        return _result(AppToolAnswer(MSG_FAILED, ok=False) if task.cancelled() else task.result())

    async def _ask(self, call_id: str, card: AppToolCard) -> bool:
        if len(card.text) > CARD_TEXT_LIMIT:
            return False
        answer = self._cards[call_id] = asyncio.get_running_loop().create_future()
        event: type[RequestAnswered] | type[RequestCancelled] = RequestCancelled
        try:
            self._emit(
                PermissionRequested(
                    tool_use_id=call_id,
                    kind="tool",
                    tool=card.label,
                    summary=card.text,
                    question=card.question,
                    from_app=True,
                )
            )
            allow = await answer
            event = RequestAnswered
            return allow
        finally:
            if self._cards.pop(call_id, None) is not None:
                self._emit(event(tool_use_id=call_id))

    def respond(self, call_id: str, allow: bool) -> bool:
        answer = self._cards.get(call_id)
        if answer is None or answer.done():
            return False
        answer.set_result(allow)
        return True

    def pending(self) -> list[str]:
        return [call_id for call_id, answer in self._cards.items() if not answer.done()]

    def end(self, call_id: str) -> None:
        """Codex no longer waits for this call. Its card goes at once, before the turn's end."""
        if (task := self._running.pop(call_id, None)) is None:
            return
        task.cancel()
        if self._cards.pop(call_id, None) is not None:
            self._emit(RequestCancelled(tool_use_id=call_id))

    def end_all(self) -> None:
        for call_id in tuple(self._running):
            self.end(call_id)


def _result(answer: AppToolAnswer) -> Object:
    return {"contentItems": [{"type": "inputText", "text": answer.text}], "success": answer.ok}
