"""Checks started by the account route belong to the app, even without an open chat."""

import asyncio
from pathlib import Path

import pytest

from tests.copilot.stage import Stage, settings, window
from tests.copilot.test_refusals import refused
from tests.profiles.test_profile_launch_api import AUTH, HANG_GUARD_S
from tests.providers.stage import opened
from viki_agent.drivers.copilot.record import COPILOT


def test_a_real_trial_blocks_a_program_that_writes_before_permission(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    script = {"session/prompt": [{"model": True, "fault": "before_yes"}]}
    stage = Stage(tmp_path, monkeypatch, script, check=None)
    with stage.client() as client, window(client) as ws:
        status = client.get("/api/v2/provider/copilot", headers=AUTH).json()
        assert (status["state"], status["version"]) == ("ready", "1.0.129")
        assert stage.prompted.wait(HANG_GUARD_S)
        message = refused(ws, opened(ws, "copilot"))
        assert "failed its permission check" in message
        assert "without VIKI Agent's permission" in message
        assert not list(stage.rig.data.glob("trial-*"))
    attempts = len(stage.calls("session/prompt"))
    with stage.client() as client, window(client) as ws:
        key = COPILOT.defaults.unchecked
        assert key and settings(client, {key: True}).status_code == 200
        assert refused(ws, opened(ws, "copilot")) == message
        assert len(stage.calls("session/prompt")) == attempts


def test_shutdown_reaps_a_check_still_waiting_for_an_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [{"hang": True}]}, check=None)
    client = stage.client()
    shutdown = client.wait_shutdown

    async def guarded() -> None:
        async with asyncio.timeout(HANG_GUARD_S):
            await shutdown()
        # Check before TestClient tears down the loop and cancels leftover tasks itself.
        assert all(process.returncode is not None for process in stage.processes)
        assert not list(stage.rig.data.glob("trial-*"))

    monkeypatch.setattr(client, "wait_shutdown", guarded)
    with client:
        assert client.get("/api/v2/provider/copilot", headers=AUTH).json()["state"] == "ready"
        assert stage.prompted.wait(HANG_GUARD_S)
        assert any(process.returncode is None for process in stage.processes)
