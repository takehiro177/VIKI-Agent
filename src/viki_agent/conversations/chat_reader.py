"""Every message of a chat whose agent changes, for the quote that the next agent gets."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Iterable, Iterator
from itertools import chain
from typing import TYPE_CHECKING, Any

from viki_agent.catalog import Catalog, HistoryPage
from viki_agent.conversations.codex import CodexConversations
from viki_agent.conversations.continuation import (
    MAX_QUOTE_BYTES,
    Entry,
    Exchange,
    Gap,
    exchanges,
)
from viki_agent.events import (
    Event,
    HandoverReturned,
    TextDone,
    ToolDone,
    ToolStarted,
    TurnDone,
    TurnStarted,
    UserMessage,
    history_item,
)

if TYPE_CHECKING:
    from viki_agent.session import SessionActor

_log = logging.getLogger(__name__)


def _items(events: Iterable[Event]) -> Iterator[dict[str, Any]]:
    """The items that hold messages, each earlier quote whole. Most of a chat is its tools."""
    for event in events:
        if isinstance(event, UserMessage) and event.earlier is not None:
            item = history_item(event)
            item["data"]["earlier"] = event.earlier
            yield item
        elif isinstance(event, UserMessage | HandoverReturned | TextDone | TurnDone) or (
            isinstance(event, ToolStarted | ToolDone) and event.handover is not None
        ):
            yield history_item(event)


def _unstored(items: Iterable[dict[str, Any]], stored: Iterable[Event]) -> list[dict[str, Any]]:
    """The items of this launch that a stuck agent did not write before it was killed: how its last
    stored reply ended, and any message after that."""
    times = [event.at for event in stored if isinstance(event, UserMessage | HandoverReturned)]
    newest = times[-1][:19] if times else ""  # Codex tells whole seconds, or no time.
    found: list[dict[str, Any]] = []
    running = newer = False
    for item in items:
        kind = item["type"]
        # One that was sent into a running reply can have the time at which that began.
        if kind in (UserMessage.TYPE, HandoverReturned.TYPE) and not running:
            newer = newer or item["data"]["at"][:19] > newest > ""
        running = kind == TurnStarted.TYPE or (running and kind != TurnDone.TYPE)
        if newer:
            found.append(item)
        elif kind == TurnDone.TYPE:
            found = [item]
    return found


class ChatReader:
    def __init__(self, catalog: Catalog, codex: CodexConversations) -> None:
        self._catalog = catalog
        self._codex = codex

    async def messages(self, source: SessionActor, seconds: float) -> list[Entry]:
        """The chat's messages, oldest first, from its stored history. When that cannot be read in
        time, what this launch still holds of them. Empty when there is neither."""
        agent = source.provider
        items, older = source.recent()
        try:
            events = (await self._stored(source, seconds)).events
            whole = chain(_items(events), _unstored(items, events))
            found = await asyncio.to_thread(exchanges, whole, agent)
            if any(isinstance(entry, Exchange) for entry in found):
                return found
        except Exception as exc:
            _log.warning("a chat's messages could not be read: %s", type(exc).__name__)
        found = exchanges(items, agent)
        if found and older:
            found.insert(0, Gap(older))
        return found

    async def _stored(self, source: SessionActor, seconds: float) -> HistoryPage:
        thread = source.codex_history_thread
        if thread is None:
            async with asyncio.timeout(seconds):
                # Past the time its thread goes on, and the next try finds what it parsed.
                return await asyncio.to_thread(self._transcript, source)
        room = MAX_QUOTE_BYTES

        def enough(events: list[Event]) -> bool:
            nonlocal room
            for entry in exchanges(_items(events), source.provider):
                if isinstance(entry, Exchange):
                    room -= len((entry.user + entry.assistant).encode("utf-8", "replace"))
            return room < 0

        return await self._codex.whole_history(thread, enough, seconds)

    def _transcript(self, source: SessionActor) -> HistoryPage:
        if self._catalog.exists(source.session_id):
            return self._catalog.whole_history(source.session_id)
        # A fork before its first turn: its source, as far as the window shows it.
        return self._catalog.whole_history(source.history_source, until=source.since)
