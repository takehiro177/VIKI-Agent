"""The same window contract for every chat provider in this interpreter."""

import asyncio
from dataclasses import fields, replace
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest

from tests.conversations.test_codex_sessions import _history, _mutate, _open
from tests.drivers.agents import AGENTS, Chat, ThreadAgent, Turn
from tests.profiles.test_profile_launch_api import AUTH, HANG_GUARD_S, WRITE, authed, ident
from tests.providers.stage import Stage, event, opened, sent
from viki_agent.conversations.drafts import DraftService
from viki_agent.drivers.acp.driver import AcpDriver
from viki_agent.drivers.base import PermissionAnswer, QuestionAnswer, TurnInputDriver
from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.kit.check import VersionChecks
from viki_agent.drivers.own_chats import OwnStart
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.events import TurnDone


@pytest.fixture
def stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Stage:
    return Stage(tmp_path, monkeypatch)


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_a_chat_starts_replies_and_opens_again(stage: Stage, agent: AgentProvider) -> None:
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        sid = chat["session_id"]
        assert chat["data"].get("provider", CLAUDE.id) == agent
        frames = sent(ws, chat, "Hello")
        assert event(ws, frames, "text.done")["data"]["text"] == "Received Hello"
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        first = stage.drivers[sid]
        assert first.agent == agent
        assert first.thread_id is not None
    assert not first.alive
    with stage.client() as client:
        rows = client.get("/api/sessions", headers=AUTH).json()["sessions"]
        assert [(row["session_id"], row["provider"], row["title"]) for row in rows] == [
            (sid, agent, "Hello")
        ]
        with authed(client) as ws:
            reopened = _open(ws, sid, existing_only=True)
            assert reopened["type"] == "session.synced"
            assert reopened["data"].get("provider", CLAUDE.id) == agent
            history = _history(ws, reopened)
            assert [
                (e["type"], e["data"]["text"])
                for e in history["events"]
                if e["type"] in ("user.message", "text.done")
            ] == [("user.message", "Hello"), ("text.done", "Received Hello")]
            frames = sent(ws, reopened, "Continue")
            assert event(ws, frames, "text.done")["data"]["text"] == "Received Continue"
            assert event(ws, frames, "turn.done")["data"]["status"] == "success"
            resumed = stage.drivers[sid]
            assert resumed is not first
            assert (resumed.agent, resumed.thread_id) == (agent, first.thread_id)


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_stop_ends_the_turn(stage: Stage, agent: AgentProvider) -> None:
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        sent(ws, chat, "hold")
        driver = stage.drivers[chat["session_id"]]
        assert driver.busy
        frames = _mutate(ws, chat, "turn.interrupt")
        assert event(ws, frames, "turn.done")["data"]["status"] == "cancelled"
        assert not driver.busy
        assert event(ws, sent(ws, chat, "Again"), "turn.done")["data"]["status"] == "success"


