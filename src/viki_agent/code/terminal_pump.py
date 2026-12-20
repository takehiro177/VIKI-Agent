"""Run one terminal on three daemon threads that reach the event loop only through
`call_soon_threadsafe`.

The reader feeds each chunk of output to its own `OutputScanner` and hands the chunk, its scan
and the scanner's modes over. A scan that raises does not end the reader: it is logged by type,
a fresh scanner takes over, and the chunk is handed over with an empty scan whose boundary is
the chunk's end, beside the fresh scanner's modes. When the chunk holds the OSC 7501 probe and the
pump was built for an agent tab (`agent=True`), the reader first puts `PROBE_REPLY` at the
front of the input queue, under the same cap as `send`, so the answer goes ahead of queued
input and of anything the loop queues once it sees the chunk. A shell tab never answers: the
probe is then only text a program printed. The writer sends the queued input and size changes
to the terminal in order. The supervisor waits for the shell to exit, hands the exit code over,
ends the terminal (a ConPTY's output reaches its end only then), waits for the reader, stops the
writer, releases the terminal and hands the release over.

A log line names the operation and the exception type, never output, input or a title. A
hand-over schedules a closure, so asyncio's debug-mode log of a failed or slow callback, which
quotes the arguments of the call it ran, has none to quote.
"""

from __future__ import annotations

import asyncio
import collections
import logging
import threading
from collections.abc import Callable
from typing import Protocol

from viki_agent.code.terminal_scan import PROBE_REPLY, Modes, OutputScanner, Scan

INPUT_QUEUE_BYTES = 1 << 20
# What one queued size change counts against INPUT_QUEUE_BYTES, so size changes cannot pile up
# without bound behind a write the terminal is not reading.
RESIZE_COST = 64
READER_JOIN_S = 5.0

_LOGGER = logging.getLogger(__name__)

type _Resize = tuple[int, int, bool]  # cols, rows, nudge


def _cost(item: bytes | _Resize) -> int:
    """What `item` counts against INPUT_QUEUE_BYTES while it is queued."""
    return len(item) if isinstance(item, bytes) else RESIZE_COST


class PtyLike(Protocol):
    """What `winproc.Pty` offers on every platform."""

    @property
    def pid(self) -> int: ...

    def read(self, size: int = 65536) -> bytes: ...

    def write(self, data: bytes) -> None: ...

    def resize(self, cols: int, rows: int) -> None: ...

    def nudge(self) -> None: ...

    def foreground_is_shell(self) -> bool: ...

    def wait(self, timeout: float | None) -> int | None: ...

    def terminate(self) -> None: ...

    def release(self) -> None: ...


