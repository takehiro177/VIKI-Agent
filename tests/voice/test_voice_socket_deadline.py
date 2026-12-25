"""Dictation deadlines for transport writes and final results."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from typing import Any, cast

import pytest
from starlette.types import Message, Receive, Scope, Send
from starlette.websockets import WebSocket
from uvicorn.config import Config
from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol
from uvicorn.server import ServerState

from viki_agent.voice import voice_socket
from viki_agent.voice.voice_engine import VoiceResult
from viki_agent.voice.voice_service import Capturing, VoiceService

CAPTURE = "12345678-1234-5678-1234-567812345678"
FAST = 0.001
HANG_GUARD_S = 30  # event-driven endpoint completion normally takes two short injected deadlines


class Service:
    def __init__(self) -> None:
        self.queue: asyncio.Queue[VoiceResult] = asyncio.Queue()
        self.begins = 0
        self.cancels = 0
        self.finishes = 0
        self.open = False

    async def begin(self, capture_id: str, *, starting: Callable[[], Awaitable[None]]) -> Capturing:
        assert not self.open
        self.open = True
        self.begins += 1
        return Capturing("fake", "cpu", None, "auto", False, None)

    def results(self) -> asyncio.Queue[VoiceResult]:
        return self.queue

    async def cancel(self, capture_id: str) -> None:
        self.cancels += 1
        self.queue.put_nowait(VoiceResult("cancelled", capture_id))

    async def abort(self) -> None:
        pytest.fail("the queued cancellation should complete capture teardown")

    def finished(self) -> None:
        self.open = False
        self.finishes += 1


async def unused_app(_scope: Scope, _receive: Receive, _send: Send) -> None:
    pass


class Wire:
    def __init__(
        self,
        *,
        blocked: bool = False,
        block_close: bool = False,
        commands: tuple[str, ...] = ("begin", "cancel"),
        capture_id: str = CAPTURE,
    ) -> None:
        incoming: asyncio.Queue[Message] = asyncio.Queue()
        incoming.put_nowait({"type": "websocket.connect"})
        incoming.put_nowait({"type": "websocket.receive", "text": '{"type":"auth"}'})
        for kind in commands:
            incoming.put_nowait(
                {
                    "type": "websocket.receive",
                    "text": json.dumps({"type": kind, "capture_id": capture_id}),
                }
            )
        self.incoming = incoming
        self.socket = WebSocket({"type": "websocket"}, incoming.get, self.send)
        self.attempts: list[Message] = []
        self.interrupted: list[str] = []
        self.blocked = blocked
        self.block_close = block_close
        # Use the installed protocol's real writable gate, without any socket or worker process.
        self.protocol = WebSocketsSansIOProtocol(
            Config(unused_app, log_config=None), ServerState(), {}
        )
        self.protocol.pause_writing()

    async def send(self, message: Message) -> None:
        self.attempts.append(message)
        if self.blocked and (
            message["type"] == "websocket.send"
            or (self.block_close and message["type"] == "websocket.close")
        ):
            try:
                await self.protocol.send(cast(Any, message))
            except asyncio.CancelledError:
                self.interrupted.append(message["type"])
                raise


async def authenticate(websocket: WebSocket) -> bool:
    return (await websocket.receive()).get("text") == '{"type":"auth"}'


@pytest.mark.parametrize(("segments", "terminal"), [(4, "done"), (8, "error")])
async def test_progress_extends_the_final_deadline_up_to_four_intervals(
    monkeypatch: pytest.MonkeyPatch, segments: int, terminal: str
) -> None:
    loop = asyncio.get_running_loop()
    clock = loop.time
    elapsed = 0
    monkeypatch.setattr(loop, "time", lambda: clock() + elapsed)

    def advance() -> None:
        nonlocal elapsed
        elapsed += 6

    class Decoder(Service):
        aborted = False

        async def end(self, capture_id: str) -> None:
            for segment in range(segments):
                result = VoiceResult("final", capture_id, segment, text=f"words {segment}")
                loop.call_later(6 * (segment + 1), self.queue.put_nowait, result)
            loop.call_later(
                6 * (segments + 1), self.queue.put_nowait, VoiceResult("done", capture_id)
            )
            loop.call_soon(advance)

        async def abort(self) -> None:
            self.aborted = True

    class Client(Wire):
        async def send(self, message: Message) -> None:
            await super().send(message)
            if (
                message["type"] == "websocket.send"
                and json.loads(message["text"])["type"] == "final"
            ):
                loop.call_soon(advance)

    service = Decoder()
    route = voice_socket.voice_socket_route(
        cast(VoiceService, service), authenticate=authenticate, final_timeout_s=10
    )
    client = Client(commands=("begin", "end"))
    async with asyncio.timeout(3 * HANG_GUARD_S):
        await route.endpoint(client.socket)
    messages = [json.loads(message["text"]) for message in client.attempts[1:-1]]
    # A final every six seconds resets the ten-second timer, up to forty seconds total.
    assert [m["type"] for m in messages] == ["capturing", *(["final"] * min(segments, 6)), terminal]
    if terminal == "error":
        assert messages[-1]["code"] == "final_timeout"
    assert service.aborted == (terminal == "error")
    assert service.finishes == 1 and client.attempts[-1]["code"] == 1000


@pytest.mark.parametrize("block_close", [False, True])
def test_a_blocked_write_cleans_up_and_admits_the_next_capture(
    monkeypatch: pytest.MonkeyPatch, block_close: bool, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(voice_socket, "SOCKET_WRITE_TIMEOUT_S", FAST, raising=False)

    async def check() -> None:
        service = Service()
        route = voice_socket.voice_socket_route(
            cast(VoiceService, service),
            authenticate=authenticate,
            receive_gap_s=FAST,
            final_timeout_s=FAST,
        )
        first = Wire(blocked=True, block_close=block_close)
        task = asyncio.create_task(route.endpoint(first.socket))
        try:
            done, pending = await asyncio.wait([task], timeout=0.05)
            assert done and not pending, "a backpressured voice endpoint exceeded its deadlines"
            assert task.result() is None  # timeout is a normal close outcome, not a raw exception
            assert service.cancels == service.finishes == 1 and not service.open
            assert first.attempts[-1]["type"] == "websocket.close"
            assert first.attempts[-1]["code"] == 4408
            assert first.interrupted == ["websocket.send"] + (
                ["websocket.close"] if block_close else []
            )
            assert not first.protocol.writable.is_set()
            second = Wire()
            async with asyncio.timeout(HANG_GUARD_S):
                await route.endpoint(second.socket)
            assert service.begins == service.cancels == service.finishes == 2
            assert [json.loads(message["text"])["type"] for message in second.attempts[1:-1]] == [
                "capturing",
                "cancelled",
            ]
            assert second.attempts[-1]["code"] == 1000
        finally:
            if not task.done():
                task.cancel()
                async with asyncio.timeout(HANG_GUARD_S):
                    await asyncio.gather(task, return_exceptions=True)

    asyncio.run(check())
    assert "voice socket closed: 4408" in caplog.text
