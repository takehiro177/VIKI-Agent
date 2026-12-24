"""The terminal pump on real threads with a scripted terminal. As with a ConPTY, the fake's `read`
returns b"" only once it is terminated, and its `wait` returns once the shell exits or is
terminated. Every wait on the pump's threads is bounded by `HANG_GUARD_S`."""

from __future__ import annotations

import asyncio
import errno
import logging
import queue
import threading
from collections.abc import AsyncIterator, Callable

import pytest

from viki_agent import winproc
from viki_agent.code import terminal_pump
from viki_agent.code.terminal_pump import INPUT_QUEUE_BYTES, RESIZE_COST, PtyLike, PtyPump
from viki_agent.code.terminal_scan import PROBE_REPLY, Modes, OutputScanner, Scan

HANG_GUARD_S = 30.0
NAMES = ["viki-terminal-reader", "viki-terminal-supervisor", "viki-terminal-writer"]

# pyright checks `winproc.Pty` against the protocol on each platform it checks.
_REAL_PTY: type[PtyLike] = winproc.Pty


class FakePty:
    """A scripted terminal. `read` returns what the test puts in `output`, in order, and raises
    an OSError put there; `write` records its call, then waits for `gate`; `release` first makes
    a round trip through the loop, so whatever was handed over before it has run."""

    pid = 4242

    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop
        self.output: queue.SimpleQueue[bytes | OSError] = queue.SimpleQueue()
        self.calls: list[tuple[object, ...]] = []  # write, resize and nudge, in order
        self.reads = 0
        self.terminated = 0
        self.released = 0
        self.code: int | None = None
        self.write_error: OSError | None = None
        self.gate = threading.Event()
        self.gate.set()
        self.changed = threading.Condition()
        self._exited = threading.Event()

    def until(self, check: Callable[[], object]) -> None:
        """Block the caller, the test's loop included, until `check()` holds."""
        with self.changed:
            assert self.changed.wait_for(check, HANG_GUARD_S)

    def _record(self, *call: object) -> None:
        with self.changed:
            self.calls.append(call)
            self.changed.notify_all()

    def read(self, size: int = 65536) -> bytes:
        with self.changed:
            self.reads += 1
            self.changed.notify_all()
        item = self.output.get()
        if isinstance(item, OSError):
            raise item
        return item

    def write(self, data: bytes) -> None:
        self._record("write", data)
        self.gate.wait()
        if self.write_error is not None:
            raise self.write_error

    def resize(self, cols: int, rows: int) -> None:
        self._record("resize", cols, rows)

    def nudge(self) -> None:
        self._record("nudge")

    def foreground_is_shell(self) -> bool:
        return True

    def exit(self, code: int) -> None:
        """The shell exits; its output stays open until the terminal is terminated."""
        self.code = code
        self._exited.set()

    def wait(self, timeout: float | None) -> int | None:
        return self.code if self._exited.wait(timeout) else None

    def terminate(self) -> None:
        with self.changed:
            self.terminated += 1
            if self.terminated > 1:
                return
        if self.code is None:
            self.code = 1  # the exit code a terminated Job leaves
        self._exited.set()
        self.output.put(b"")

    def release(self) -> None:
        asyncio.run_coroutine_threadsafe(asyncio.sleep(0), self.loop).result(HANG_GUARD_S)
        with self.changed:
            self.released += 1
            self.changed.notify_all()


class Rig:
    """A started pump on the test's loop, and what its callbacks saw."""

    def __init__(self, loop: asyncio.AbstractEventLoop, *, agent: bool = True) -> None:
        self.fake = FakePty(loop)
        self.outputs: list[tuple[bytes, Scan, Modes]] = []
        self.events: list[tuple[str, int | None]] = []
        self.output_error: Exception | None = None
        self.changed = asyncio.Event()
        self.pump = PtyPump(
            self.fake,
            loop=loop,
            on_output=self._output,
            on_exit=lambda code: self._event("exit", code),
            on_released=lambda: self._event("released", self.fake.released),
            agent=agent,
        )
        before = set(threading.enumerate())
        self.pump.start()
        self.threads = [
            t
            for t in threading.enumerate()
            if t not in before and t.name.startswith("viki-terminal-")
        ]

    def _output(self, chunk: bytes, scan: Scan, modes: Modes) -> None:
        self.outputs.append((chunk, scan, modes))
        self.changed.set()
        if self.output_error is not None:
            raise self.output_error

    def _event(self, name: str, value: int | None) -> None:
        self.events.append((name, value))
        self.changed.set()

    async def until(self, check: Callable[[], bool]) -> None:
        """Run the loop until `check()` holds."""
        async with asyncio.timeout(HANG_GUARD_S):
            while not check():
                self.changed.clear()
                await self.changed.wait()

    async def join(self) -> None:
        """Wait for the pump's threads, with the loop free for the fake's `release`."""
        for thread in self.threads:
            await asyncio.to_thread(thread.join, HANG_GUARD_S)


