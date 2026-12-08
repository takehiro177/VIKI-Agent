"""Runs one terminal end to end: owns its `PtyPump`, status tracker and output ring, and reports
a `TerminalRow` snapshot to whoever manages the terminal list.

`LiveTerminal` ties `terminal_pump.PtyPump` (the threaded I/O), `terminal_ring.OutputRing`
(bounded output history) and `terminal_status.StatusTracker` (the working/waiting/idle verdict)
into one object per terminal. Its own methods all run on `loop`; the pump's `on_output`, `on_exit`
and `on_released` reach it the same way (handed over from the pump's threads), so no lock is
needed here.

Two notification paths exist on purpose: `add_listener` fires on every chunk of new output, so a
client already tailing this terminal knows to read more; `on_change` fires only when `row()` --
the terminal-list snapshot -- actually differs from what it last returned, so the terminal list
wakes up only when something in it changed.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from viki_agent.code.terminal_pump import PtyLike, PtyPump
from viki_agent.code.terminal_ring import OutputRing
from viki_agent.code.terminal_scan import Modes, Scan
from viki_agent.code.terminal_status import Activity, StatusTracker, display_title

FRAME_BYTES = 32 << 10  # read_from's default limit: terminal.output's wire cap is 32 KiB
FOREGROUND_POLL_S = 1.0


@dataclass(frozen=True)
class TerminalInfo:
    """What a terminal is started with and never changes again."""

    terminal_id: str
    workspace_id: str
    worktree_id: str | None
    agent: str
    label: str
    created_at: str  # ISO 8601 UTC


@dataclass(frozen=True, kw_only=True)
class TerminalRow:
    """One `terminal.list` row; field names and types mirror `TerminalRow` in
    `frontend/src/state/terminalProtocol.ts`."""

    terminal_id: str
    workspace_id: str
    worktree_id: str | None
    agent: str
    label: str
    title: str
    activity: Activity
    failed: bool
    exit_code: int | None
    ended: bool
    created_at: str
    cols: int
    rows: int


def _check_size(cols: int, rows: int) -> None:
    """Matches `winproc._check_size`'s bounds: refuse a size outside 2-500 columns and 1-200
    rows, or a non-`int` cols/rows, with ValueError."""
    if (
        type(cols) is not int
        or type(rows) is not int
        or not (2 <= cols <= 500 and 1 <= rows <= 200)
    ):
        raise ValueError("a terminal size out of bounds")


class _Pump(Protocol):
    """What `LiveTerminal` needs from a `PtyPump` (or a test fake standing in for one)."""

    def start(self) -> None: ...

    def send(self, data: bytes) -> bool: ...

    def resize(self, cols: int, rows: int, *, nudge: bool = False) -> None: ...

    def stop(self) -> None: ...


class LiveTerminal:
    """One running terminal: its pump, output ring and status, as a single `row()`."""

    def __init__(
        self,
        info: TerminalInfo,
        pty: PtyLike,
        *,
        loop: asyncio.AbstractEventLoop,
        cols: int,
        rows: int,
        on_change: Callable[[], None],
        clock: Callable[[], float] = time.monotonic,
        pump: Callable[..., _Pump] = PtyPump,
    ) -> None:
        self._info = info
        self._pty = pty
        self._loop = loop
        self._cols = cols
        self._rows = rows
        self._on_change = on_change
        self._tracker = StatusTracker(agent=info.agent != "shell", clock=clock)
        self._ring = OutputRing()
        self._exit_code: int | None = None
        self._ended = False
        self._released = asyncio.Event()
        self._listeners: list[Callable[[], None]] = []
        self._tick_handle: asyncio.TimerHandle | None = None
        self._poll_handle: asyncio.TimerHandle | None = None
        self._last_row = self.row()
        self._pump = pump(
            pty,
            loop=loop,
            on_output=self._on_output,
            on_exit=self._on_exit,
            on_released=self._on_released,
        )

    def start(self) -> None:
        self._pump.start()

    # --- output ring, by absolute byte offset -----------------------------------------------

    @property
    def start_offset(self) -> int:
        return self._ring.start_offset

    @property
    def end_offset(self) -> int:
        return self._ring.end_offset

    def read_from(self, offset: int, limit: int = FRAME_BYTES) -> tuple[int, bytes]:
        return self._ring.read_from(offset, limit)

    def replay(self) -> bytes:
        return self._ring.replay()

    @property
    def replay_end(self) -> int | None:
        """Where a client's live stream resumes after `replay()`. Read both in the same loop
        turn, with no `await` between them, then stream new output from `read_from(replay_end)`.
        None while a sequence that began before the ring's first byte is still open: then read
        it again on each new output, and stream from the first offset it gives."""
        return self._ring.replay_end

    # --- input ---------------------------------------------------------------------------------

    def send(self, data: bytes) -> bool:
        """Queue `data` as terminal input. False, nothing sent, once this terminal has ended."""
        if self._ended:
            return False
        sent = self._pump.send(data)
        self._tracker.input()
        self._maybe_notify()
        return sent

    def resize(self, cols: int, rows: int, *, nudge: bool = False) -> None:
        """Change the terminal's size. ValueError, nothing queued, outside `_check_size`'s
        bounds."""
        _check_size(cols, rows)
        self._cols = cols
        self._rows = rows
        self._pump.resize(cols, rows, nudge=nudge)
        self._maybe_notify()

    # --- listeners and the row ------------------------------------------------------------------

    def add_listener(self, fn: Callable[[], None]) -> Callable[[], None]:
        """Call `fn()` on every new output chunk from now on. The returned `remove` stops it;
        safe to call more than once."""
        self._listeners.append(fn)

        def remove() -> None:
            if fn in self._listeners:
                self._listeners.remove(fn)

        return remove

    def row(self) -> TerminalRow:
        return TerminalRow(
            terminal_id=self._info.terminal_id,
            workspace_id=self._info.workspace_id,
            worktree_id=self._info.worktree_id,
            agent=self._info.agent,
            label=self._info.label,
            title=display_title(self._tracker.title, self._info.label),
            activity=self._tracker.activity,
            failed=self._tracker.failed,
            exit_code=self._exit_code,
            ended=self._ended,
            created_at=self._info.created_at,
            cols=self._cols,
            rows=self._rows,
        )

    async def end(self) -> None:
        """End the terminal and wait for it to release. `pump.stop()` can block about a second,
        so it runs off the loop; the caller bounds this wait."""
        self._cancel_timers()
        await asyncio.to_thread(self._pump.stop)
        await self._released.wait()

    # --- the pump's callbacks, handed over onto this loop -----------------------------------------

    def _on_output(self, chunk: bytes, scan: Scan, modes: Modes) -> None:
        self._ring.append(chunk, modes, boundary=scan.boundary)
        self._tracker.output(
            len(chunk),
            scan.title,
            scan.status,
            scan.bells,
            scan.prompt,
            scan.command_done,
            scan.ris,
            marks=scan.marks,
        )
        self._reschedule_tick()
        self._ensure_poll()
        for listener in list(self._listeners):
            listener()
        self._maybe_notify()

    def _on_exit(self, code: int | None) -> None:
        self._exit_code = code
        self._ended = True
        self._cancel_timers()
        self._maybe_notify()

    def _on_released(self) -> None:
        self._released.set()

    # --- timers: the QUIET_S decay tick and the foreground poll ---------------------------------

    def _reschedule_tick(self) -> None:
        if self._tick_handle is not None:
            self._tick_handle.cancel()
            self._tick_handle = None
        if self._ended or self._loop.is_closed():
            return  # a chunk that arrives once ended re-arms nothing: _on_exit already cancelled
        delay = self._tracker.next_check()
        if delay is not None:
            self._tick_handle = self._loop.call_later(delay, self._tick)

    def _tick(self) -> None:
        self._tick_handle = None
        if self._ended:
            return
        self._tracker.tick()
        self._reschedule_tick()
        self._maybe_notify()

    def _ensure_poll(self) -> None:
        if (
            self._ended  # ditto: nothing re-arms the poll once ended, either
            or self._poll_handle is not None
            or self._tracker.activity is None
            or self._loop.is_closed()
        ):
            return
        self._poll_handle = self._loop.call_later(FOREGROUND_POLL_S, self._poll_foreground)

    def _poll_foreground(self) -> None:
        self._poll_handle = None
        if self._ended:
            return
        if self._pty.foreground_is_shell():
            self._tracker.program_ended()
            self._maybe_notify()
        self._ensure_poll()

    def _cancel_timers(self) -> None:
        if self._tick_handle is not None:
            self._tick_handle.cancel()
            self._tick_handle = None
        if self._poll_handle is not None:
            self._poll_handle.cancel()
            self._poll_handle = None

    def _maybe_notify(self) -> None:
        row = self.row()
        if row != self._last_row:
            self._last_row = row
            self._on_change()
