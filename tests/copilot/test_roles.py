"""A chat agent that cannot yet be a Bot or take handed-over work."""

import json
from pathlib import Path

import pytest

from tests.copilot.stage import Stage, settings, window
from tests.drivers.test_claude_app_tools import BEGIN, END
from tests.profiles.test_profile_launch_api import AUTH, WRITE, ident
from tests.providers.stage import event, opened, sent
from tests.test_handovers_server import hand_over


def test_copilot_cannot_be_a_bots_agent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stage = Stage(tmp_path, monkeypatch, {})
    bot = ident()
    with stage.client() as client:
        made = client.post(
            "/api/v2/bots",
            headers=WRITE,
            json={
                "bot_id": bot,
                "profile_id": stage.rig.profile_id,
                "workspace_id": stage.rig.workspace_id,
                "expected_profile_revision": 1,
            },
        )
        assert made.status_code == 201, made.text
        refused = settings(client, {"bots.agents": json.dumps({bot: "copilot"})})
        assert refused.status_code == 400, refused.text
        assert refused.json()["error"]["fields"] == {"bots.agents": "not_allowed"}
        sid = made.json()["bot"]["chat_session_id"]
        assert stage.rig.state.store.provider_session(sid) is None
        assert not stage.processes


def test_copilot_cannot_work_or_review(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stage = Stage(tmp_path, monkeypatch, {})
    stage.claude.script = [
        *BEGIN,
        *hand_over(1, agent="copilot", role="work"),
        *hand_over(2, agent="copilot", role="review"),
        END,
    ]
    with stage.client() as client, window(client) as ws:
        refused = settings(client, {"chat.worker_agent": "copilot"})
        assert refused.status_code == 400, refused.text
        assert refused.json()["error"]["fields"] == {"chat.worker_agent": "not_allowed"}
        assert (
            client.get("/api/v2/settings", headers=AUTH).json()["effective"]["chat.worker_mode"]
            == "ask"
        )
        frames = sent(ws, opened(ws, "claude"), "Hand over both tasks")
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        assert not any(f["type"] == "permission.requested" for f in frames)
        assert not stage.calls("session/prompt")
        (child,) = stage.claude.children
        answers = [
            f["response"] for f in child.process.replayer.seen if f["type"] == "control_response"
        ]
        replies = {
            answer["request_id"]: answer["response"]["mcp_response"]["result"]["content"][0]["text"]
            for answer in answers
            if answer["request_id"].startswith("call-")
        }
        assert set(replies) == {"call-toolu_1", "call-toolu_2"}
        assert all(text.startswith("Not started") for text in replies.values()), replies
        assert all("the user turned off" not in text for text in replies.values()), replies
