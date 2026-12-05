"""The storage routes (`storage_api`): the report read and the two reclaim owner gates, over stub
services recording each call, over the real `StorageReport`, and over the real `Reclaimer` with
a stand-in worktree service and stand-in folder functions.

The gate (the window's Bearer, a listed Origin, no query, one exact body) refuses before any
service call, and a chat's `viki-agent` grant token is refused like any other; `reclaim_busy` and
`reclaim_expired` answer 409 with fixed words; a client that leaves does not cancel a deletion,
so the tree's guard stays held until the deletion thread ends. Nothing on disk is touched.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from starlette.applications import Starlette
from starlette.routing import Route
from starlette.testclient import TestClient

from viki_agent import server
from viki_agent.app.agent_grants import AgentGrants
from viki_agent.code import storage_api, worktree_reclaim
from viki_agent.code.code_files import CodeError
from viki_agent.code.projects import MIN_FREE_BYTES
from viki_agent.code.storage_api import (
    MAX_BODY_BYTES,
    MAX_STORAGE_REQUESTS,
    OWNER_GATES,
    storage_routes,
)
from viki_agent.code.storage_sizes import GIB, RowSize, SizesSnapshot, StorageReport, TempSize
from viki_agent.code.worktree_reclaim import Reclaimer
from viki_agent.code.worktrees import IdleTree
from viki_agent.storage import StateError

HANG_GUARD_S = 10  # bounds a wait on an event that normally fires in milliseconds
ORIGIN = "https://app.invalid"
WINDOW_TOKEN = "window-token"
TOKEN = "T" * 43  # a preview token's shape: 43 URL-safe characters
JSON = {
    "Authorization": f"Bearer {WINDOW_TOKEN}",
    "Origin": ORIGIN,
    "Content-Type": "application/json",
}
WT = "22222222-2222-4222-8222-222222222222"
WT_OUT = "33333333-3333-4333-8333-333333333333"
WS = "11111111-1111-4111-8111-111111111111"
AT = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)
HOME = Path("C:/home/me/work")  # neutral and never touched
TREE = HOME / "alphaproj" / "betatree"
ROOT = Path("C:/code/alpharepo")
PATHS = ("C:/home", "C:\\\\home", "alphaproj", "betatree", "alpharepo")
STORAGE = "/api/v2/storage"
PREVIEW = "/api/v2/storage/reclaim/preview"
RECLAIM = "/api/v2/storage/reclaim"
# Each POST's well-formed body, as the window sends it.
POSTS: dict[str, tuple[str, dict[str, Any]]] = {
    "preview": (PREVIEW, {}),
    "reclaim": (RECLAIM, {"token": TOKEN}),
}
REPORT: dict[str, Any] = {
    "measured_at": None,
    "measuring": True,
    "work_home": {
        "bytes": None,
        "complete": False,
        "free_bytes": None,
        "floor_bytes": MIN_FREE_BYTES,
        "budget_bytes": None,
        "over_budget": False,
    },
    "session_temp": {"bytes": None, "folders": 0},
    "worktrees": [],
}
PREVIEWED: dict[str, Any] = {
    "token": TOKEN,
    "expires_at": "2026-12-05T10:10:00.000Z",
    "bytes": 100,
    "worktrees": [
        {
            "worktree_id": WT,
            "workspace_id": WS,
            "bytes": 100,
            "entries": [{"name": "node_modules/", "bytes": 100}],
            "more": 0,
        }
    ],
    "skipped": [],
}
RECLAIMED: dict[str, Any] = {
    "bytes": 100,
    "worktrees": [
        {"worktree_id": WT, "outcome": "reclaimed", "bytes": 100, "deleted": 1, "left": 0}
    ],
}


class Stub:
    """Stands in for `StorageReport` and `Reclaimer`: records each call and answers a fixed
    reply, or raises what it was given. With `gate` a call waits there once it has started."""

    def __init__(self, raises: BaseException | None = None) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.raises = raises
        self.gate: asyncio.Event | None = None
        self.entered: asyncio.Event | None = None
        self.expect = 1
        self.log: list[str] = []

    async def _act(self, name: str, args: tuple[Any, ...]) -> None:
        self.calls.append((name, args))
        if self.entered is not None and len(self.calls) == self.expect:
            self.entered.set()
        self.log.append("started")
        if self.gate is not None:
            await self.gate.wait()
        if self.raises is not None:
            raise self.raises
        self.log.append("finished")

    async def answer(self) -> dict[str, Any]:
        await self._act("answer", ())
        return REPORT

    async def preview(self) -> dict[str, Any]:
        await self._act("preview", ())
        return PREVIEWED

    async def reclaim(self, token: str) -> dict[str, Any]:
        await self._act("reclaim", (token,))
        return RECLAIMED


def _window(request: Any) -> bool:
    """The server's own window-token check, as `create_app` wires `authorized`."""
    return server._bearer_ok(request, WINDOW_TOKEN)  # pyright: ignore[reportPrivateUsage]


