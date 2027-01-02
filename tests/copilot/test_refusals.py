"""What the person reads when Copilot cannot take the message."""

from pathlib import Path

import pytest
from starlette.testclient import WebSocketTestSession

from tests.conversations.test_codex_sessions import _mutate, _open
from tests.copilot.stage import Stage, settings, window
from tests.drivers.acp.test_account import SIGNED_OUT
from tests.fake_acp import Frame
from tests.profiles.test_profile_launch_api import AUTH, ident
from tests.providers.stage import event, opened, sent
from viki_agent.drivers.copilot.record import COPILOT
from viki_agent.drivers.kit.check import CheckResult
from viki_agent.session import now_iso

OLD = {"initialize": [{"reply": {"agentInfo": {"version": "1.0.126"}}}]}


def refused(ws: WebSocketTestSession, chat: Frame) -> str:
    frames = _mutate(ws, chat, "turn.send", text="Hello")
    assert frames[-1]["data"]["status"] == "rejected", frames
    return event(ws, frames, "error")["data"]["message"]


@pytest.mark.parametrize(
    ("state", "script", "reason"),
    [
        ("missing", {}, "Install GitHub Copilot"),
        ("outdated", OLD, "Update GitHub Copilot to 1.0.127 or later"),
        ("signed_out", SIGNED_OUT, "Sign in to GitHub Copilot in Settings"),
    ],
)
def test_account_and_chat_agree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str, script: Frame, reason: str
) -> None:
    stage = Stage(tmp_path, monkeypatch, script)
    if state == "missing":
        monkeypatch.setenv("VIKI_COPILOT_CLI", str(tmp_path / "missing.exe"))
    with stage.client() as client, window(client) as ws:
        account = client.get("/api/v2/provider/copilot", headers=AUTH)
        assert account.json()["state"] == state
        assert reason in refused(ws, opened(ws, "copilot"))
        assert not stage.calls("session/prompt")
        if state == "missing":
            assert not stage.processes


def test_a_project_hook_prevents_launch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stage = Stage(tmp_path, monkeypatch, {})
    rig = stage.rig
    project = tmp_path / "project"
    project.mkdir()
    folder, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
    rig.workspaces.set_policy(ident(), folder.workspace_id, folder.policy_revision, "ordinary", [])
    sid = ident()
    rig.state.store.put_session_root(
        {
            "session_id": sid,
            "workspace_id": folder.workspace_id,
            "worktree_id": None,
            "display_root": str(project),
            "created_at": now_iso(),
        }
    )
    hook = project / ".github" / "hooks" / "start.json"
    hook.parent.mkdir(parents=True)
    hook.write_text("{}", encoding="utf-8")
    with stage.client() as client, window(client) as ws:
        message = refused(ws, _open(ws, sid, provider="copilot"))
        assert str(hook) in message and "without asking" in message
        assert not stage.processes


@pytest.mark.parametrize("failed", [True, False], ids=["failed", "untried"])
def test_only_an_inconclusive_check_can_be_overridden(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failed: bool
) -> None:
    reason = "A refused step ran." if failed else "The check took too long."
    check = CheckResult("failed" if failed else "untried", reason)
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [{"say": "Here"}]}, check=check)
    key = COPILOT.defaults.unchecked
    assert key
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        message = refused(ws, chat)
        assert "1.0.129" in message and reason in message
        assert not stage.calls("session/new")
        assert settings(client, {key: True}).status_code == 200
        if failed:
            assert "failed its permission check" in message
            assert refused(ws, chat) == message
            assert not stage.calls("session/new")
        else:
            assert "Use versions that could not be checked" in message
            frames = sent(ws, chat, "Try again")
            assert event(ws, frames, "text.done")["data"]["text"] == "Here"
            assert event(ws, frames, "turn.done")["data"]["status"] == "success"