@pytest.fixture
async def rig() -> AsyncIterator[Rig]:
    rig = Rig(asyncio.get_running_loop())
    yield rig
    rig.fake.gate.set()
    rig.pump.stop()
    await rig.join()


async def test_a_probe_reply_is_written_first_before_on_output_sees_its_chunk(rig: Rig) -> None:
    fake, pump = rig.fake, rig.pump
    fake.gate.clear()
    assert pump.send(b"held")
    fake.until(lambda: len(fake.calls) == 1)  # the writer holds the first input
    assert pump.send(b"queued")
    chunk = b"a\x1b]7501;?\x07b"
    fake.output.put(chunk)
    fake.until(lambda: fake.reads == 2)  # the reader handed the chunk over and reads again
    fake.gate.set()
    fake.until(lambda: len(fake.calls) == 3)
    # Each wait above held this test's loop, so on_output has not run yet.
    assert rig.outputs == []
    assert fake.calls == [("write", b"held"), ("write", PROBE_REPLY), ("write", b"queued")]
    await rig.until(lambda: len(rig.outputs) == 1)
    assert rig.outputs[0][:2] == (chunk, Scan(probe=True, boundary=len(chunk)))


async def test_a_shell_tab_never_answers_a_printed_probe() -> None:
    rig = Rig(asyncio.get_running_loop(), agent=False)
    try:
        fake = rig.fake
        # What `cat notes.txt` prints when the file holds three probes: text, not a program asking.
        chunk = b"notes\r\n" + b"\x1b]7501;?\x07" * 3 + b"end\r\n"
        fake.output.put(chunk)
        fake.until(lambda: fake.reads == 2)  # the reader handed the chunk over and reads again
        await rig.until(lambda: len(rig.outputs) == 1)
        assert rig.outputs[0][1].probe is True  # still scanned, so the window is told as before
        assert rig.pump.send(b"x")  # a later write reaches the terminal, and nothing came first
        fake.until(lambda: len(fake.calls) == 1)
        assert fake.calls == [("write", b"x")]
    finally:
        rig.fake.gate.set()
        rig.pump.stop()
        await rig.join()


async def test_inputs_and_resizes_reach_the_terminal_in_order(rig: Rig) -> None:
    fake, pump = rig.fake, rig.pump
    assert pump.send(b"a")
    pump.resize(80, 24)
    assert pump.send(b"b")
    pump.resize(100, 30, nudge=True)
    assert pump.send(b"c")
    fake.until(lambda: len(fake.calls) == 6)
    assert fake.calls == [
        ("write", b"a"),
        ("resize", 80, 24),
        ("write", b"b"),
        ("resize", 100, 30),
        ("nudge",),
        ("write", b"c"),
    ]


async def test_input_that_would_pass_the_queue_cap_is_refused_whole(rig: Rig) -> None:
    fake, pump = rig.fake, rig.pump
    big = b"a" * (INPUT_QUEUE_BYTES - 1)
    fake.gate.clear()
    assert pump.send(b"held")
    fake.until(lambda: len(fake.calls) == 1)  # off the queue, so it no longer counts
    assert pump.send(big)
    assert not pump.send(b"bb")
    assert pump.send(b"c")
    assert not pump.send(b"d")
    fake.gate.set()
    fake.until(lambda: len(fake.calls) == 3)
    assert fake.calls == [("write", b"held"), ("write", big), ("write", b"c")]


