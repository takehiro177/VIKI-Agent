"""Codex's chats in one launch: the threads this app bound, read through the app-server."""

from __future__ import annotations

from collections.abc import Callable

from anyio.to_thread import run_sync

from viki_agent.catalog import HistoryPage
from viki_agent.conversations.codex import CodexConversations
from viki_agent.events import Event, SessionsResult
from viki_agent.session import SessionActor, now_iso
from viki_agent.storage import SessionStore, StateError

MAX_CODEX_BINDINGS = 4096


class CodexChats:
    def __init__(self, store: SessionStore, history: CodexConversations, scope: str) -> None:
        self._store, self._history, self._scope = store, history, scope

    async def rows(self) -> SessionsResult:
        try:
            bindings = await run_sync(
                self._store.codex_sessions, self._scope, MAX_CODEX_BINDINGS + 1
            )
        except StateError:
            return SessionsResult(sessions=[], state="error", reason="read_failed")
        rows = await self._history.listing(bindings[:MAX_CODEX_BINDINGS])
        if len(bindings) > MAX_CODEX_BINDINGS:
            return SessionsResult(sessions=rows, state="partial", reason="scan_budget", omitted=1)
        return SessionsResult(sessions=rows, state="ready")

    async def page(self, chat: SessionActor, before_uuid: str | None) -> HistoryPage:
        return await self._history.page(
            chat.codex_history_thread,
            chat.generation,
            before_uuid=before_uuid,
            until=chat.since or now_iso(),
        )

    async def last_page(self, session_id: str) -> HistoryPage:
        binding = await run_sync(self._store.codex_session, session_id)
        if binding is None or binding["scope"] != self._scope:
            return HistoryPage([], None, "unreadable")
        return await self._history.page(
            binding["thread_id"], session_id, before_uuid=None, until=None
        )

    async def whole(
        self, chat: SessionActor, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage:
        if chat.codex_history_thread is None:
            return HistoryPage([], None, "missing")
        return await self._history.whole_history(chat.codex_history_thread, enough, seconds)
