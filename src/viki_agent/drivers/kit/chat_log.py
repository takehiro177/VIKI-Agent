"""The app's own record of a chat. A send opens a turn unless one is already running.

Only the opening line needs a turn id. Reading backwards to that line gives a whole turn,
even after a crash, and its byte offset names the next older page.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import stat
import uuid
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from sys import getsizeof
from time import monotonic
from typing import Any, BinaryIO

from viki_agent import catalog, protection
from viki_agent.catalog import (
    HISTORY_PAGE_BYTES,
    TITLE_LEN,
    UNREAD,
    HistoryPage,
    history_page_bytes,
)
from viki_agent.conversations import continuation
from viki_agent.conversations.artifacts import ArtifactDetailRef, ArtifactResult, ArtifactStart
from viki_agent.conversations.handovers import returned, shown_preview
from viki_agent.conversations.stream_state import MAX_TEXT_CHARS, encoded_size
from viki_agent.drivers.provider import Provider
from viki_agent.events import (
    Compacted,
    Error,
    Event,
    HandoverDone,
    HandoverReturned,
    HandoverStart,
    MessageDone,
    MessageStart,
    SessionRow,
    TextDone,
    ThinkingDone,
    ToolDone,
    ToolRow,
    ToolStarted,
    TurnDone,
    TurnStarted,
    UnavailableAttachment,
    Usage,
    UserMessage,
    history_item,
)
from viki_agent.osfs import fsync_dir
from viki_agent.storage import ProviderSessionRow
from viki_agent.turn_input import MAX_ATTACHMENTS

_HEADER = b'{"version":1}\n'
# The driver can pause only between frames. Bound even a burst from one frame.
_QUEUE_BYTES = 4 << 20
_MAX_QUEUED_BYTES = 64 << 20
_CHUNK = 64 << 10
_MAX_LINE = 64 << 20
_KEPT = (TurnStarted, TextDone, ThinkingDone, ToolStarted, ToolDone, Compacted, TurnDone, Error)
_KINDS = {kind.TYPE: kind for kind in _KEPT}
_IMAGE = UnavailableAttachment(
    name="history-image",
    media_type="application/octet-stream",
    byte_size=0,
    reason="not_in_local_assets",
)
_BAD_RECORD = (OSError, protection.ProtectionError, ValueError, TypeError, KeyError, RecursionError)
type _Entry = dict[str, Any]

# Leave room for the cursor and counters that travel beside a page's events.
EVENT_BYTES = HISTORY_PAGE_BYTES - 4096
CURSOR_LIMIT = 256


def one_line(value: object) -> str:
    return " ".join(value[:512].split())[:160] if isinstance(value, str) else ""


def preview(value: object) -> str:
    # Native previews may already be a single line, or cut midway through a quotation.
    text = shown_preview(value)[:512] if isinstance(value, str) else ""
    for marker in (
        continuation.MARKER_V1.strip(),
        continuation.MARKER_V2.strip(),
        "Selected projects for this conversation:",
        "[vault excerpt]",
        "[voice] Start your final reply",
    ):
        text = text.partition(marker)[0]
    return one_line(text)


def shortened(turn_id: str, events: list[Event], *, for_page: bool = True) -> list[Event]:
    """When even the messages do not fit, keep the first question and the last answer."""
    first = next((e for e in events if isinstance(e, UserMessage | HandoverReturned)), None)
    last = next((e for e in reversed(events) if isinstance(e, TextDone)), None)
    note = TextDone(
        block_id=f"{turn_id}-shortened",
        text=(
            "Note from VIKI Agent: this reply could not be shown in full. Only your first "
            "message and the last answer are shown here. The steps and any messages in between "
            "are left out."
        ),
    )
    kept: list[Event] = [event for event in (first, note, last) if event]
    if not for_page or history_page_bytes(kept) <= EVENT_BYTES:
        return kept
    if isinstance(first, UserMessage) and history_page_bytes([first]) > EVENT_BYTES // 2:
        # This length tells the window the text cannot be reused as a whole message.
        first = replace(first, text=first.text[:MAX_TEXT_CHARS])
    kept = [first, note] if first else [note]
    if last:
        room = EVENT_BYTES - history_page_bytes([*kept, replace(last, text="")])
        kept.append(replace(last, text=continuation._fit(last.text, room, encoded_size)))
    return kept


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _path(folder: Path, session_id: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", session_id):
        raise ValueError
    path = folder / f"{session_id}.jsonl"
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError
    if os.name == "nt" and os.path.isreserved(path.name):
        raise ValueError
    return path


@contextmanager
def _file(path: Path, *, write: bool = False, create: bool = False) -> Iterator[BinaryIO]:
    """Check both folders under app data and the file on every open."""
    folder = path.parent
    protection.require_private_directory(folder.parent.parent)
    for parent in (folder.parent, folder):
        if create:
            if protection.create_private_directory(parent):
                fsync_dir(parent.parent)
        else:
            parent.lstat()  # Tell a missing record from a refusal.
        protection.require_private_directory(parent)

    def opener(name: str, flags: int) -> int:
        if not create:
            flags &= ~os.O_CREAT
        return os.open(
            name, flags | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0), 0o600
        )

    try:
        info = path.lstat()
    except FileNotFoundError:
        if not create:
            raise
    else:
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError
    with open(path, "a+b" if write else "rb", opener=opener) as file:
        protection.require_private_file(path)
        opened = os.fstat(file.fileno())
        if opened.st_nlink != 1 or not os.path.samestat(opened, path.lstat()):
            raise ValueError
        file.seek(0)
        header = file.readline(len(_HEADER))
        if header != _HEADER and not (create and _HEADER.startswith(header)):
            raise ValueError
        yield file


def _append(path: Path, entries: list[_Entry], previous: int | None) -> int:
    with _file(path, write=True, create=previous is None) as file:
        size = file.seek(0, os.SEEK_END)
        if previous is not None and size != previous:
            raise OSError
        if size < len(_HEADER):
            file.write(_HEADER[size:])
        else:
            file.seek(-1, os.SEEK_END)
            if file.read(1) != b"\n":
                # Mark the abandoned line even if everything but its newline got through.
                file.write(b"\t\n")
        for entry in entries:
            line = json.dumps(entry, separators=(",", ":")).encode("ascii") + b"\n"
            if len(line) > _MAX_LINE:
                raise OSError
            file.write(line)
        file.flush()
        os.fsync(file.fileno())
        if size < len(_HEADER):
            fsync_dir(path.parent)
        return file.tell()


def _weight(value: object) -> int:
    """Budget queued objects without encoding a long answer on the event loop."""
    size = getsizeof(value)
    if isinstance(value, dict):
        return size + sum(_weight(v) for v in value.values())
    if isinstance(value, tuple | list):
        return size + sum(_weight(v) for v in value)
    return size


class ChatLog:
    """Only the event loop touches the queue. A worker gets one batch at a time."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self.on_failed: Callable[[], None] = lambda: None  # told once, as soon as the disk refuses
        self._failed = False
        self._turn: str | None = None
        self._begun = False  # a turn was on record here, which a failure can follow
        self._pending: list[_Entry] = []
        self._bytes = 0
        self._writer: asyncio.Task[None] | None = None
        self._saved: asyncio.Future[None] | None = None  # the newest batch is on the disk
        self._taken = True  # the writer has that one, so what comes next needs another
        self._size: int | None = None
        self._live: str | None = None  # The open turn at the last synced byte.

    @property
    def failed(self) -> bool:
        return self._failed

    def _fail(self) -> None:
        if not self._failed:
            self._failed = True
            asyncio.get_running_loop().call_soon(self.on_failed)

    async def create(self) -> None:
        """Make the file before the chat is known to have one: without it, it would seem lost.
        Raises `OSError`."""
        if self._size is None and self._writer is None and not self._failed:
            self._batch()
        await self.flush()
        if self._failed:
            raise OSError

    async def sending(self, text: str, images: int) -> None:
        if self._failed or not 0 <= images <= MAX_ATTACHMENTS:
            self._fail()
            raise OSError
        start = None
        if self._turn is None:
            start = self._turn = str(uuid.uuid4())
            self._begun = True
        self._queue({"type": "sending", "turn_id": start, "text": text, "images": images})
        await self.flush()
        if self._failed:
            raise OSError

    def refused(self) -> None:
        """The agent did not take the newest message into its reply. It is no part of it."""
        if not self._failed:
            self._queue({"type": "refused"})

    def note(self, event: Event) -> None:
        if self._failed or not isinstance(event, _KEPT):
            return
        if isinstance(event, TurnStarted):
            self._turn, self._begun = event.turn_id, True
        elif self._turn is None:
            # A failure can follow its turn.done. A stop before the first send has no turn.
            if not isinstance(event, Error) or not self._begun:
                return
        elif isinstance(event, TurnDone):
            self._turn = None
        try:
            self._queue(history_item(event))
        except Exception:
            self._fail()

    def _queue(self, entry: _Entry) -> None:
        entry["at"] = _now()
        size = _weight(entry)
        if self._bytes + size > _MAX_QUEUED_BYTES:
            self._fail()
            return
        self._bytes += size
        self._batch()
        self._pending.append(entry)

    def _batch(self) -> None:
        """Have a batch that still takes entries, and a writer for it. The first one makes the
        file, if need be without an entry."""
        if self._taken:
            self._saved, self._taken = asyncio.get_running_loop().create_future(), False
        if self._writer is None:
            self._writer = asyncio.create_task(self._write())

    async def _write(self) -> None:
        try:
            while not self._taken:
                entries, self._pending, self._taken = self._pending, [], True
                saved, size, live = self._saved, self._bytes, self._turn
                assert saved is not None
                try:
                    self._size = await asyncio.to_thread(_append, self._path, entries, self._size)
                    self._live = live
                except Exception:
                    self._fail()
                    self._pending.clear()
                    self._bytes = 0
                    if self._saved is not saved and self._saved is not None:
                        self._saved.set_result(None)
                    return
                finally:
                    saved.set_result(None)
                self._bytes -= size
        finally:
            self._writer = None

    def full(self) -> Awaitable[None] | None:
        if self._bytes >= _QUEUE_BYTES and self._saved is not None:
            return asyncio.shield(self._saved)
        return None

    async def flush(self) -> None:
        if self._saved is not None:
            await asyncio.shield(self._saved)


