"""Claude Code's chats in one launch: its own transcripts, read through the catalog."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Literal

from anyio.to_thread import run_sync

from viki_agent.catalog import Catalog, HistoryPage
from viki_agent.drivers.claude.control import EFFORTS, PERMISSION_MODES
from viki_agent.events import Event, SessionsResult
from viki_agent.session import SessionActor


class ClaudeChats:
    def __init__(self, catalog: Catalog) -> None:
        self._catalog = catalog

    async def rows(self) -> SessionsResult:
        return await asyncio.to_thread(self._catalog.list_sessions)

    async def page(self, chat: SessionActor, before_uuid: str | None) -> HistoryPage:
        return await asyncio.to_thread(
            self._catalog.history, chat.history_source, before_uuid=before_uuid, until=chat.since
        )

    async def last_page(self, session_id: str) -> HistoryPage:
        return await run_sync(self._catalog.history, session_id)

    async def whole(
        self, chat: SessionActor, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage:
        async with asyncio.timeout(seconds):
            # Past the time its thread goes on, and the next try finds what it parsed.
            return await asyncio.to_thread(self._whole, chat)

    def _whole(self, chat: SessionActor) -> HistoryPage:
        if self._catalog.exists(chat.session_id):
            return self._catalog.whole_history(chat.session_id)
        # A fork before its first turn: its source, as far as the window shows it.
        return self._catalog.whole_history(chat.history_source, until=chat.since)

    async def choose(
        self,
        chat: SessionActor,
        kind: Literal["mode", "model", "effort"],
        value: str,
        *,
        expected_generation: str,
        current: Callable[[], bool],
    ) -> tuple[str, str]:
        if kind == "effort":
            if value not in EFFORTS:
                return "rejected", "invalid_effort"
            saved = await chat.set_effort(
                value, expected_generation=expected_generation, current=current
            )
            return ("applied", "") if saved else ("unknown", "storage_unavailable")
        if kind == "mode":
            if value not in PERMISSION_MODES:
                return "rejected", "invalid_mode"
            await chat.set_mode(value, expected_generation=expected_generation, current=current)
        else:
            await chat.set_model(value, expected_generation=expected_generation, current=current)
        return "unknown", "native_unconfirmed"
