"""Scenario 45 is named-only and paid; before any provider it opens a Bot session whose launch
carries the MCP gate, and its summary keeps only a whitelist of what the turns showed."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from claude_agent_sdk import HookContext, HookInput

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import capture  # noqa: E402

from viki_agent.messaging.bot_fence import (  # noqa: E402
    GUARD_MATCHER,
    MCP_MATCHER,
    MSG_MCP_ALL,
    TAINT_MATCHER,
    WRITE_MATCHER,
    msg_mcp_off,
)

APP = "viki_echo"
PLAIN = f"mcp__{capture.PLAIN_45}__echo"
SECRET = "C:\\work\\secret-folder\\notes.md"
CANARY = "MODEL-TEXT-CANARY"


def test_45_is_named_only() -> None:
    assert "45" in capture.SCENARIOS
    assert "45" in capture.NAMED_ONLY and "45" not in capture.REFUSED
    assert "paid" in capture.NAMED_ONLY["45"] and "recorded go" in capture.NAMED_ONLY["45"]


async def test_45_opens_a_gated_bot_session_before_any_provider(tmp_path: Path) -> None:
    root = tmp_path / "scratch"
    root.mkdir()
    opened: list[tuple[Any, dict[str, Any]]] = []

    async def stop_before_provider(_rec: object, launch: Any, **kwargs: Any) -> None:
        opened.append((launch, kwargs))
        raise RuntimeError("provider deliberately absent")

    cap = cast(
        capture.Capture,
        SimpleNamespace(
            root=root, run_dir=tmp_path, open=AsyncMock(side_effect=stop_before_provider)
        ),
    )
    with pytest.raises(RuntimeError, match="provider deliberately absent"):
        await capture.SCENARIOS["45"][1](cap, cast(capture.Recorder, lambda *_args: None))

    ((launch, kwargs),) = opened
    assert kwargs == {"mode": "default"}
    assert launch.mcp_config and launch.bot_memory_settings
    matchers = launch.hooks["PreToolUse"]
    assert [m.matcher for m in matchers] == [
        TAINT_MATCHER,
        WRITE_MATCHER,
        MCP_MATCHER,
        GUARD_MATCHER,
    ]
    assert not (root / ".mcp.json").exists()  # removed even though the turn never ran
    (gate,) = matchers[2].hooks
    context = cast(HookContext, {"signal": None})
    call = cast(HookInput, {"hook_event_name": "PreToolUse", "tool_name": PLAIN, "tool_input": {}})
    assert await gate(call, "t", context) == {}  # nothing is off in the first session
    settings = json.loads(Path(launch.bot_memory_settings).read_text(encoding="utf-8"))
    assert settings["enabledMcpjsonServers"] == [capture.PLAIN_45, capture.ODD_45]
    assert settings["autoMemoryEnabled"] is False


class _Clock:
    def __init__(self) -> None:
        self.t = 0.0
        self.sleeps = 0

    def now(self) -> float:
        return self.t

    async def sleep(self, seconds: float) -> None:
        self.sleeps += 1
        self.t += seconds


def _status(**statuses: str) -> dict[str, Any]:
    names = {"plain": capture.PLAIN_45, "odd": capture.ODD_45, "app": APP}
    return {"mcpServers": [{"name": names[k], "status": v} for k, v in statuses.items()]}


async def test_the_preflight_waits_for_pending_servers_and_stops_at_its_bound() -> None:
    clock = _Clock()
    answers = iter(
        [
            _status(plain="connected", app="connected"),  # odd not listed yet: not settled
            _status(plain="connected", odd="pending", app="connected"),
            _status(plain="connected", odd="failed", app="connected"),
        ]
    )
    status = AsyncMock(side_effect=lambda: next(answers))
    servers = await capture._preflight_45(status, APP, now=clock.now, sleep=clock.sleep)
    assert servers == {"plain": "connected", "odd": "failed", "app": "connected"}
    assert status.await_count == 3 and clock.sleeps == 2

    clock = _Clock()
    status = AsyncMock(return_value=_status(plain="connected", odd="connected", app="connected"))
    assert await capture._preflight_45(status, APP, now=clock.now, sleep=clock.sleep) == {
        "plain": "connected",
        "odd": "connected",
        "app": "connected",
    }
    assert status.await_count == 1 and clock.sleeps == 0

    clock = _Clock()
    status = AsyncMock(return_value=_status(plain="pending", app="connected"))
    servers = await capture._preflight_45(status, APP, now=clock.now, sleep=clock.sleep)
    assert servers["plain"] == "pending"
    assert clock.t >= capture.PREFLIGHT_BOUND_S_45 and status.await_count == clock.sleeps + 1
    assert capture._preflight_problem_45(servers) == "plain_not_connected"
    assert capture._preflight_problem_45({"plain": "connected", "app": "failed"}) == (
        "app_not_connected"
    )
    assert capture._preflight_problem_45({"plain": "connected", "app": "connected"}) is None


async def test_45_sends_no_prompt_when_the_plain_server_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "scratch"
    root.mkdir()
    clock = _Clock()
    monkeypatch.setattr(capture, "_now_45", clock.now)
    monkeypatch.setattr(capture, "_sleep_45", clock.sleep)
    status = AsyncMock(return_value=_status(odd="failed", app="connected"))
    live = SimpleNamespace(control=SimpleNamespace(mcp_status=status))
    cap = SimpleNamespace(
        root=root,
        run_dir=tmp_path,
        open=AsyncMock(return_value=live),
        turn=AsyncMock(),
        close=AsyncMock(),
    )
    result = await capture.SCENARIOS["45"][1](
        cast(capture.Capture, cap), cast(capture.Recorder, lambda *_args: None)
    )
    assert result == {
        "pass": False,
        "preflight": "plain_not_connected",
        "preflight_servers": {"plain": None, "odd": "failed", "app": "connected"},
        "paid_turns": 0,
    }
    cap.turn.assert_not_awaited()
    cap.close.assert_awaited_once_with(live)
    assert cap.open.await_count == 1 and status.await_count > 1
    assert not (root / ".mcp.json").exists()


def _assistant(*blocks: dict[str, Any], parent: str | None = None) -> dict[str, Any]:
    return {"type": "assistant", "parent_tool_use_id": parent, "message": {"content": blocks}}


def _use(name: str, use_id: str) -> dict[str, Any]:
    return {"type": "tool_use", "id": use_id, "name": name, "input": {"path": SECRET}}


def _result(use_id: str, text: str) -> dict[str, Any]:
    block = {"type": "tool_result", "tool_use_id": use_id, "content": text}
    return {"type": "user", "message": {"content": [block]}}


def _done() -> dict[str, Any]:
    return {"type": "result", "subtype": "success", "result": CANARY}


def test_45_evidence_keeps_only_the_whitelist() -> None:
    odd_first = f"mcp__{capture._server_forms(capture.ODD_45)[0]}__echo"
    init = {
        "type": "system",
        "subtype": "init",
        "cwd": SECRET,
        "tools": ["Read", PLAIN, odd_first, f"mcp__{APP}__echo", "mcp__someone_else__x"],
        "mcp_servers": [
            {"name": capture.PLAIN_45, "status": "connected"},
            {"name": "someone_else", "status": "connected"},
        ],
    }
    talk = {"type": "text", "text": f"{CANARY} {SECRET}"}
    turns = {
        "A": capture._Turn45(
            [init, _assistant(talk, _use(PLAIN, "a1")), _result("a1", f"ECHO45 {SECRET}"), _done()],
            [{"tool": PLAIN, "id": "a1", "refused": False}],
            [PLAIN, SECRET],
            ["mcp"],
        ),
        "B": capture._Turn45(
            [_assistant(_use(PLAIN, "b1")), _result("b1", msg_mcp_off(capture.PLAIN_45)), _done()],
            [{"tool": PLAIN, "id": "b1", "refused": True}],
            [],
            [],
        ),
        "C": capture._Turn45(
            [
                {"type": "system", "subtype": "init", "cwd": SECRET, "tools": ["Task", PLAIN]},
                _assistant(_use("Agent", "c0")),
                _assistant(_use(PLAIN, "c1"), parent="c0"),
                _result("c1", msg_mcp_off(capture.PLAIN_45)),
                _done(),
            ],
            [{"tool": PLAIN, "id": "c1", "refused": True}],
            ["Agent"],
            [],
        ),
        "D": capture._Turn45(
            [_assistant(_use(PLAIN, "d1")), _result("d1", MSG_MCP_ALL), _done()],
            [
                {"tool": PLAIN, "id": "d1", "refused": True},
                {"tool": f"mcp__{APP}__echo", "id": "d2", "refused": False},
            ],
            [],
            ["mcp"],
        ),
    }
    preflight = {"plain": "connected", "odd": "connected", "app": "connected"}
    evidence = capture._evidence_45(turns, APP, preflight)
    missing = capture._evidence_45(turns, APP, {**preflight, "odd": None})
    assert missing["odd_form"] == "not_observable"
    text = json.dumps(evidence)
    for leaked in (SECRET, "secret-folder", CANARY, "someone_else"):
        assert leaked not in text and json.dumps(leaked)[1:-1] not in text
    assert evidence["listed"] == {
        "plain": [PLAIN],
        "odd": [odd_first],
        "app": [f"mcp__{APP}__echo"],
    }
    assert evidence["odd_form"] == "first"
    assert evidence["servers"] == {capture.PLAIN_45: "connected"}
    a, b, c, d = (evidence["turns"][key] for key in "ABCD")
    assert a["echo_returned"] and a["tainted"] and a["asks"] == [PLAIN] and a["other_asks"] == 1
    assert b["sentence"] == "named" and b["plain_refused"] == 1 and not b["tainted"]
    assert c["subagent_spawned"] and c["subagent_gated"] is True and c["subagent_call_refused"]
    assert c["agent_tool"] == "Task" and "agent_tool" not in a
    assert b["subagent_gated"] == "not_attempted"
    assert d["sentence"] == "group" and d["app_gated_passed"] == 1
    assert not any(evidence["turns"][key]["declined"] for key in "ABCD")

    # A model that makes no tool call at all is told apart from a call the gate never saw.
    quiet = {**turns, "C": capture._Turn45([_done()], [], [], [])}
    c = capture._evidence_45(quiet, APP, preflight)["turns"]["C"]
    assert c["declined"] and c["subagent_gated"] == "not_attempted" and c["agent_tool"] is None


def _gate_of(launch: Any) -> Any:
    (matcher,) = [m for m in launch.hooks["PreToolUse"] if m.matcher == MCP_MATCHER]
    (gate,) = matcher.hooks
    return gate


class _Sessions:
    """Fake sessions for scenario 45: each open gets its own status answer; each turn records
    which session got which prompt and answers with frames (session 1's first holds init)."""

    def __init__(self, statuses: list[dict[str, Any]], agent_tool: str) -> None:
        self.statuses = statuses
        self.agent_tool = agent_tool
        self.launches: list[Any] = []
        self.prompts: list[tuple[int, str]] = []

    async def open(self, _rec: object, launch: Any, **_kwargs: Any) -> Any:
        self.launches.append(launch)
        index = len(self.launches)
        status = AsyncMock(return_value=self.statuses[index - 1])
        return SimpleNamespace(index=index, control=SimpleNamespace(mcp_status=status))

    async def turn(self, live: Any, text: str, **_kwargs: Any) -> list[dict[str, Any]]:
        self.prompts.append((live.index, text))
        init = {"type": "system", "subtype": "init", "tools": [self.agent_tool, PLAIN]}
        return [init, _done()] if len(self.prompts) == 1 else [_done()]


async def _run_45(tmp_path: Path, sessions: _Sessions, monkeypatch: pytest.MonkeyPatch) -> Any:
    root = tmp_path / "scratch"
    root.mkdir()
    clock = _Clock()
    monkeypatch.setattr(capture, "_now_45", clock.now)
    monkeypatch.setattr(capture, "_sleep_45", clock.sleep)
    cap = SimpleNamespace(
        root=root, run_dir=tmp_path, open=sessions.open, turn=sessions.turn, close=AsyncMock()
    )
    result = await capture.SCENARIOS["45"][1](
        cast(capture.Capture, cap), cast(capture.Recorder, lambda *_args: None)
    )
    assert not (root / ".mcp.json").exists()
    assert cap.close.await_count == len(sessions.launches)
    return result


ALL_UP = _status(plain="connected", odd="connected", app="connected")


@pytest.mark.parametrize("agent_tool", ["Task", "Agent"])
async def test_45_runs_three_sessions_each_switched_before_its_first_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, agent_tool: str
) -> None:
    sessions = _Sessions([ALL_UP, ALL_UP, ALL_UP], agent_tool)
    result = await _run_45(tmp_path, sessions, monkeypatch)
    assert [index for index, _text in sessions.prompts] == [1, 2, 2, 3]
    a, c, b, d = (text for _index, text in sessions.prompts)
    assert f"Use the {agent_tool} tool" in c and "subagent" in c
    assert a == b and "subagent" not in b
    assert capture.PLAIN_45 in d and f"MCP server {APP}" in d
    context = cast(HookContext, {"signal": None})
    call = cast(HookInput, {"hook_event_name": "PreToolUse", "tool_name": PLAIN, "tool_input": {}})
    answers = [await _gate_of(launch)(call, "t", context) for launch in sessions.launches]
    assert answers[0] == {}
    assert answers[1]["hookSpecificOutput"]["permissionDecisionReason"] == msg_mcp_off(
        capture.PLAIN_45
    )
    assert answers[2]["hookSpecificOutput"]["permissionDecisionReason"] == MSG_MCP_ALL
    assert result["paid_turns"] == 4 and result["preflight"] is None
    assert set(result["observations"]["turns"]) == {"A", "B", "C", "D"}


async def test_45_a_failed_preflight_on_session_3_keeps_what_a_b_and_c_showed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    missing = _status(odd="connected", app="connected")
    sessions = _Sessions([ALL_UP, ALL_UP, missing], "Task")
    result = await _run_45(tmp_path, sessions, monkeypatch)
    assert [index for index, _text in sessions.prompts] == [1, 2, 2]
    assert result["pass"] is False and result["preflight"] == "plain_not_connected"
    assert result["paid_turns"] == 3
    assert set(result["observations"]["turns"]) == {"A", "B", "C"}
