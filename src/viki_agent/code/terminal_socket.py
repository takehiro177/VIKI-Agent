"""Serves the in-window terminals (Terminals) on one authenticated window socket: the
`terminal.list` subscription, the `terminal.agents` and `terminal.start` requests, and each
attached terminal's output stream, with flow control.

`TerminalSocket` pushes nothing until the window's `terminal.list`, which it answers at once and
which subscribes it to the service's list: from then on it pushes the list after each change, at
most one push per `LIST_INTERVAL_S` and none equal to the list last sent. An attachment streams
its terminal's replay, then the live output from where that replay stopped, as base64
`terminal.output` frames of at most `FRAME_BYTES` raw bytes, while its unacknowledged bytes stay
within `WINDOW_BYTES` and the socket's, over all its attachments, within `SOCKET_WINDOW_BYTES`;
the window's cumulative `terminal.ack` makes room again. An attachment whose cursor the output
ring has already dropped starts again from a fresh replay. While the terminal's `replay_end` is
None (a sequence that began before the ring's first byte is still open), an attachment sends its
replay, then waits with no cursor: it reads no live byte, holds none unacknowledged and counts no
overrun, and streams the live output from the first offset `replay_end` gives on later output.
A log line names a message type or an exception type, never terminal content.
"""

from __future__ import annotations

import asyncio
import base64
import dataclasses
import logging
from collections.abc import Callable
from typing import Any, Protocol

from viki_agent.code.terminal_live import FRAME_BYTES, TerminalRow
from viki_agent.code.terminal_messages import CLIENT_MESSAGES, frame, is_terminal, parse
from viki_agent.code.terminals import TerminalError

WINDOW_BYTES = 128 << 10  # unacknowledged output per attachment
SOCKET_WINDOW_BYTES = 512 << 10  # unacknowledged output per socket, over all its attachments
MAX_PENDING = 4  # open terminal.agents and terminal.start requests per socket
LIST_INTERVAL_S = 0.1  # the shortest gap between two terminal.list pushes

_LOGGER = logging.getLogger(__name__)


class _Live(Protocol):
    """What `TerminalSocket` needs from a `terminal_live.LiveTerminal`."""

    @property
    def start_offset(self) -> int: ...

    @property
    def replay_end(self) -> int | None: ...

    def replay(self) -> bytes: ...

    def read_from(self, offset: int, limit: int) -> tuple[int, bytes]: ...

    def add_listener(self, fn: Callable[[], None]) -> Callable[[], None]: ...

    def send(self, data: bytes) -> bool: ...

    def resize(self, cols: int, rows: int, *, nudge: bool = False) -> None: ...


class _Service(Protocol):
    """What `TerminalSocket` needs from a `terminals.TerminalService`."""

    @property
    def generation(self) -> str: ...

    @property
    def revision(self) -> int: ...

    @property
    def windows_build(self) -> int | None: ...

    def supported(self) -> bool: ...

    def rows(self) -> list[TerminalRow]: ...

    def get(self, terminal_id: str) -> _Live | None: ...

    def subscribe(self, fn: Callable[[], None]) -> Callable[[], None]: ...

    async def agents(self) -> list[dict[str, str | bool]]: ...

    async def start(
        self, workspace_id: str, worktree_id: str | None, agent: str, cols: int, rows: int
    ) -> str: ...

    async def close(self, terminal_id: str) -> None: ...


class _Timer(Protocol):
    def cancel(self) -> None: ...


class _Loop(Protocol):
    """The event loop's timer; a test passes a fake."""

    def call_later(self, delay: float, callback: Callable[[], object], /) -> _Timer: ...


@dataclasses.dataclass(eq=False)
class _Attachment:
    """One terminal's output stream on this socket. `sent` and `acked` count raw bytes."""

    terminal_id: str
    live: _Live
    request_id: str
    pending: memoryview = memoryview(b"")  # what is left of the replay
    cursor: int | None = 0  # the offset of the next live byte; None until `replay_end` gives one
    reset: bool = False  # the next frame starts a replay
    sent: int = 0
    acked: int = 0
    remove: Callable[[], None] = lambda: None  # stops the live terminal's listener