class PtyPump:
    """Moves one terminal's output to the loop and its input to the terminal. `on_output`,
    `on_exit` and `on_released` run on `loop`; `send`, `resize` and `stop` may be called from any
    thread. `agent` marks a tab running a coding-agent program: only then is the probe answered."""

    def __init__(
        self,
        pty: PtyLike,
        *,
        loop: asyncio.AbstractEventLoop,
        on_output: Callable[[bytes, Scan, Modes], None],
        on_exit: Callable[[int | None], None],
        on_released: Callable[[], None],
        agent: bool = False,
    ) -> None:
        self._pty = pty
        self._agent = agent
        self._loop = loop
        self._on_output = on_output
        self._on_exit = on_exit
        self._on_released = on_released
        self._ready = threading.Condition()  # guards the queue, `_queued` and `_stopped`
        self._queue: collections.deque[bytes | _Resize] = collections.deque()
        self._queued = 0  # the input bytes in the queue
        self._stopped = False
        self._reader = threading.Thread(target=self._read, name="viki-terminal-reader", daemon=True)
        self._writer = threading.Thread(
            target=self._write, name="viki-terminal-writer", daemon=True
        )
        self._supervisor = threading.Thread(
            target=self._supervise, name="viki-terminal-supervisor", daemon=True
        )

    def start(self) -> None:
        """Start the threads, the supervisor last: it joins the reader."""
        self._reader.start()
        self._writer.start()
        self._supervisor.start()

    def send(self, data: bytes) -> bool:
        """Queue `data` as the terminal's input. False, with nothing queued, once the writer has
        stopped or when the queued input would pass INPUT_QUEUE_BYTES."""
        return self._put(data)

    def resize(self, cols: int, rows: int, *, nudge: bool = False) -> None:
        """Queue a size change in its place among the queued input; with `nudge`, the writer
        nudges the terminal after it, so a full-screen program redraws. It counts RESIZE_COST
        against INPUT_QUEUE_BYTES and is dropped once the writer has stopped or the queue is
        full."""
        self._put((cols, rows, nudge))

    def stop(self) -> None:
        """End the terminal; the supervisor hands the exit over and releases it. `terminate`
        runs on the calling thread. Idempotent, as `terminate` is."""
        self._pty.terminate()

    def _put(self, item: bytes | _Resize, *, front: bool = False) -> bool:
        size = _cost(item)
        with self._ready:
            # ponytail: input that would pass the cap is dropped whole; queue the part that fits
            # if a refused paste should land in part.
            if self._stopped or self._queued + size > INPUT_QUEUE_BYTES:
                return False
            if front:
                self._queue.appendleft(item)
            else:
                self._queue.append(item)
            self._queued += size
            self._ready.notify()
        return True

    def _hand_over[*Ts](self, callback: Callable[[*Ts], None], *args: *Ts) -> bool:
        """Run `callback(*args)` on the loop; False once the loop has closed."""
        try:
            self._loop.call_soon_threadsafe(lambda: callback(*args))
        except RuntimeError:  # the loop has closed
            return False
        return True

    def _read(self) -> None:
        scanner = OutputScanner()
        offset = 0
        try:
            while chunk := self._pty.read():
                try:
                    scan = scanner.feed(chunk, offset)
                except Exception as exc:  # a scanner bug must not stop this terminal's output
                    _LOGGER.warning("terminal: scan failed (%s)", type(exc).__name__)
                    scanner = OutputScanner()
                    scan = Scan(boundary=offset + len(chunk))
                offset += len(chunk)
                if scan.probe and self._agent:
                    self._put(PROBE_REPLY, front=True)
                if not self._hand_over(self._on_output, chunk, scan, scanner.modes()):
                    return
        except OSError as exc:
            _LOGGER.warning("terminal: read failed (%s)", type(exc).__name__)

    def _write(self) -> None:
        while True:
            with self._ready:
                self._ready.wait_for(lambda: self._queue or self._stopped)
                if self._stopped:
                    return
                item = self._queue.popleft()
                self._queued -= _cost(item)
            try:
                if isinstance(item, bytes):
                    self._pty.write(item)
                else:
                    cols, rows, nudge = item
                    self._pty.resize(cols, rows)
                    if nudge:
                        self._pty.nudge()
            except OSError as exc:
                operation = "write" if isinstance(item, bytes) else "resize"
                _LOGGER.warning("terminal: %s failed (%s)", operation, type(exc).__name__)
                self._stop_writer()
                return

    def _stop_writer(self) -> None:
        """Stop the writer and refuse input from now on; queued input is dropped."""
        with self._ready:
            self._stopped = True
            self._queue.clear()
            self._queued = 0
            self._ready.notify()

    def _supervise(self) -> None:
        code: int | None = None
        try:
            code = self._pty.wait(None)
        except OSError as exc:
            _LOGGER.warning("terminal: wait failed (%s)", type(exc).__name__)
        self._hand_over(self._on_exit, code)
        # A ConPTY keeps its output open after the shell exits, until the terminal is ended.
        try:
            self._pty.terminate()
        except OSError as exc:
            _LOGGER.warning("terminal: terminate failed (%s)", type(exc).__name__)
        self._reader.join(READER_JOIN_S)
        if self._reader.is_alive():
            _LOGGER.warning("terminal: reader join timed out")
        self._stop_writer()
        try:
            self._pty.release()
        except OSError as exc:
            _LOGGER.warning("terminal: release failed (%s)", type(exc).__name__)
        self._hand_over(self._on_released)
