"""Read VIKI's bound Codex threads and preview folder skills through the app-server."""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections import OrderedDict
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

from viki_agent import protection
from viki_agent.catalog import (
    HISTORY_PAGE_BYTES,
    TITLE_LEN,
    UNREAD,
    HistoryPage,
    history_page_bytes,
)
from viki_agent.conversations.continuation import MARKER_V1, MARKER_V2
from viki_agent.conversations.handovers import shown_preview
from viki_agent.drivers.codex.driver import history_events
from viki_agent.drivers.codex.inventory import skill_inventory, skill_list_params
from viki_agent.drivers.codex.transport import CodexRPC, CodexRPCError, find_cli
from viki_agent.events import (
    Event,
    HandoverReturned,
    SessionRow,
    TextDone,
    TurnDone,
    TurnStarted,
    UserMessage,
)
from viki_agent.storage import CodexSessionRow

_LIST_LIMIT = 100
_LIST_DEADLINE_S = 5.0
_LIST_MAX_PAGES = 41  # Up to 4,096 bindings.
_LIST_TOTAL_S = 30.0
HISTORY_WAIT_S = 20.0
_TURN_LIMIT = 20
_CURSOR_LIMIT = 256
_PAGE_DEADLINE_S = 30.0
# Smaller reads are tried in turn when an answer is over the transport's frame limit.
_ITEM_LIMITS = (100, 25, 5, 1)
# A thread without item pages ("legacy") is read in whole turns. The CLI re-reads the whole
# thread on every call, so ask for many turns at once.
_WHOLE_TURN_LIMITS = (_TURN_LIMIT, 5, 1)
_SUMMARY_LIMITS = (100, 20, 5, 1)
# One such turn over the transport's limit is read again, alone, under this one.
_LARGE_FRAME = 64 * 1024 * 1024
# A very large legacy thread is slow to answer however little is asked. While a page is empty,
# one more try is made only with time for this many of its slowest read: the try and the summary.
_RESERVE_READS = 2.5
_SHORTENED = (
    "Note from VIKI Agent: this reply could not be shown in full. Only your first "
    "message and the last answer are shown here. The steps and any messages in between are "
    "left out."
)
# Leave room for the cursor and counters that travel beside a page's events.
_EVENT_BYTES = HISTORY_PAGE_BYTES - 4096
_HISTORY_METHODS = ("thread/turns/list", "thread/items/list")
_MESSAGES = ("userMessage", "agentMessage", "plan")
_ENDED = ("completed", "failed", "interrupted")

_log = logging.getLogger(__name__)


def _one_line(value: object) -> str:
    return " ".join(value[:512].split())[:160] if isinstance(value, str) else ""