class TerminalSocket:
    """The `terminal.*` messages of one window socket. Touched only on the event loop."""

    def __init__(
        self,
        service: _Service,
        enqueue: Callable[[dict[str, Any]], None],
        *,
        loop: _Loop | None = None,
    ) -> None:
        self._service = service
        self._enqueue = enqueue
        self._loop: _Loop = loop if loop is not None else asyncio.get_running_loop()
        self._closed = False
        self._list_request = ""  # the latest terminal.list's request_id, which pushes carry
        self._unsubscribe: Callable[[], None] | None = None
        self._last_list: dict[str, Any] | None = None
        self._cooldown: _Timer | None = None  # set from a list frame until LIST_INTERVAL_S later
        self._stale = False  # the list changed during the cooldown
        self._attachments: dict[str, _Attachment] = {}  # least recently served first
        self._requests: set[asyncio.Task[None]] = set()
        self._closing: dict[str, asyncio.Task[None]] = {}  # terminal.close under way, by terminal

    def handle(self, raw: Any) -> bool:
        """False unless `raw` is a `terminal.*` message. Such a message belongs to this socket: a
        valid one is served, an invalid one dropped with a warning naming only its type."""
        if not is_terminal(raw):
            return False
        parsed = parse(raw)
        if parsed is None:
            type_ = raw["type"]
            shown = type_ if type_ in CLIENT_MESSAGES else "?"
            _LOGGER.warning("dropped invalid terminal message: type=%s", shown)
        elif not self._closed:
            self._serve(*parsed)
        return True

    def close(self) -> None:
        """Drop every attachment and the list subscription, and cancel the open requests; a
        terminal.close under way still ends its terminal. Idempotent."""
        if self._closed:
            return
        self._closed = True
        for attachment in self._attachments.values():
            attachment.remove()
        self._attachments.clear()
        if self._unsubscribe is not None:
            self._unsubscribe()
            self._unsubscribe = None
        if self._cooldown is not None:
            self._cooldown.cancel()
            self._cooldown = None
        for task in self._requests:
            task.cancel()

    def _serve(self, type_: str, fields: dict[str, Any]) -> None:
        if type_ == "terminal.list":
            self._list_request = fields["request_id"]
            if self._unsubscribe is None:
                self._unsubscribe = self._service.subscribe(self._changed)
            self._send_list(reply=True)
        elif type_ in ("terminal.agents", "terminal.start"):
            self._request(type_, fields)
        elif type_ == "terminal.attach":
            self._attach(fields)
        elif type_ in ("terminal.ack", "terminal.detach"):
            attachment = self._attachments.get(fields["terminal_id"])
            if attachment is None or attachment.request_id != fields["request_id"]:
                return
            if type_ == "terminal.ack":
                attachment.acked = max(attachment.acked, min(fields["bytes"], attachment.sent))
            else:
                self._detach(attachment)
            self._pump_all()
        else:
            terminal_id = fields["terminal_id"]
            live = self._service.get(terminal_id)
            if live is None:
                return
            if type_ == "terminal.input":
                live.send(fields["data"])
            elif type_ == "terminal.resize":
                live.resize(fields["cols"], fields["rows"])
            else:  # terminal.close
                self._close_terminal(terminal_id)

    def _send(self, type_: str, request_id: str, data: dict[str, Any], seq: int = 0) -> None:
        if not self._closed:
            self._enqueue(
                frame(
                    type_,
                    generation=self._service.generation,
                    request_id=request_id,
                    seq=seq,
                    data=data,
                )
            )

    # --- terminal.list ---------------------------------------------------------------------------

    def _changed(self) -> None:
        if self._cooldown is None:
            self._send_list(reply=False)
        else:
            self._stale = True

    def _cooled(self) -> None:
        self._cooldown = None
        if self._stale:
            self._stale = False
            self._send_list(reply=False)

    def _send_list(self, *, reply: bool) -> None:
        """The current list; a push is skipped when it equals the list last sent. Whatever is sent
        holds the next push back for LIST_INTERVAL_S."""
        service = self._service
        data = {
            "supported": service.supported(),
            "windows_build": service.windows_build,
            "terminals": [dataclasses.asdict(row) for row in service.rows()],
        }
        if not reply and data == self._last_list:
            return
        self._last_list = data
        self._send("terminal.list", self._list_request, data, seq=service.revision)
        if self._cooldown is None:
            self._cooldown = self._loop.call_later(LIST_INTERVAL_S, self._cooled)

    # --- terminal.agents and terminal.start -----------------------------------------------------

    def _request(self, type_: str, fields: dict[str, Any]) -> None:
        if len(self._requests) >= MAX_PENDING:
            self._send("terminal.refused", fields["request_id"], {"code": "overloaded"})
            return
        task = asyncio.create_task(self._answer(type_, fields))
        self._requests.add(task)
        task.add_done_callback(self._requests.discard)

    async def _answer(self, type_: str, fields: dict[str, Any]) -> None:
        reply: str
        data: dict[str, Any]
        try:
            if type_ == "terminal.agents":
                reply, data = "terminal.agents", {"agents": await self._service.agents()}
            else:
                terminal_id = await self._service.start(
                    fields["workspace_id"],
                    fields["worktree_id"],
                    fields["agent"],
                    fields["cols"],
                    fields["rows"],
                )
                reply, data = "terminal.started", {"terminal_id": terminal_id}
        except TerminalError as error:
            reply, data = "terminal.refused", {"code": error.code}
        except Exception as exc:
            _LOGGER.warning("%s failed (%s)", type_, type(exc).__name__)
            reply, data = "terminal.refused", {"code": "unavailable"}
        self._send(reply, fields["request_id"], data)

    # --- terminal.close -------------------------------------------------------------------------

    def _close_terminal(self, terminal_id: str) -> None:
        """Close the terminal in a task of its own, one at a time per terminal. Closing this
        socket does not cancel it: a close cut short could forget a terminal it never ended."""
        if terminal_id in self._closing:
            return
        task = asyncio.create_task(self._service.close(terminal_id))
        self._closing[terminal_id] = task
        task.add_done_callback(lambda done: self._closed_terminal(terminal_id, done))

    def _closed_terminal(self, terminal_id: str, task: asyncio.Task[None]) -> None:
        del self._closing[terminal_id]
        if not task.cancelled() and (error := task.exception()) is not None:
            _LOGGER.warning("terminal.close failed (%s)", type(error).__name__)

    # --- attachments and the output stream -----------------------------------------------------

    def _attach(self, fields: dict[str, Any]) -> None:
        terminal_id, request_id = fields["terminal_id"], fields["request_id"]
        live = self._service.get(terminal_id)
        if live is None:
            self._send("terminal.refused", request_id, {"code": "unknown_terminal"})
            return
        old = self._attachments.get(terminal_id)
        if old is not None:
            self._detach(old)
        attachment = _Attachment(terminal_id, live, request_id)
        self._rewind(attachment)
        attachment.remove = live.add_listener(lambda: self._pump(attachment))
        self._attachments[terminal_id] = attachment
        live.resize(fields["cols"], fields["rows"], nudge=True)
        self._pump_all()

    def _detach(self, attachment: _Attachment) -> None:
        attachment.remove()
        del self._attachments[attachment.terminal_id]

    def _rewind(self, attachment: _Attachment) -> None:
        """Start `attachment` over from a fresh replay; the live output resumes where it stops,
        or, while `replay_end` is None, has no cursor yet."""
        live = attachment.live
        attachment.pending = memoryview(live.replay())
        attachment.cursor = live.replay_end
        attachment.reset = True

    def _pump_all(self) -> None:
        for attachment in list(self._attachments.values()):
            self._pump(attachment)

    def _pump(self, attachment: _Attachment) -> None:
        """Send `attachment`'s output while both windows have room: what is left of its replay
        first, then the live output from its cursor. With no cursor, each call reads
        `replay_end` again, room or not, and the first offset it gives becomes the cursor;
        until then the attachment sends no live byte and counts no overrun."""
        live = attachment.live
        terminal_id = attachment.terminal_id
        if attachment.cursor is None:
            attachment.cursor = live.replay_end
        while self._attachments.get(terminal_id) is attachment:
            unacked = sum(other.sent - other.acked for other in self._attachments.values())
            room = min(
                FRAME_BYTES,
                WINDOW_BYTES - (attachment.sent - attachment.acked),
                SOCKET_WINDOW_BYTES - unacked,
            )
            if room <= 0:
                return
            replay = attachment.reset or bool(attachment.pending)
            if replay:
                chunk = attachment.pending[:room]
                attachment.pending = attachment.pending[len(chunk) :]
            elif attachment.cursor is None:  # a sequence older than the ring is still open
                return
            elif attachment.cursor < live.start_offset:  # the ring dropped output not yet sent
                self._rewind(attachment)
                continue
            else:
                start, chunk = live.read_from(attachment.cursor, room)
                if not chunk:
                    return
                attachment.cursor = start + len(chunk)
            reset, attachment.reset = attachment.reset, False
            attachment.sent += len(chunk)
            # Served last now: `_pump_all` walks this order, so room an ack frees goes first to an
            # attachment the socket's window held back, not to one that keeps output coming.
            self._attachments[terminal_id] = self._attachments.pop(terminal_id)
            self._send(
                "terminal.output",
                attachment.request_id,
                {
                    "terminal_id": terminal_id,
                    "reset": reset,
                    "replay": replay,
                    "data": base64.b64encode(chunk).decode("ascii"),
                },
            )