@pytest.mark.parametrize("agent", CHAT_AGENTS)
@pytest.mark.parametrize("end", ["finished", "stopped", "stop all", "closed"])
def test_a_message_it_does_not_take_is_the_next_one(
    stage: Stage, agent: AgentProvider, end: str
) -> None:
    """The driver takes none during a reply and does nothing for this."""
    drafts = DraftService(stage.rig.state, stage.rig.vault)
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        sid = chat["session_id"]
        frames = sent(ws, chat, "hold")
        driver = stage.drivers[sid]
        posted = {
            "command_id": ident(),
            "session_id": sid,
            "generation": chat["generation"],
            "draft_revision": drafts.save(sid, 0, "Then this").revision,
        }
        assert client.post("/api/v2/commands", headers=WRITE, json=posted).status_code == 202
        waiting = event(ws, frames, "steer.pending")["data"]
        assert (waiting["text"], waiting["held"]) == ("Then this", True)
        frames = []
        if end == "stop all":
            stopped = client.post("/api/v2/decision/missions/stop", headers=WRITE)
            assert stopped.status_code == 200, stopped.text
            assert driver.busy  # the user's own reply goes on, and so does what waits behind it
        if end in ("finished", "stop all"):
            ws.portal.call(driver._finish, "success")
        else:
            frames = _mutate(ws, chat, "turn.interrupt" if end == "stopped" else "session.close")
        if end == "closed":
            assert event(ws, frames, "steer.ended")["data"]["outcome"] == "dropped"
            assert "Then this" not in str(stage.histories.get(agent, stage.transcript).threads)
            return
        first = event(ws, frames, "turn.done")
        rest = frames[frames.index(first) + 1 :]
        assert event(ws, rest, "turn.done")["data"]["status"] == "success"
        kinds = ("steer.ended", "user.message", "turn.started", "text.done", "turn.done")
        assert [f["type"] for f in rest if f["type"] in kinds] == list(kinds)
        started = event(ws, rest, "steer.ended")["data"]
        assert started == {"steer_id": waiting["steer_id"], "outcome": "started"}
        assert event(ws, rest, "text.done")["data"]["text"] == "Received Then this"
        assert stage.drivers[sid] is driver


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_a_request_is_answered_from_the_window(stage: Stage, agent: AgentProvider) -> None:
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        card = event(ws, sent(ws, chat, "run"), "permission.requested")
        assert card["data"]["host_command"] == "echo hello"
        key = card["data"]["tool_use_id"]
        driver = stage.drivers[chat["session_id"]]
        assert driver.pending() == [key]
        frames = _mutate(
            ws,
            chat,
            "permission.respond",
            tool_use_id=key,
            native_request=card["native_request"],
            allow=True,
        )
        assert frames[-1]["data"]["status"] == "applied"
        assert event(ws, frames, "request.answered")["data"]["tool_use_id"] == key
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        assert driver.answers == [PermissionAnswer(True)]
        assert driver.pending() == []


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_a_question_is_answered_from_the_window(stage: Stage, agent: AgentProvider) -> None:
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        card = event(ws, sent(ws, chat, "ask"), "question.asked")
        (question,) = card["data"]["questions"]
        assert question["question"] == "Which color?"
        assert [o["label"] for o in question["options"]] == ["Blue", "Green"]
        key = card["data"]["tool_use_id"]
        actor = stage.manager.get(chat["session_id"])
        assert actor is not None
        details = ws.portal.call(actor.remote_permission, key, card["native_request"])
        assert details is not None and details["questions"] == card["data"]["questions"]
        answers = {question["question"]: "Green"}
        frames = _mutate(
            ws,
            chat,
            "question.answer",
            tool_use_id=key,
            native_request=card["native_request"],
            answers=answers,
        )
        assert frames[-1]["data"]["status"] == "applied"
        assert event(ws, frames, "request.answered")["data"]["tool_use_id"] == key
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        assert stage.drivers[chat["session_id"]].answers == [QuestionAnswer(answers)]
        assert ws.portal.call(actor.remote_permission, key, card["native_request"]) is None


@pytest.mark.parametrize("agent", [agent for agent in CHAT_AGENTS if provider(agent).own_account])
def test_a_start_uses_everything_it_is_given(
    stage: Stage, agent: AgentProvider, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        event(ws, sent(ws, chat, "Hello"), "turn.done")
        factory, start = stage.starts[chat["session_id"]]
        reads: set[str] = set()

        class Observed:
            def __getattr__(self, name: str) -> Any:
                reads.add(name)
                return getattr(start, name)

        driver = factory(cast(OwnStart, Observed()))
        if isinstance(driver, AcpDriver):
            # ACP keeps the start and reads some fields only when the first prompt goes out.
            kind = next(kind for kind in AGENTS if kind.name == agent)
            assert issubclass(kind, ThreadAgent)
            script = kind(monkeypatch, tmp_path)
            run = script.play(Chat((Turn(),)))
            run.driver = driver
            start = replace(start, emit=run.emit, save_thread=script.save)
            monkeypatch.setattr(VersionChecks, "admit", AsyncMock(return_value=None))

            async def send() -> None:
                try:
                    async with asyncio.timeout(HANG_GUARD_S):
                        await run.open()
                        await run.send("Hello")
                        assert (await run.until(TurnDone)).status == "success"
                finally:
                    async with asyncio.timeout(HANG_GUARD_S):
                        await driver.close()

            ws.portal.call(send)
        required = {field.name for field in fields(OwnStart)}
        if not isinstance(driver, TurnInputDriver):
            required.remove("read_image")
        assert required <= reads
