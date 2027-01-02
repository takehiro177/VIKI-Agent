"""A fresh server per launch. Only the agents' programs are scripted."""

from __future__ import annotations

import asyncio
import sys
import threading
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import pytest
from httpx2 import Response
from starlette.testclient import TestClient, WebSocketTestSession

from tests import fake_acp
from tests.fake_acp import Frame
from tests.profiles.test_profile_launch_api import (
    AUTH,
    BASE,
    HANG_GUARD_S,
    TOKEN,
    WRITE,
    WS_HEADERS,
    Rig,
    ident,
    recv,
)
from viki_agent.catalog import Catalog
from viki_agent.drivers import setup
from viki_agent.drivers.acp import chats
from viki_agent.drivers.acp.account import AcpAccount
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.drivers.copilot.dialect import COPILOT_AGENT, CopilotDialect
from viki_agent.drivers.kit.check import CheckResult
from viki_agent.drivers.kit.rpc import Rpc
from viki_agent.server import create_app
from viki_agent.session import SessionManager

from replay import FakeSpawner

PASSED = CheckResult("passed")


class Stage:
    def __init__(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        script: Frame,
        *,
        check: CheckResult | None = PASSED,
    ) -> None:
        for name in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CACHE_HOME"):
            monkeypatch.setenv(name, str(tmp_path / "user"))
        monkeypatch.setenv("VIKI_COPILOT_CLI", sys.executable)
        agent = replace(COPILOT_AGENT, arguments=fake_acp.arguments(script))
        monkeypatch.setattr(CopilotDialect, "agent", agent)
        self.rig = Rig(tmp_path)
        self.claude = FakeSpawner([])
        self.processes: list[asyncio.subprocess.Process] = []
        self.frames: list[Frame] = []
        self.prompted = threading.Event()
        start = Rpc.start
        write = Rpc._write

        async def track(
            rpc: Rpc, argv: Sequence[str], *, cwd: Path, env: Mapping[str, str]
        ) -> None:
            await start(rpc, argv, cwd=cwd, env=env)
            assert rpc._child is not None
            self.processes.append(rpc._child.process)

        async def record(rpc: Rpc, frame: Frame) -> None:
            await write(rpc, frame)
            self.frames.append(frame)
            if frame.get("method") == "session/prompt":
                self.prompted.set()

        monkeypatch.setattr(Rpc, "start", track)
        monkeypatch.setattr(Rpc, "_write", record)
        if check is not None:

            async def checked(*args: object, **kwargs: object) -> CheckResult:
                return check

            monkeypatch.setattr(chats, "rehearse", checked)

    def calls(self, method: str) -> list[Frame]:
        return [f["params"] for f in self.frames if f.get("method") == method]

    def log(self, sid: str) -> Path:
        return self.rig.data / "chats" / "copilot" / f"{sid}.jsonl"

    def client(self) -> TestClient:
        rig = self.rig
        manager = SessionManager(
            config=DriverConfig(cli=("synthetic",), vault=rig.vault, env={}, spawner=self.claude),
            state=rig.state,
            claude_home=rig.home,
        )
        login = setup.provider_account("copilot", rig.data)
        assert isinstance(login, AcpAccount)
        app = create_app(
            config=rig.config,
            token=TOKEN,
            manager=manager,
            catalog=Catalog(rig.home, rig.vault),
            static_dir=None,
            workspaces=rig.workspaces,
            denied_roots=lambda: (rig.home, rig.data),
            settings=rig.settings,
            readiness=rig.readiness,
            provider_accounts={"copilot": login},
        )
        return TestClient(app, base_url=BASE)


@contextmanager
def window(client: TestClient) -> Iterator[WebSocketTestSession]:
    with client.websocket_connect("/ws", headers=WS_HEADERS) as ws:
        ws.send_json({"type": "auth", "token": TOKEN, "v": 2})
        assert recv(ws, HANG_GUARD_S)["type"] == "vault.sessions"
        yield ws


def settings(client: TestClient, changes: Frame) -> Response:
    path = "/api/v2/settings"
    revision = client.get(path, headers=AUTH).json()["revision"]
    return client.patch(
        path,
        headers=WRITE,
        json={"command_id": ident(), "expected_revision": revision, "changes": changes},
    )


def submit(
    client: TestClient,
    chat: Frame,
    text: str,
    *,
    source: Frame | None = None,
    attachments: tuple[Frame, ...] = (),
) -> Response:
    sid = chat["session_id"]
    path = f"/api/v2/drafts/{sid}"
    revision = client.get(path, headers=AUTH).json()["revision"]
    draft = client.put(
        path,
        headers=WRITE,
        json={"expected_revision": revision, "text": text, "attachments": attachments},
    )
    assert draft.status_code == 200, draft.text
    body = {
        "command_id": ident(),
        "session_id": sid,
        "generation": chat["generation"],
        "draft_revision": draft.json()["revision"],
    }
    if source:
        body["continuation"] = {key: source[key] for key in ("session_id", "generation")}
    return client.post("/api/v2/commands", headers=WRITE, json=body)
