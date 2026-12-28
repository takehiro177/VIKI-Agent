"""The running app, with synthetic histories and a stub at each process boundary."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient, WebSocketTestSession

from tests.conversations.test_codex_sessions import _mutate, _open
from tests.profiles.test_profile_launch_api import BASE, HANG_GUARD_S, TOKEN, Rig, ident, recv
from tests.providers.sample import SampleAccount, SampleHistory, StubDriver, driver
from viki_agent import server
from viki_agent.catalog import Catalog, project_dir
from viki_agent.drivers import own_chats
from viki_agent.drivers.base import AgentDriver, ChatProvider
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.own_chats import OwnChats, OwnServices, OwnStart
from viki_agent.drivers.provider import AgentProvider, Provider
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.events import Event, TextDone
from viki_agent.session import SessionActor, SessionManager, now_iso
from viki_agent.state import Prefs
from viki_agent.storage import ProviderSessionRow


class Transcript(SampleHistory):
    """Write the user/assistant chain a real Catalog reads on the next launch."""

    def __init__(self, rig: Rig) -> None:
        super().__init__()
        self.folder = project_dir(rig.home, rig.vault)
        self.parents: dict[str, str] = {}

    def append(self, thread: str, prompt: str, reply: TextDone) -> None:
        super().append(thread, prompt, reply)
        self.folder.mkdir(parents=True, exist_ok=True)
        with (self.folder / f"{thread}.jsonl").open("a", encoding="utf-8") as stream:
            for role, content in (
                ("user", prompt),
                ("assistant", [{"type": "text", "text": reply.text}]),
            ):
                key = ident()
                entry = {
                    "type": role,
                    "uuid": key,
                    "parentUuid": self.parents.get(thread),
                    "entrypoint": "viki-agent",
                    "isSidechain": False,
                    "timestamp": now_iso(),
                    "message": {"id": key, "role": role, "content": content},
                }
                print(json.dumps(entry), file=stream)
                self.parents[thread] = key


class Stage:
    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.rig = Rig(tmp_path)
        self.transcript = Transcript(self.rig)
        self.histories: dict[AgentProvider, SampleHistory] = {
            r.id: SampleHistory() for r in PROVIDERS if r.own_account
        }
        self.drivers: dict[str, StubDriver] = {}
        self.starts: dict[str, tuple[Callable[[OwnStart], AgentDriver], OwnStart]] = {}
        provider_chats = server.provider_chats
        open_own = own_chats.open_own

        def chats(agent: AgentProvider, services: OwnServices) -> ChatProvider | None:
            adapter = provider_chats(agent, services)
            if isinstance(adapter, OwnChats):
                adapter._history = self.histories[agent]
            return adapter

        def attach(
            record: Provider, manager: SessionManager, binding: ProviderSessionRow, **how: Any
        ) -> SessionActor:
            sid = binding["session_id"]
            factory = how["driver"]

            def build(start: OwnStart) -> StubDriver:
                self.starts[sid] = (factory, start)
                stub = driver(record.id, self.histories[record.id], start)
                self.drivers[sid] = stub
                return stub

            how.update(find_cli=lambda: tmp_path / "synthetic", driver=build)
            return open_own(record, manager, binding, **how)

        monkeypatch.setattr(server, "provider_chats", chats)
        monkeypatch.setattr(own_chats, "open_own", attach)

    def _claude(self, launch: Launch, prefs: Prefs, emit: Callable[[Event], None]) -> StubDriver:
        sid = launch.session_id
        tools = self.manager.app_tools if launch.agent_cli else None
        assert self.rig.config.cli is not None
        stub = StubDriver(
            agent=CLAUDE.id,
            history=self.transcript,
            cli=self.rig.config.cli,
            cwd=launch.cwd or self.rig.vault,
            thread_id=sid,
            mode=prefs.mode,
            model=prefs.model,
            effort=prefs.effort,
            worker=launch.worker,
            reader=launch.reader,
            bot_prompt=launch.append_system_prompt,
            guard=None,
            additional_roots=launch.add_dirs,
            app_tools=tools.for_chat(sid, CLAUDE.id) if tools is not None else None,
            check_roots=None,
            save_thread=None,
            emit=emit,
        )
        self.drivers[sid] = stub
        return stub

    def client(self) -> TestClient:
        """Each call builds a fresh app and manager on the same folders and durable store."""
        rig = self.rig
        self.manager = SessionManager(
            config=DriverConfig(cli=("synthetic",), vault=rig.vault, env={}),
            state=rig.state,
            claude_home=rig.home,
            make_driver=self._claude,
        )
        accounts: dict[AgentProvider, SampleAccount] = {
            agent: SampleAccount() for agent in self.histories
        }
        app = server.create_app(
            config=rig.config,
            token=TOKEN,
            manager=self.manager,
            catalog=Catalog(rig.home, rig.vault),
            static_dir=None,
            workspaces=rig.workspaces,
            denied_roots=lambda: (rig.home, rig.data),
            settings=rig.settings,
            readiness=rig.readiness,
            provider_accounts=accounts,
        )
        return TestClient(app, base_url=BASE)


def opened(ws: WebSocketTestSession, agent: AgentProvider) -> dict[str, Any]:
    frame = _open(ws, ident(), provider=agent)
    assert frame["type"] == "session.synced", frame
    return frame


def sent(ws: WebSocketTestSession, chat: dict[str, Any], text: str) -> list[dict[str, Any]]:
    frames = _mutate(ws, chat, "turn.send", text=text)
    assert frames[-1]["data"]["status"] == "applied", frames
    return frames


def event(ws: WebSocketTestSession, frames: list[dict[str, Any]], kind: str) -> dict[str, Any]:
    """An event can precede the receipt or follow it."""
    for frame in frames:
        if frame["type"] == kind:
            return frame
    assert not any(frame["type"] in ("error", "turn.done") for frame in frames), frames
    while True:
        frame = recv(ws, HANG_GUARD_S)
        frames.append(frame)
        if frame["type"] == kind:
            return frame
        assert frame["type"] not in ("error", "turn.done"), frames