def _lines(file: BinaryIO, end: int) -> Iterator[tuple[int, bytes]]:
    """Complete lines and their starting offsets, newest first, up to a fixed file size."""
    pieces: list[bytes] = []
    right = end
    complete = False
    while end > len(_HEADER):
        start = max(len(_HEADER), end - _CHUNK)
        file.seek(start)
        chunk = file.read(end - start)
        if len(chunk) != end - start:
            raise OSError
        while end > start:
            left = start + chunk.rfind(b"\n", 0, end - start) + 1
            if right - left > _MAX_LINE:
                raise ValueError
            if complete:  # Ignore any bytes past the last newline.
                pieces.append(chunk[left - start : end - start])
                if left > start or start == len(_HEADER):
                    line = b"".join(reversed(pieces))
                    pieces.clear()
                    if not line.endswith(b"\t"):
                        yield left, line
            if left == start:
                break
            complete = True
            right = end = left - 1
        end = start


def _message(entry: _Entry) -> UserMessage | HandoverReturned:
    text, at, images = entry["text"], entry["at"], entry["images"]
    if not isinstance(text, str) or type(images) is not int or not 0 <= images <= MAX_ATTACHMENTS:
        raise ValueError
    if back := returned(text):
        return replace(back, at=at)
    return UserMessage(text=text, at=at, unavailable_attachments=(_IMAGE,) * images)


