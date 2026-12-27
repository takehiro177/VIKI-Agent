"""The viki-agent `chat` commands: each leaf's method, path and body, the plain and `--json`
output, a refusal's exit and fix, and the argparse errors, against an injected `send`."""

from __future__ import annotations

import io
import json
from typing import Any

import pytest

from viki_agent import agent_cli

GRANT = "11111111-1111-4111-8111-111111111111"
BASE = f"/api/agent/{GRANT}/chats"
TREE = "33333333-3333-4333-8333-333333333333"
CHAT = "44444444-4444-4444-8444-444444444444"
REPLY = {"chat": {"session_id": CHAT, "worktree": TREE}}


def _run(argv: list[str], send: agent_cli._Call | None = None) -> tuple[int, str, str]:
    env = {"VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{GRANT}", "VIKI_AGENT_KEY": "k" * 20}
    out, err = io.StringIO(), io.StringIO()
    code = agent_cli.main(argv, env=env, send=send, out=out, err=err)
    return code, out.getvalue(), err.getvalue()


def _replying(calls: list[Any], status: int, reply: dict[str, Any]) -> agent_cli._Call:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return status, reply

    return send


CASES = [
    (
        ["chat", "start", "--worktree", TREE, "--message", "go"],
        "POST",
        BASE,
        {"worktree": TREE, "message": "go"},
    ),
    (["chat", "list"], "GET", BASE, None),
    (["chat", "read", CHAT], "GET", f"{BASE}/{CHAT}", None),
    (
        ["chat", "send", CHAT, "--message", "next"],
        "POST",
        f"{BASE}/{CHAT}/send",
        {"message": "next"},
    ),
    (["chat", "stop", CHAT], "POST", f"{BASE}/{CHAT}/stop", None),
]


@pytest.mark.parametrize(("argv", "method", "path", "body"), CASES)
def test_each_leaf_sends_its_method_path_and_body(
    argv: list[str], method: str, path: str, body: dict[str, Any] | None
) -> None:
    calls: list[Any] = []
    code, out, _err = _run([*argv, "--json"], _replying(calls, 200, REPLY))
    assert (code, json.loads(out)) == (0, REPLY)
    assert calls == [(method, path, body)]


@pytest.mark.parametrize(("argv", "method", "path", "body"), CASES)
def test_plain_output_prints_the_reply(
    argv: list[str], method: str, path: str, body: dict[str, Any] | None
) -> None:
    calls: list[Any] = []
    code, out, err = _run(argv, _replying(calls, 200, REPLY))
    assert (code, err) == (0, "")
    assert json.loads(out) == REPLY
    assert "\n  " in out  # plain output is the indented form, not the one-line --json form
    assert calls == [(method, path, body)]


@pytest.mark.parametrize(("argv", "method", "path", "body"), CASES)
def test_a_refusal_exits_1_and_prints_its_fix(
    argv: list[str], method: str, path: str, body: dict[str, Any] | None
) -> None:
    refusal = {"error": {"code": "worker_mode_changed", "message": "refused"}}
    code, out, err = _run(argv, _replying([], 409, refusal))
    assert (code, out) == (1, "")
    assert "error: refused" in err
    assert f"fix: {agent_cli._default_fix('worker_mode_changed')}" in err
    code, out, _err = _run([*argv, "--json"], _replying([], 409, refusal))
    assert code == 1
    assert json.loads(out)["error"] == {
        "code": "worker_mode_changed",
        "message": "refused",
        "fix": agent_cli._default_fix("worker_mode_changed"),
    }


WORKER_FIXES = [
    ("codex_unavailable", "Settings › Providers"),
    ("workers_off", "Tell the owner"),
    ("workers_held", "Tell the owner"),
    ("worker_mode_changed", "Tell the owner"),
    ("workers_full", "chat stop"),
    ("workers_used_up", "12"),
    ("worktree_taken", "new worktree"),
    ("chat_ended", "start a new worker"),
    ("chat_busy", "wait"),
    ("unknown_chat", "chat list"),
    ("chat_missing", "start a new worker"),
    ("not_sent", "chat list"),
    ("not_your_worktree", "this chat made"),
    ("not_allowed", "can't start workers"),
]


@pytest.mark.parametrize(("code", "needle"), WORKER_FIXES)
def test_each_worker_refusal_prints_its_own_fix(code: str, needle: str) -> None:
    refusal = {"error": {"code": code, "message": "refused"}}
    exit_code, out, err = _run(
        ["chat", "send", CHAT, "--message", "x"], _replying([], 409, refusal)
    )
    assert (exit_code, out) == (1, "")
    fix = next(line for line in err.splitlines() if line.startswith("fix: "))
    assert needle.lower() in fix.lower()
    assert "try again" not in fix.lower()
    assert fix == f"fix: {agent_cli._FIX_BY_CODE[code]}"


@pytest.mark.parametrize("ended_by", ["owner", "chat", "failed"])
def test_chat_ended_carries_ended_by_into_the_refusal(ended_by: str) -> None:
    refusal = {"error": {"code": "chat_ended", "message": "ended", "ended_by": ended_by}}
    code, out, _err = _run(
        ["chat", "send", CHAT, "--message", "x", "--json"], _replying([], 409, refusal)
    )
    assert code == 1
    assert json.loads(out)["error"]["ended_by"] == ended_by


def test_an_owner_stopped_worker_is_not_restarted() -> None:
    refusal = {"error": {"code": "chat_ended", "message": "ended", "ended_by": "owner"}}
    code, out, err = _run(
        ["chat", "send", CHAT, "--message", "x", "--json"], _replying([], 409, refusal)
    )
    fix = json.loads(out)["error"]["fix"]
    assert code == 1
    assert "owner stopped" in fix and "Tell the owner" in fix
    assert "start a new worker" not in fix.lower()
    assert fix != agent_cli._FIX_BY_CODE["chat_ended"]
    _code, _out, plain = _run(["chat", "stop", CHAT], _replying([], 409, refusal))
    assert f"fix: {fix}" in plain.splitlines()


@pytest.mark.parametrize("ended_by", ["chat", "failed", None])
def test_a_worker_not_stopped_by_the_owner_keeps_the_start_a_new_worker_fix(
    ended_by: str | None,
) -> None:
    error = {"code": "chat_ended", "message": "ended"}
    if ended_by is not None:
        error["ended_by"] = ended_by
    _code, out, _err = _run(
        ["chat", "send", CHAT, "--message", "x", "--json"], _replying([], 409, {"error": error})
    )
    assert json.loads(out)["error"]["fix"] == agent_cli._FIX_BY_CODE["chat_ended"]


@pytest.mark.parametrize(
    "argv",
    [
        ["chat", "start", "--message", "go"],
        ["chat", "start", "--worktree", TREE],
        ["chat", "send", CHAT],
        ["chat", "send", "--message", "x"],
        ["chat", "read"],
        ["chat", "stop"],
        ["chat"],
    ],
)
def test_missing_arguments_are_usage_errors(argv: list[str]) -> None:
    calls: list[Any] = []
    code, _out, _err = _run(argv, _replying(calls, 200, REPLY))
    assert code == agent_cli.EXIT_USAGE
    assert calls == []
