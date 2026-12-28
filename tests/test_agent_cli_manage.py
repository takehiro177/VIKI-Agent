"""The routine, Bot and profile commands: the exact requests each sends, held changes as exit 3,
and a fix for each refusal. Runs against an injected `send`."""

from __future__ import annotations

import io
import json
import uuid
from pathlib import Path
from typing import Any

import pytest

from viki_agent import agent_cli

GRANT = "11111111-1111-4111-8111-111111111111"
PREFIX = f"/api/agent/{GRANT}/"

Sent = list[tuple[str, str, dict[str, Any] | None]]


def _run(argv: list[str], send: agent_cli._Call) -> tuple[int, str, str]:
    env = {"VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{GRANT}", "VIKI_AGENT_KEY": "k" * 20}
    out, err = io.StringIO(), io.StringIO()
    code = agent_cli.main(argv, env=env, send=send, out=out, err=err)
    return code, out.getvalue(), err.getvalue()


def _routine(**document: Any) -> dict[str, Any]:
    return {
        "routine": {
            "routine_id": "r1",
            "state": "enabled",
            "current_revision": 3,
            "state_revision": 9,
            "tested_revision": 3,
            "document": {
                "name": "Digest",
                "purpose": "",
                "prompt": "Sum up.",
                "profile_id": "p1",
                "workspace_id": "w1",
                "deadline_minutes": 30,
                "schedule": {
                    "kind": "daily",
                    "times": ["09:00"],
                    "days": [],
                    "timezone": "Asia/Tokyo",
                    "start_date": "2027-01-01",
                    "end_date": "2027-02-01",
                    "catch_up": "skip",
                },
                **document,
            },
        }
    }


_BOT = {"bot": {"bot_id": "b1", "state_revision": 4}}
_PROFILE = {"profile": {"profile_id": "p1", "current_revision": 5, "archived": False}}


def _server(
    sent: Sent, *, reply: tuple[int, dict[str, Any]] = (200, {"ok": True}), **reads: dict[str, Any]
) -> agent_cli._Call:
    """GETs answer by their first path segment; every other request answers `reply`."""
    bodies = {"routines": _routine(), "bots": _BOT, "profiles": _PROFILE, **reads}

    def send(method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, Any]:
        assert path.startswith(PREFIX)
        op = path.removeprefix(PREFIX)
        sent.append((method, op, body))
        return (200, bodies[op.split("/")[0]]) if method == "GET" else reply

    return send


def _write(sent: Sent) -> tuple[str, str, dict[str, Any]]:
    """The one request that changes something, its `command_id` checked and taken out."""
    method, op, body = sent[-1]
    assert method != "GET"
    assert body is not None
    body = dict(body)
    if "command_id" in body:
        uuid.UUID(body.pop("command_id"))
    return method, op, body


@pytest.mark.parametrize(
    ("argv", "operation"),
    [
        (["routines", "list"], "routines"),
        (["routines", "show", "r1"], "routines/r1"),
        (["bots", "show", "b1"], "bots/b1"),
        (["profiles", "list"], "profiles"),
        (["profiles", "show", "p1"], "profiles/p1"),
        (["routines", "show", "a b/c"], "routines/a%20b%2Fc"),
        (["bots", "show", "a b/c"], "bots/a%20b%2Fc"),
        (["profiles", "show", "a b/c"], "profiles/a%20b%2Fc"),
    ],
)
def test_reads_send_one_get_and_print_the_reply(argv: list[str], operation: str) -> None:
    sent: Sent = []
    code, out, err = _run([*argv, "--json"], _server(sent))
    assert (code, err) == (0, "")
    assert sent == [("GET", operation, None)]
    assert json.loads(out)


@pytest.mark.parametrize(
    ("argv", "expected"),
    [
        (
            ["routines", "pause", "r1"],
            ("POST", "routines/r1/pause", {"expected_state_revision": 9}),
        ),
        (
            ["routines", "delete", "r1"],
            ("POST", "routines/r1/archive", {"expected_state_revision": 9}),
        ),
        (["bots", "delete", "b1"], ("POST", "bots/b1/delete", {"expected_state_revision": 4})),
    ],
)
def test_state_changes_read_first_and_send_the_state_revision(
    argv: list[str], expected: tuple[str, str, dict[str, Any]]
) -> None:
    sent: Sent = []
    code, _out, _err = _run(argv, _server(sent))
    assert code == 0
    assert [method for method, _op, _body in sent] == ["GET", "POST"]
    assert _write(sent) == expected
    assert ("command_id" in (sent[-1][2] or {})) == (argv[0] == "routines")


