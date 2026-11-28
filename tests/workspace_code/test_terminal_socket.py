"""Tests for `terminal_socket.TerminalSocket` over a fake `TerminalService` (`FakeService`), fake
live terminals (`FakeLive`: a bounded byte ring by absolute offset, with a `replay_end`) and a
fake timer loop (`FakeLoop`), so the `terminal.list` coalescing is proven without a real wait."""

from __future__ import annotations

import asyncio
import base64
import dataclasses
import logging
import uuid
from collections.abc import Callable
from typing import Any

import pytest

from viki_agent.code import terminal_socket
from viki_agent.code.terminal_live import FRAME_BYTES, TerminalRow
from viki_agent.code.terminal_socket import (
    LIST_INTERVAL_S,
    MAX_PENDING,
    SOCKET_WINDOW_BYTES,
    WINDOW_BYTES,
    TerminalSocket,
)
from viki_agent.code.terminals import TerminalError

GENERATION = "33333333-3333-3333-3333-333333333333"
WORKSPACE = "22222222-2222-2222-2222-222222222222"
REPLAY = b"\x1b[?25h"  # what FakeLive.replay() starts with unless a test empties it
CHUNK = bytes(range(256)) * 256  # 64 KiB, one full read of a terminal's output
START = {"workspace_id": WORKSPACE, "worktree_id": None, "agent": "shell", "cols": 80, "rows": 24}
AGENTS: list[dict[str, str | bool]] = [
    {"id": "claude", "label": "Claude", "url": "https://example.com/claude", "installed": True}
]


def _id() -> str:
    return str(uuid.uuid4())


def _row(terminal_id: str, *, title: str = "Shell") -> TerminalRow:
    return TerminalRow(
        terminal_id=terminal_id,
        workspace_id=WORKSPACE,
        worktree_id=None,
        agent="shell",
        label="Shell",
        title=title,
        activity=None,
        failed=False,
        exit_code=None,
        ended=False,
        created_at="2026-11-28T00:00:00Z",
        cols=80,
        rows=24,
    )


class FakeLive:
    """Stands in for `LiveTerminal`: the last `capacity` bytes of output, by absolute offset.
    `replay()` is `prefix` plus the kept bytes up to `replay_end`, which stops `held` bytes short
    of the end, as the real replay stops before a sequence its scanner still holds. Once that
    is before the first kept byte, as while a sequence older than the ring is still open,
    `replay_end` is None and `replay()` is `prefix` alone."""

    def __init__(self, capacity: int) -> None:
        self.capacity = capacity
        self.buf = bytearray()
        self.start_offset = 0
        self.held = 0
        self.prefix = REPLAY
        self.listeners: list[Callable[[], None]] = []
        self.sent: list[bytes] = []
        self.resizes: list[tuple[int, int, bool]] = []

    @property
    def end_offset(self) -> int:
        return self.start_offset + len(self.buf)

    @property
    def replay_end(self) -> int | None:
        boundary = self.end_offset - self.held
        return boundary if boundary >= self.start_offset else None

    def replay(self) -> bytes:
        end = self.replay_end
        return self.prefix + (b"" if end is None else bytes(self.buf[: end - self.start_offset]))

    def read_from(self, offset: int, limit: int = FRAME_BYTES) -> tuple[int, bytes]:
        start = max(offset, self.start_offset)
        rel = start - self.start_offset
        return start, bytes(self.buf[rel : rel + limit])

    def add_listener(self, fn: Callable[[], None]) -> Callable[[], None]:
        self.listeners.append(fn)

        def remove() -> None:
            if fn in self.listeners:
                self.listeners.remove(fn)

        return remove

    def send(self, data: bytes) -> bool:
        self.sent.append(data)
        return True

    def resize(self, cols: int, rows: int, *, nudge: bool = False) -> None:
        self.resizes.append((cols, rows, nudge))

    def emit(self, data: bytes) -> None:
        """New output, as the pump hands it over: into the ring, then to every listener."""
        self.buf.extend(data)
        overrun = len(self.buf) - self.capacity
        if overrun > 0:
            del self.buf[:overrun]
            self.start_offset += overrun
        for fn in list(self.listeners):
            fn()