def _event(entry: _Entry) -> Event:
    """Restore the nested values used by history and by quotes of the chat."""
    if entry["type"] == "sending":
        return _message(entry)
    kind = _KINDS[entry["type"]]
    data = entry["data"]
    if not isinstance(data, dict):
        raise ValueError
    if kind is TurnDone:
        data["usage"] = Usage(**data["usage"])
        if data["status"] not in ("success", "error", "cancelled"):
            raise ValueError
    if kind in (ToolStarted, ToolDone):
        if "row" in data:
            data["row"] = ToolRow(**data["row"])
        if "message" in data:
            data["message"] = (MessageStart if kind is ToolStarted else MessageDone)(
                **data["message"]
            )
        if "handover" in data:
            work = data["handover"]
            if kind is ToolStarted:
                data["handover"] = HandoverStart(**work)
            else:
                work["states"] = tuple((number, state) for number, state in work["states"])
                data["handover"] = HandoverDone(**work)
        if "artifact" in data:
            artifact = data["artifact"]
            if kind is ToolStarted:
                data["artifact"] = ArtifactStart(**artifact)
            else:
                if artifact["detail_ref"] is not None:
                    artifact["detail_ref"] = ArtifactDetailRef(**artifact["detail_ref"])
                data["artifact"] = ArtifactResult(**artifact)
    return kind(**data)