def _preview(value: object) -> str:
    # Native previews may already be a single line, or cut midway through a quotation.
    text = shown_preview(value)[:512] if isinstance(value, str) else ""
    for marker in (
        MARKER_V1.strip(),
        MARKER_V2.strip(),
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


def _by_turn(turns: list[Any]) -> list[list[Event]]:
    return [history_events([turn]) for turn in turns]


def _flatten(newest_first: list[list[Event]]) -> list[Event]:
    return [event for events in reversed(newest_first) for event in events]


class _Part(NamedTuple):
    """One native item as the page carries it."""

    events: list[Event]
    size: int
    message: bool


def _part(head: dict[str, Any], item: object) -> _Part:
    events = [
        event
        for event in history_events([{**head, "items": [item]}])
        if not isinstance(event, TurnStarted | TurnDone)
    ]
    # An array's size less one bracket counts each entry and its comma.
    size = history_page_bytes(events) - 1 if events else 0
    return _Part(events, size, isinstance(item, dict) and item.get("type") in _MESSAGES)


async def _parts(head: dict[str, Any], items: list[object]) -> list[_Part]:
    """A whole turn can hold tens of thousands of items. Let live chats run between them."""
    parts: list[_Part] = []
    for index, item in enumerate(items):
        if index % 100 == 99:
            await asyncio.sleep(0)
        parts.append(_part(head, item))
    return parts


def _slim(parts: list[_Part], room: int) -> tuple[list[_Part], int]:
    """Keep every message and the newest steps that fit. Count the steps left out."""
    room -= sum(part.size for part in parts if part.message)
    kept: list[_Part] = []
    omitted = 0
    for part in reversed(parts):
        if not part.message and part.size:
            if omitted or part.size > room:
                omitted += 1
                continue
            room -= part.size
        kept.append(part)
    return kept[::-1], omitted


def _ends(parts: list[_Part]) -> list[_Part]:
    """The first message and the last answer, as in Codex's own summary of a turn."""
    began = (UserMessage, HandoverReturned)
    asked = [p for p in parts if any(isinstance(e, began) for e in p.events)]
    answered = [p for p in parts if any(isinstance(e, TextDone) for e in p.events)]
    return [*asked[:1], *answered[-1:]]


def _shortened(head: dict[str, Any], parts: list[_Part]) -> list[_Part]:
    """Say where a summary left things out. How much it left out is not known."""
    note: list[Event] = [TextDone(block_id=f"{head.get('id')}-shortened", text=_SHORTENED)]
    at = len(parts) - 1 if len(parts) > 1 else len(parts)
    return [*parts[:at], _Part(note, history_page_bytes(note) - 1, True), *parts[at:]]


def _turn_events(frame: list[Event], parts: list[_Part]) -> list[Event]:
    """Order one turn as `history_events` does, around its separately read items."""
    started, done = frame
    events: list[Event] = []
    opened = False
    for part in parts:
        for event in part.events:
            if not opened and not isinstance(event, (UserMessage, HandoverReturned)):
                events.append(started)
                opened = True
            events.append(event)
    if not opened:
        events.append(started)
    return [*events, done]


def _failure(exc: Exception) -> str:
    """The code of a read that failed."""
    if isinstance(exc, CodexRPCError):
        return "missing_cli" if exc.reason == "missing" else exc.reason
    if isinstance(exc, TimeoutError):
        return "timeout"
    return "profile" if isinstance(exc, OSError | protection.ProtectionError) else "protocol"


def _turn_id(turn: object) -> object:
    return turn.get("id") if isinstance(turn, dict) else None


def _next_cursor(result: dict[str, Any], cursor: str | None) -> str | None:
    value = result.get("nextCursor")
    if isinstance(value, str) and 0 < len(value) <= 4096 and value != cursor:
        return value
    return None


@dataclass
class _Reading:
    """What a page holds so far. `cursor` is always the turn after the last one in it."""

    cursor: str | None
    newest_first: list[list[Event]] = field(default_factory=list)
    used: int = 2
    omitted: int = 0
    empty: bool = False  # The thread answered with no turn at all.
    deadline: float = 0.0  # Event loop time.
    slowest: float = 0.0  # Seconds taken by the slowest read of turns.
    first: list[Event] = field(default_factory=list)  # Of a whole chat, should its read break off.

    def took(self, seconds: float) -> None:
        self.slowest = max(self.slowest, seconds)

    def hurried(self) -> bool:
        """Whether nothing is on the page yet and only the summary still fits in the time."""
        left = self.deadline - asyncio.get_running_loop().time()
        return not self.newest_first and left < _RESERVE_READS * self.slowest


class _Pace:
    """How many items, or whole turns, one page asks for at once.

    An answer over the frame limit costs the app-server, so the size that fit is kept. A
    larger one is tried again after a run of answers, and each failed try doubles the run.
    """

    def __init__(self, limits: tuple[int, ...] = _ITEM_LIMITS) -> None:
        self._limits = limits
        self._level = self._fitted = 0
        self._patience = 4
        self._trying = False

    @property
    def limit(self) -> int:
        return self._limits[self._level]

    def fit(self) -> None:
        self._trying = False
        self._fitted += 1
        if self._level and self._fitted >= self._patience:
            self._level -= 1
            self._fitted, self._trying = 0, True

    def shrink(self) -> bool:
        """Whether there is a smaller size left to try."""
        if self._trying:
            self._patience *= 2
        self._fitted, self._trying = 0, False
        if self._level == len(self._limits) - 1:
            return False
        self._level += 1
        return True


class _HistoryConnection:
    """One app-server process for a page. A broken answer retires it; the next call reopens."""

    def __init__(self, cwd: Path) -> None:
        self._cwd = cwd
        self._rpc: CodexRPC | None = None
        self._closing: list[asyncio.Task[None]] = []
        self.seconds = 0.0  # The last answer's wait, without the process start before it.

    async def call(
        self, method: str, params: dict[str, Any], frame_limit: int | None = None
    ) -> dict[str, Any]:
        """A call with its own `frame_limit` gets a process that serves nothing else."""
        if frame_limit is not None:
            self._retire()
        if self._rpc is None:
            exe = find_cli()
            if exe is None:
                raise CodexRPCError("missing")
            await asyncio.to_thread(protection.require_private_directory, self._cwd)
            self._rpc = CodexRPC(exe, self._cwd, home=self._cwd / "codex", frame_limit=frame_limit)
            await self._rpc.open()
        started = asyncio.get_running_loop().time()
        try:
            return await self._rpc.call(method, params)
        except CodexRPCError as exc:
            if exc.reason == "protocol":
                self._retire()  # Its exit can take seconds; the next process need not wait.
            raise
        finally:
            self.seconds = asyncio.get_running_loop().time() - started
            if frame_limit is not None:
                self._retire()

    def _retire(self) -> None:
        if self._rpc is not None:
            self._closing.append(asyncio.create_task(self._rpc.close()))
            self._rpc = None

    async def close(self) -> None:
        """Wait until every process this page started has exited."""
        self._retire()
        closing, self._closing = self._closing, []
        await asyncio.gather(*closing)


class CodexConversations:
    def __init__(self, cwd: Path) -> None:
        self._cwd = cwd
        self._listing = asyncio.Lock()
        self._list_rpc: CodexRPC | None = None
        self._listed: dict[str, SessionRow] = {}
        self._history = asyncio.Lock()
        self._connection = _HistoryConnection(cwd)  # Used only under the history lock.
        self._ending: asyncio.Task[None] | None = None  # Holds that lock after a whole read.
        # The window's existing history API takes a canonical UUID. Opaque native cursors
        # stay in memory and belong to one actor generation and one thread.
        self._cursors: OrderedDict[str, tuple[str, str, str]] = OrderedDict()

    async def _read(self, method: str, params: dict[str, Any]) -> dict[str, Any] | None:
        """History reads share the page's process and raise. One process serves all title pages
        while the listing lock is held; other reads are one-shot."""
        if method in _HISTORY_METHODS:
            return await self._connection.call(method, params)
        listing = method == "thread/list"
        rpc = self._list_rpc if listing else None
        opening = rpc is None
        if rpc is None:
            exe = find_cli()
            if exe is None:
                return None
            rpc = CodexRPC(exe, self._cwd, home=self._cwd / "codex")
            if listing:
                self._list_rpc = rpc
        try:
            if opening:
                await asyncio.to_thread(protection.require_private_directory, self._cwd)
            # Bound startup and lookup together for optional titles and skill previews.
            # Leave shutdown outside the timer.
            deadline = _LIST_DEADLINE_S if method in ("thread/list", "skills/list") else None
            async with asyncio.timeout(deadline):
                if opening:
                    await rpc.open()
                return await rpc.call(method, params)
        except CodexRPCError, OSError, ValueError, protection.ProtectionError:
            return None
        finally:
            if not listing:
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

    async def _titles(self, bindings: list[CodexSessionRow]) -> dict[str, SessionRow]:
        pending = {row["thread_id"]: row for row in bindings if row["thread_id"] is not None}
        found: dict[str, SessionRow] = {}
        params: dict[str, Any] = {
            "limit": _LIST_LIMIT,
            "sortKey": "updated_at",
            "sourceKinds": ["appServer", "cli", "vscode"],
        }
        try:
            async with asyncio.timeout(_LIST_TOTAL_S):
                for _ in range(_LIST_MAX_PAGES):
                    if not pending:
                        break
                    result = await self._read("thread/list", params)
                    if result is None or not isinstance(data := result.get("data"), list):
                        break
                    for item in data[:_LIST_LIMIT]:
                        if (
                            isinstance(item, dict)
                            and isinstance(key := item.get("id"), str)
                            and (row := pending.pop(key, None)) is not None
                        ):
                            found[key] = self._display_row(row, item)
                    cursor = result.get("nextCursor")
                    if not isinstance(cursor, str) or not cursor or cursor == params.get("cursor"):
                        break
                    params = {**params, "cursor": cursor}
        except TimeoutError:
            pass  # Keep the pages already read.
        finally:
            if self._list_rpc is not None:
                rpc, self._list_rpc = self._list_rpc, None
                await rpc.close()
        return found

    def _display_row(self, row: CodexSessionRow, thread: dict[str, Any]) -> SessionRow:
        preview = _preview(thread.get("preview"))
        name = _one_line(thread.get("name"))
        previous = self._listed.get(row["thread_id"] or "")
        if not (name or preview) and previous and previous.session_id == row["session_id"]:
            return previous
        title = preview if len(preview) <= TITLE_LEN else preview[: TITLE_LEN - 1] + "…"
        return SessionRow(
            session_id=row["session_id"],
            title=name or title or "Codex chat",
            first_prompt=preview,
            entrypoint="viki-agent",
            modified=_iso(thread.get("updatedAt"), row["created_at"]),
            cli_version=_one_line(thread.get("cliVersion")),
            other=False,
            provider="codex",
        )

    async def listing(self, bindings: list[CodexSessionRow]) -> list[SessionRow]:
        """The durable bindings keep chats reachable even when native metadata is unavailable."""
        if not bindings:
            return []
        # Overlapping window refreshes share the in-flight lookup. The newest request
        # wins in the UI, so returning placeholders to it would discard a good result.
        refresh = not self._listing.locked()
        async with self._listing:
            native = await self._titles(bindings) if refresh else {}
        rows = [
            native.get(row["thread_id"] or "") or self._display_row(row, {}) for row in bindings
        ]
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
                return self._failed("stale_cursor")
            cursor = saved[2]
        try:
            async with asyncio.timeout(HISTORY_WAIT_S):
                await self._history.acquire()
        except TimeoutError:
            return HistoryPage([], None, "busy")
        reading = _Reading(cursor)
        try:
            cutoff = datetime.fromisoformat(until).timestamp() if until is not None else None
            try:
                # Leave shutdown outside the timer.
                async with asyncio.timeout(_PAGE_DEADLINE_S) as timer:
                    reading.deadline = timer.when() or 0.0
                    await self._turns(thread, cutoff, reading)
            except (CodexRPCError, OSError, ValueError, protection.ProtectionError) as exc:
                failure = _failure(exc)
                # Turns already read are a page; the next one starts where they end.
                if failure != "timeout" or not reading.newest_first:
                    return self._failed(failure)
            finally:
                await self._connection.close()
        finally:
            self._history.release()
        if reading.empty:
            # The server decides whether this chat should have had a record.
            return HistoryPage([], None, "missing")
        next_cursor = reading.cursor
        next_uuid = None
        if next_cursor is not None:
            next_uuid = str(uuid.uuid5(uuid.UUID(generation), next_cursor))
            self._cursors[next_uuid] = (thread, generation, next_cursor)
            self._cursors.move_to_end(next_uuid)
            if len(self._cursors) > _CURSOR_LIMIT:
                self._cursors.popitem(last=False)
        events = _flatten(reading.newest_first)
        return HistoryPage(events, next_uuid, omitted_steps=reading.omitted)

    async def whole_history(
        self, thread: str, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage:
        """A chat's messages as one page, for a quote of them.

        Turns are read whole, newest first, until `enough` says of the last one that there is no
        room for an older message. Of each turn before that, only the first message and the last
        answer are read. A read that fails or takes longer gives what it has as `partial`: the
        chat's first turn and the newest ones.
        """
        deadline = asyncio.get_running_loop().time() + seconds
        try:
            async with asyncio.timeout_at(deadline):
                await self._history.acquire()
        except TimeoutError:
            return HistoryPage([], None, "busy")
        reading = _Reading(None, deadline=deadline)
        failure = ""
        try:
            async with asyncio.timeout_at(deadline):
                await self._whole_turns(thread, enough, reading)
        except (CodexRPCError, OSError, ValueError, protection.ProtectionError) as exc:
            failure = _failure(exc)
        finally:
            # The caller need not wait for the process to exit. The next read does.
            self._ending = asyncio.create_task(self._end_history())
        if not reading.newest_first:
            return self._failed(failure) if failure else HistoryPage([], None, "missing")
        events = _flatten(reading.newest_first)
        if failure:
            return HistoryPage([*reading.first, UNREAD, *events], None, "partial")
        return HistoryPage(events, None)

    async def _end_history(self) -> None:
        try:
            await self._connection.close()
        finally:
            self._history.release()

    @staticmethod
    def _failed(reason: str) -> HistoryPage:
        _log.warning("Codex history read failed: %s", reason)
        return HistoryPage([], None, "unreadable", failure=reason)

    async def _history_call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        return self._checked(await self._read(method, params))

    @staticmethod
    def _checked(result: dict[str, Any] | None) -> dict[str, Any]:
        if result is None or not isinstance(result.get("data"), list):
            raise CodexRPCError("protocol")
        return result

    async def _large_turn(
        self, params: dict[str, Any], reading: _Reading
    ) -> tuple[dict[str, Any], bool]:
        """One whole turn over the usual frame limit, and whether only its summary was read."""
        method = "thread/turns/list"
        if not reading.hurried():
            try:
                result = await self._connection.call(method, params, _LARGE_FRAME)
                return self._checked(result), False
            except CodexRPCError as exc:
                if exc.reason != "protocol":
                    raise
            reading.took(self._connection.seconds)
        return await self._history_call(method, {**params, "itemsView": "summary"}), True

    async def _whole_turns(
        self, thread: str, enough: Callable[[list[Event]], bool], reading: _Reading
    ) -> None:
        view, pace = "full", _Pace(_WHOLE_TURN_LIMITS)
        while True:
            params = {
                "threadId": thread,
                "cursor": reading.cursor,
                "limit": pace.limit,
                "itemsView": view,
                "sortDirection": "desc",
            }
            shortened = False
            try:
                result = await self._history_call("thread/turns/list", params)
                pace.fit()
            except CodexRPCError as exc:
                if exc.reason != "protocol":
                    raise
                if pace.shrink():
                    continue
                result, shortened = await self._large_turn(params, reading)
            turns = [t for t in result["data"] if isinstance(t, dict) and t.get("status") in _ENDED]
            # Off the loop: a turn can hold tens of thousands of steps.
            read = await asyncio.to_thread(_by_turn, turns)
            if shortened and turns:
                parts = _shortened(turns[0], await _parts(turns[0], turns[0].get("items") or []))
                read[0] = _turn_events(history_events([{**turns[0], "items": []}]), parts)
            for events in read:
                reading.newest_first.append(events)
                if view == "full" and enough(events):
                    view, pace = "summary", _Pace(_SUMMARY_LIMITS)
            newest = reading.cursor is None
            reading.cursor = _next_cursor(result, reading.cursor)
            if reading.cursor is None:
                return
            if newest:
                start = {"cursor": None, "limit": 1, "itemsView": "summary", "sortDirection": "asc"}
                with suppress(CodexRPCError):
                    result = await self._history_call("thread/turns/list", {**params, **start})
                    reading.first = history_events(result["data"][:1])

    async def _turns(self, thread: str, cutoff: float | None, reading: _Reading) -> None:
        """Read whole turns into `reading`, newest first, until the page is full."""
        view, taken = "notLoaded", 0
        first = reading.cursor is None
        pace, turn_pace = _Pace(), _Pace(_WHOLE_TURN_LIMITS)
        while taken < _TURN_LIMIT:
            # A batch the page ends inside takes a second read to name the place. Short of
            # time, ask for one turn, whose own answer names it.
            batch = view == "full" and not reading.hurried()
            limit = min(turn_pace.limit, _TURN_LIMIT - taken) if batch else 1
            params = {
                "threadId": thread,
                "cursor": reading.cursor,
                "limit": limit,
                "itemsView": view,
                "sortDirection": "desc",
            }
            shortened = False
            try:
                result = await self._history_call("thread/turns/list", params)
            except CodexRPCError as exc:
                if view != "full" or exc.reason != "protocol":
                    raise
                reading.took(self._connection.seconds)
                if limit > 1 and not reading.hurried():
                    # An empty page goes straight to one turn: a few turns may be the same
                    # read again. Otherwise skip any size that would ask for as many.
                    while turn_pace.shrink() and (
                        not reading.newest_first or turn_pace.limit >= limit
                    ):
                        pass
                    continue
                limit = 1
                result, shortened = await self._large_turn({**params, "limit": limit}, reading)
            else:
                reading.took(self._connection.seconds)
                if view == "full":
                    turn_pace.fit()
            data = result["data"][:limit]
            if not data:
                reading.empty = first and taken == 0
                reading.cursor = None
                return
            following = _next_cursor(result, reading.cursor)
            added: list[list[Event]] = []
            used, omitted, count, full, refused = reading.used, 0, 0, False, False
            for turn in data:
                if (
                    isinstance(turn, dict)
                    and turn.get("status") in _ENDED
                    and (cutoff is None or _before(turn, cutoff))
                    and (frame := history_events([{**turn, "items": []}]))
                ):
                    later = bool(reading.newest_first or added)
                    room = _EVENT_BYTES - used - history_page_bytes(frame)
                    items = turn.get("items")
                    parts: list[_Part] | None
                    if view == "full" or items:
                        parts = await _parts(turn, items or [])
                        if shortened:
                            parts = _shortened(turn, parts)
                    else:
                        try:
                            parts, omitted = await self._items(
                                thread, turn, room if later else None, pace
                            )
                        except CodexRPCError as exc:
                            if exc.reason != "refused":
                                raise
                            refused = True
                            break
                    if parts is None or (later and sum(p.size for p in parts) > room):
                        full, omitted = True, 0  # This turn starts the next page.
                        break
                    # Messages are never cut, so a page's first turn can hold too many.
                    if not shortened and sum(p.size for p in parts if p.message) > room:
                        parts, omitted = _shortened(turn, _ends(parts)), 0
                    parts, slimmed = _slim(parts, room)
                    omitted += slimmed
                    events = _turn_events(frame, parts)
                    used += history_page_bytes(events)
                    added.append(events)
                count += 1
                # The window shows the count on the page's oldest turn, so the cut turn ends it.
                if omitted:
                    full = True
                    break
            if refused:
                view = "full"  # Older threads have no item pages.
                continue
            if full and count < len(data):
                following = reading.cursor
                if count:
                    # The page ends inside this answer. Only the CLI can name the place.
                    result = await self._history_call(
                        "thread/turns/list", {**params, "limit": count, "itemsView": "notLoaded"}
                    )
                    last = result["data"][-1:]
                    if [_turn_id(turn) for turn in last] != [_turn_id(data[count - 1])]:
                        continue  # A turn started between the two reads. Read these again.
                    following = _next_cursor(result, reading.cursor)
            reading.newest_first += added
            reading.used, reading.omitted, reading.cursor = used, omitted, following
            taken += count
            if full or following is None:
                return

    async def _items(
        self, thread: str, turn: dict[str, Any], room: int | None, pace: _Pace
    ) -> tuple[list[_Part] | None, int]:
        """One turn's items, oldest first, and the steps that could not be read.

        `room` is None for the page's first turn, which always ships. A later turn returns
        None as soon as it cannot fit. An item too large to read even alone blocks its
        direction, so the rest of the turn is read from the other end.
        """
        newest: list[_Part] = []
        oldest: list[_Part] = []
        seen: set[str] = set()
        size, blocked = 0, False
        for direction, parts in (("desc", newest), ("asc", oldest)):
            cursor: str | None = None
            while True:
                result = await self._item_page(thread, turn["id"], cursor, direction, pace)
                if result is None:
                    blocked = True
                    break
                met = False
                for entry in result["data"]:
                    item = entry.get("item") if isinstance(entry, dict) else None
                    key = item.get("id") if isinstance(item, dict) else None
                    if isinstance(key, str):
                        if key in seen:
                            met = True
                            break
                        seen.add(key)
                    parts.append(_part(turn, item))
                    size += parts[-1].size
                if room is not None and size > room:
                    return None, 0
                cursor = _next_cursor(result, cursor)
                if met or cursor is None:
                    break
            if not blocked:
                break
        return oldest + newest[::-1], int(blocked)

    async def _item_page(
        self, thread: str, turn_id: str, cursor: str | None, direction: str, pace: _Pace
    ) -> dict[str, Any] | None:
        """One page of items, or None when a single item is over the frame limit."""
        while True:
            try:
                result = await self._history_call(
                    "thread/items/list",
                    {
                        "threadId": thread,
                        "turnId": turn_id,
                        "cursor": cursor,
                        "limit": pace.limit,
                        "sortDirection": direction,
                    },
                )
            except CodexRPCError as exc:
                if exc.reason != "protocol":
                    raise
                if not pace.shrink():
                    return None
            else:
                pace.fit()
                return result
