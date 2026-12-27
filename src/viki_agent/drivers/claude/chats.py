"""Claude Code's chats in one launch: its own transcripts, read through the catalog."""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from anyio.to_thread import run_sync

from viki_agent.catalog import Catalog, HistoryPage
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
