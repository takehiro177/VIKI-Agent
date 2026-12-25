"""Window admission and bounded socket replies with synthetic sessions."""

from __future__ import annotations

import asyncio
import threading
from contextlib import ExitStack
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocket, WebSocketDisconnect

from tests.conversations.test_session_windows_api import built
from tests.conversations.test_session_windows_launch import Spawner, manager_for
from tests.profiles.test_profile_launch_api import TOKEN as RIG_TOKEN
from tests.profiles.test_profile_launch_api import Rig
from tests.test_server import BASE, TOKEN, WS_HEADERS, EmptyCatalog, recv, running
from tests.test_server_v2 import HANG_GUARD_S, connected, identity, mutation, receipt
from tests.test_socket_many_sessions import IDS, history_message, resubscribe, start_all, wired
from viki_agent import __main__ as launcher
from viki_agent import server
from viki_agent.catalog import HistoryPage
from viki_agent.events import UserMessage

AUTH = {"type": "auth", "token": TOKEN, "v": 2}


@pytest.mark.parametrize(("idle", "oldest_path"), [(8, "/ws"), (16, "/ws"), (16, "/ws/voice")])
def test_window_connects_while_other_sockets_await_authentication(
    tmp_path: Path, idle: int, oldest_path: str
) -> None:
    with TestClient(built(Rig(tmp_path), None), base_url=BASE) as client, ExitStack() as stack:
        pending = [
            stack.enter_context(client.websocket_connect(path, headers=WS_HEADERS))
            for path in [oldest_path] + ["/ws"] * (idle - 1)
        ]
        window = stack.enter_context(client.websocket_connect("/ws", headers=WS_HEADERS))
        window.send_json({**AUTH, "token": RIG_TOKEN})
        assert recv(window, timeout=HANG_GUARD_S)["type"] == "vault.sessions"
        if idle == 16:
            with pytest.raises(WebSocketDisconnect) as oldest:
                recv(pending.pop(0), timeout=HANG_GUARD_S)
            assert oldest.value.code == 1013
        pending[0].send_json({**AUTH, "token": RIG_TOKEN})
        assert recv(pending[0], timeout=HANG_GUARD_S)["type"] == "vault.sessions"


def test_silent_socket_still_expires_as_unauthorized(tmp_path: Path) -> None:
    with running(tmp_path) as app, app.client.websocket_connect("/ws", headers=WS_HEADERS) as ws:
        with pytest.raises(WebSocketDisconnect) as closed:
            recv(ws, timeout=HANG_GUARD_S)
        assert closed.value.code == 4401


def test_sixteen_windows_connect_and_the_next_is_refused_after_auth(tmp_path: Path) -> None:
    with running(tmp_path) as app, ExitStack() as stack:
        for _ in range(16):
            stack.enter_context(connected(app.client))
        for token, code in [(TOKEN + "x", 4401), (TOKEN, 1013)]:
            with app.client.websocket_connect("/ws", headers=WS_HEADERS) as ws:
                ws.send_json({**AUTH, "token": token})
                with pytest.raises(WebSocketDisconnect) as closed:
                    recv(ws, timeout=HANG_GUARD_S)
                assert closed.value.code == code


def test_routines_are_unattended_once_window_opening_stops(tmp_path: Path) -> None:
    windows = manager_for(Spawner(), [])
    app = built(Rig(tmp_path), windows)
    with TestClient(app, base_url=BASE):
        assert app.state.scheduler.attended()
        launcher._stop_opening(windows)
        assert windows.count == 1
        assert not app.state.scheduler.attended()


def test_long_lived_window_gets_all_1025_control_receipts(tmp_path: Path) -> None:
    with running(tmp_path) as app, connected(app.client) as (ws, _):
        for _ in range(1025):
            command = mutation("session.close", identity())
            ws.send_json(command)
            assert receipt(ws, command)["data"]["reason"] == "no_target"


