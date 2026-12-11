"""Tests for `terminal_live.LiveTerminal`, with a fake pump (`FakePump`, matching `PtyPump`'s
constructor and call contract), an injected `_Clock`, and the socket tests' `FakeLoop` in place
of the loop's `call_later`, so a test fires the QUIET_S tick and the foreground poll itself, with
no wait."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable

import pytest

from tests.workspace_code.test_terminal_socket import FakeLoop
from viki_agent.code import terminal_live, terminal_status
from viki_agent.code.terminal_live import LiveTerminal, TerminalInfo, TerminalRow
from viki_agent.code.terminal_pump import PtyLike
from viki_agent.code.terminal_ring import RING_BYTES
from viki_agent.code.terminal_scan import Modes, Scan, fixup

HANG_GUARD_S = 30.0


class FakePty:
    """Satisfies `PtyLike`. `LiveTerminal` calls only `foreground_is_shell` on it directly; the
    rest exist for the protocol and are never exercised here."""

    pid = 777

    def __init__(self) -> None:
        self.in_foreground = False

    def read(self, size: int = 65536) -> bytes:
        return b""

    def write(self, data: bytes) -> None:
        pass

    def resize(self, cols: int, rows: int) -> None:
        pass

    def nudge(self) -> None:
        pass

    def foreground_is_shell(self) -> bool:
        return self.in_foreground

    def wait(self, timeout: float | None) -> int | None:
        return None

    def terminate(self) -> None:
        pass

    def release(self) -> None:
        pass


class FakePump:
    """Stands in for `PtyPump`: records what `LiveTerminal` sent it, and lets a test fire its
    callbacks directly, as if the real pump had seen output, an exit or a release. With
    `auto_fire=False`, `stop()` only records the call, so a test can fire `on_exit`/`on_released`
    itself, at whatever moment it wants relative to a racing `on_output`."""

    def __init__(
        self,
        pty: PtyLike,
        *,
        loop: asyncio.AbstractEventLoop,
        on_output: Callable[[bytes, Scan, Modes], None],
        on_exit: Callable[[int | None], None],
        on_released: Callable[[], None],
        auto_fire: bool = True,
    ) -> None:
        self.pty = pty
        self.loop = loop
        self.on_output = on_output
        self.on_exit = on_exit
        self.on_released = on_released
        self.auto_fire = auto_fire
        self.started = False
        self.sent: list[bytes] = []
        self.resizes: list[tuple[int, int, bool]] = []
        self.stopped = 0
        self.stop_called = threading.Event()

    def start(self) -> None:
        self.started = True

    def send(self, data: bytes) -> bool:
        self.sent.append(data)
        return True

    def resize(self, cols: int, rows: int, *, nudge: bool = False) -> None:
        self.resizes.append((cols, rows, nudge))

    def stop(self) -> None:
        self.stopped += 1
        if self.stopped == 1 and self.auto_fire:
            self.loop.call_soon_threadsafe(self.on_exit, 0)
            self.loop.call_soon_threadsafe(self.on_released)
        self.stop_called.set()


def _timers(monkeypatch: pytest.MonkeyPatch) -> FakeLoop:
    """A `FakeLoop` in place of the running loop's `call_later`, which `LiveTerminal` arms its
    QUIET_S tick and its foreground poll with: a test fires them itself."""
    timers = FakeLoop()
    monkeypatch.setattr(asyncio.get_running_loop(), "call_later", timers.call_later)
    return timers


class _Clock:
    """A settable fake clock: `StatusTracker` reads `__call__` for "now"; tests move it with
    `advance`. It never moves on its own."""

    def __init__(self, start: float = 1000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _info() -> TerminalInfo:
    return TerminalInfo(
        terminal_id="11111111-1111-1111-1111-111111111111",
        workspace_id="22222222-2222-2222-2222-222222222222",
        worktree_id=None,
        agent="claude",
        label="Claude",
        created_at="2026-11-28T00:00:00Z",
    )


def _rig(
    clock: Callable[[], float],
    *,
    cols: int = 80,
    rows: int = 24,
    auto_fire: bool = True,
) -> tuple[LiveTerminal, FakePump, FakePty, list[None]]:
    """A `LiveTerminal` on the running loop, over a `FakePty` and a captured `FakePump`, plus the
    list its `on_change` appends to."""
    loop = asyncio.get_running_loop()
    pty = FakePty()
    changes: list[None] = []
    pumps: list[FakePump] = []

    def factory(
        pty_arg: PtyLike,
        *,
        loop: asyncio.AbstractEventLoop,
        on_output: Callable[[bytes, Scan, Modes], None],
        on_exit: Callable[[int | None], None],
        on_released: Callable[[], None],
    ) -> FakePump:
        made = FakePump(
            pty_arg,
            loop=loop,
            on_output=on_output,
            on_exit=on_exit,
            on_released=on_released,
            auto_fire=auto_fire,
        )
        pumps.append(made)
        return made

    live = LiveTerminal(
        _info(),
        pty,
        loop=loop,
        cols=cols,
        rows=rows,
        on_change=lambda: changes.append(None),
        clock=clock,
        pump=factory,
    )
    return live, pumps[0], pty, changes


# ---- row() and start() --------------------------------------------------------------------------


async def test_row_reflects_info_and_starts_with_no_verdict() -> None:
    live, _pump, _pty, _changes = _rig(_Clock())
    assert live.row() == TerminalRow(
        terminal_id="11111111-1111-1111-1111-111111111111",
        workspace_id="22222222-2222-2222-2222-222222222222",
        worktree_id=None,
        agent="claude",
        label="Claude",
        title="Claude",  # display_title falls back to label: the tracker has no title yet
        activity=None,
        failed=False,
        exit_code=None,
        ended=False,
        created_at="2026-11-28T00:00:00Z",
        cols=80,
        rows=24,
    )


async def test_the_scans_marks_decide_failed_not_its_flags() -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    chunk = b"x"
    # A failed command, its prompt, then a second prompt in one read: the stream order clears
    # `failed`; the flags alone (done, then prompt) would keep it.
    scan = Scan(
        prompt=True,
        command_done=1,
        marks=("f", "a", "a"),
        boundary=live.end_offset + len(chunk),
    )
    pump.on_output(chunk, scan, Modes())
    assert live.row().failed is False


async def test_start_starts_the_pump() -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    live.start()
    assert pump.started is True


# ---- output: the ring and the listeners, independent of a row change --------------------------


async def test_plain_output_feeds_the_ring_and_listeners_with_no_row_change() -> None:
    live, pump, _pty, changes = _rig(_Clock())
    heard: list[None] = []
    live.add_listener(lambda: heard.append(None))
    chunk = b"hello"
    pump.on_output(chunk, Scan(boundary=live.end_offset + len(chunk)), Modes())
    assert (live.start_offset, live.end_offset) == (0, 5)
    assert live.read_from(0, 1024) == (0, b"hello")
    assert heard == [None]
    assert changes == []  # title/activity/failed/exit_code/ended/cols/rows: none of it moved


async def test_replay_delegates_to_the_ring() -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    chunk = b"hi\n"
    pump.on_output(chunk, Scan(boundary=live.end_offset + len(chunk)), Modes())  # fully parsed
    assert live.replay().startswith(b"hi\n")


async def test_replay_end_tracks_the_scanners_boundary_not_the_chunk_end() -> None:
    """R3fA (terminal_scan/terminal_ring, done): a chunk that ends mid-sequence reports a
    `boundary` short of its own end, and `OutputRing` -- hence `LiveTerminal` -- must not replay
    or resume past it."""
    live, pump, _pty, _changes = _rig(_Clock())
    first = b"hello \x1b[38;5;12"  # ends mid-CSI: boundary stays at the ESC, offset 6
    pump.on_output(first, Scan(boundary=6), Modes())
    assert live.replay() == b"hello " + fixup(Modes())
    assert live.replay_end == 6
    assert live.read_from(live.replay_end, 1024) == (6, b"\x1b[38;5;12")

    second = b"3mworld"  # completes the CSI (SGR, left alone) and "world": fully parsed through
    pump.on_output(second, Scan(boundary=live.end_offset + len(second)), Modes())
    assert live.replay_end == live.end_offset


async def test_replay_end_is_none_while_a_sequence_older_than_the_ring_is_open() -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    copy = b"\x1b]52;c;" + b"QUJD" * (RING_BYTES // 4)  # longer than the ring, still open
    pump.on_output(copy, Scan(boundary=0), Modes())
    assert live.start_offset > 0
    assert live.replay_end is None
    assert live.replay() == fixup(Modes())
    end = b"\x07$ "  # the copy ends: fully parsed through
    pump.on_output(end, Scan(boundary=live.end_offset + len(end)), Modes())
    assert live.replay_end == live.end_offset


# ---- activity, and its QUIET_S debounce through the real call_later ---------------------------


async def test_activity_from_a_claude_title_glyph_decays_to_idle_through_call_later(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    timers = _timers(monkeypatch)
    clock = _Clock()
    live, pump, _pty, changes = _rig(clock)
    chunk = b"x"  # Claude Code's glyph; a stand-in, fully parsed
    pump.on_output(
        chunk, Scan(title="✦ compacting", boundary=live.end_offset + len(chunk)), Modes()
    )
    assert (live.row().activity, live.row().title) == ("working", "compacting")
    assert len(changes) == 1
    assert terminal_status.QUIET_S in timers.delays()
    clock.advance(terminal_status.QUIET_S)  # the QUIET_S window has passed, on the tracker's clock
    timers.fire()
    assert live.row().activity == "idle"
    assert live.row().title == "compacting"  # the decay clears activity, not the title
    assert len(changes) == 2


async def test_program_ended_from_the_foreground_poll(monkeypatch: pytest.MonkeyPatch) -> None:
    timers = _timers(monkeypatch)
    live, pump, pty, changes = _rig(_Clock())
    pty.in_foreground = True  # the child program has already exited by the time we poll
    chunk = b"x"  # fully parsed
    pump.on_output(
        chunk, Scan(status=("state=working",), boundary=live.end_offset + len(chunk)), Modes()
    )
    assert live.row().activity == "working"
    assert terminal_live.FOREGROUND_POLL_S in timers.delays()
    before = len(changes)
    timers.fire()
    assert live.row().activity is None
    assert len(changes) > before


# ---- once ended, late output re-arms neither timer (F1 fix round 1) ---------------------------


async def test_late_output_after_on_exit_arms_no_timer(monkeypatch: pytest.MonkeyPatch) -> None:
    loop = asyncio.get_running_loop()
    scheduled: list[float] = []
    original_call_later = loop.call_later

    def counting_call_later(delay: float, callback: Callable[[], object]) -> asyncio.TimerHandle:
        scheduled.append(delay)
        return original_call_later(delay, callback)

    monkeypatch.setattr(loop, "call_later", counting_call_later)
    live, pump, _pty, _changes = _rig(_Clock())
    heard: list[None] = []
    live.add_listener(lambda: heard.append(None))

    pump.on_exit(0)  # the terminal has already ended
    assert live.row().ended is True
    before = len(scheduled)

    # ClosePseudoConsole's final frame on Windows, or a buffered-output race on POSIX, can still
    # hand a chunk over after on_exit; it carries a working-looking title, which would have armed
    # both the tick and the foreground poll.
    chunk = b"final frame"  # fully parsed
    pump.on_output(
        chunk, Scan(title="✦ still going", boundary=live.end_offset + len(chunk)), Modes()
    )

    assert scheduled[before:] == []  # neither _reschedule_tick nor _ensure_poll armed anything
    assert heard == [None]  # the listener still ran
    assert live.read_from(0, 1024)[1] == b"final frame"  # still reached the ring


async def test_output_racing_end_leaves_nothing_armed_after_on_exit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    timers = _timers(monkeypatch)
    live, pump, _pty, _changes = _rig(_Clock(), auto_fire=False)
    chunk = b"x"
    pump.on_output(
        chunk, Scan(title="✦ doing work", boundary=live.end_offset + len(chunk)), Modes()
    )
    assert live.row().activity == "working"

    end_task = asyncio.ensure_future(live.end())
    assert await asyncio.to_thread(pump.stop_called.wait, HANG_GUARD_S)  # end() called stop
    assert pump.stopped == 1
    assert live.row().ended is False  # on_exit has not run yet: this chunk may legitimately re-arm
    chunk = b"racing before exit"
    pump.on_output(
        chunk, Scan(title="✦ still going", boundary=live.end_offset + len(chunk)), Modes()
    )

    pump.on_exit(0)  # _ended is True from here on; _on_exit already cancelled both timers
    # A further chunk right around on_exit -- the reader thread's own call_soon_threadsafe can
    # land after the supervisor's -- must not re-arm anything either.
    chunk = b"final frame after exit"
    pump.on_output(
        chunk, Scan(title="✦ still going", boundary=live.end_offset + len(chunk)), Modes()
    )
    pump.on_released()
    await end_task

    assert live.row().ended is True
    assert timers.delays() == []  # every timer armed was cancelled: nothing is left to fire


# ---- send: refused once ended ------------------------------------------------------------------


async def test_send_forwards_to_the_pump_until_ended_then_is_refused() -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    assert live.send(b"echo hi") is True
    assert pump.sent == [b"echo hi"]
    await live.end()
    assert live.row().ended is True
    assert live.send(b"too late") is False
    assert pump.sent == [b"echo hi"]  # never reached the pump once ended


# ---- resize: P1's bounds, checked before queueing ----------------------------------------------


async def test_resize_updates_the_row_and_the_pump() -> None:
    live, pump, _pty, changes = _rig(_Clock())
    before = len(changes)
    live.resize(100, 30, nudge=True)
    assert (live.row().cols, live.row().rows) == (100, 30)
    assert pump.resizes == [(100, 30, True)]
    assert len(changes) > before


@pytest.mark.parametrize(("cols", "rows"), [(1, 24), (501, 24), (80, 0), (80, 201)])
async def test_resize_rejects_sizes_outside_the_bounds(cols: int, rows: int) -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    with pytest.raises(ValueError):
        live.resize(cols, rows)
    assert pump.resizes == []


# ---- listeners: add and remove -----------------------------------------------------------------


async def test_add_listener_fires_on_output_and_remove_stops_it() -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    heard: list[None] = []
    remove = live.add_listener(lambda: heard.append(None))
    pump.on_output(b"a", Scan(boundary=live.end_offset + 1), Modes())
    assert heard == [None]
    remove()
    pump.on_output(b"b", Scan(boundary=live.end_offset + 1), Modes())
    assert heard == [None]


# ---- end(): waits for released, and the row then shows ended -----------------------------------


async def test_end_returns_once_released_and_the_row_shows_ended() -> None:
    live, pump, _pty, _changes = _rig(_Clock())
    await live.end()
    assert pump.stopped == 1
    row = live.row()
    assert (row.ended, row.exit_code) == (True, 0)