def _turns(
    file: BinaryIO, end: int, live: str | None, cutoff: datetime | None, deadline: float
) -> Iterator[tuple[int, list[Event]]]:
    newest: list[Event] = []
    words: dict[str, TextDone | ThinkingDone] = {}  # the turn's text, by its block
    refused = False
    for offset, line in _lines(file, end):
        if monotonic() >= deadline:
            raise TimeoutError
        entry = json.loads(line)
        at = datetime.fromisoformat(entry["at"])
        if entry["type"] == "refused" or (refused and entry["type"] == "sending"):
            refused = not refused
            continue
        event = _event(entry)
        turn_id = event.turn_id if isinstance(event, TurnStarted) else None
        if isinstance(event, UserMessage | HandoverReturned):
            turn_id = entry["turn_id"]
            if turn_id is not None:
                newest.append(TurnStarted(turn_id=turn_id))
        elif isinstance(event, TextDone | ThinkingDone):
            # Text that went on after a message had joined the reply is there twice: at its place,
            # as far as it was then, and whole. So the whole one goes where it began.
            if (whole := words.get(event.block_id)) is not None:
                newest = [other for other in newest if other is not whole]
                event = whole
            words[event.block_id] = event
        newest.append(event)
        if turn_id is None:
            continue
        if not isinstance(turn_id, str) or not turn_id:
            raise ValueError
        if cutoff is None or at < cutoff:
            newest.reverse()
            if turn_id != live and not any(isinstance(e, TurnDone) for e in newest):
                newest.append(TurnDone(status="cancelled", usage=Usage()))
            yield offset, newest
        newest, words = [], {}
    if newest:
        raise ValueError


def _first(file: BinaryIO) -> _Entry | None:
    """The first send, normally the very first entry. Never scan the body for a title."""
    file.seek(len(_HEADER))
    while file.tell() < _CHUNK:
        line = file.readline(_MAX_LINE + 1)
        if not line.endswith(b"\n"):
            break
        if line.endswith(b"\t\n"):
            continue
        entry = json.loads(line)
        if entry["type"] == "sending":
            return entry
    return None


def _row(folder: Path, binding: ProviderSessionRow, record: Provider) -> SessionRow:
    prompt, modified = "", binding["created_at"]
    try:
        with _file(_path(folder, binding["session_id"])) as file:
            end = file.seek(0, os.SEEK_END)
            with suppress(*_BAD_RECORD):
                if first := _first(file):
                    prompt = preview(first["text"])
            for _, line in _lines(file, end):
                last = json.loads(line)["at"]
                datetime.fromisoformat(last)
                modified = last
                break
    except _BAD_RECORD:
        pass  # A binding keeps a chat reachable when its record is gone or unreadable.
    title = prompt if len(prompt) <= TITLE_LEN else prompt[: TITLE_LEN - 1] + "…"
    return SessionRow(
        session_id=binding["session_id"],
        title=title or f"{record.name} chat",
        first_prompt=prompt,
        entrypoint="viki-agent",
        modified=modified,
        cli_version="",
        other=False,
        provider=record.id,
    )


def _slim(events: list[Event]) -> tuple[list[Event], int]:
    # A step can span other steps. Keep its start and result together.
    kept, omitted = catalog._slim_turn(events)
    if history_page_bytes(kept) <= HISTORY_PAGE_BYTES - catalog._PAGE_WRAPPER_BYTES:
        return kept, omitted
    start = next(e for e in events if isinstance(e, TurnStarted))
    messages = shortened(start.turn_id, events)
    messages.insert(int(isinstance(events[0], UserMessage | HandoverReturned)), start)
    messages.extend(e for e in events if isinstance(e, TurnDone))
    return messages, 0