@pytest.mark.parametrize(
    "argv",
    [
        ["routines", "edit", "r1", "--prompt", "New"],
        ["routines", "pause", "r1"],
        ["routines", "delete", "r1"],
        ["bots", "delete", "b1"],
        ["profiles", "create", "--name", "N"],
        ["profiles", "edit", "p1", "--name", "N"],
    ],
)
def test_a_held_change_exits_3(argv: list[str]) -> None:
    held = (202, {"pending": {"change_id": "c1", "expires_in_s": 600}})
    code, out, _err = _run([*argv, "--json"], _server([], reply=held))
    assert code == agent_cli.EXIT_PENDING
    assert json.loads(out) == held[1]


def _edit(*flags: str, **document: Any) -> tuple[str, str, dict[str, Any]]:
    sent: Sent = []
    code, _out, err = _run(
        ["routines", "edit", "r1", *flags], _server(sent, routines=_routine(**document))
    )
    assert (code, err) == (0, "")
    assert sent[0] == ("GET", "routines/r1", None)
    return _write(sent)


def test_routine_edit_sends_only_the_changed_fields() -> None:
    method, op, body = _edit("--name", "Digest", "--prompt", "New", "--deadline-minutes", "45")
    assert (method, op) == ("PATCH", "routines/r1")
    assert body == {"expected_revision": 3, "changes": {"prompt": "New", "deadline_minutes": 45}}


def test_routine_edit_takes_monthly_days() -> None:
    _method, _op, body = _edit("--monthly", "31,1", "--at", "09:00")
    schedule = body["changes"]["schedule"]
    assert (schedule["kind"], schedule["days"]) == ("monthly", [1, 31])


def test_routine_edit_keeps_the_stored_timezone_and_dates() -> None:
    _method, _op, body = _edit("--weekly", "5,1", "--at", "18:00,08:00")
    assert body["changes"] == {
        "schedule": {
            "kind": "weekly",
            "times": ["08:00", "18:00"],
            "days": [1, 5],
            "timezone": "Asia/Tokyo",
            "start_date": "2027-01-01",
            "end_date": "2027-02-01",
            "catch_up": "skip",
        }
    }


def test_routine_edit_changes_the_timezone_alone() -> None:
    _method, _op, body = _edit("--timezone", "Europe/London")
    assert body["changes"]["schedule"]["timezone"] == "Europe/London"
    assert body["changes"]["schedule"]["times"] == ["09:00"]


def test_routine_edit_stop_and_wait_at_confirmation() -> None:
    assert _edit("--stop-at-confirmation")[2]["changes"] == {"on_confirmation": "stop"}
    body = _edit("--wait-at-confirmation", on_confirmation="stop")[2]
    assert body["changes"] == {"on_confirmation": "wait"}


def test_routine_edit_reads_the_prompt_from_a_file(tmp_path: Path) -> None:
    prompt = tmp_path / "prompt.md"
    prompt.write_text("朝のまとめ", encoding="utf-8-sig")
    assert _edit("--prompt-file", str(prompt))[2]["changes"] == {"prompt": "朝のまとめ"}


def test_routine_edit_to_the_stored_values_sends_nothing() -> None:
    sent: Sent = []
    code, out, _err = _run(
        ["routines", "edit", "r1", "--name", "Digest", "--daily", "09:00", "--json"], _server(sent)
    )
    assert code == 0
    assert [method for method, _op, _body in sent] == ["GET"]
    assert json.loads(out) == _routine()


_MANUAL = {
    "kind": "manual",
    "times": [],
    "days": [],
    "timezone": None,
    "start_date": None,
    "end_date": None,
    "catch_up": "skip",
}