class FakeService:
    """Stands in for `TerminalService`. While `hold` is set, `agents` and `start` wait for it and
    count a cancellation; `error`, when set, is what they raise. `close` waits for `close_hold`
    the same way, then records its terminal."""

    def __init__(self) -> None:
        self.generation = GENERATION
        self.revision = 0
        self.windows_build: int | None = 26100
        self.terminals: dict[str, FakeLive] = {}
        self.listed: list[TerminalRow] = []
        self.subscribers: list[Callable[[], None]] = []
        self.subscribe_calls = 0
        self.hold: asyncio.Event | None = None
        self.error: Exception | None = None
        self.cancelled = 0
        self.starts: list[tuple[str, str | None, str, int, int]] = []
        self.started_id = _id()
        self.close_hold: asyncio.Event | None = None
        self.closed: list[str] = []

    def supported(self) -> bool:
        return True

    def rows(self) -> list[TerminalRow]:
        return list(self.listed)

    def get(self, terminal_id: str) -> FakeLive | None:
        return self.terminals.get(terminal_id)

    def subscribe(self, fn: Callable[[], None]) -> Callable[[], None]:
        self.subscribe_calls += 1
        self.subscribers.append(fn)

        def remove() -> None:
            if fn in self.subscribers:
                self.subscribers.remove(fn)

        return remove

    def add(self, capacity: int = 1 << 20) -> tuple[str, FakeLive]:
        terminal_id = _id()
        live = self.terminals[terminal_id] = FakeLive(capacity)
        return terminal_id, live

    def change(self, rows: list[TerminalRow] | None = None) -> None:
        """A change to the list, as `TerminalService._changed` reports one."""
        if rows is not None:
            self.listed = rows
        self.revision += 1
        for fn in list(self.subscribers):
            fn()

    async def _answer(self) -> None:
        if self.hold is not None:
            try:
                await self.hold.wait()
            except asyncio.CancelledError:
                self.cancelled += 1
                raise
        if self.error is not None:
            raise self.error

    async def agents(self) -> list[dict[str, str | bool]]:
        await self._answer()
        return AGENTS

    async def start(
        self, workspace_id: str, worktree_id: str | None, agent: str, cols: int, rows: int
    ) -> str:
        self.starts.append((workspace_id, worktree_id, agent, cols, rows))
        await self._answer()
        return self.started_id

    async def close(self, terminal_id: str) -> None:
        if self.close_hold is not None:
            await self.close_hold.wait()
        self.closed.append(terminal_id)


class FakeHandle:
    def __init__(self, callback: Callable[[], object]) -> None:
        self.callback = callback
        self.cancelled = False

    def cancel(self) -> None:
        self.cancelled = True


class FakeLoop:
    """Records each `call_later`; `fire()` runs every timer not cancelled, as if its delay had
    passed."""

    def __init__(self) -> None:
        self.timers: list[tuple[float, FakeHandle]] = []

    def call_later(self, delay: float, callback: Callable[[], object], /) -> FakeHandle:
        handle = FakeHandle(callback)
        self.timers.append((delay, handle))
        return handle

    def delays(self) -> list[float]:
        return [delay for delay, handle in self.timers if not handle.cancelled]

    def fire(self) -> None:
        timers, self.timers = self.timers, []
        for _delay, handle in timers:
            if not handle.cancelled:
                handle.callback()


@dataclasses.dataclass
class Rig:
    service: FakeService
    loop: FakeLoop
    socket: TerminalSocket
    frames: list[dict[str, Any]]

    def send(self, type_: str, **fields: Any) -> bool:
        return self.socket.handle({"type": type_, **fields})

    def take(self) -> list[dict[str, Any]]:
        """The frames enqueued since the last take."""
        taken = list(self.frames)
        self.frames.clear()
        return taken

    def attach(self, terminal_id: str, *, cols: int = 80, rows: int = 24) -> str:
        request_id = _id()
        self.send(
            "terminal.attach", terminal_id=terminal_id, request_id=request_id, cols=cols, rows=rows
        )
        return request_id

    def ack(self, terminal_id: str, request_id: str, count: int) -> None:
        self.send("terminal.ack", terminal_id=terminal_id, request_id=request_id, bytes=count)


