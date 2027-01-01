"""Workers, Bots and conversations through the running app, for each provider."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import WebSocketTestSession

from tests.conversations.test_codex_sessions import _mutate
from tests.decision_loop.test_app_look import WALL, at, moment
from tests.profiles.test_profile_launch_api import AUTH, HANG_GUARD_S, WRITE, authed, ident, recv
from tests.providers.stage import Stage, event, sent
from tests.test_agent_change_server import opened, until_done
from viki_agent import session
from viki_agent.app.settings import SettingsError
from viki_agent.code import review_copy
from viki_agent.conversations import chat_messages, continuation, handovers
from viki_agent.conversations.drafts import DraftService
from viki_agent.decision_loop.app_look import AppLookReader
from viki_agent.decision_loop.contracts import WaitingChat
from viki_agent.drivers.app_tools import MSG_NOT_OFFERED
from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.messaging.bot_fence import INSTRUCTION_NAMES, WriteFence
from viki_agent.messaging.bots import unchecked_bots
from viki_agent.messaging.push_guard import AGENT_FOLDERS, MSG_VAULT, SHELL_SKILL_FOLDERS
from viki_agent.state import Prefs

OWN: list[AgentProvider] = [a for a in CHAT_AGENTS if provider(a).own_account]
PAIRS: list[tuple[AgentProvider, AgentProvider]] = [
    *((CLAUDE.id, a) for a in CHAT_AGENTS),
    *((a, CLAUDE.id) for a in OWN),
]


@pytest.fixture
def stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Stage:
    made = Stage(tmp_path, monkeypatch)
    made.script_work(monkeypatch)
    return made


def settings(stage: Stage, **values: str) -> None:
    service = stage.rig.settings
    service.patch(ident(), service.read().document.revision, values)


def allow(
    ws: WebSocketTestSession, chat: dict[str, Any], card: dict[str, Any]
) -> list[dict[str, Any]]:
    frames = _mutate(
        ws,
        chat,
        "permission.respond",
        tool_use_id=card["data"]["tool_use_id"],
        native_request=card["native_request"],
        allow=True,
    )
    assert frames[-1]["data"]["status"] == "applied", frames
    return frames


def hand_over(
    stage: Stage,
    ws: WebSocketTestSession,
    caller: AgentProvider,
    target: AgentProvider,
    task: str,
    *,
    review: bool = False,
    auto: bool = False,
) -> Any:
    chat = opened(ws, ident(), provider=caller)
    sid = chat["session_id"]
    args = dict(agent=target, task=task, title="Check files", role="review" if review else "work")
    frames = sent(ws, chat, "call hand_over " + json.dumps(args))
    record = provider(target)
    can_work = record.reader_mode if review else record.worker_modes
    if not provider(caller).app_tools or not can_work:
        reply = event(ws, frames, "text.done")["data"]["text"]
        if not provider(caller).app_tools:
            assert reply == MSG_NOT_OFFERED
        else:
            assert reply.startswith(f"Not started (cannot_take): {record.name} "), reply
        assert not any(f["type"] == "permission.requested" for f in frames)
        assert list(stage.drivers) == [sid]
        return None
    if not auto:
        card = event(ws, frames, "permission.requested")
        assert card["data"]["from_app"] and record.name in card["data"]["question"]
        assert task in card["data"]["summary"]
        assert list(stage.drivers) == [sid]
        frames.extend(allow(ws, chat, card))
    reply = event(ws, frames, "text.done")["data"]["text"]
    assert event(ws, frames, "turn.done")["data"]["status"] == "success"
    assert sum(f["type"] == "turn.started" for f in frames) == 1
    assert sum(f["type"] == "permission.requested" for f in frames) == int(not auto)
    return json.loads(reply)


@pytest.mark.parametrize("agent", CHAT_AGENTS)
@pytest.mark.parametrize("stop", ["this chat", "this chat in Decision", "all"])
def test_what_waits_in_a_worker_chat_runs_after_its_stop_but_not_after_stop_all(
    stage: Stage, agent: AgentProvider, stop: str
) -> None:
    drafts = DraftService(stage.rig.state, stage.rig.vault)
    with stage.client() as client, authed(client) as ws:
        started = hand_over(stage, ws, CLAUDE.id, agent, "hold")
        if started is None:
            return
        sid = started["chat"]
        worker = stage.drivers[sid]
        chat = opened(ws, sid, existing_only=True)
        posted = {
            "command_id": ident(),
            "session_id": sid,
            "generation": chat["generation"],
            "draft_revision": drafts.save(sid, 0, "Then this").revision,
        }
        assert client.post("/api/v2/commands", headers=WRITE, json=posted).status_code == 202
        while (frame := recv(ws, HANG_GUARD_S))["type"] != "steer.pending":
            pass
        assert frame["session_id"] == sid and worker.busy
        frames: list[dict[str, Any]] = []
        if stop == "this chat":
            frames = _mutate(ws, chat, "turn.interrupt")
        else:
            way = f"workers/{sid}/stop" if stop == "this chat in Decision" else "missions/stop"
            done = client.post(f"/api/v2/decision/{way}", headers=WRITE)
            assert done.status_code == 200, done.text
        while not (ends := [f["data"] for f in frames if f["type"] == "steer.ended"]):
            frames.append(recv(ws, HANG_GUARD_S))
        assert ends[0]["outcome"] == ("dropped" if stop == "all" else "started")
        told = [text.partition("\n")[0] for text in stage.inputs[worker]]
        assert told == ["hold"] if stop == "all" else told[-1] == "Then this"


@pytest.mark.parametrize("agent", CHAT_AGENTS)
@pytest.mark.parametrize("choice", ["ask", "auto"])
def test_it_works_as_a_worker(stage: Stage, agent: AgentProvider, choice: str) -> None:
    settings(stage, **{"chat.worker_mode": choice})
    with stage.client() as client, authed(client) as ws:
        started = hand_over(stage, ws, CLAUDE.id, agent, "run", auto=choice == "auto")
        modes = provider(agent).worker_modes
        if modes is None:
            assert started is None
            return
        sid = started["chat"]
        worker = stage.drivers[sid]
        assert worker.agent == agent and worker.worker and not worker.reader
        assert worker.mode == modes[choice]
        assert worker.app_tools is None
        (request,) = client.get(f"/api/v2/sessions/{sid}/requests", headers=AUTH).json()["requests"]
        assert worker.pending() == [request["tool_use_id"]]
        request_id = ident()
        ws.send_json(
            dict(type="session.open", session_id=sid, request_id=request_id, existing_only=True)
        )
        while (snapshot := recv(ws, HANG_GUARD_S)).get("request_id") != request_id:
            pass
        assert snapshot["type"] == "session.snapshot"
        (card,) = [e for e in snapshot["data"]["events"] if e["type"] == "permission.requested"]
        assert card["data"]["host_command"] == "echo hello"
        assert card["data"]["tool_use_id"] == request["tool_use_id"]
        allow(ws, snapshot, card)
        assert not worker.pending()


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_it_checks_work_and_changes_nothing(
    stage: Stage, agent: AgentProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Stand in for Git only. ReviewFolders still chooses and owns the frozen folder.
    source = stage.rig.vault / "notes.txt"
    source.write_text("before", encoding="utf-8")

    def make(git: object, root: Path, dest: Path, *, base: str | None) -> review_copy.ReviewCopy:
        assert root == source.parent
        dest.mkdir(parents=True, exist_ok=True)
        (dest / source.name).write_bytes(source.read_bytes())
        (dest / review_copy.CHANGES).write_text("", encoding="utf-8")
        return review_copy.ReviewCopy("a" * 40, "snapshot", at(0), files=1, changed=0)

    monkeypatch.setattr(review_copy, "check", lambda git, root: None)
    monkeypatch.setattr(review_copy, "make", make)
    with stage.client() as client, authed(client) as ws:
        started = hand_over(stage, ws, CLAUDE.id, agent, "hold", review=True)
        mode = provider(agent).reader_mode
        if mode is None:
            assert started is None
            return
        sid = started["chat"]
        reader = stage.drivers[sid]
        assert reader.reader and reader.agent == agent and reader.mode == mode
        assert reader.cwd == stage.rig.data / "review-runs" / sid
        assert reader.additional_roots == () and reader.app_tools is None
        source.write_text("after", encoding="utf-8")
        assert (reader.cwd / source.name).read_text(encoding="utf-8") == "before"
        chat = opened(ws, sid, existing_only=True)
        other = next(m for m in provider(agent).modes if m != mode)
        refused = _mutate(ws, chat, "session.set_mode", mode=other)
        assert refused[-1]["data"]["status"] == "rejected"
        assert reader.mode == mode


@pytest.mark.parametrize(("caller", "agent"), PAIRS)
def test_it_hands_work_over_and_takes_it(
    stage: Stage, caller: AgentProvider, agent: AgentProvider
) -> None:
    with stage.client() as client, authed(client) as ws:
        reply = hand_over(stage, ws, caller, agent, "Report")
        if not provider(caller).app_tools or provider(agent).worker_modes is None:
            assert reply is None
            return
        started, result = reply
        child = stage.drivers[started["chat"]]
        assert child.agent == agent and child.worker
        assert [handovers.split(text) for text in stage.inputs[child]] == [
            ("Report", caller, "Check files")
        ]
        (entry,) = result["handovers"]
        assert entry["handover"] == started["handover"]
        assert (entry["agent"], entry["state"], entry["result"]) == (
            agent,
            "finished",
            "Received Report",
        )


@pytest.mark.parametrize(
    ("caller", "agent", "mode"),
    [(caller, agent, mode) for caller, agent in PAIRS for mode in provider(caller).modes],
)
def test_its_chats_get_messages(
    stage: Stage, caller: AgentProvider, agent: AgentProvider, mode: str
) -> None:
    settings(stage, **{provider(caller).defaults.mode: mode})
    if provider(caller).profiles:
        stage.rig.state.set_defaults(Prefs(mode=mode))
    with stage.client() as client, authed(client) as ws, authed(client) as other:
        target = opened(other, ident(), provider=agent)
        event(other, sent(other, target, "Release"), "turn.done")
        sid = target["session_id"]
        receiver = stage.drivers[sid]
        chat = opened(ws, ident(), provider=caller)
        text = "Check the notes"
        args = json.dumps({"chat": sid, "message": text})
        frames = sent(ws, chat, "call message_chat " + args)
        sender = stage.drivers[chat["session_id"]]
        assert sender.mode == mode
        if not provider(caller).app_tools:
            assert event(ws, frames, "text.done")["data"]["text"] == MSG_NOT_OFFERED
            assert stage.inputs[receiver] == ["Release"]
            return
        card = event(ws, frames, "permission.requested")
        assert card["data"]["from_app"]
        assert card["data"]["summary"] == f"To: Release ({provider(agent).name}, idle)\n\n{text}"
        assert stage.inputs[receiver] == ["Release"]
        result = allow(ws, chat, card)
        reply = json.loads(event(ws, result, "text.done")["data"]["text"])
        assert (reply["chat"], reply["state"]) == (sid, "started")
        assert event(other, [], "user.message")["data"]["text"] == text
        _, delivered = stage.inputs[receiver]
        message, origin = chat_messages.split(delivered)
        assert message == text and origin is not None and origin.agent == caller


@pytest.mark.parametrize("agent", OWN)
def test_a_bot_runs_on_it(stage: Stage, agent: AgentProvider) -> None:
    rig, bot_id = stage.rig, ident()
    launch = provider(agent).bots

    def held() -> bool:
        with rig.state.store._connection() as connection:
            return unchecked_bots(connection, rig.workspace_id)

    with stage.client() as client, authed(client) as ws:
        made = client.post(
            "/api/v2/bots",
            headers=WRITE,
            json={
                "bot_id": bot_id,
                "profile_id": rig.profile_id,
                "workspace_id": rig.workspace_id,
                "expected_profile_revision": 1,
            },
        )
        assert made.status_code == 201, made.text
        bot = made.json()["bot"]
        sid = bot["chat_session_id"]
        picks = {"bots.agents": json.dumps({bot_id: agent})}
        if launch is None:
            with pytest.raises(SettingsError) as refused:
                settings(stage, **picks)
            assert refused.value.fields == {"bots.agents": "not_allowed"}
            assert rig.state.store.provider_session(sid) is None
            assert stage.manager.get(sid) is None and not stage.drivers
            return
        settings(stage, **picks)
        ready = client.post(
            f"/api/v2/bots/{bot_id}/chat",
            headers=WRITE,
            json={"expected_state_revision": bot["state_revision"]},
        )
        assert ready.status_code == 200, ready.text
        chat = opened(ws, sid, existing_only=True)
        event(ws, sent(ws, chat, "Check"), "turn.done")
        bot_driver = stage.drivers[sid]
        assert (bot_driver.agent, bot_driver.mode) == (agent, launch.mode)
        assert bot_driver.bot_prompt and provider(agent).name in bot_driver.bot_prompt
        assert isinstance(bot_driver.guard, WriteFence)
        assert bot_driver.app_tools is None
        assert held() == (launch.mode not in launch.checked)
        for mode in provider(agent).modes:
            if mode == launch.mode:
                continue
            change = _mutate(ws, chat, "session.set_mode", mode=mode)
            assert change[-1]["data"]["status"] == "applied"
            assert held() == (mode not in launch.checked)


@pytest.mark.parametrize("agent", OWN)
def test_a_chat_goes_on_with_it_and_back(stage: Stage, agent: AgentProvider) -> None:
    first, second = ident(), ident()
    drafts = DraftService(stage.rig.state, stage.rig.vault)
    with stage.client() as client, authed(client) as ws:
        one = opened(ws, first, provider=CLAUDE.id)
        event(ws, sent(ws, one, "First"), "turn.done")
        two = opened(ws, second, provider=agent)

        def change(
            source: dict[str, Any],
            target: dict[str, Any],
            text: str,
            expected: continuation.Exchange,
        ) -> None:
            sid = target["session_id"]
            draft = drafts.save(sid, drafts.get(sid).revision, text)
            result = client.post(
                "/api/v2/commands",
                headers=WRITE,
                json={
                    "command_id": ident(),
                    "session_id": sid,
                    "generation": target["generation"],
                    "draft_revision": draft.revision,
                    "continuation": {
                        "session_id": source["session_id"],
                        "generation": source["generation"],
                    },
                },
            )
            assert result.status_code == 202, result.text
            assert until_done(ws, sid)[-1]["data"]["status"] == "success"
            (raw,) = stage.inputs[stage.drivers[sid]]
            assert continuation.split(raw) == (text, (expected,))
            assert _mutate(ws, source, "session.close")[-1]["data"]["status"] == "applied"
            (row,) = client.get("/api/sessions", headers=AUTH).json()["sessions"]
            assert row["session_id"] == sid
            assert [part["session_id"] for part in row["parts"]] == [
                part["session_id"] for part in result.json()["parts"]
            ]

        change(one, two, "Second", continuation.Exchange(CLAUDE.id, "First", "Received First"))
        one = opened(ws, first, existing_only=True)
        change(two, one, "Third", continuation.Exchange(agent, "Second", "Received Second"))
        (row,) = client.get("/api/sessions", headers=AUTH).json()["sessions"]
        assert [part["session_id"] for part in row["parts"]] == [first, second, first]
        event(ws, sent(ws, one, "Fourth"), "turn.done")
        assert stage.inputs[stage.drivers[first]][1:] == ["Fourth"]


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_its_waiting_card_reaches_the_look(
    stage: Stage, agent: AgentProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, ident(), provider=agent)
        monkeypatch.setattr(session, "now_iso", lambda: at(-5))
        card = event(ws, sent(ws, chat, "ask"), "question.asked")
        monkeypatch.setattr(session, "now_iso", lambda: at(0))
        look = AppLookReader(stage.manager, stage.commands, wall=lambda: WALL)

        async def waiting() -> tuple[WaitingChat, ...]:
            result = await look.read(waiting=True, heavy=False, sends=False, bridges=False)
            assert not result.failures and result.waiting is not None
            return result.waiting

        key = card["data"]["tool_use_id"]
        assert ws.portal.call(waiting) == (
            WaitingChat(chat["session_id"], key, "question", moment(-5)),
        )
        answered = _mutate(
            ws,
            chat,
            "question.answer",
            tool_use_id=key,
            native_request=card["native_request"],
            answers={"Which color?": "Blue"},
        )
        assert answered[-1]["data"]["status"] == "applied"
        assert ws.portal.call(waiting) == ()


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_review_omits_project_settings_at_any_depth(agent: AgentProvider) -> None:
    record = provider(agent)
    for path in (record.home, *record.project_paths):
        assert review_copy._left_out(path)
        assert review_copy._left_out(f"sub/{path.upper()}/file")
        assert not review_copy._left_out(f"sub/{path}-other/file")
        if "/" not in path and (path == record.home or record.project_paths[path] == "folder"):
            assert path in AGENT_FOLDERS and path in MSG_VAULT
            assert (path in SHELL_SKILL_FOLDERS) == record.shell_skills
    for path, how in record.instructions.items():
        name = Path(path).name.casefold()
        assert name in INSTRUCTION_NAMES
        assert review_copy._left_out(path) == (how == "omit")
        assert review_copy._left_out(f"sub/{path.upper()}") == (how == "omit")
        assert (name in review_copy._ORDERS) == (how == "base")