@pytest.mark.parametrize(
    ("flags", "code"),
    [
        (["--daily", "09:00"], "missing_timezone"),
        (["--timezone", "Asia/Tokyo"], "manual_timezone"),
        (["--at", "09:00"], "unexpected_at"),
        (["--weekly", "1"], "missing_at"),
        (["--monthly", "1"], "missing_at"),
        (["--monthly", "32", "--at", "09:00"], "invalid_day"),
        (["--weekly", "8", "--at", "09:00"], "invalid_day"),
    ],
)
def test_routine_edit_schedule_mistakes_send_no_change(flags: list[str], code: str) -> None:
    sent: Sent = []
    status, out, _err = _run(
        ["routines", "edit", "r1", *flags, "--json"],
        _server(sent, routines=_routine(schedule=_MANUAL)),
    )
    assert status == agent_cli.EXIT_REFUSED
    assert json.loads(out)["error"]["code"] == code
    assert all(method == "GET" for method, _op, _body in sent)


@pytest.mark.parametrize(
    "argv",
    [
        ["routines", "edit", "r1"],
        ["profiles", "edit", "p1"],
        ["routines", "edit", "r1", "--manual"],
        ["profiles", "create"],
        ["profiles", "edit", "p1", "--no-mcp", "--mcp-file", "x"],
    ],
)
def test_usage_errors_send_nothing(argv: list[str]) -> None:
    sent: Sent = []
    code, _out, _err = _run(argv, _server(sent))
    assert code == agent_cli.EXIT_USAGE
    assert sent == []


def test_profile_create_sends_only_the_given_fields(tmp_path: Path) -> None:
    mcp = tmp_path / "mcp.json"
    mcp.write_text('{"mcpServers": {}}', encoding="utf-8")
    instructions = tmp_path / "role.md"
    instructions.write_text("Be brief.", encoding="utf-8")
    sent: Sent = []
    code, _out, _err = _run(
        [
            "profiles", "create", "--name", "Scout", "--purpose", "Looks around",
            "--instructions-file", str(instructions), "--accent", "teal", "--shape", "circle",
            "--model", "opus", "--effort", "high", "--permission-mode", "plan",
            "--mcp-file", str(mcp),
        ],
        _server(sent, reply=(201, {"profile": {}})),
    )  # fmt: skip
    assert code == 0
    assert len(sent) == 1
    assert _write(sent) == (
        "POST",
        "profiles",
        {
            "changes": {
                "name": "Scout",
                "purpose": "Looks around",
                "instructions": "Be brief.",
                "accent": "teal",
                "shape": "circle",
                "model": "opus",
                "effort": "high",
                "permission_mode": "plan",
                "mcp": '{"mcpServers": {}}',
            }
        },
    )


def test_profile_edit_reads_the_revision_and_sends_null_for_the_defaults() -> None:
    sent: Sent = []
    code, _out, _err = _run(
        [
            "profiles",
            "edit",
            "p1",
            "--model",
            "default",
            "--permission-mode",
            "inherit",
            "--no-mcp",
        ],
        _server(sent),
    )
    assert code == 0
    assert sent[0] == ("GET", "profiles/p1", None)
    assert _write(sent) == (
        "PATCH",
        "profiles/p1",
        {"expected_revision": 5, "changes": {"model": None, "permission_mode": None, "mcp": None}},
    )


def test_profile_edit_of_an_archived_profile_sends_no_change() -> None:
    sent: Sent = []
    archived = {"profile": {"current_revision": 5, "archived": True}}
    code, out, _err = _run(
        ["profiles", "edit", "p1", "--name", "N", "--json"], _server(sent, profiles=archived)
    )
    assert code == agent_cli.EXIT_REFUSED
    assert json.loads(out)["error"]["code"] == "profile_archived"
    assert [method for method, _op, _body in sent] == ["GET"]


@pytest.mark.parametrize("flag", ["--instructions-file", "--mcp-file"])
@pytest.mark.parametrize(
    "content", [None, b"x" * (65536 + 1), b"\xff\xfe\x00"], ids=["missing", "long", "binary"]
)
def test_an_unusable_file_sends_nothing(tmp_path: Path, flag: str, content: bytes | None) -> None:
    path = tmp_path / "f"
    if content is not None:
        path.write_bytes(content)
    sent: Sent = []
    code, _out, err = _run(["profiles", "create", "--name", "N", flag, str(path)], _server(sent))
    assert code == agent_cli.EXIT_REFUSED
    assert "fix: " in err
    assert sent == []