def _rig() -> Rig:
    service, loop = FakeService(), FakeLoop()
    frames: list[dict[str, Any]] = []
    return Rig(service, loop, TerminalSocket(service, frames.append, loop=loop), frames)


def _frame(type_: str, request_id: str, data: dict[str, Any], seq: int = 0) -> dict[str, Any]:
    return {
        "v": 2,
        "type": type_,
        "session_id": "",
        "generation": GENERATION,
        "request_id": request_id,
        "seq": seq,
        "data": data,
    }


def _list_data(*rows: TerminalRow) -> dict[str, Any]:
    return {
        "supported": True,
        "windows_build": 26100,
        "terminals": [dataclasses.asdict(row) for row in rows],
    }


def _raw(frame: dict[str, Any]) -> bytes:
    return base64.b64decode(frame["data"]["data"])


def _flags(frames: list[dict[str, Any]]) -> list[tuple[bool, bool]]:
    return [(frame["data"]["reset"], frame["data"]["replay"]) for frame in frames]


def _size(frames: list[dict[str, Any]]) -> int:
    return sum(len(_raw(frame)) for frame in frames)


async def _settle() -> None:
    """Let every task the socket started run until it waits again."""
    for _ in range(10):
        await asyncio.sleep(0)


# ---- terminal.list ------------------------------------------------------------------------------


async def test_nothing_is_enqueued_before_terminal_list() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    rig.service.change([_row(terminal_id)])
    live.emit(b"output")
    assert rig.frames == []
    assert rig.service.subscribe_calls == 0
    assert rig.loop.timers == []


async def test_the_list_reply_carries_its_request_id_and_the_revision() -> None:
    rig = _rig()
    terminal_id, _live = rig.service.add()
    rig.service.listed = [_row(terminal_id)]
    rig.service.revision = 7
    request_id = _id()
    assert rig.send("terminal.list", request_id=request_id) is True
    assert rig.take() == [_frame("terminal.list", request_id, _list_data(_row(terminal_id)), seq=7)]
    assert rig.service.subscribe_calls == 1


async def test_each_change_pushes_the_list_but_never_one_equal_to_the_last() -> None:
    rig = _rig()
    request_id = _id()
    rig.send("terminal.list", request_id=request_id)
    rig.take()
    rig.loop.fire()  # the reply's interval ends with nothing new to send
    terminal_id = _id()
    rig.service.change([_row(terminal_id)])
    assert rig.take() == [_frame("terminal.list", request_id, _list_data(_row(terminal_id)), seq=1)]
    rig.loop.fire()
    rig.service.change()  # the revision moves on, the list itself does not
    assert rig.take() == []


async def test_a_repeated_list_answers_again_with_its_new_request_id() -> None:
    rig = _rig()
    rig.send("terminal.list", request_id=_id())
    rig.take()
    second = _id()
    rig.send("terminal.list", request_id=second)
    assert rig.take() == [_frame("terminal.list", second, _list_data())]  # equal, still answered
    assert rig.service.subscribe_calls == 1
    rig.loop.fire()
    terminal_id = _id()
    rig.service.change([_row(terminal_id)])
    assert [frame["request_id"] for frame in rig.take()] == [second]


async def test_list_pushes_are_coalesced_to_the_latest_list() -> None:
    rig = _rig()
    terminal_id = _id()
    rig.send("terminal.list", request_id=_id())
    rig.take()
    assert rig.loop.delays() == [LIST_INTERVAL_S]
    for title in ("one", "two", "three"):
        rig.service.change([_row(terminal_id, title=title)])
    assert rig.take() == []  # within LIST_INTERVAL_S of the last list: held back
    rig.loop.fire()
    [push] = rig.take()
    assert push["data"] == _list_data(_row(terminal_id, title="three"))
    assert push["seq"] == rig.service.revision
    assert rig.loop.delays() == [LIST_INTERVAL_S]  # a push holds the next one back in turn
    rig.service.change([_row(terminal_id, title="four")])
    rig.service.change([_row(terminal_id, title="three")])  # back to the list last sent
    rig.loop.fire()
    assert rig.take() == []
    assert rig.loop.delays() == []  # nothing sent, so nothing held back
    rig.service.change([_row(terminal_id, title="five")])
    assert len(rig.take()) == 1  # sent at once
    again = _id()
    rig.send("terminal.list", request_id=again)
    assert [frame["request_id"] for frame in rig.take()] == [again]  # a reply is not held back


