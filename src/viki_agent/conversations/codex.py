"""Read VIKI's bound Codex threads and preview folder skills through the app-server."""

from __future__ import annotations

import asyncio
import uuid
from collections import OrderedDict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from viki_agent import protection
from viki_agent.catalog import TITLE_LEN, HistoryPage
from viki_agent.conversations.continuation import MARKER
from viki_agent.drivers.codex.driver import history_events
from viki_agent.drivers.codex.inventory import skill_inventory, skill_list_params
from viki_agent.drivers.codex.transport import CodexRPC, CodexRPCError, find_cli
from viki_agent.events import SessionRow
from viki_agent.storage import CodexSessionRow

_LIST_LIMIT = 100
_LIST_DEADLINE_S = 5.0
_TURN_LIMIT = 20
_CURSOR_LIMIT = 256


def _one_line(value: object) -> str:
    return " ".join(value[:512].split())[:160] if isinstance(value, str) else ""


def _preview(value: object) -> str:
    # Native previews may already be a single line, or cut midway through a quotation.
    text = value[:512] if isinstance(value, str) else ""
    for marker in (
        MARKER.strip(),
        "Selected projects for this conversation:",
        "[vault excerpt]",
        "[voice] Start your final reply",
    ):
        text = text.partition(marker)[0]
    return _one_line(text)


def _iso(value: object, fallback: str) -> str:
    if type(value) is int:
        try:
            return (
                datetime.fromtimestamp(value, UTC)
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z")
            )
        except OSError, OverflowError, ValueError:
            pass
    return fallback


def _before(turn: dict[str, Any], cutoff: float) -> bool:
    # UUIDv7 carries a finer boundary than `startedAt` (whole seconds), which can be null
    # in reconstructed history. As with Claude, history ends where the live log begins.
    value = turn.get("id")
    if isinstance(value, str):
        try:
            turn_id = uuid.UUID(value)
            if turn_id.version == 7:
                return turn_id.time < cutoff * 1000
        except ValueError:
            pass
    stamp = turn.get("startedAt")
    return type(stamp) is int and stamp < cutoff


class CodexConversations:
    def __init__(self, cwd: Path) -> None:
        self._cwd = cwd
        self._listing = asyncio.Lock()
        self._listed: dict[str, SessionRow] = {}
        self._history = asyncio.Lock()
        # The window's existing history API takes a canonical UUID. Opaque native cursors
        # stay in memory and belong to one actor generation and one thread.
        self._cursors: OrderedDict[str, tuple[str, str, str]] = OrderedDict()

    async def _read(self, method: str, params: dict[str, Any]) -> dict[str, Any] | None:
        exe = find_cli()
        if exe is None:
            return None
        rpc = CodexRPC(exe, self._cwd, home=self._cwd / "codex")
        try:
            await asyncio.to_thread(protection.require_private_directory, self._cwd)
            # Bound startup and lookup together for optional titles and skill previews.
            # Leave shutdown outside the timer.
            deadline = _LIST_DEADLINE_S if method in ("thread/list", "skills/list") else None
            async with asyncio.timeout(deadline):
                await rpc.open()
                return await rpc.call(method, params)
        except CodexRPCError, OSError, ValueError, protection.ProtectionError:
            return None
        finally:
            await rpc.close()

    async def preview_skills(self, cwd: Path) -> dict[str, object] | None:
        """Ask about the selected folder without opening or resuming a thread."""
        result = await self._read("skills/list", skill_list_params(cwd))
        if result is None:
            return None
        try:
            return skill_inventory(result, cwd)
        except TypeError, ValueError:
            return None

    async def listing(self, bindings: list[CodexSessionRow]) -> list[SessionRow]:
        """The durable bindings keep chats reachable even when native metadata is unavailable."""
        if not bindings:
            return []
        native: dict[str, dict[str, Any]] = {}
        # Overlapping window refreshes share the in-flight lookup. The newest request
        # wins in the UI, so returning placeholders to it would discard a good result.
        refresh = not self._listing.locked()
        async with self._listing:
            if refresh:
                # Only the saved bindings admit threads from these native client kinds.
                result = await self._read(
                    "thread/list",
                    {
                        "limit": _LIST_LIMIT,
                        "sortKey": "updated_at",
                        "sourceKinds": ["appServer", "cli", "vscode"],
                    },
                )
                data = None if result is None else result.get("data")
                if isinstance(data, list):
                    admitted = {row["thread_id"] for row in bindings}
                    for item in data[:_LIST_LIMIT]:
                        if (
                            isinstance(item, dict)
                            and isinstance(key := item.get("id"), str)
                            and key in admitted
                        ):
                            native[key] = item
        rows: list[SessionRow] = []
        for row in bindings:
            key = row["thread_id"] or ""
            thread = native.get(key, {})
            preview = _preview(thread.get("preview"))
            name = _one_line(thread.get("name"))
            previous = self._listed.get(key)
            if not (name or preview) and previous and previous.session_id == row["session_id"]:
                rows.append(previous)
                continue
            title = preview if len(preview) <= TITLE_LEN else preview[: TITLE_LEN - 1] + "…"
            rows.append(
                SessionRow(
                    session_id=row["session_id"],
                    title=name or title or "Codex chat",
                    first_prompt=preview,
                    entrypoint="viki-agent",
                    modified=_iso(thread.get("updatedAt"), row["created_at"]),
                    cli_version=_one_line(thread.get("cliVersion")),
                    other=False,
                    provider="codex",
                )
            )
        # Keep only the last display rows for current bindings in this process.
        self._listed = {
            binding["thread_id"]: listed
            for binding, listed in zip(bindings, rows, strict=True)
            if binding["thread_id"] is not None
        }
        return rows

    async def page(
        self,
        thread: str | None,
        generation: str,
        *,
        before_uuid: str | None,
        until: str | None,
    ) -> HistoryPage:
        if thread is None:
            return HistoryPage([], None)
        cursor = None
        if before_uuid is not None:
            saved = self._cursors.get(before_uuid)
            if saved is None or saved[:2] != (thread, generation):
                return HistoryPage([], None, "unreadable")
            cursor = saved[2]
        if self._history.locked():
            return HistoryPage([], None, "busy")
        async with self._history:
            result = await self._read(
                "thread/turns/list",
                {
                    "threadId": thread,
                    "cursor": cursor,
                    "limit": _TURN_LIMIT,
                    "itemsView": "full",
                    "sortDirection": "desc",
                },
            )
        turns = None if result is None else result.get("data")
        if not isinstance(turns, list) or result is None:
            return HistoryPage([], None, "unreadable")
        cutoff = datetime.fromisoformat(until).timestamp() if until is not None else None
        older = [
            turn
            for turn in reversed(turns[:_TURN_LIMIT])
            if isinstance(turn, dict)
            and turn.get("status") in ("completed", "failed", "interrupted")
            and (cutoff is None or _before(turn, cutoff))
        ]
        next_uuid = None
        next_cursor = result.get("nextCursor")
        if isinstance(next_cursor, str) and 0 < len(next_cursor) <= 4096 and next_cursor != cursor:
            next_uuid = str(uuid.uuid5(uuid.UUID(generation), next_cursor))
            self._cursors[next_uuid] = (thread, generation, next_cursor)
            self._cursors.move_to_end(next_uuid)
            if len(self._cursors) > _CURSOR_LIMIT:
                self._cursors.popitem(last=False)
        return HistoryPage(history_events(older), next_uuid)
