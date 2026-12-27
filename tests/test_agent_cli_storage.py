"""`viki-agent storage show` against an injected `send`: the text view, `--json`, and refusals."""

from __future__ import annotations

import io
import json
from typing import Any

import pytest

from viki_agent import agent_cli

GRANT = "11111111-1111-4111-8111-111111111111"
GIB = 1024**3
FIRST = "22222222-2222-4222-8222-222222222222"
SECOND = "33333333-3333-4333-8333-333333333333"
OUTSIDE = "44444444-4444-4444-8444-444444444444"


def _run(argv: list[str], send: agent_cli._Call) -> tuple[int, str, str]:
    env = {"VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{GRANT}", "VIKI_AGENT_KEY": "k" * 20}
    out, err = io.StringIO(), io.StringIO()
    code = agent_cli.main(argv, env=env, send=send, out=out, err=err)
    return code, out.getvalue(), err.getvalue()


def _storage(**home: Any) -> dict[str, Any]:
    return {
        "measured_at": "2026-12-05T10:00:00.000Z",
        "measuring": False,
        "work_home": {
            "bytes": 3 * GIB,
            "complete": True,
            "free_bytes": 60 * GIB,
            "floor_bytes": 5 * GIB,
            "budget_bytes": 20 * GIB,
            "over_budget": False,
            **home,
        },
        "session_temp": {"bytes": 100, "folders": 1},
        "worktrees": [
            {
                "worktree_id": FIRST,
                "workspace_id": GRANT,
                "in_home": True,
                "tree_bytes": 2 * GIB,
                "scratch_bytes": 300 * 1024**2,
                "measured_at": "2026-12-05T10:00:00.000Z",
                "state": "measured",
            },
            {
                "worktree_id": SECOND,
                "workspace_id": GRANT,
                "in_home": True,
                "tree_bytes": None,
                "scratch_bytes": None,
                "measured_at": None,
                "state": "pending",
            },
            {
                "worktree_id": OUTSIDE,
                "workspace_id": GRANT,
                "in_home": False,
                "tree_bytes": 9 * GIB,
                "scratch_bytes": None,
                "measured_at": None,
                "state": "measured",
            },
        ],
    }


def _trees() -> dict[str, Any]:
    return {
        "worktrees": [
            {"worktree_id": FIRST, "project": "demo", "name": "fix-1"},
            {"worktree_id": SECOND, "project": "demo", "name": "fix-2"},
        ],
        "truncated": False,
    }


def _sender(reply: dict[str, Any], calls: list[tuple[str, str]]) -> agent_cli._Call:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path.rsplit("/", 1)[1]))
        return (200, _trees()) if path.endswith("/worktrees") else (200, reply)

    return send


def test_show_prints_the_total_budget_free_and_each_tree_in_human_units() -> None:
    calls: list[tuple[str, str]] = []
    code, out, err = _run(["storage", "show"], _sender(_storage(), calls))
    assert (code, err) == (0, "")
    assert out.splitlines() == [
        "Work home: 3.0 GB of 20.0 GB budget, 60.0 GB free",
        "demo › fix-1  2.0 GB  scratch 300.0 MB",
        "demo › fix-2  —  scratch —",
    ]
    assert calls == [("GET", "storage"), ("GET", "worktrees")]


def test_show_says_at_least_while_the_total_is_incomplete_and_when_over_budget() -> None:
    reply = _storage(complete=False, over_budget=True)
    reply["measuring"] = True
    _code, out, _err = _run(["storage", "show"], _sender(reply, []))
    lines = out.splitlines()
    assert lines[0] == "Work home: at least 3.0 GB of 20.0 GB budget (over budget), 60.0 GB free"
    assert lines[1] == "Still measuring; run it again in a minute."


def test_show_without_a_budget_or_a_measure_names_neither() -> None:
    reply = _storage(bytes=None, budget_bytes=None, free_bytes=None, complete=False)
    _code, out, _err = _run(["storage", "show"], _sender(reply, []))
    assert out.splitlines()[0] == "Work home: —, — free"


def test_show_names_a_tree_the_list_does_not_hold_by_its_id() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if path.endswith("/worktrees"):
            return 503, {"error": {"code": "unavailable", "message": "no"}}
        return 200, _storage()

    code, out, _err = _run(["storage", "show"], send)
    assert code == 0
    assert f"{FIRST}  2.0 GB  scratch 300.0 MB" in out.splitlines()


def test_show_json_prints_the_reply_whole_in_one_call() -> None:
    calls: list[tuple[str, str]] = []
    reply = _storage()
    code, out, _err = _run(["storage", "show", "--json"], _sender(reply, calls))
    assert code == 0
    assert json.loads(out) == reply
    assert calls == [("GET", "storage")]


def test_show_keeps_the_servers_refusal_in_text_and_json() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 503, {"error": {"code": "unavailable", "message": "Storage isn't available."}}

    code, out, err = _run(["storage", "show"], send)
    assert (code, out) == (1, "")
    assert err.startswith("error: Storage isn't available.")
    code, out, _err = _run(["storage", "show", "--json"], send)
    assert code == 1 and json.loads(out)["error"]["code"] == "unavailable"


def test_storage_needs_a_subcommand() -> None:
    code, _out, _err = _run(["storage"], _sender(_storage(), []))
    assert code == agent_cli.EXIT_USAGE


@pytest.mark.parametrize("encoding", ["cp932", "ascii"])
def test_show_prints_on_a_stream_that_cannot_encode_every_character(encoding: str) -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if path.endswith("/worktrees"):
            return 200, {"worktrees": [{"worktree_id": FIRST, "project": "demo", "name": "日本"}]}
        return 200, _storage()

    env = {"VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{GRANT}", "VIKI_AGENT_KEY": "k" * 20}
    raw = io.BytesIO()
    out = io.TextIOWrapper(raw, encoding=encoding)  # what Python opens for a pipe: strict
    assert agent_cli.main(["storage", "show"], env=env, send=send, out=out, err=out) == 0
    out.flush()
    name = "demo › 日本".encode(encoding, "backslashreplace")
    assert name + b"  2.0 GB  scratch 300.0 MB" in raw.getvalue()