# ---- terminal.agents and terminal.start ---------------------------------------------------------


async def test_requests_past_max_pending_are_refused_overloaded() -> None:
    rig = _rig()
    rig.service.hold = asyncio.Event()
    waiting = [_id() for _ in range(MAX_PENDING)]
    for request_id in waiting:
        rig.send("terminal.agents", request_id=request_id)
    refused = _id()
    rig.send("terminal.start", request_id=refused, **START)
    assert rig.take() == [_frame("terminal.refused", refused, {"code": "overloaded"})]
    assert rig.service.starts == []
    rig.service.hold.set()
    await _settle()
    assert sorted(frame["request_id"] for frame in rig.take()) == sorted(waiting)
    rig.send("terminal.agents", request_id=_id())  # every request answered: room again
    await _settle()
    assert [frame["type"] for frame in rig.take()] == ["terminal.agents"]


async def test_agents_and_start_answer_with_their_request_id() -> None:
    rig = _rig()
    agents, start = _id(), _id()
    rig.send("terminal.agents", request_id=agents)
    rig.send("terminal.start", request_id=start, **{**START, "agent": "claude", "cols": 100})
    await _settle()
    assert rig.take() == [
        _frame("terminal.agents", agents, {"agents": AGENTS}),
        _frame("terminal.started", start, {"terminal_id": rig.service.started_id}),
    ]
    assert rig.service.starts == [(WORKSPACE, None, "claude", 100, 24)]


async def test_a_refusal_answers_its_code_and_any_other_failure_unavailable(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING, logger=terminal_socket.__name__)
    rig = _rig()
    refused, failed = _id(), _id()
    rig.service.error = TerminalError("worktree_not_ready")
    rig.send("terminal.start", request_id=refused, **START)
    await _settle()
    rig.service.error = RuntimeError("private detail")
    rig.send("terminal.agents", request_id=failed)
    await _settle()
    assert rig.take() == [
        _frame("terminal.refused", refused, {"code": "worktree_not_ready"}),
        _frame("terminal.refused", failed, {"code": "unavailable"}),
    ]
    assert [record.getMessage() for record in caplog.records] == [
        "terminal.agents failed (RuntimeError)"
    ]


# ---- terminal.attach and the output stream ------------------------------------------------------


async def test_attach_replays_from_a_reset_then_streams_from_replay_end() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    live.emit(b"x" * FRAME_BYTES + b"\x1b[3")
    live.held = 3  # the scanner still holds the unfinished "\x1b[3"
    request_id = rig.attach(terminal_id, cols=100, rows=30)
    frames = rig.take()
    assert _flags(frames) == [(True, True), (False, True), (False, False)]
    assert _raw(frames[0]) + _raw(frames[1]) == REPLAY + b"x" * FRAME_BYTES
    assert _raw(frames[2]) == b"\x1b[3"  # live output resumes exactly where the replay stopped
    assert [len(_raw(frame)) for frame in frames] == [FRAME_BYTES, len(REPLAY), 3]
    for frame in frames:
        assert frame["request_id"] == request_id
        assert frame["data"].keys() == {"terminal_id", "reset", "replay", "data"}
        assert frame["data"]["terminal_id"] == terminal_id
    assert live.resizes == [(100, 30, True)]
    live.emit(b"more")
    data = {"terminal_id": terminal_id, "reset": False, "replay": False, "data": "bW9yZQ=="}
    assert rig.take() == [_frame("terminal.output", request_id, data)]


async def test_an_empty_replay_still_sends_its_reset_frame() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    live.prefix = b""
    request_id = rig.attach(terminal_id)
    data = {"terminal_id": terminal_id, "reset": True, "replay": True, "data": ""}
    assert rig.take() == [_frame("terminal.output", request_id, data)]


