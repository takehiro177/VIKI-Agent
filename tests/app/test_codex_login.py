"""Account routes against a scripted local app-server and browser opener."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.applications import Starlette

from viki_agent import protection
from viki_agent.app import codex_login
from viki_agent.app.codex_login import CodexLogin, codex_login_routes

HANG_GUARD_S = 30
BASE = "http://127.0.0.1:8765"
BEARER = {"authorization": "Bearer window-token"}
ORIGIN = {**BEARER, "origin": BASE}
STATUS = "/api/v2/provider/codex"
LOGIN = STATUS + "/login"
LOGIN_ID = "d5cd6cc7-bc44-4275-9a3d-ad335ce317fa"
CALLBACK = "http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback"
AUTH_URL = f"https://auth.openai.com/oauth/authorize?redirect_uri={CALLBACK}&state=local-nonce"


@dataclass
class Script:
    exe: Path | None
    url: str = AUTH_URL
    signed_in: bool = False
    fast_callback: bool = False
    instances: list[FakeRPC] = field(default_factory=list)
    opened: list[str] = field(default_factory=list)

    def spawn(
        self,
        exe: Path,
        cwd: Path,
        *,
        home: Path,
        on_notification: Callable[[str, dict[str, Any]], None] | None = None,
        on_exit: Callable[[], None] | None = None,
    ) -> FakeRPC:
        assert exe == self.exe and cwd.is_absolute() and home == cwd / "codex"
        rpc = FakeRPC(self, on_notification, on_exit)
        self.instances.append(rpc)
        return rpc


class FakeRPC:
    def __init__(
        self,
        script: Script,
        on_notification: Callable[[str, dict[str, Any]], None] | None,
        on_exit: Callable[[], None] | None,
    ) -> None:
        self.script = script
        self.notification = on_notification
        self.exited = on_exit
        self.active = False
        self.closed = asyncio.Event()
        self.calls: list[tuple[str, dict[str, Any] | None]] = []

    async def open(self) -> None:
        self.active = True

    async def call(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        self.calls.append((method, params))
        match method:
            case "account/read":
                return {
                    "requiresOpenaiAuth": True,
                    "account": {
                        "type": "chatgpt",
                        "email": "account@example.invalid",
                        "planType": "plus",
                    }
                    if self.script.signed_in
                    else None,
                }
            case "model/list":
                return {
                    "data": [
                        {
                            "id": "gpt-example",
                            "model": "gpt-example",
                            "displayName": "GPT Example",
                            "description": "Synthetic model",
                            "hidden": False,
                        }
                    ],
                    "nextCursor": None,
                }
            case "account/login/start":
                if self.script.fast_callback:
                    self.complete()
                return {"type": "chatgpt", "loginId": LOGIN_ID, "authUrl": self.script.url}
            case "account/login/cancel":
                return {"status": "canceled"}
            case _:
                raise AssertionError(method)

    def complete(self, login_id: str = LOGIN_ID) -> None:
        assert self.notification is not None
        if login_id == LOGIN_ID:
            self.script.signed_in = True
        self.notification("account/login/completed", {"loginId": login_id, "success": True})

    async def close(self) -> None:
        self.active = False
        if self.exited is not None:
            self.exited()
        self.closed.set()


@pytest.fixture
async def client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[tuple[Script, CodexLogin, httpx.AsyncClient]]:
    script = Script(tmp_path / "codex")
    monkeypatch.setattr(codex_login, "find_cli", lambda: script.exe)
    monkeypatch.setattr(codex_login, "CodexRPC", script.spawn)
    monkeypatch.setattr(codex_login.winproc, "open_external", script.opened.append)
    cwd = tmp_path / "data"
    protection.create_private_directory(cwd)
    service = CodexLogin(cwd)
    routes = codex_login_routes(
        service,
        authorized=lambda request: request.headers.get("authorization") == BEARER["authorization"],
        origins=frozenset({BASE}),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=Starlette(routes=routes)), base_url=BASE
    ) as window:
        try:
            yield script, service, window
        finally:
            await service.close()


async def test_account_reads_latest_status_and_returns_only_model_choices(
    client: tuple[Script, CodexLogin, httpx.AsyncClient],
) -> None:
    script, _, window = client
    response = await window.get(STATUS, headers=BEARER)
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"state": "signed_out", "models": [], "login_pending": False}
    assert script.instances[0].closed.is_set()

    script.signed_in = True
    response = await window.get(STATUS, headers=BEARER)
    assert response.json() == {
        "state": "ready",
        "models": [{"value": "gpt-example", "label": "GPT Example", "description": ""}],
        "login_pending": False,
    }
    assert "account@example.invalid" not in response.text
    assert script.instances[1].closed.is_set()
    assert [method for method, _ in script.instances[1].calls] == ["account/read", "model/list"]

    script.exe = None
    response = await window.get(STATUS, headers=BEARER)
    assert response.json() == {"state": "missing", "models": [], "login_pending": False}
    refusal = await window.post(LOGIN, headers=ORIGIN)
    assert refusal.json()["error"]["code"] == "provider_unavailable"
    assert len(script.instances) == 2


async def test_account_routes_require_a_window_and_ignore_untrusted_targets(
    client: tuple[Script, CodexLogin, httpx.AsyncClient],
) -> None:
    script, _, window = client
    for method, path in [("GET", STATUS), ("POST", LOGIN), ("DELETE", LOGIN)]:
        refusal = await window.request(method, path)
        assert refusal.status_code == 401
        assert refusal.headers["cache-control"] == "no-store"
        assert refusal.json()["error"]["code"] == "unauthorized"
    for method in ("POST", "DELETE"):
        for headers in (BEARER, {**BEARER, "origin": "http://example.invalid"}):
            assert (await window.request(method, LOGIN, headers=headers)).status_code == 403
    assert (await window.post(LOGIN + "?exe=other", headers=ORIGIN)).status_code == 400
    assert not script.instances and not script.opened


@pytest.mark.parametrize("fast", [False, True], ids=["browser-callback", "early-notification"])
async def test_sign_in_opens_the_browser_and_waits_for_its_own_login_id(
    client: tuple[Script, CodexLogin, httpx.AsyncClient],
    fast: bool,
) -> None:
    script, _, window = client
    script.fast_callback = fast
    response = await window.post(LOGIN, headers=ORIGIN)
    assert response.json() == {"opened": True}
    assert response.headers["cache-control"] == "no-store"
    assert script.opened == [AUTH_URL]
    [rpc] = script.instances
    if not fast:
        rpc.complete("a-different-login")
        status = await window.get(STATUS, headers=BEARER)
        assert status.json()["login_pending"] is True
        assert rpc.active and script.instances == [rpc]
        assert (await window.post(LOGIN, headers=ORIGIN)).json()["error"]["code"] == "overloaded"
        rpc.complete()
    await asyncio.wait_for(rpc.closed.wait(), HANG_GUARD_S)
    assert [method for method, _ in rpc.calls] == ["account/login/start", "account/read"]
    assert rpc.calls[0][1] == {"type": "chatgpt"}
    status = await window.get(STATUS, headers=BEARER)
    assert status.json()["state"] == "ready" and not status.json()["login_pending"]


@pytest.mark.parametrize(
    "url",
    [
        AUTH_URL.replace("https:", "http:", 1),
        AUTH_URL.replace("auth.openai.com", "auth.openai.com.example.invalid"),
        AUTH_URL.replace("auth.openai.com", "auth.openai.com@example.invalid"),
        AUTH_URL.replace("/oauth/authorize", "/redirect"),
        AUTH_URL.replace(CALLBACK, "https%3A%2F%2Fexample.invalid%2Fauth%2Fcallback"),
        AUTH_URL + f"&redirect_uri={CALLBACK}",
    ],
)
async def test_bad_oauth_target_is_neither_opened_nor_echoed(
    client: tuple[Script, CodexLogin, httpx.AsyncClient], url: str
) -> None:
    script, _, window = client
    script.url = url
    response = await window.post(LOGIN, headers=ORIGIN)
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "start_failed"
    assert "local-nonce" not in response.text and not script.opened
    [rpc] = script.instances
    assert rpc.calls[-1] == ("account/login/cancel", {"loginId": LOGIN_ID})
    assert rpc.closed.is_set()


@pytest.mark.parametrize("ends", ["cancel", "timeout", "shutdown"])
async def test_leaving_sign_in_closes_its_pending_process(
    client: tuple[Script, CodexLogin, httpx.AsyncClient],
    monkeypatch: pytest.MonkeyPatch,
    ends: str,
) -> None:
    script, service, window = client
    if ends == "timeout":
        monkeypatch.setattr(codex_login, "_LOGIN_TIMEOUT_S", 0.0)
    assert (await window.post(LOGIN, headers=ORIGIN)).json() == {"opened": True}
    [rpc] = script.instances
    if ends == "cancel":
        assert (await window.delete(LOGIN, headers=ORIGIN)).json() == {"cancelled": True}
        assert (await window.delete(LOGIN, headers=ORIGIN)).json() == {"cancelled": True}
    if ends == "shutdown":
        await service.close()
    await asyncio.wait_for(rpc.closed.wait(), HANG_GUARD_S)
    assert rpc.calls == [
        ("account/login/start", {"type": "chatgpt"}),
        ("account/login/cancel", {"loginId": LOGIN_ID}),
    ]