def test_instructions_over_64_kib_send_nothing() -> None:
    sent: Sent = []
    code, _out, err = _run(
        ["profiles", "create", "--name", "N", "--instructions", "あ" * 30000], _server(sent)
    )
    assert code == agent_cli.EXIT_REFUSED
    assert "64 KiB" in err
    assert sent == []


@pytest.mark.parametrize(
    ("argv", "status", "code", "fix_holds"),
    [
        (["profiles", "create", "--name", "N"], 400, "invalid_document", "--accent blue"),
        (["profiles", "create", "--name", "N"], 400, "needs_key", "no keys"),
        (["routines", "pause", "r1"], 400, "invalid_transition", "It isn't on"),
        (
            ["profiles", "edit", "p1", "--name", "N"],
            422,
            "profile_archived",
            "unarchive it in Bot settings",
        ),
        (["bots", "create", "--profile", "p1"], 422, "profile_missing", "profiles list"),
        (["routines", "edit", "r1", "--name", "N"], 422, "too_long_to_review", "in Routines"),
        (["profiles", "edit", "p1", "--name", "N"], 422, "too_long_to_review", "in Bot settings"),
        (["routines", "show", "r1"], 404, "not_found", "routines list"),
        (["bots", "show", "b1"], 404, "not_found", "status --json"),
        (["profiles", "show", "p1"], 404, "not_found", "profiles list"),
    ],
)
def test_each_refusal_has_a_fix(argv: list[str], status: int, code: str, fix_holds: str) -> None:
    refusal = (status, {"error": {"code": code, "message": "refused"}})
    status_reply = {
        "profiles": [{"profile_id": "p1", "current_revision": 1}],
        "workspaces": [{"workspace_id": "w1", "active": True}],
    }

    def send(method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, Any]:
        op = path.removeprefix(PREFIX)
        if method == "GET" and argv[1] != "show":
            if op == "status":
                return 200, status_reply
            return 200, {**_routine(), **_PROFILE}
        return refusal

    exit_code, out, _err = _run([*argv, "--json"], send)
    assert exit_code == agent_cli.EXIT_REFUSED
    error = json.loads(out)["error"]
    assert error["code"] == code
    assert fix_holds in error["fix"]


def test_a_refused_mcp_field_that_needs_a_key_says_so() -> None:
    refusal = {
        "error": {"code": "invalid_document", "message": "bad", "fields": {"mcp": "needs_key"}}
    }
    code, out, _err = _run(
        ["profiles", "create", "--name", "N", "--json"], _server([], reply=(400, refusal))
    )
    assert code == 1
    error = json.loads(out)["error"]
    assert error["fields"] == {"mcp": "needs_key"}
    assert "no keys" in error["fix"]


def test_the_retired_bot_fixes_are_gone() -> None:
    assert not {"profile_has_routines", "bot_profile_not_allowed"} & set(agent_cli._FIX_BY_CODE)


def test_a_profile_edit_to_what_is_saved_already_exits_0() -> None:
    sent: Sent = []
    refused = 400, {"error": {"code": "unchanged", "message": "That is saved already."}}
    code, out, _err = _run(
        ["profiles", "edit", "p1", "--name", "N", "--json"], _server(sent, reply=refused)
    )
    assert code == 0
    assert json.loads(out)["profile"] == _PROFILE["profile"]


@pytest.mark.parametrize(
    ("refused", "says"),
    [
        ("invalid_timezone", "Asia/Tokyo"),
        ("invalid_schedule", "1 to 4"),
        ("invalid_input", "5 to 240"),
        ("workspace_missing", "status --json"),
        ("workspace_unavailable", "folder"),
        ("profile_changed", "again"),
    ],
)
def test_a_refusal_that_repeating_cannot_lift_says_what_to_change(refused: str, says: str) -> None:
    reply = 400, {"error": {"code": refused, "message": "No."}}
    code, _out, err = _run(["routines", "edit", "r1", "--name", "N"], _server([], reply=reply))
    assert code == agent_cli.EXIT_REFUSED
    fix = err.partition("fix: ")[2]
    assert says in fix and not fix.startswith("Try again")