async def test_attach_to_an_unknown_terminal_is_refused() -> None:
    rig = _rig()
    request_id = rig.attach(_id())
    assert rig.take() == [_frame("terminal.refused", request_id, {"code": "unknown_terminal"})]


async def test_a_new_attach_replaces_the_old_one() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    live.prefix = b""
    first = rig.attach(terminal_id)
    second = rig.attach(terminal_id)
    frames = rig.take()
    assert [frame["request_id"] for frame in frames] == [first, second]
    assert _flags(frames) == [(True, True), (True, True)]  # each attachment replays on its own
    assert len(live.listeners) == 1
    live.emit(CHUNK * 3)
    assert {frame["request_id"] for frame in rig.take()} == {second}
    rig.ack(terminal_id, first, WINDOW_BYTES)  # the replaced attachment's ack opens nothing
    assert rig.take() == []
    rig.ack(terminal_id, second, WINDOW_BYTES)
    assert _size(rig.take()) == len(CHUNK)


async def test_a_burst_without_acks_never_passes_either_window() -> None:
    rig = _rig()
    terminals = [rig.service.add() for _ in range(5)]  # five full windows would pass the socket's
    for terminal_id, live in terminals:
        live.prefix = b""
        rig.attach(terminal_id)
    rig.take()
    unacked = {terminal_id: 0 for terminal_id, _live in terminals}
    for _ in range((5 << 20) // len(CHUNK)):  # 5 MiB into each terminal
        for _terminal_id, live in terminals:
            live.emit(CHUNK)
            for frame in rig.take():
                unacked[frame["data"]["terminal_id"]] += len(_raw(frame))
            assert max(unacked.values()) <= WINDOW_BYTES
            assert sum(unacked.values()) <= SOCKET_WINDOW_BYTES
    assert max(unacked.values()) == WINDOW_BYTES
    assert sum(unacked.values()) == SOCKET_WINDOW_BYTES
    assert min(unacked.values()) < WINDOW_BYTES  # held back by the socket's window, not its own


async def test_acks_resume_the_stream_and_never_count_past_what_was_sent() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    live.prefix = b""
    request_id = rig.attach(terminal_id)
    rig.take()
    for _ in range(3):
        live.emit(CHUNK)  # 192 KiB: the window holds the last 64 KiB back
    frames = rig.take()
    assert _size(frames) == WINDOW_BYTES
    rig.ack(terminal_id, request_id, FRAME_BYTES)
    resumed = rig.take()
    assert [len(_raw(frame)) for frame in resumed] == [FRAME_BYTES]
    rig.ack(terminal_id, request_id, 1 << 40)  # past what was sent: counts as all of it
    rest = rig.take()
    assert _size(rest) == len(CHUNK) - FRAME_BYTES
    assert b"".join(_raw(frame) for frame in [*frames, *resumed, *rest]) == CHUNK * 3
    assert _flags([*resumed, *rest]) == [(False, False)] * (1 + len(rest))
    rig.ack(terminal_id, request_id, 3 * len(CHUNK))
    rig.ack(terminal_id, request_id, 1)  # an older count takes nothing back
    for _ in range(3):
        live.emit(CHUNK)
    assert _size(rig.take()) == WINDOW_BYTES  # one whole window, and no more


async def test_a_cursor_the_ring_dropped_restarts_from_a_reset_replay() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add(capacity=len(CHUNK))
    live.prefix = b""
    request_id = rig.attach(terminal_id)
    rig.take()
    for value in range(4):
        live.emit(bytes([value]) * len(CHUNK))  # the window holds after 128 KiB; the ring keeps 64
    assert _size(rig.take()) == WINDOW_BYTES
    live.held = 5
    rig.ack(terminal_id, request_id, WINDOW_BYTES)
    frames = rig.take()
    assert _flags(frames) == [(True, True), (False, True), (False, False)]
    assert _raw(frames[0]) + _raw(frames[1]) == b"\x03" * (len(CHUNK) - 5)
    assert _raw(frames[2]) == b"\x03" * 5  # live output resumes at replay_end


async def test_a_replay_longer_than_the_window_waits_for_acks() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    live.prefix = b""
    live.emit(CHUNK * 3)  # 192 KiB to replay: more than the window holds
    request_id = rig.attach(terminal_id)
    first = rig.take()
    assert _size(first) == WINDOW_BYTES
    assert _flags(first) == [(True, True)] + [(False, True)] * (len(first) - 1)
    rig.ack(terminal_id, request_id, WINDOW_BYTES)
    rest = rig.take()
    assert _flags(rest) == [(False, True)] * len(rest)
    assert b"".join(_raw(frame) for frame in [*first, *rest]) == CHUNK * 3


async def test_an_attach_while_replay_end_is_none_waits_then_streams_from_it() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add(capacity=len(CHUNK))
    live.held = 1 << 40  # a sequence older than the ring's first byte is still open
    live.emit(CHUNK * 2)
    request_id = rig.attach(terminal_id)
    [replay] = rig.take()
    assert (_flags([replay]), _raw(replay)) == ([(True, True)], REPLAY)  # no kept byte
    rig.ack(terminal_id, request_id, 1 << 40)  # an ack while waiting sends nothing
    live.emit(CHUNK * 2)  # nor does an overrun: the waiting attachment has no cursor to lose
    assert rig.take() == []
    live.held = 3  # the sequence ended; the scanner now holds a cut "\x1b[3"
    live.emit(b"\x07$ \x1b[3")
    live.emit(b"1m")
    frames = rig.take()
    assert _flags(frames) == [(False, False)] * 2
    assert [_raw(frame) for frame in frames] == [b"\x1b[3", b"1m"]


async def test_a_waiting_attachment_resumes_at_the_first_replay_end_after_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(terminal_socket, "WINDOW_BYTES", len(REPLAY))
    rig = _rig()
    terminal_id, live = rig.service.add(capacity=16)
    live.held = 1 << 40
    live.emit(b"QUJD" * 8)
    request_id = rig.attach(terminal_id)
    assert [_raw(frame) for frame in rig.take()] == [REPLAY]  # the window is full now
    live.held = 3
    live.emit(b"\x07$ \x1b[3")  # read while the window has no room
    live.held = 0
    live.emit(b"1m")
    assert rig.take() == []
    rig.ack(terminal_id, request_id, len(REPLAY))
    assert [_raw(frame) for frame in rig.take()] == [b"\x1b[31m"]


async def test_room_freed_on_one_attachment_resumes_another(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(terminal_socket, "SOCKET_WINDOW_BYTES", FRAME_BYTES)
    rig = _rig()
    (first_id, first), (second_id, second) = rig.service.add(), rig.service.add()
    first.prefix = second.prefix = b""
    first_request = rig.attach(first_id)
    second_request = rig.attach(second_id)
    rig.take()
    first.emit(b"a" * FRAME_BYTES)
    second.emit(b"b" * 10)  # the socket's window is full
    assert [_raw(frame) for frame in rig.take()] == [b"a" * FRAME_BYTES]
    rig.ack(first_id, first_request, FRAME_BYTES)
    assert [_raw(frame) for frame in rig.take()] == [b"b" * 10]
    second.emit(b"c" * FRAME_BYTES)
    assert _size(rig.take()) == FRAME_BYTES - 10
    first.emit(b"d")
    assert rig.take() == []
    rig.send("terminal.detach", terminal_id=second_id, request_id=second_request)
    assert [_raw(frame) for frame in rig.take()] == [b"d"]


async def test_freed_room_goes_first_to_the_attachment_served_least_recently(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(terminal_socket, "SOCKET_WINDOW_BYTES", 2 * FRAME_BYTES)
    rig = _rig()
    terminals = [rig.service.add() for _ in range(3)]
    requests = []
    for terminal_id, live in terminals:
        live.prefix = b""
        requests.append(rig.attach(terminal_id))
    rig.take()
    for _terminal_id, live in terminals:
        live.emit(CHUNK * 2)  # the first terminal's output fills the socket's window
    first, second, third = (terminal_id for terminal_id, _live in terminals)

    def served() -> list[str]:
        return [frame["data"]["terminal_id"] for frame in rig.take()]

    assert served() == [first, first]
    rig.ack(first, requests[0], FRAME_BYTES)
    assert served() == [second]
    rig.ack(first, requests[0], 2 * FRAME_BYTES)
    assert served() == [third]


# ---- input, resize, detach and close ------------------------------------------------------------


async def test_input_and_resize_reach_the_live_terminal() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    assert rig.send("terminal.input", terminal_id=terminal_id, data="bHMNCg==") is True
    assert rig.send("terminal.resize", terminal_id=terminal_id, cols=120, rows=40) is True
    assert live.sent == [b"ls\r\n"]
    assert live.resizes == [(120, 40, False)]
    assert rig.frames == []


async def test_messages_for_an_unknown_terminal_do_nothing() -> None:
    rig = _rig()
    unknown = _id()
    messages: list[tuple[str, dict[str, Any]]] = [
        ("terminal.input", {"data": "eA=="}),
        ("terminal.resize", {"cols": 80, "rows": 24}),
        ("terminal.ack", {"request_id": _id(), "bytes": 1}),
        ("terminal.detach", {"request_id": _id()}),
        ("terminal.close", {}),
    ]
    for type_, fields in messages:
        assert rig.send(type_, terminal_id=unknown, **fields) is True
    await _settle()
    assert rig.frames == []
    assert rig.service.closed == []


async def test_detach_drops_only_the_attachment_its_request_id_names() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    request_id = rig.attach(terminal_id)
    rig.take()
    rig.send("terminal.detach", terminal_id=terminal_id, request_id=_id())
    live.emit(b"kept")
    assert [_raw(frame) for frame in rig.take()] == [b"kept"]
    rig.send("terminal.detach", terminal_id=terminal_id, request_id=request_id)
    assert live.listeners == []
    live.emit(b"dropped")
    assert rig.frames == []


async def test_a_terminal_close_runs_once_at_a_time_and_outlives_the_socket() -> None:
    rig = _rig()
    terminal_id, _live = rig.service.add()
    rig.service.close_hold = asyncio.Event()
    rig.send("terminal.close", terminal_id=terminal_id)
    rig.send("terminal.close", terminal_id=terminal_id)  # already closing: no second close
    await _settle()
    rig.socket.close()
    rig.service.close_hold.set()
    await _settle()
    assert rig.service.closed == [terminal_id]
    assert rig.frames == []


async def test_close_cancels_requests_and_leaves_nothing_to_enqueue() -> None:
    rig = _rig()
    terminal_id, live = rig.service.add()
    rig.send("terminal.list", request_id=_id())
    rig.attach(terminal_id)
    rig.service.hold = asyncio.Event()
    rig.send("terminal.agents", request_id=_id())
    rig.send("terminal.start", request_id=_id(), **START)
    await _settle()
    rig.take()
    rig.socket.close()
    rig.socket.close()  # idempotent
    await _settle()
    assert rig.service.cancelled == 2
    assert live.listeners == []
    assert rig.service.subscribers == []
    live.emit(b"late")
    rig.service.change([_row(terminal_id)])
    rig.loop.fire()
    rig.service.hold.set()
    await _settle()
    assert rig.send("terminal.list", request_id=_id()) is True
    rig.attach(terminal_id)
    assert rig.frames == []
    assert live.listeners == []
    assert rig.service.subscribe_calls == 1


# ---- invalid messages ---------------------------------------------------------------------------


async def test_an_invalid_terminal_message_is_dropped_and_logged_by_type_only(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING, logger=terminal_socket.__name__)
    rig = _rig()
    terminal_id, live = rig.service.add()
    assert rig.send("terminal.input", terminal_id=terminal_id, data="not base64") is True
    assert rig.send("terminal.unknown", request_id="private detail") is True
    assert rig.socket.handle({"type": "session.open"}) is False
    assert rig.socket.handle(["terminal.list"]) is False
    assert [record.getMessage() for record in caplog.records] == [
        "dropped invalid terminal message: type=terminal.input",
        "dropped invalid terminal message: type=?",
    ]
    assert live.sent == []
    assert rig.frames == []