def test_oldest_answered_receipt_expires_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(server, "MAX_SOCKET_RECEIPTS", 2)
    with running(tmp_path) as app, connected(app.client) as (ws, _):
        commands = [mutation("session.close", identity()) for _ in range(3)]
        for command in commands:
            ws.send_json(command)
            assert receipt(ws, command)["data"]["reason"] == "no_target"
        for command, reason in zip(
            reversed(commands), ["conflict", "conflict", "no_target"], strict=True
        ):
            ws.send_json({**command, "generation": identity()})
            assert receipt(ws, command)["data"]["reason"] == reason


def test_only_answered_receipts_are_evicted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wire = wired(monkeypatch)
    monkeypatch.setattr(server, "MAX_SOCKET_RECEIPTS", 2)
    monkeypatch.setattr(server, "MAX_SOCKET_COMMANDS", 1)
    with running(tmp_path) as app, connected(app.client) as (ws, _):
        first, second, third = [mutation("session.close", identity()) for _ in range(3)]
        # Before the first task can run, the two excess commands get immediate answers.
        ws.portal.call(wire.burst, (ws, [first, second, third, first]))
        assert receipt(ws, second)["data"]["reason"] == "overloaded"
        assert receipt(ws, third)["data"]["reason"] == "overloaded"
        assert receipt(ws, first)["data"]["reason"] == "in_progress"
        assert receipt(ws, first)["data"]["reason"] == "no_target"


def test_full_receipt_map_with_only_inflight_commands_requires_resync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wire = wired(monkeypatch)
    monkeypatch.setattr(server, "MAX_SOCKET_RECEIPTS", 2)
    with running(tmp_path) as app, connected(app.client) as (ws, _):
        commands = [mutation("session.close", identity()) for _ in range(3)]
        ws.portal.call(wire.burst, (ws, commands))
        with pytest.raises(WebSocketDisconnect) as closed:
            recv(ws, timeout=HANG_GUARD_S)
        assert closed.value.code == 4410


PAGE_CHARS = 1_500_000


class LargePages(EmptyCatalog):
    barrier: threading.Barrier | None = None

    def history(
        self, session_id: str, *, before_uuid: str | None = None, until: str | None = None
    ) -> HistoryPage:
        if self.barrier is not None:
            self.barrier.wait(timeout=HANG_GUARD_S)
        return HistoryPage(events=[UserMessage(text="x" * PAGE_CHARS)], next_before_uuid=None)


@pytest.mark.parametrize("slow_reader", [True, False], ids=["slow-reader", "simultaneous-reads"])
def test_three_large_first_history_pages_arrive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, slow_reader: bool
) -> None:
    wire = wired(monkeypatch)
    ids = IDS[:3]
    catalog = LargePages(tmp_path / "home", tmp_path / "vault")
    if slow_reader:
        # Keep the first send outstanding until all three pages have reached the socket.
        ready = asyncio.Event()
        remaining = len(ids)
        history_data, send = server._history_data, WebSocket.send_text

        def page_ready(page: HistoryPage, *, expects_transcript: bool) -> dict[str, Any]:
            nonlocal remaining
            data = history_data(page, expects_transcript=expects_transcript)
            remaining -= 1
            if not remaining:
                ready.set()
            return data

        async def slow_send(socket: WebSocket, data: str) -> None:
            if len(data) >= PAGE_CHARS:
                await ready.wait()
            await send(socket, data)

        monkeypatch.setattr(server, "_history_data", page_ready)
        monkeypatch.setattr(WebSocket, "send_text", slow_send)
    else:
        catalog.barrier = threading.Barrier(len(ids))
    with running(tmp_path, catalog=catalog) as app, connected(app.client) as (ws, _):
        ws.portal.call(start_all, app.manager, ids)
        synced = resubscribe(wire, ws, {sid: {} for sid in ids})
        asks = [history_message(sid, frame["generation"]) for sid, frame in synced.items()]
        ws.portal.call(wire.burst, (ws, asks))
        pages = [recv(ws, timeout=HANG_GUARD_S) for _ in asks]
        assert {page["request_id"] for page in pages} == {ask["request_id"] for ask in asks}
        for page in pages:
            assert page["type"] == "history.page"
            assert len(page["data"]["events"][0]["data"]["text"]) == PAGE_CHARS