def _app(
    report: Any, reclaimer: Any | None = None, workers: set[asyncio.Task[Any]] | None = None
) -> Starlette:
    return Starlette(
        routes=storage_routes(
            report,
            report if reclaimer is None else reclaimer,
            authorized=_window,
            origins=frozenset({ORIGIN}),
            workers=set() if workers is None else workers,
        )
    )


def post(client: TestClient, url: str, fields: Any = None, **kwargs: Any) -> Any:
    headers = kwargs.pop("headers", JSON)
    content = kwargs.pop("content", None)
    return client.post(
        url, content=json.dumps(fields) if content is None else content, headers=headers
    )


def call(client: TestClient, route: str, **headers: str) -> Any:
    """The POST's well-formed request, with `headers` replacing the defaults."""
    url, fields = POSTS[route]
    return post(client, url, fields, headers=headers if headers else JSON)


def _refused(response: Any, status: int, code: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert list(body) == ["error"]
    error = body["error"]
    assert set(error) == {"code", "message"}
    assert error["code"] == code and error["message"] and error["message"].isascii()
    for secret in (TOKEN, *PATHS):
        assert secret not in response.text
    return error


def _answer(response: Any) -> Any:
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


# --- the routes and their answers ---------------------------------------------------------------


def test_the_routes_are_the_read_and_exactly_the_owner_gates() -> None:
    app = _app(Stub())
    routes = {
        (method, route.path)
        for route in app.routes
        if isinstance(route, Route)
        for method in route.methods or set()
        if method != "HEAD"
    }
    assert routes == {("GET", STORAGE)} | OWNER_GATES
    assert {("POST", PREVIEW), ("POST", RECLAIM)} == OWNER_GATES


def test_each_route_answers_its_service_and_passes_the_token_as_sent() -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        read = _answer(client.get(STORAGE, headers=JSON))
        previewed = _answer(call(client, "preview"))
        reclaimed = _answer(call(client, "reclaim"))
    assert (read, previewed, reclaimed) == (REPORT, PREVIEWED, RECLAIMED)
    assert stub.calls == [("answer", ()), ("preview", ()), ("reclaim", (TOKEN,))]


class _Sizes:
    """Stands in for `StorageSizes`: a fixed snapshot, counting the nudges."""

    def __init__(self) -> None:
        self.nudges = 0

    def nudge(self) -> None:
        self.nudges += 1

    def snapshot(self) -> SizesSnapshot:
        return SizesSnapshot(
            measured_at=AT,
            measuring=False,
            rows={WT: RowSize(100, 20, AT, True)},
            session_temp=TempSize(5, 1, AT),
        )


class _Rows:
    def worktrees_in_states(self, states: Any) -> list[dict[str, Any]]:
        assert tuple(states) == ("ready",)
        return [
            {"worktree_id": WT, "workspace_id": WS, "path": str(TREE)},
            {"worktree_id": WT_OUT, "workspace_id": WS, "path": str(ROOT / "outside")},
        ]


def test_the_read_answers_the_real_reports_shape_without_a_path() -> None:
    sizes = _Sizes()
    report = StorageReport(
        cast(Any, sizes),
        _Rows(),
        work_home=lambda: HOME,
        budget_gb=lambda: 1,
        free_bytes=lambda _home: 50 * GIB,
    )
    with TestClient(_app(report, Stub())) as client:
        response = client.get(STORAGE, headers=JSON)
    body = _answer(response)
    stamp = "2026-12-05T10:00:00.000Z"
    assert body == {
        "measured_at": stamp,
        "measuring": False,
        "work_home": {
            "bytes": 120,
            "complete": True,
            "free_bytes": 50 * GIB,
            "floor_bytes": MIN_FREE_BYTES,
            "budget_bytes": GIB,
            "over_budget": False,
        },
        "session_temp": {"bytes": 5, "folders": 1},
        "worktrees": [
            {
                "worktree_id": WT,
                "workspace_id": WS,
                "in_home": True,
                "tree_bytes": 100,
                "scratch_bytes": 20,
                "measured_at": stamp,
                "state": "measured",
            },
            {
                "worktree_id": WT_OUT,
                "workspace_id": WS,
                "in_home": False,
                "tree_bytes": None,
                "scratch_bytes": None,
                "measured_at": None,
                "state": "pending",
            },
        ],
    }
    assert list(body) == ["measured_at", "measuring", "work_home", "session_temp", "worktrees"]
    assert sizes.nudges == 1
    for path in PATHS:
        assert path not in response.text


# --- the read's gate ----------------------------------------------------------------------------


def test_the_read_needs_the_window_bearer_and_no_foreign_origin_or_query() -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        for bearer in ({}, {"Authorization": "Bearer other"}, {"Authorization": WINDOW_TOKEN}):
            _refused(client.get(STORAGE, headers={"Origin": ORIGIN, **bearer}), 401, "unauthorized")
        for origin in ("https://evil.invalid", "null", ORIGIN + "/"):
            headers = {**JSON, "Origin": origin}
            _refused(client.get(STORAGE, headers=headers), 403, "forbidden_origin")
        for query in ("?x=1", "?a", "?="):
            _refused(client.get(STORAGE + query, headers=JSON), 400, "invalid_query")
        assert stub.calls == []
        # The window's own Origin, or none (a read the app makes for itself), is answered.
        _answer(client.get(STORAGE, headers=JSON))
        _answer(client.get(STORAGE, headers={"Authorization": f"Bearer {WINDOW_TOKEN}"}))
    assert len(stub.calls) == 2


def test_a_read_failure_is_503_with_one_warning_naming_the_type(
    caplog: pytest.LogCaptureFixture,
) -> None:
    stub = Stub(StateError("unavailable"))
    with caplog.at_level(logging.WARNING), TestClient(_app(stub)) as client:
        _refused(client.get(STORAGE, headers=JSON), 503, "unavailable")
        stub.raises = OSError(f"{TREE} secret")
        _refused(client.get(STORAGE, headers=JSON), 503, "unavailable")
    records = [r for r in caplog.records if r.name == storage_api.__name__]
    assert [(r.levelno, r.getMessage()) for r in records] == [
        (logging.WARNING, "storage route failed (OSError)")
    ]


# --- the owner gates: Bearer, a chat's grant, Origin, query, method -----------------------------


@pytest.mark.parametrize("route", POSTS)
def test_every_gate_needs_the_window_bearer(route: str) -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        for bearer in ({}, {"Authorization": "Bearer other"}, {"Authorization": WINDOW_TOKEN}):
            headers = {"Origin": ORIGIN, "Content-Type": "application/json", **bearer}
            _refused(call(client, route, **headers), 401, "unauthorized")
    assert stub.calls == []


@pytest.mark.parametrize("route", POSTS)
def test_a_chats_grant_token_is_refused_before_any_work(route: str) -> None:
    grants = AgentGrants(Path("C:/code/viki-agent"))
    grant = grants.issue(str(uuid.uuid4()))
    assert grant is not None
    # A live grant: the agent surface would admit this key.
    assert grants.find(grant.id, grant.token) is grant
    stub = Stub()
    with TestClient(_app(stub)) as client:
        as_grant = {**JSON, "Authorization": f"Bearer {grant.token}"}
        _refused(call(client, route, **as_grant), 401, "unauthorized")
        assert stub.calls == []
        _answer(call(client, route))
    assert len(stub.calls) == 1


@pytest.mark.parametrize("route", POSTS)
def test_every_gate_needs_a_listed_origin(route: str) -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        plain = {"Authorization": f"Bearer {WINDOW_TOKEN}", "Content-Type": "application/json"}
        _refused(call(client, route, **plain), 403, "forbidden_origin")
        for origin in ("https://evil.invalid", "null", ORIGIN + "/"):
            _refused(call(client, route, **{**JSON, "Origin": origin}), 403, "forbidden_origin")
        assert stub.calls == []
        _answer(call(client, route))
    assert len(stub.calls) == 1


@pytest.mark.parametrize("query", ["?x=1", "?token=" + TOKEN, "?a", "?="])
@pytest.mark.parametrize("route", POSTS)
def test_any_query_on_a_gate_is_400_invalid_query(route: str, query: str) -> None:
    url, fields = POSTS[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        _refused(post(client, url + query, fields), 400, "invalid_query")
    assert stub.calls == []


def test_another_method_is_405() -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        for url in (PREVIEW, RECLAIM):
            assert client.get(url, headers=JSON).status_code == 405
            assert client.put(url, headers=JSON).status_code == 405
        assert client.post(STORAGE, headers=JSON).status_code == 405
        assert client.delete(STORAGE, headers=JSON).status_code == 405
    assert stub.calls == []


# --- the exact bodies ---------------------------------------------------------------------------

BAD_TOKENS: list[Any] = [
    "T" * 42,
    "T" * 44,
    "",
    "T" * 42 + "=",
    "T" * 42 + "/",
    "T" * 42 + "+",
    "T" * 42 + "\u00e9",
    "T" * 42 + "\n",
    43,
    None,
    ["T" * 43],
    {"t": "T" * 43},
]
BAD_BODIES: list[Any] = [
    pytest.param("preview", {"token": TOKEN}, id="preview-token"),
    pytest.param("preview", {"x": 1}, id="preview-extra"),
    pytest.param("reclaim", {}, id="reclaim-empty"),
    pytest.param("reclaim", {"token": TOKEN, "x": 1}, id="reclaim-extra"),
    pytest.param("reclaim", {"Token": TOKEN}, id="reclaim-case"),
    *[
        pytest.param("reclaim", {"token": bad}, id=f"reclaim-token-{index}")
        for index, bad in enumerate(BAD_TOKENS)
    ],
]


@pytest.mark.parametrize(("route", "body"), BAD_BODIES)
def test_a_body_of_any_other_shape_is_400_invalid_body(route: str, body: Any) -> None:
    url, _fields = POSTS[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        _refused(post(client, url, body), 400, "invalid_body")
    assert stub.calls == []


@pytest.mark.parametrize("route", POSTS)
@pytest.mark.parametrize(
    "raw", ["", "{", "[]", "null", '"x"', "5", "NaN", '{"token":"\\ud800"}', b"\xff\xfe"]
)
def test_a_body_that_is_not_one_json_object_is_400_invalid_body(
    route: str, raw: str | bytes
) -> None:
    url, _fields = POSTS[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        _refused(post(client, url, content=raw), 400, "invalid_body")
    assert stub.calls == []


@pytest.mark.parametrize("route", POSTS)
def test_a_duplicate_key_or_another_content_type_is_400_invalid_body(route: str) -> None:
    url, fields = POSTS[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        duplicate = '{"token":"' + TOKEN + '","token":"' + TOKEN + '"}'
        _refused(post(client, url, content=duplicate), 400, "invalid_body")
        for extra in ({"Content-Type": "text/plain"}, {"Content-Encoding": "gzip"}):
            response = post(client, url, fields, headers={**JSON, **extra})
            _refused(response, 400, "invalid_body")
    assert stub.calls == []


@pytest.mark.parametrize("route", POSTS)
def test_a_body_over_the_limit_is_413_too_large(route: str) -> None:
    url, fields = POSTS[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        too_big = post(client, url, content=json.dumps(fields).ljust(MAX_BODY_BYTES + 1))
        _refused(too_big, 413, "too_large")
        assert stub.calls == []
        _answer(post(client, url, content=json.dumps(fields).ljust(MAX_BODY_BYTES)))
    assert [name for name, _args in stub.calls] == [route]


# --- what the reclaimer raises ------------------------------------------------------------------

WORDS = {
    "reclaim_busy": "Storage is already being checked or reclaimed.",
    "reclaim_expired": "This preview has expired. Preview again.",
}


def test_the_clients_refusal_list_is_the_routes_table() -> None:
    # frontend/src/clients/code/storageApi.ts STORAGE_REFUSALS.
    client = {
        "reclaim_expired": 409,
        "reclaim_busy": 409,
        "invalid_body": 400,
        "invalid_query": 400,
        "unauthorized": 401,
        "forbidden_origin": 403,
        "overloaded": 429,
        "unavailable": 503,
    }
    assert {code: storage_api.STATUS[code] for code in client} == client
    assert {code: storage_api.MESSAGES[code] for code in WORDS} == WORDS


@pytest.mark.parametrize("route", POSTS)
def test_busy_and_expired_are_409_with_the_plans_words(
    caplog: pytest.LogCaptureFixture, route: str
) -> None:
    stub = Stub()
    with caplog.at_level(logging.WARNING), TestClient(_app(stub)) as client:
        for code, words in WORDS.items():
            stub.raises = CodeError(code)
            assert _refused(call(client, route), 409, code)["message"] == words
        stub.raises = CodeError("a_code_nobody_mapped")
        _refused(call(client, route), 503, "unavailable")
        stub.raises = StateError("unavailable")
        _refused(call(client, route), 503, "unavailable")
        stub.raises = OSError(f"{TREE} secret")
        _refused(call(client, route), 503, "unavailable")
    assert len(stub.calls) == 5
    records = [r for r in caplog.records if r.name == storage_api.__name__]
    assert [(r.levelno, r.getMessage()) for r in records] == [
        (logging.WARNING, "storage route failed (OSError)")
    ]


# --- capacity and cancellation ------------------------------------------------------------------


async def test_a_third_request_is_429_overloaded_and_the_permits_come_back() -> None:
    assert MAX_STORAGE_REQUESTS == 2
    stub = Stub()
    stub.gate, stub.entered, stub.expect = asyncio.Event(), asyncio.Event(), 2
    workers: set[asyncio.Task[Any]] = set()
    report = Stub()
    transport = httpx.ASGITransport(app=_app(report, stub, workers))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:

        async def send(route: str) -> httpx.Response:
            url, fields = POSTS[route]
            return await client.post(url, content=json.dumps(fields), headers=JSON)

        calls = [asyncio.create_task(send("preview")), asyncio.create_task(send("reclaim"))]
        await asyncio.wait_for(stub.entered.wait(), HANG_GUARD_S)
        assert len(workers) == 2
        _refused(await send("preview"), 429, "overloaded")
        # The read is not an owner gate and takes no permit.
        assert (await client.get(STORAGE, headers=JSON)).status_code == 200
        assert report.calls == [("answer", ())]
        stub.gate.set()
        assert [r.status_code for r in await asyncio.gather(*calls)] == [200, 200]
        await asyncio.sleep(0)
        assert not workers
        assert (await send("preview")).status_code == 200


@pytest.mark.parametrize("route", POSTS)
async def test_a_client_that_leaves_does_not_cancel_the_work(route: str) -> None:
    stub = Stub()
    stub.gate, stub.entered = asyncio.Event(), asyncio.Event()
    workers: set[asyncio.Task[Any]] = set()
    transport = httpx.ASGITransport(app=_app(stub, workers=workers))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        url, fields = POSTS[route]
        request = asyncio.create_task(client.post(url, content=json.dumps(fields), headers=JSON))
        await asyncio.wait_for(stub.entered.wait(), HANG_GUARD_S)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        assert stub.log == ["started"] and len(workers) == 1
        stub.gate.set()
        await asyncio.wait_for(asyncio.gather(*workers), HANG_GUARD_S)
        await asyncio.sleep(0)
    assert stub.log == ["started", "finished"] and not workers


class _Trees:
    """Stands in for `WorktreeService`: one idle tree, and `reclaim_in` running `act` in a thread
    with `held` true meanwhile, as the real one holds its guard and lease."""

    def __init__(self) -> None:
        self.held = False

    async def idle_trees(
        self, deadline: float | None = None
    ) -> tuple[list[IdleTree], list[tuple[str, str]]]:
        row = {"worktree_id": WT, "workspace_id": WS, "path": str(TREE)}
        return [IdleTree(cast(Any, row), ROOT)], []

    async def reclaim_in(self, worktree_id: str, act: Any) -> Any:
        assert worktree_id == WT
        self.held = True
        try:
            return await asyncio.to_thread(act, TREE, ROOT)
        finally:
            self.held = False


async def test_a_cancelled_reclaim_keeps_the_guard_until_the_deletion_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started, release = threading.Event(), threading.Event()
    deleted: list[str] = []

    def delete(tree: Path, name: str, _trash: Path) -> bool:
        started.set()
        assert release.wait(HANG_GUARD_S)
        deleted.append(name)
        return True

    monkeypatch.setattr(
        worktree_reclaim, "ignored_folders", lambda _git, _tree, _root: ["node_modules/"]
    )
    monkeypatch.setattr(worktree_reclaim, "folder_bytes", lambda _tree, _name: 100)
    monkeypatch.setattr(worktree_reclaim, "delete_folder", delete)
    trees = _Trees()
    reclaimed: list[int] = []
    reclaimer = Reclaimer(
        cast(Any, trees),
        cast(Any, None),
        token=lambda: TOKEN,
        reclaimed=lambda: reclaimed.append(1),
    )
    workers: set[asyncio.Task[Any]] = set()
    transport = httpx.ASGITransport(app=_app(Stub(), reclaimer, workers))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        previewed = await client.post(PREVIEW, content="{}", headers=JSON)
        assert previewed.status_code == 200 and previewed.json()["token"] == TOKEN
        body = json.dumps({"token": TOKEN})
        request = asyncio.create_task(client.post(RECLAIM, content=body, headers=JSON))
        assert await asyncio.to_thread(started.wait, HANG_GUARD_S)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        # The deletion thread still runs: the guard is held and the reclaimer stays busy.
        assert trees.held and len(workers) == 1 and deleted == []
        busy = await client.post(PREVIEW, content="{}", headers=JSON)
        assert busy.status_code == 409 and busy.json()["error"]["code"] == "reclaim_busy"
        release.set()
        await asyncio.wait_for(asyncio.gather(*workers), HANG_GUARD_S)
        await asyncio.sleep(0)
        assert not trees.held and not workers
        assert deleted == ["node_modules/"] and reclaimed == [1]
        # Released: the next preview runs; a token not the held plan's is still refused.
        assert (await client.post(PREVIEW, content="{}", headers=JSON)).status_code == 200
        stale = await client.post(RECLAIM, content=json.dumps({"token": "U" * 43}), headers=JSON)
        assert stale.status_code == 409 and stale.json()["error"]["code"] == "reclaim_expired"
