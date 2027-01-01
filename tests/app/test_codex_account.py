"""Account routes against a scripted local app-server and browser opener."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.applications import Starlette

from tests.app.test_handover_tools import CHAT, OTHER, Chat
from tests.test_codex_driver import _notify, _setup, _spawn
from viki_agent import protection
from viki_agent.app.account_api import asked_account_routes
from viki_agent.app.handover_tools import account_facts
from viki_agent.drivers.codex import account as codex_account
from viki_agent.drivers.codex.account import CodexAccount
from viki_agent.drivers.codex.transport import CodexRPCError, Failure

HANG_GUARD_S = 30
BASE = "http://127.0.0.1:8765"
BEARER = {"authorization": "Bearer window-token"}
ORIGIN = {**BEARER, "origin": BASE}
STATUS = "/api/v2/provider/codex"
LOGIN = STATUS + "/login"
LIMITS = STATUS + "/limits"
RESET_S = 1797752400
WEEKLY = {"usedPercent": 0, "windowDurationMins": 10080, "resetsAt": RESET_S}
SHORT = {"usedPercent": 75, "windowDurationMins": 300, "resetsAt": RESET_S}
LOGIN_ID = "d5cd6cc7-bc44-4275-9a3d-ad335ce317fa"
CALLBACK = "http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback"
AUTH_URL = f"https://auth.openai.com/oauth/authorize?redirect_uri={CALLBACK}&state=local-nonce"


@dataclass
class Script:
    exe: Path | None
    url: str = AUTH_URL
    signed_in: bool = False
    fast_callback: bool = False
    usage: dict[str, Any] | None = None
    usage_changed: bool = False
    told_at_start: bool = False
    changed_during_models: bool = False
    usage_entered: asyncio.Event | None = None
    usage_resume: asyncio.Event | None = None
    refusal: Failure | None = None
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
    version = "0.166.0"

    def __init__(
        self,
        script: Script,
        on_notification: Callable[[str, dict[str, Any]], None] | None,
        on_exit: Callable[[], None] | None,
    ) -> None:
        self.script = script
        self.notification = self.listens_next = on_notification
        self.exited = on_exit
        self.active = False
        self.closed = asyncio.Event()
        self.calls: list[tuple[str, dict[str, Any] | None]] = []

    def listen(self, on_notification: Callable[[str, dict[str, Any]], None]) -> None:
        self.listens_next = on_notification

    async def open(self) -> None:
        if self.script.refusal is not None:
            raise CodexRPCError(self.script.refusal)
        self.active = True
        self.tell_at_start()

    def tell_at_start(self) -> None:
        if self.script.told_at_start and self.notification is not None:
            self.notification("account/updated", {"authMode": "chatgpt", "planType": "plus"})

    async def call(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        self.calls.append((method, params))
        match method:
            case "account/read":
                self.tell_at_start()
                self.notification = self.listens_next
                return {
                    "requiresOpenaiAuth": True,
                    "account": {
                        "type": "chatgpt",
                        "email": "account@example.com",
                        "planType": "plus",
                    }
                    if self.script.signed_in
                    else None,
                }
            case "model/list":
                if self.script.changed_during_models and self.notification is not None:
                    self.notification("account/updated", {"authMode": None})
                return {
                    "data": [
                        {
                            "id": "gpt-example",
                            "model": "gpt-example",
                            "displayName": "GPT Example",
                            "description": "Synthetic model",
                            "hidden": False,
                            "isDefault": True,
                            "supportedReasoningEfforts": [
                                {"reasoningEffort": "medium", "description": ""}
                            ],
                            "defaultReasoningEffort": "medium",
                        }
                    ],
                    "nextCursor": None,
                }
            case "account/rateLimits/read":
                usage = self.script.usage
                if self.script.usage_entered is not None:
                    self.script.usage_entered.set()
                if self.script.usage_resume is not None:
                    await self.script.usage_resume.wait()
                if self.script.usage_changed:
                    assert self.notification is not None
                    self.notification("account/updated", {"authMode": None})
                if usage is None:
                    raise CodexRPCError("refused")
                return usage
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
) -> AsyncIterator[tuple[Script, CodexAccount, httpx.AsyncClient]]:
    script = Script(tmp_path / "codex")
    monkeypatch.setattr(codex_account, "find_cli", lambda: script.exe)
    monkeypatch.setattr(codex_account, "CodexRPC", script.spawn)
    monkeypatch.setattr(codex_account.winproc, "open_external", script.opened.append)
    cwd = tmp_path / "data"
    protection.create_private_directory(cwd)
    service = CodexAccount(cwd)
    routes = asked_account_routes(
        "codex",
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


async def test_codex_status_reports_notify_until_the_setting_is_cleared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = tmp_path / "data"
    monkeypatch.setattr(codex_account, "find_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(monkeypatch, _setup(tmp_path), tmp_path)
    config = data / "codex" / "config.toml"
    protection.create_private_directory(config.parent)
    config.write_text('notify = ["example", "--done"]\n', encoding="utf-8")
    service = CodexAccount(data)
    routes = asked_account_routes("codex", service, authorized=lambda _: True, origins=frozenset())
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=Starlette(routes=routes)), base_url=BASE
    ) as window:
        try:
            response = await window.get(STATUS)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            assert not spawner.children
            assert response.json() == {
                "state": "unavailable",
                "models": [],
                "version": None,
                "login_pending": False,
                "login_failed": False,
                "reason": "notify",
                "config_path": str(config),
            }
            config.write_text("notify = []\n", encoding="utf-8")
            ready = (await window.get(STATUS)).json()
            assert ready["state"] == "ready"
            assert "reason" not in ready and "config_path" not in ready
            assert len(spawner.children) == 1
        finally:
            await service.close()


async def test_account_returns_cli_version_and_models_without_account_details(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, _, window = client
    response = await window.get(STATUS, headers=BEARER)
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "state": "signed_out",
        "models": [],
        "login_pending": False,
        "login_failed": False,
        "version": FakeRPC.version,
    }
    assert script.instances[0].closed.is_set()

    script.signed_in = True
    response = await window.get(STATUS, headers=BEARER)
    assert response.json() == {
        "state": "ready",
        "version": FakeRPC.version,
        "models": [
            {
                "value": "gpt-example",
                "label": "GPT Example",
                "description": "",
                "reasoning_efforts": ["medium"],
                "default_reasoning_effort": "medium",
                "is_default": True,
            }
        ],
        "login_pending": False,
        "login_failed": False,
    }
    assert "account@example.com" not in response.text
    assert script.instances[1].closed.is_set()
    assert [method for method, _ in script.instances[1].calls] == ["account/read", "model/list"]

    script.exe = None
    response = await window.get(STATUS, headers=BEARER)
    assert response.json() == {
        "state": "missing",
        "models": [],
        "login_pending": False,
        "login_failed": False,
        "version": None,
    }
    refusal = await window.post(LOGIN, headers=ORIGIN)
    assert refusal.json()["error"]["code"] == "provider_unavailable"
    assert len(script.instances) == 2


@pytest.mark.parametrize(
    ("refusal", "state"), [("incompatible", "outdated"), ("closed", "unavailable")]
)
async def test_an_old_cli_is_told_apart_from_one_that_cannot_be_asked(
    client: tuple[Script, CodexAccount, httpx.AsyncClient], refusal: Failure, state: str
) -> None:
    script, _, window = client
    script.refusal = refusal
    response = await window.get(STATUS, headers=BEARER)
    assert response.json() == {
        "state": state,
        "models": [],
        "login_pending": False,
        "login_failed": False,
        "version": None,
    }
    assert script.instances[0].closed.is_set()


async def test_account_routes_require_a_window_and_ignore_untrusted_targets(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, _, window = client
    for method, path in [("GET", STATUS), ("GET", LIMITS), ("POST", LOGIN), ("DELETE", LOGIN)]:
        refusal = await window.request(method, path)
        assert refusal.status_code == 401
        assert refusal.headers["cache-control"] == "no-store"
        assert refusal.json()["error"]["code"] == "unauthorized"
    for method in ("POST", "DELETE"):
        for headers in (BEARER, {**BEARER, "origin": "http://example.invalid"}):
            assert (await window.request(method, LOGIN, headers=headers)).status_code == 403
    assert (await window.post(LOGIN + "?exe=other", headers=ORIGIN)).status_code == 400
    assert not script.instances and not script.opened


def _observation(five: dict[str, Any] | None, week: dict[str, Any] | None) -> dict[str, object]:
    return {
        "observation": {
            "observed_at": None,
            "status": None,
            "limiting": None,
            "utilization": None,
            "resets_at": None,
            "windows": [
                {"id": name, **bar}
                for name, bar in (("five_hour", five), ("seven_day", week))
                if bar is not None
            ],
        }
    }


@pytest.mark.parametrize(
    ("usage", "five", "week"),
    [
        (
            {
                "rateLimits": {"limitId": "codex_other", "primary": {**WEEKLY, "usedPercent": 82}},
                "rateLimitsByLimitId": {"codex": {"primary": SHORT, "secondary": WEEKLY}},
            },
            {"utilization": 75 / 100, "resets_at": RESET_S},
            {"utilization": 0 / 100, "resets_at": RESET_S},
        ),
        (
            {"rateLimits": {"primary": WEEKLY, "secondary": {**SHORT, "resetsAt": 123}}},
            {"utilization": 75 / 100, "resets_at": 123},
            {"utilization": 0 / 100, "resets_at": RESET_S},
        ),
        (
            {"rateLimits": {"primary": {**WEEKLY, "usedPercent": 37, "resetsAt": None}}},
            None,
            {"utilization": 37 / 100, "resets_at": None},
        ),
        (
            {"rateLimits": {"primary": SHORT, "secondary": {"usedPercent": 25}}},
            {"utilization": 75 / 100, "resets_at": RESET_S},
            None,
        ),
        ({"rateLimits": {"primary": {**SHORT, "windowDurationMins": 15}}}, None, None),
        ({"rateLimits": {"primary": {**SHORT, "usedPercent": 101}}}, None, None),
        ({"rateLimits": {"limitId": "codex_other", "primary": WEEKLY}}, None, None),
        ({"rateLimits": {"primary": {**WEEKLY, "usedPercent": False}}}, None, None),
        (None, None, None),
    ],
)
async def test_limits_match_only_the_codex_bucket_and_reported_durations(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
    usage: dict[str, Any] | None,
    five: dict[str, Any] | None,
    week: dict[str, Any] | None,
) -> None:
    script, _, window = client
    script.signed_in = True
    script.usage = usage
    response = await window.get(LIMITS, headers=BEARER)
    assert response.headers["cache-control"] == "no-store"
    if usage is None or usage == {"rateLimits": {"limitId": "codex_other", "primary": WEEKLY}}:
        assert response.json() == {"observation": None}
    else:
        assert response.json() == _observation(five, week)
    [rpc] = script.instances
    assert ("account/rateLimits/read", {"excludeResetCreditDetails": True}) in rpc.calls
    assert "account@example.com" not in response.text


@pytest.mark.parametrize("reason", ["closed", "timeout", "protocol"])
async def test_a_lost_limits_read_is_not_an_answer(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
    reason: Failure,
) -> None:
    script, _, window = client
    script.refusal = reason
    response = await window.get(LIMITS, headers=BEARER)
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "limits_unread"


async def test_limits_clear_on_native_account_changes_and_sign_out(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, _, window = client
    script.signed_in = True
    script.usage = {"rateLimits": {"primary": SHORT, "secondary": WEEKLY}}
    assert (await window.get(LIMITS, headers=BEARER)).json()["observation"]["windows"][1][
        "utilization"
    ] == 0
    script.usage_changed = True
    assert (await window.get(LIMITS, headers=BEARER)).json() == {"observation": None}
    script.usage_changed = False
    script.signed_in = False
    assert (await window.get(LIMITS, headers=BEARER)).json() == {"observation": None}
    assert not any(method == "account/rateLimits/read" for method, _ in script.instances[-1].calls)


async def test_an_in_flight_limit_cannot_resurface_after_a_new_sign_in(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, _, window = client
    script.signed_in = True
    script.usage = {"rateLimits": {"primary": SHORT, "secondary": WEEKLY}}
    assert (await window.get(LIMITS, headers=BEARER)).json()["observation"] is not None
    script.usage_entered = asyncio.Event()
    script.usage_resume = asyncio.Event()
    previous = asyncio.create_task(window.get(LIMITS, headers=BEARER))
    try:
        await asyncio.wait_for(script.usage_entered.wait(), HANG_GUARD_S)
        assert (await window.post(LOGIN, headers=ORIGIN)).json() == {"opened": True}
        assert (await window.get(LIMITS, headers=BEARER)).json() == {"observation": None}
        login = script.instances[-1]
        login.complete()
        await asyncio.wait_for(login.closed.wait(), HANG_GUARD_S)
        script.usage = {"rateLimits": {"secondary": {**WEEKLY, "usedPercent": 38}}}
    finally:
        script.usage_resume.set()
    assert (await asyncio.wait_for(previous, HANG_GUARD_S)).json() == {"observation": None}
    assert (await window.get(LIMITS, headers=BEARER)).json() == _observation(
        None, {"utilization": 38 / 100, "resets_at": RESET_S}
    )


@pytest.mark.parametrize("fast", [False, True], ids=["browser-callback", "early-notification"])
async def test_sign_in_opens_the_browser_and_waits_for_its_own_login_id(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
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
    assert status.json()["login_failed"] is False


@pytest.mark.parametrize("failure", ["callback", "exit", "unconfirmed"])
async def test_failed_reauthentication_is_visible_even_with_an_existing_account(
    client: tuple[Script, CodexAccount, httpx.AsyncClient], failure: str
) -> None:
    script, _, window = client
    script.signed_in = True
    assert (await window.post(LOGIN, headers=ORIGIN)).json() == {"opened": True}
    [rpc] = script.instances
    if failure == "exit":
        assert rpc.exited is not None
        rpc.active = False
        rpc.exited()
    else:
        assert rpc.notification is not None
        script.signed_in = failure != "unconfirmed"
        rpc.notification(
            "account/login/completed",
            {"loginId": LOGIN_ID, "success": failure == "unconfirmed", "error": "private detail"},
        )
    await asyncio.wait_for(rpc.closed.wait(), HANG_GUARD_S)
    script.signed_in = True
    status = await window.get(STATUS, headers=BEARER)
    assert status.json()["state"] == "ready"
    assert status.json()["login_pending"] is False
    assert status.json()["login_failed"] is True
    assert "private detail" not in status.text and LOGIN_ID not in status.text

    script.fast_callback = True
    assert (await window.post(LOGIN, headers=ORIGIN)).json() == {"opened": True}
    await asyncio.wait_for(script.instances[-1].closed.wait(), HANG_GUARD_S)
    assert (await window.get(STATUS, headers=BEARER)).json()["login_failed"] is False


@pytest.mark.parametrize(
    "url",
    [
        AUTH_URL.replace("https:", "http:", 1),
        AUTH_URL.replace("auth.openai.com", "auth.openai.com.example.invalid"),
        AUTH_URL.replace("auth.openai.com", "auth.openai.com@example.com"),
        AUTH_URL.replace("/oauth/authorize", "/redirect"),
        AUTH_URL.replace(CALLBACK, "https%3A%2F%2Fexample.invalid%2Fauth%2Fcallback"),
        AUTH_URL + f"&redirect_uri={CALLBACK}",
    ],
)
async def test_bad_oauth_target_is_neither_opened_nor_echoed(
    client: tuple[Script, CodexAccount, httpx.AsyncClient], url: str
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
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
    monkeypatch: pytest.MonkeyPatch,
    ends: str,
) -> None:
    script, service, window = client
    if ends == "timeout":
        monkeypatch.setattr(codex_account, "_LOGIN_TIMEOUT_S", 0.0)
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
    assert (await window.get(STATUS, headers=BEARER)).json()["login_failed"] is (ends == "timeout")


async def test_the_second_chat_starts_no_account_process(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, codex, _ = client
    script.signed_in = True
    chat = Chat(partial(account_facts, codex))
    for session in (CHAT, OTHER):
        await chat.app.refresh(session)
        assert chat.app.for_chat(session, "claude") is not None
        assert len(script.instances) == 1


async def test_hand_over_checks_a_remembered_offer_again(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, codex, _ = client
    script.signed_in = True
    chat = Chat(partial(account_facts, codex))
    assert (await codex.status()).state == "ready"
    script.signed_in = False
    text, ok = await chat.call()
    assert not ok and text.startswith("Not started (agent_not_ready)")
    assert not chat.cards and not chat.service.did
    assert len(script.instances) == 3  # the offer, then status and usage
    assert not (await account_facts(codex, CHAT, False)).ready
    assert len(script.instances) == 3


async def test_a_later_check_replaces_the_remembered_status(
    client: tuple[Script, CodexAccount, httpx.AsyncClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    script, codex, _ = client
    script.signed_in = True
    statuses = await asyncio.gather(codex.status(), codex.status())
    assert all(status.state == "ready" for status in statuses)
    assert len(script.instances) == 1
    monkeypatch.setattr(FakeRPC, "version", "0.190.0")
    assert (await codex.status()).version == "0.190.0"
    script.signed_in = False
    signed_out = await codex.status()
    assert signed_out.state == "signed_out" and codex.known == signed_out
    script.exe = None
    assert (await codex.status()).state == "missing"
    assert codex.known is None


async def test_starting_sign_in_forgets_the_offer(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, codex, _ = client
    script.signed_in = True
    await codex.status()
    assert await codex.begin() is None
    assert codex.known is None
    assert not (await account_facts(codex, CHAT, False)).ready


@pytest.mark.parametrize("change", ["notification", "path", "version", "signed_out"])
async def test_a_usage_check_can_invalidate_an_offer(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
    monkeypatch: pytest.MonkeyPatch,
    change: str,
) -> None:
    script, codex, _ = client
    script.signed_in = True
    ready = await codex.status()
    if change == "notification":
        script.usage_changed = True
    elif change == "path":
        assert script.exe is not None
        script.exe = script.exe.with_name("another-codex")
    elif change == "version":
        monkeypatch.setattr(FakeRPC, "version", "0.190.0")
    else:
        script.signed_in = False
    await codex.limits()
    assert ready.state == "ready" and codex.known is None


async def test_what_codex_reports_before_its_first_answer_is_no_change(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, codex, _ = client
    script.signed_in = script.told_at_start = True
    script.usage = {"rateLimits": {"primary": SHORT, "secondary": WEEKLY}}
    ready = await codex.status()
    assert ready.state == "ready" and codex.known == ready
    assert isinstance(await codex.limits(), dict)
    assert codex.known == ready


@pytest.mark.parametrize(("place", "state"), [(4, "ready"), (5, "unavailable")])
async def test_a_notice_right_behind_the_answer_is_a_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, place: int, state: str
) -> None:
    """Codex can send both at once, before whoever asked has read the answer."""
    monkeypatch.setattr(codex_account, "find_cli", lambda: tmp_path / "codex.exe")
    script = _setup(tmp_path)
    script.insert(place, _notify("account/updated", authMode=None))
    _spawn(monkeypatch, script, tmp_path)
    codex = CodexAccount(tmp_path / "data")
    try:
        status = await codex.status()
        assert status.state == state and (codex.known is not None) is (state == "ready")
    finally:
        await codex.close()


async def test_a_sign_out_during_the_model_list_invalidates_status(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
) -> None:
    script, codex, _ = client
    script.signed_in = script.changed_during_models = True
    assert (await codex.status()).state == "unavailable"
    assert codex.known is None


async def test_a_sign_out_seen_by_usage_during_the_model_list_invalidates_status(
    client: tuple[Script, CodexAccount, httpx.AsyncClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    script, codex, _ = client
    script.signed_in = True
    assert (await codex.status()).state == "ready"
    list_models = codex_account.list_models

    async def after_sign_out(rpc: Any) -> Any:
        script.signed_in = False
        await codex.limits()
        return await list_models(rpc)

    monkeypatch.setattr(codex_account, "list_models", after_sign_out)
    assert (await codex.status()).state == "unavailable"
    assert codex.known is None
