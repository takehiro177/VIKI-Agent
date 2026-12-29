"""`GET /api/v2/bots/{bot_id}/files`: the route's trust boundary against a fake callable. The scan
and the rows are `test_catalog_written.py` and `test_bot_files.py`; this file proves who may ask,
that the callable runs off the loop and hears a disconnect, and what a refusal looks like."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.routing import Route
from starlette.testclient import TestClient

from tests.messaging.test_bots import _id
from tests.messaging.test_bots import service as service
from tests.messaging.test_bots_api import BASE, BEARER, ORIGIN, WRITE, Rig
from viki_agent.messaging import bots_api
from viki_agent.messaging.bots import BotError

HANG_GUARD_S = 30  # Event hang guard, not a timer bound on the operation under test.
Files = Callable[[str, Callable[[], bool]], dict[str, Any]]


def _answer(bot_id: str) -> dict[str, Any]:
    return {
        "bot_id": bot_id,
        "files": [
            {
                "place": "vault",
                "path": "30-knowledge/note.md",
                "folder": None,
                "at": "2026-12-04T10:00:00.000Z",
                "session_id": _id(),
                "title": None,
                "writes": 2,
            }
        ],
        "state": "ready",
        "reason": "",
        "agents": [],
        "scanned": 1,
        "total": 1,
    }


class Seen:
    """What the callable saw: its arguments, its thread and the loop thread."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, bool]] = []
        self.threads: list[int] = []
        self.loop_threads: list[int] = []
        self.error: Exception | None = None
        self.result: dict[str, Any] | None = None

    def __call__(self, bot_id: str, cancelled: Callable[[], bool]) -> dict[str, Any]:
        self.calls.append((bot_id, cancelled()))
        self.threads.append(threading.get_ident())
        if self.error is not None:
            raise self.error
        return self.result if self.result is not None else _answer(bot_id)


def _app(rig: Rig, files: Files | None, seen: Seen | None = None) -> Starlette:
    def authorized(request: Request) -> bool:
        if seen is not None:
            seen.loop_threads.append(threading.get_ident())
        return request.headers.get("authorization") == BEARER["Authorization"]

    return Starlette(
        routes=bots_api.bot_routes(
            rig.service,
            authorized=authorized,
            origins=frozenset({ORIGIN}),
            workers=rig.workers,
            admission_lock=rig.lock,
            prepare_chat=rig.prepare_chat,
            chat_status=rig.chat_status,
            busy=lambda _session_id: False,
            scheduler_status=lambda: {"state": "running", "attended": True, "paused": False},
            delivery_status=rig.delivery_status,
            set_delivery=rig.set_delivery,
            revoke=rig.revoke,
            wake=rig.wake,
            files=files,
        )
    )


def _path(rig: Rig) -> str:
    return f"{BASE}/{rig.bot['bot_id']}/files"


def test_files_route_is_private_and_answers_the_callables_body_exactly(service: Any) -> None:
    rig = Rig(service)
    seen = Seen()
    body = seen.result = _answer(rig.bot["bot_id"])
    path = _path(rig)
    with TestClient(_app(rig, seen, seen)) as client:
        assert client.get(path).status_code == 401
        assert client.get(path, headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert (
            client.get(path, headers={**BEARER, "Origin": "https://example.invalid"}).status_code
            == 403
        )
        assert client.get(path + "?x=1", headers=BEARER).status_code == 400
        assert seen.calls == []
        response = client.get(path, headers={**BEARER, "Origin": ORIGIN})
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == body
    assert list(response.json()) == [
        "bot_id",
        "files",
        "state",
        "reason",
        "agents",
        "scanned",
        "total",
    ]
    assert seen.calls == [(rig.bot["bot_id"], False)]
    assert rig.prepare_calls == 0 and rig.inspected == []


def test_a_refused_request_never_reaches_the_callable_even_with_a_bad_id(service: Any) -> None:
    rig = Rig(service)
    seen = Seen()
    with TestClient(_app(rig, seen)) as client:
        assert client.get(f"{BASE}/not-a-uuid/files", headers=BEARER).status_code == 400
        assert (
            client.get(f"{BASE}/{rig.bot['bot_id'].upper()}/files", headers=BEARER).status_code
            == 400
        )
    assert seen.calls == []


def test_without_a_wired_callable_the_route_is_not_found(service: Any) -> None:
    rig = Rig(service)
    with TestClient(_app(rig, None)) as client:
        response = client.get(_path(rig), headers=BEARER)
    assert response.status_code == 404 and response.json()["error"]["code"] == "not_found"
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("not_found", 404),
        ("workspace_restart_required", 409),
        ("workspace_missing", 422),
        ("overloaded", 429),
        ("corrupt", 503),
        ("unavailable", 503),
    ],
)
def test_the_callables_refusals_keep_their_fixed_codes(
    service: Any, code: str, status: int
) -> None:
    rig = Rig(service)
    seen = Seen()
    seen.error = BotError(code)
    with TestClient(_app(rig, seen)) as client:
        response = client.get(_path(rig), headers=BEARER)
    assert response.status_code == status and response.json()["error"]["code"] == code
    assert response.headers["cache-control"] == "no-store"