async def test_size_changes_queued_behind_a_blocked_write_count_against_the_cap(rig: Rig) -> None:
    fake, pump = rig.fake, rig.pump
    fake.gate.clear()
    assert pump.send(b"held")
    fake.until(lambda: len(fake.calls) == 1)  # off the queue, so it no longer counts
    for _ in range(INPUT_QUEUE_BYTES // RESIZE_COST):
        pump.resize(80, 24)
    assert not pump.send(b"x")  # the queued size changes fill the cap
    fake.gate.set()
    fake.until(lambda: len(fake.calls) == 1 + INPUT_QUEUE_BYTES // RESIZE_COST)
    assert pump.send(b"x")  # each one gave its share back as the writer took it
    fake.until(lambda: fake.calls[-1] == ("write", b"x"))


async def test_stop_while_the_reader_blocks_ends_every_thread_and_releases_once(rig: Rig) -> None:
    fake, pump = rig.fake, rig.pump
    assert sorted(t.name for t in rig.threads) == NAMES
    assert all(t.daemon for t in rig.threads)
    fake.until(lambda: fake.reads == 1)  # the reader waits on the terminal
    pump.stop()
    await rig.join()
    assert [t.name for t in rig.threads if t.is_alive()] == []
    pump.stop()
    await rig.until(lambda: len(rig.events) == 2)
    assert rig.events == [("exit", 1), ("released", 1)]
    assert fake.released == 1
    assert not pump.send(b"late")


@pytest.mark.parametrize("operation", ["terminate", "release"])
async def test_cleanup_io_error_does_not_strand_the_writer_or_the_waiter(
    rig: Rig, operation: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    finish = getattr(rig.fake, operation)

    def fail() -> None:
        finish()
        raise OSError("private terminal detail")

    with monkeypatch.context() as patch:
        patch.setattr(rig.fake, operation, fail)
        rig.fake.exit(0)
        supervisor = next(t for t in rig.threads if t.name == "viki-terminal-supervisor")
        await asyncio.to_thread(supervisor.join, HANG_GUARD_S)
        assert not supervisor.is_alive()
        assert rig.fake.released == 1
        assert not rig.pump.send(b"after exit")
        await rig.until(lambda: len(rig.events) == 2)
    assert rig.events == [("exit", 0), ("released", 1)]
    assert f"{operation} failed (OSError)" in caplog.text
    assert "private terminal detail" not in caplog.text


async def test_the_exit_is_handed_over_before_the_release(rig: Rig) -> None:
    fake = rig.fake
    fake.output.put(b"abc")
    fake.output.put(b"\x1b[?1049h")
    await rig.until(lambda: len(rig.outputs) == 2)
    assert rig.outputs[1][2].alt_since == 3  # the reader's own running offset
    fake.exit(0)
    await rig.until(lambda: len(rig.events) == 2)
    assert rig.events == [("exit", 0), ("released", 1)]  # released before on_released ran
    assert fake.terminated == 1  # what ends a ConPTY's output after its shell exits


async def test_logs_hold_no_output_input_or_title(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    asyncio.get_running_loop().set_debug(True)  # asyncio quotes a callback's arguments only then
    fake, pump = rig.fake, rig.pump
    rig.output_error = LookupError("on_output failed")
    fake.write_error = OSError(errno.EIO, "input-secret")
    fake.output.put(b"\x1b]0;title-secret\x07output-secret")
    fake.output.put(OSError(errno.EIO, "output-secret"))
    assert pump.send(b"input-secret")
    await rig.until(lambda: len(rig.outputs) == 1)
    pump.stop()
    await rig.join()
    await rig.until(lambda: len(rig.events) == 2)
    ours = [r for r in caplog.records if r.name == "viki_agent.code.terminal_pump"]
    assert sorted(r.getMessage() for r in ours) == [
        "terminal: read failed (OSError)",
        "terminal: write failed (OSError)",
    ]
    assert [r.exc_info for r in ours] == [None, None]
    assert "Exception in callback" in caplog.text  # asyncio logged on_output's failure
    for secret in ("title-secret", "output-secret", "input-secret"):
        assert secret not in caplog.text


async def test_a_scan_that_raises_is_logged_by_type_and_a_fresh_scanner_takes_over(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    made: list[OutputScanner] = []

    class FailsFirst(OutputScanner):
        """The reader's first scanner raises on its feed; the ones after it scan normally."""

        def __init__(self) -> None:
            super().__init__()
            made.append(self)

        def feed(self, chunk: bytes, offset: int) -> Scan:
            if self is made[0]:
                raise ValueError("scan-secret")
            return super().feed(chunk, offset)

    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(terminal_pump, "OutputScanner", FailsFirst)
    rig = Rig(asyncio.get_running_loop())
    first, second = b"\x1b[?1004h\x1b]0;title-secret\x07output-secret", b"\x1b]0;next\x07"
    try:
        rig.fake.output.put(first)
        rig.fake.output.put(second)
        await rig.until(lambda: len(rig.outputs) == 2)
    finally:
        rig.pump.stop()
        await rig.join()
    assert rig.outputs == [
        (first, Scan(boundary=len(first)), Modes()),
        (second, Scan(title="next", boundary=len(first) + len(second)), Modes()),
    ]
    assert len(made) == 2
    ours = [r for r in caplog.records if r.name == "viki_agent.code.terminal_pump"]
    assert [(r.getMessage(), r.exc_info) for r in ours] == [
        ("terminal: scan failed (ValueError)", None)
    ]
    for secret in ("scan-secret", "title-secret", "output-secret"):
        assert secret not in caplog.text
