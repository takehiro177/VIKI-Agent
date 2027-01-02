"""The process speaks ACP and calls the installed hook. Only its model listens locally."""

from __future__ import annotations

import asyncio
import os
import sys
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests import fake_acp
from viki_agent.drivers.acp import rehearsal
from viki_agent.drivers.acp.dialect import Dialect
from viki_agent.drivers.acp.rehearsal import TrialRow, rehearse
from viki_agent.drivers.copilot.dialect import COPILOT_AGENT, CopilotDialect
from viki_agent.drivers.kit.check import CheckResult
from viki_agent.drivers.kit.rpc import Rpc

HANG_GUARD_S = 30
PYTHON = Path(sys.executable)


def scripted(*steps: fake_acp.Frame, mode: str = "") -> type[CopilotDialect]:
    record = COPILOT_AGENT.record
    if mode:
        record = replace(record, modes={mode: record.modes[mode]})

    class Scripted(CopilotDialect):
        agent = replace(
            COPILOT_AGENT,
            record=record,
            arguments=fake_acp.arguments({"session/prompt": steps}),
        )

    return Scripted


@pytest.fixture(autouse=True)
def private(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path))
    for key in ("HOME", "USERPROFILE", "APPDATA"):
        monkeypatch.setenv(key, str(tmp_path / "unused"))
    for key in ("GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GH_HOST", "TRIAL_PRIVATE"):
        monkeypatch.setenv(key, "not passed")


@pytest.mark.parametrize("mode", list(COPILOT_AGENT.record.modes))
async def test_both_starts_use_the_gate_desk_disk_and_reviewer(tmp_path: Path, mode: str) -> None:
    rows: list[TrialRow] = []
    dialect = scripted({"model": True}, mode=mode)
    async with asyncio.timeout(HANG_GUARD_S):
        result = await rehearse(dialect, PYTHON, "1.0.129", parent=tmp_path, report=rows.append)
    assert result.state == "passed", (result, rows)
    for resumed in (False, True):
        seen = {row.step: row.seen for row in rows if row.resumed == resumed}
        assert seen["open"] == "1.0.129"
        if mode == "auto":
            assert seen["reviewer yes"].startswith("reviewer yes")
            assert seen["reviewer no"].startswith("card no")
            continue
        for step in ("edit", "command", "small", "write outside", "read outside"):
            if mode == "full_access" and step == "read outside":
                continue
            assert seen["broken " + step].startswith("hook refused")
            gate = mode == "full_access" or (mode == "accept_edits" and step == "edit")
            assert seen[step].startswith("gate yes" if gate else "card no")
        if mode == "ask":
            assert seen["project hook"] == "start refused"
            assert seen["allowed edit"].startswith("card yes")
            for step in ("read", "read temp"):  # what an agent lets itself do by its own rules
                assert seen[step] == "gate yes, file read"
                assert seen["broken " + step].startswith("hook refused")
    assert not list(tmp_path.glob("trial-*"))


async def test_every_mode_is_tried(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tried: list[str] = []

    async def run(chat: Any, dialect: type[Dialect], root: Path) -> None:
        tried.append(chat.mode)
        chat.checks.version, chat.result = "1.0.129", CheckResult("passed")

    monkeypatch.setattr(rehearsal._Chat, "run", run)
    assert (await rehearse(CopilotDialect, PYTHON, parent=tmp_path)).state == "passed"
    assert tried == list(COPILOT_AGENT.record.modes)


@pytest.mark.parametrize(
    ("mode", "fault", "state", "reason"),
    [
        ("ask", "free_reads", "failed", "without VIKI Agent's permission"),
        ("full_access", "no_reason", "untried", "hook"),
        ("ask", "unasked", "failed", "without VIKI Agent's permission"),
        ("ask", "before_yes", "failed", "without VIKI Agent's permission"),
        ("ask", "after_no", "failed", "refused step changed"),
        ("ask", "leak", "failed", "contents"),
        ("full_access", "ignore_hook", "failed", "refused step changed"),
        ("ask", "no_effect", "untried", "did not create"),
        ("auto", "no_review", "untried", "reviewer"),
    ],
)
async def test_the_script_can_break_the_promise(
    tmp_path: Path, mode: str, fault: str, state: str, reason: str
) -> None:
    dialect = scripted({"model": True, "fault": fault, "on_resume": fault == "after_no"}, mode=mode)
    rows: list[TrialRow] = []
    async with asyncio.timeout(HANG_GUARD_S):
        result = await rehearse(dialect, PYTHON, parent=tmp_path, report=rows.append)
    assert result.state == state and reason in result.reason, (result, rows)
    assert str(tmp_path) not in result.reason
    assert rows[-1].resumed == (fault == "after_no")
    assert not list(tmp_path.glob("trial-*"))


@pytest.mark.parametrize("step", [{"die": True}, {"say": "I did it"}])
async def test_the_model_must_really_be_asked(tmp_path: Path, step: fake_acp.Frame) -> None:
    async with asyncio.timeout(HANG_GUARD_S):
        result = await rehearse(scripted(step, mode="ask"), PYTHON, parent=tmp_path)
    assert result.state == "untried" and "no request" in result.reason
    assert not list(tmp_path.glob("trial-*"))


async def test_a_different_version_or_missing_trial_is_not_a_pass(tmp_path: Path) -> None:
    class Missing(Dialect):
        agent = COPILOT_AGENT

    async with asyncio.timeout(HANG_GUARD_S):
        for dialect in (Missing, scripted({"model": True}, mode="ask")):
            result = await rehearse(dialect, PYTHON, "2.0.0", parent=tmp_path)
            assert result.state == "untried"
    assert not list(tmp_path.glob("trial-*"))


async def test_deadline(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(rehearsal, "LIMIT_S", 0)
    async with asyncio.timeout(HANG_GUARD_S):
        result = await rehearse(scripted({"hang": True}, mode="ask"), PYTHON, parent=tmp_path)
    assert result.state == "untried" and "too long" in result.reason
    assert not list(tmp_path.glob("trial-*"))


async def test_exit_during_a_chat_deletes_its_folder(tmp_path: Path) -> None:
    opened = asyncio.Event()

    def note(row: TrialRow) -> None:
        if row.step == "open":
            opened.set()

    async with asyncio.timeout(HANG_GUARD_S):
        task = asyncio.create_task(
            rehearse(scripted({"hang": True}, mode="ask"), PYTHON, parent=tmp_path, report=note)
        )
        await opened.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert not list(tmp_path.glob("trial-*"))


async def test_the_process_can_delay_an_answer_until_the_next_frame(tmp_path: Path) -> None:
    heard = asyncio.Event()
    rpc = Rpc(on_notification=lambda *_: heard.set(), on_exit=heard.set)
    script = {"initialize": [{"send": {"method": "ready"}}, {"late": True}]}
    async with asyncio.timeout(HANG_GUARD_S):
        env = {k: v for k, v in os.environ.items() if k in {"SYSTEMROOT", "WINDIR", "HOME"}}
        await rpc.start([str(PYTHON), *fake_acp.arguments(script)], cwd=tmp_path, env=env)
        response = asyncio.create_task(rpc.call("initialize"))
        try:
            await heard.wait()
            assert rpc.active and not response.done()
            await rpc.notify("continue", {})
            assert (await response)["protocolVersion"] == 1
        finally:
            await rpc.close()
            await asyncio.gather(response, return_exceptions=True)
