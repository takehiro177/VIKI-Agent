"""Account routes, launch capabilities and shutdown without starting a provider."""

from collections.abc import Mapping
from pathlib import Path
from typing import Literal

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.test_server import BASE, BEARER, TOKEN, EmptyCatalog
from viki_agent import server
from viki_agent.app.account_api import asked_account_routes
from viki_agent.app.diagnostics import ProviderChecks, Readiness
from viki_agent.app.settings import SettingsService
from viki_agent.config import Config
from viki_agent.drivers.account import AccountStatus, AccountUsage
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.drivers.setup import provider_account
from viki_agent.session import SessionManager
from viki_agent.state import AppState, Prefs
from viki_agent.workspaces import WorkspaceService

PATH = "/api/v2/provider/sample"
SESSION = "12345678-1234-1234-1234-123456789abc"
BOT = "abcdefab-1234-1234-1234-123456789abc"
WINDOW = {**BEARER, "origin": BASE}
READING: AccountUsage = {
    "observed_at": None,
    "status": None,
    "limiting": None,
    "utilization": None,
    "resets_at": None,
    "windows": {"five_hour": {"utilization": 0.4, "resets_at": None}, "seven_day": None},
}


class Sample:
    refusals: Mapping[str, tuple[int, str]] = {
        "busy": (409, "Already signing in."),
        "limits_unread": (503, "Sample usage unavailable."),
    }
    known: AccountStatus | None = None
    known_limits: AccountUsage | None = None

    def __init__(self) -> None:
        self.calls: list[tuple[str | None, ...]] = []
        self.reading: AccountUsage | Literal["unread"] | None = READING

    async def status(self) -> AccountStatus:
        self.calls.append(("status",))
        return AccountStatus("ready")

    async def limits(
        self, session_id: str | None = None, bot_id: str | None = None
    ) -> AccountUsage | Literal["unread"] | None:
        self.calls.append(("limits", session_id, bot_id))
        return self.reading

    async def begin(self, account: str | None = None) -> str | None:
        self.calls.append(("begin", account))
        return "busy" if account is None else None

    async def cancel(self) -> None:
        self.calls.append(("cancel",))

    async def close(self) -> None:
        self.calls.append(("close",))


def _client(sample: Sample) -> TestClient:
    routes = asked_account_routes(
        "sample",
        sample,
        authorized=lambda request: request.headers.get("authorization") == BEARER["authorization"],
        origins=frozenset({BASE}),
    )
    return TestClient(Starlette(routes=routes), base_url=BASE)


def test_provider_routes_pass_arguments_and_keep_refusals() -> None:
    sample = Sample()
    with _client(sample) as client:
        state = client.get(PATH, headers=BEARER)
        assert state.json() == {
            "state": "ready",
            "models": [],
            "login_pending": False,
            "version": None,
            "login_failed": False,
        }
        usage = client.get(f"{PATH}/limits?session_id={SESSION}&bot_id={BOT}", headers=WINDOW)
        assert usage.json() == {"observation": READING}
        opened = client.post(PATH + "/login?account=work", headers=WINDOW)
        assert opened.json() == {"opened": True}
        busy = client.post(PATH + "/login", headers=WINDOW)
        assert busy.status_code == 409
        assert busy.json()["error"] == {"code": "busy", "message": "Already signing in."}
        cancelled = client.delete(PATH + "/login", headers=WINDOW)
        assert cancelled.json() == {"cancelled": True}
        sample.reading = "unread"
        unread = client.get(PATH + "/limits", headers=BEARER)
        assert unread.status_code == 503
        assert unread.json()["error"] == {
            "code": "limits_unread",
            "message": "Sample usage unavailable.",
        }
        for response in (state, usage, opened, busy, cancelled, unread):
            assert response.headers["cache-control"] == "no-store"
    assert sample.calls == [
        ("status",),
        ("limits", SESSION, BOT),
        ("begin", "work"),
        ("begin", None),
        ("cancel",),
        ("limits", None, None),
    ]


@pytest.mark.parametrize(
    ("method", "suffix"),
    [
        ("GET", "?account=work"),
        ("GET", "/limits?account=work"),
        ("GET", "/limits?session_id=no"),
        ("GET", "/limits?bot_id="),
        ("GET", f"/limits?bot_id={BOT}&bot_id={BOT}"),
        ("GET", f"/limits?session_id={SESSION}&session_id={SESSION}"),
        ("POST", "/login?account=a&account=b"),
        ("POST", f"/login?session_id={SESSION}"),
        ("DELETE", "/login?account=a"),
    ],
)
def test_checks_token_then_origin_then_query(method: str, suffix: str) -> None:
    sample = Sample()
    with _client(sample) as client:
        for headers, status, code in [
            ({"origin": "https://foreign.invalid"}, 401, "unauthorized"),
            ({**BEARER, "origin": "https://foreign.invalid"}, 403, "forbidden_origin"),
            (WINDOW, 400, "invalid_query"),
        ]:
            response = client.request(method, PATH + suffix, headers=headers)
            assert response.status_code == status
            assert response.json()["error"]["code"] == code
            assert response.headers["cache-control"] == "no-store"
    assert sample.calls == []


def test_factory_follows_record(tmp_path: Path) -> None:
    for record in PROVIDERS:
        assert (provider_account(record.id, tmp_path) is not None) == record.own_account


@pytest.mark.parametrize("enabled", [True, False])
def test_only_with_workspaces_but_always_closed(tmp_path: Path, enabled: bool) -> None:
    sample = Sample()
    vault, home, data = tmp_path / "vault", tmp_path / "home", tmp_path / "data"
    vault.mkdir(parents=True)
    home.mkdir()
    config = Config(vault=vault, claude_home=home, cli=Path("fake"), edge=None, data_dir=data)
    state = AppState(data / "state.json", Prefs())
    readiness = Readiness(config=config, launch_id="launch-1", git_available=lambda: False)
    spaces = WorkspaceService(
        state.store,
        env={},
        data_dir=data,
        home=tmp_path / "profile",
        install_dir=tmp_path / "install",
        git_available=lambda: False,
        hide_previews=lambda: False,
    )
    app = server.create_app(
        config=config,
        token=TOKEN,
        manager=SessionManager(
            config=DriverConfig(cli=(), vault=vault, env={}),
            state=state,
            claude_home=home,
            make_driver=lambda *_: pytest.fail("no test here starts a provider"),
        ),
        catalog=EmptyCatalog(home, vault),
        static_dir=None,
        settings=SettingsService(
            state.store, provider_defaults=Prefs, on_chat_defaults=lambda _prefs: None
        ),
        readiness=readiness,
        checks=ProviderChecks(readiness=readiness, cli_version=lambda: "", git_version=lambda: ""),
        diagnostics_document=lambda: {},
        workspaces=spaces if enabled else None,
        provider_accounts={"codex": sample},
    )
    with TestClient(app, base_url=BASE) as client:
        features = client.get("/api/v2/capabilities", headers=BEARER).json()["features"]
        assert features == ({"codex": True} if enabled else {})
        response = client.get("/api/v2/provider/codex", headers=BEARER)
        assert response.status_code == (200 if enabled else 404)
    assert sample.calls == ([("status",), ("close",)] if enabled else [("close",)])