def test_an_unexpected_failure_answers_unavailable_without_its_text(
    service: Any, caplog: pytest.LogCaptureFixture
) -> None:
    rig = Rig(service)
    seen = Seen()
    seen.error = RuntimeError("synthetic-secret-value")
    with TestClient(_app(rig, seen)) as client:
        response = client.get(_path(rig), headers=BEARER)
    assert response.status_code == 503 and response.json()["error"]["code"] == "unavailable"
    assert "synthetic-secret-value" not in response.text + caplog.text


def test_an_oversized_answer_is_refused_by_the_route_budget(
    service: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(service)
    seen = Seen()
    monkeypatch.setattr(bots_api, "MAX_RESPONSE", 64)
    with TestClient(_app(rig, seen)) as client:
        response = client.get(_path(rig), headers=BEARER)
    assert response.status_code == 503 and len(response.content) < 256


def test_a_post_to_the_files_path_is_not_a_files_read(service: Any) -> None:
    rig = Rig(service)
    seen = Seen()
    with TestClient(_app(rig, seen)) as client:
        response = client.post(_path(rig), headers=WRITE, json={})
    assert response.status_code == 404 and seen.calls == []


def test_the_callable_runs_off_the_event_loop(service: Any) -> None:
    rig = Rig(service)
    seen = Seen()
    with TestClient(_app(rig, seen, seen)) as client:
        assert client.get(_path(rig), headers=BEARER).status_code == 200
    assert seen.threads and seen.loop_threads and seen.threads[0] != seen.loop_threads[0]


async def test_the_callable_hears_a_client_disconnect(service: Any) -> None:
    rig = Rig(service)
    entered = threading.Event()
    release = threading.Event()
    heard: list[bool] = []

    def files(bot_id: str, cancelled: Callable[[], bool]) -> dict[str, Any]:
        entered.set()
        release.wait(HANG_GUARD_S)
        heard.append(cancelled())
        return _answer(bot_id)

    leave = asyncio.Event()

    async def receive() -> Any:
        await leave.wait()
        return {"type": "http.disconnect"}

    bot_id = rig.bot["bot_id"]
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": f"{BASE}/{bot_id}/files",
            "query_string": b"",
            "path_params": {"bot_id": bot_id},
            "headers": [(b"authorization", BEARER["Authorization"].encode("ascii"))],
        },
        receive=receive,
    )
    route = next(
        route
        for route in _app(rig, files).routes
        if isinstance(route, Route) and route.path.endswith("/files")
    )
    worker = asyncio.create_task(route.endpoint(request))
    assert await asyncio.to_thread(entered.wait, HANG_GUARD_S)
    leave.set()
    for _ in range(5):  # the watcher task runs once per loop turn, no timer involved
        await asyncio.sleep(0)
    release.set()
    response = await worker
    assert response.status_code == 200 and heard == [True]
