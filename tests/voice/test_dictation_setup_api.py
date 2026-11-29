"""voice_api's dictation-setup routes (`/api/v2/voice/setup*`), over fakes, plus
`server.create_app`'s dictation-setup wiring: the default `DictationSetup.create(data_dir)`, the
setup routes reaching the real app, and `setup.close()` at shutdown."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, cast

import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.testclient import TestClient
from starlette.websockets import WebSocket

from tests.test_server import BEARER, ORIGIN, running
from viki_agent import server
from viki_agent.voice.dictation_setup import DictationSetup
from viki_agent.voice.voice_api import voice_routes
from viki_agent.voice.voice_models import IN_APP_MODELS
from viki_agent.voice.voice_pack_install import PackRefused
from viki_agent.voice.voice_service import VoiceService

POST_HEADERS = {**BEARER, "origin": ORIGIN}
STATUS_VIEW = {
    "models": [
        {
            "model": "small-q8_0",
            "state": "not_installed",
            "error": None,
            "progress": None,
            "download_bytes": 1,
        }
    ],
    "free_bytes": 1,
}
SETUP_PATH = "/api/v2/voice/setup"
INSTALL_PATH = "/api/v2/voice/setup/install"
CANCEL_PATH = "/api/v2/voice/setup/cancel"


class FakeService:
    """The dictation service `voice_routes` always requires; unused by any test here."""

    async def status(self) -> dict[str, object]:
        return {"state": "ready"}


class FakeSetup:
    def __init__(self) -> None:
        self.status_view: dict[str, object] = dict(STATUS_VIEW)
        self.installed: list[str] = []
        self.cancelled = 0
        self.refusal: PackRefused | None = None

    async def status(self) -> dict[str, object]:
        return self.status_view

    async def install(self, model: str) -> dict[str, object]:
        if self.refusal is not None:
            raise self.refusal
        self.installed.append(model)
        return self.status_view

    async def cancel(self) -> dict[str, object]:
        self.cancelled += 1
        return self.status_view

    async def close(self) -> None:
        pass


async def refuse_auth(websocket: WebSocket) -> bool:
    await websocket.close(code=4401)
    return False


def build(
    *,
    setup: FakeSetup | DictationSetup | None = None,
    workers: set[asyncio.Task[Any]] | None = None,
) -> Starlette:
    def authorized(request: Request) -> bool:
        return request.headers.get("authorization") == BEARER["authorization"]

    routes = voice_routes(
        cast(VoiceService, FakeService()),
        authorized=authorized,
        origins=frozenset({ORIGIN}),
        workers=set() if workers is None else workers,
        authenticate=refuse_auth,
        setup=cast(DictationSetup, setup) if setup is not None else None,
    )
    return Starlette(routes=routes)


# --- GET /api/v2/voice/setup ----------------------------------------------------------------------


def test_setup_status_has_its_shape_and_is_not_cached() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.get(SETUP_PATH, headers=BEARER)
    assert (response.status_code, response.json()) == (200, {"setup": setup.status_view})
    assert response.headers["cache-control"] == "no-store"


def test_setup_status_query_is_refused() -> None:
    with TestClient(build(setup=FakeSetup())) as client:
        response = client.get(f"{SETUP_PATH}?x=1", headers=BEARER)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_query"


def test_setup_routes_not_registered_without_setup() -> None:
    with TestClient(build()) as client:
        assert client.get(SETUP_PATH, headers=BEARER).status_code == 404
        install = client.post(INSTALL_PATH, json={"model": "small-q8_0"}, headers=POST_HEADERS)
        assert install.status_code == 404
        assert client.post(CANCEL_PATH, json={}, headers=POST_HEADERS).status_code == 404


# --- the Bearer and Origin checks every route shares -----------------------------------------


def test_setup_routes_need_the_bearer() -> None:
    with TestClient(build(setup=FakeSetup())) as client:
        for headers in ({}, {"authorization": "Bearer other"}):
            responses = [
                client.get(SETUP_PATH, headers=headers),
                client.post(INSTALL_PATH, json={"model": "small-q8_0"}, headers=headers),
                client.post(CANCEL_PATH, json={}, headers=headers),
            ]
            for response in responses:
                assert response.status_code == 401
                assert response.json()["error"]["code"] == "unauthorized"


def test_post_needs_origin() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        for path, body in ((INSTALL_PATH, {"model": "small-q8_0"}), (CANCEL_PATH, {})):
            assert client.post(path, json=body, headers=BEARER).status_code == 403
            foreign = {**BEARER, "origin": "https://evil.example"}
            assert client.post(path, json=body, headers=foreign).status_code == 403
            assert client.post(path, json=body, headers=POST_HEADERS).status_code == 200


# --- POST /api/v2/voice/setup/install ----------------------------------------------------------


@pytest.mark.parametrize("model", IN_APP_MODELS)
def test_install_calls_the_facade(model: str) -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.post(INSTALL_PATH, json={"model": model}, headers=POST_HEADERS)
    assert (response.status_code, response.json()) == (200, {"setup": setup.status_view})
    assert setup.installed == [model]


def test_install_refuses_an_unknown_model() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.post(INSTALL_PATH, json={"model": "not-a-model"}, headers=POST_HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_body"
    assert setup.installed == []


def test_install_with_an_unknown_model_never_reaches_the_real_facade(tmp_path: Path) -> None:
    """`DictationSetup.install()` raises `KeyError` for an id outside `IN_APP_MODELS`; the route's
    own body validator must refuse first, so that `KeyError` never happens (and nothing spawns)."""
    setup = DictationSetup.create(tmp_path)
    with TestClient(build(setup=setup)) as client:
        response = client.post(INSTALL_PATH, json={"model": "not-a-model"}, headers=POST_HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_body"


def test_install_refuses_a_non_string_model() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.post(INSTALL_PATH, json={"model": 1}, headers=POST_HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_body"
    assert setup.installed == []


def test_install_refuses_extra_keys() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.post(
            INSTALL_PATH, json={"model": "small-q8_0", "extra": 1}, headers=POST_HEADERS
        )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_body"
    assert setup.installed == []


def test_install_refuses_a_non_object_body() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.post(INSTALL_PATH, json=["small-q8_0"], headers=POST_HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_body"
    assert setup.installed == []


def test_install_refuses_an_oversized_body() -> None:
    setup = FakeSetup()
    oversized = {"model": "small-q8_0", "pad": "x" * 2000}
    with TestClient(build(setup=setup)) as client:
        response = client.post(INSTALL_PATH, json=oversized, headers=POST_HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_body"
    assert setup.installed == []


def test_install_busy_maps_to_fixed_status_and_message() -> None:
    setup = FakeSetup()
    setup.refusal = PackRefused("dictation_busy")
    with TestClient(build(setup=setup)) as client:
        response = client.post(INSTALL_PATH, json={"model": "small-q8_0"}, headers=POST_HEADERS)
    assert (response.status_code, response.json()["error"]) == (
        409,
        {
            "code": "dictation_busy",
            "message": "Dictation files are being installed. Try again when it finishes.",
        },
    )


# --- POST /api/v2/voice/setup/cancel -----------------------------------------------------------


def test_cancel_calls_the_facade() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.post(CANCEL_PATH, json={}, headers=POST_HEADERS)
    assert (response.status_code, response.json()) == (200, {"setup": setup.status_view})
    assert setup.cancelled == 1


def test_cancel_needs_empty_body() -> None:
    setup = FakeSetup()
    with TestClient(build(setup=setup)) as client:
        response = client.post(CANCEL_PATH, json={"x": 1}, headers=POST_HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_body"
    assert setup.cancelled == 0


# --- server wiring: the real app, the default facade, close() at shutdown ----------------------


class FakeWiredSetup:
    def __init__(self) -> None:
        self.closed = False
        self.status_view: dict[str, object] = dict(STATUS_VIEW)

    async def status(self) -> dict[str, object]:
        return self.status_view

    async def install(self, model: str) -> dict[str, object]:
        return self.status_view

    async def cancel(self) -> dict[str, object]:
        return self.status_view

    async def close(self) -> None:
        self.closed = True


class _DictationSetupStub:
    """Monkeypatched in place of `server.DictationSetup`: `.create()` hands back one fixed fake,
    the way the real classmethod hands back one real `DictationSetup`."""

    def __init__(self, instance: FakeWiredSetup) -> None:
        self.instance = instance
        self.data_dir: Path | None = None

    def create(self, data_dir: Path) -> FakeWiredSetup:
        self.data_dir = data_dir
        return self.instance


def test_default_setup_is_built_from_dictation_setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeWiredSetup()
    stub = _DictationSetupStub(fake)
    monkeypatch.setattr(server, "DictationSetup", stub)
    with running(tmp_path) as app:
        response = app.client.get(SETUP_PATH, headers=BEARER)
    assert (response.status_code, response.json()) == (200, {"setup": fake.status_view})
    assert stub.data_dir == tmp_path / "data"


def test_shutdown_closes_the_setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeWiredSetup()
    monkeypatch.setattr(server, "DictationSetup", _DictationSetupStub(fake))
    with running(tmp_path):
        assert fake.closed is False
    assert fake.closed is True


def test_setup_post_needs_origin_on_the_real_app(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(server, "DictationSetup", _DictationSetupStub(FakeWiredSetup()))
    with running(tmp_path) as app:
        for path, body in ((INSTALL_PATH, {"model": "small-q8_0"}), (CANCEL_PATH, {})):
            assert app.client.post(path, json=body, headers=BEARER).status_code == 403
            foreign = {**BEARER, "origin": "https://evil.example"}
            assert app.client.post(path, json=body, headers=foreign).status_code == 403
            assert app.client.post(path, json=body, headers=POST_HEADERS).status_code == 200