def _read(
    path: Path,
    end: int | None,
    live: str | None,
    until: str | None,
    deadline: float,
    enough: Callable[[list[Event]], bool] | None,
) -> tuple[HistoryPage, int | None]:
    """A window page, or the newest turns for a quote when given 'enough'."""
    turns: list[list[Event]] = []
    used, omitted, cursor = 2, 0, None
    partial = False
    try:
        cutoff = datetime.fromisoformat(until) if until else None
        with _file(path) as file:
            size = file.seek(0, os.SEEK_END)
            if end is not None and end > size:
                raise ValueError
            for offset, events in _turns(file, end or size, live, cutoff, deadline):
                if enough is not None:
                    turns.append(events)
                    if enough(events) and offset > len(_HEADER):
                        # A quote reserves room for the opening question even across a gap.
                        first = _first(file)
                        opening = [_message(first)] if first and file.tell() <= offset else []
                        turns.append([*opening, UNREAD])
                        partial = True
                        break
                    continue
                amount = history_page_bytes(events) - 1
                if used + amount > EVENT_BYTES:
                    if turns:
                        break
                    events, omitted = _slim(events)
                turns.append(events)
                used += amount
                cursor = offset if offset > len(_HEADER) else None
                if omitted or len(turns) == catalog.PAGE_TURNS or used >= EVENT_BYTES:
                    break
            else:
                cursor = None
    except FileNotFoundError:
        return HistoryPage([], None, "missing"), None
    except _BAD_RECORD:
        if not turns:
            return HistoryPage([], None, "unreadable", reason="read_failed"), None
        partial, cursor = True, None
        if enough is not None:
            turns.append([UNREAD])
    events = [e for turn in reversed(turns) for e in turn]
    if partial:
        return HistoryPage(events, None, "partial", reason="tail_budget"), None
    return HistoryPage(events, None, omitted_steps=omitted), cursor


class ChatLogs:
    """All of one agent's records. The app session id alone names the file."""

    def __init__(self, folder: Path, record: Provider) -> None:
        self._folder, self._record = folder, record
        self._logs: dict[str, ChatLog] = {}
        self._cursors: OrderedDict[str, tuple[str, str | None, str, int]] = OrderedDict()

    def log(self, session_id: str) -> ChatLog:
        """One that the disk refused stays shut for the process that wrote it. The chat's next
        process tries again."""
        known = self._logs.get(session_id)
        if known is None or (known.failed and known._writer is None):
            known = self._logs[session_id] = ChatLog(_path(self._folder, session_id))
        return known

    async def preview_skills(self, cwd: Path) -> None:
        return None

    async def listing(self, bindings: list[ProviderSessionRow]) -> list[SessionRow]:
        for row in bindings:
            if log := self._logs.get(row["session_id"]):
                await log.flush()
        return await asyncio.to_thread(
            lambda: [_row(self._folder, b, self._record) for b in bindings]
        )

    async def page(
        self,
        session_id: str,
        thread: str | None,
        generation: str,
        *,
        before_uuid: str | None,
        until: str | None,
    ) -> HistoryPage:
        key = session_id, thread, generation
        end = None
        if before_uuid is not None:
            saved = self._cursors.get(before_uuid)
            if saved is None or saved[:3] != key:
                logging.getLogger(__name__).warning("History read failed (stale_cursor)")
                return HistoryPage([], None, "unreadable", failure="stale_cursor")
            end = saved[3]
        page, cursor = await self._history(session_id, end, until, 30, None)
        if thread is None and page.status == "missing":
            return HistoryPage([], None)
        if cursor is not None:
            token = str(uuid.uuid4())
            self._cursors[token] = (*key, cursor)
            if len(self._cursors) > CURSOR_LIMIT:
                self._cursors.popitem(last=False)
            page = replace(page, next_before_uuid=token)
        return page

    async def whole_history(
        self, session_id: str, thread: str, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage:
        page, _ = await self._history(session_id, None, None, seconds, enough)
        return page

    async def _history(
        self,
        session_id: str,
        end: int | None,
        until: str | None,
        seconds: float,
        enough: Callable[[list[Event]], bool] | None,
    ) -> tuple[HistoryPage, int | None]:
        deadline = monotonic() + seconds
        try:
            log = self.log(session_id)
            async with asyncio.timeout(seconds):
                await log.flush()
            return await asyncio.to_thread(
                _read,
                log._path,
                end or log._size,
                log._live if not log.failed else None,
                until,
                deadline,
                enough,
            )
        except TimeoutError:
            return HistoryPage([], None, "busy"), None
        except ValueError:
            return HistoryPage([], None, "unreadable", reason="read_failed"), None
