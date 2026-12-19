"""Per-command business logic of the viki-agent CLI, against an injected `send`: the settings
value typing, the routine document shapes, the workspace/profile lookups, and the per-command
fix overrides."""

from __future__ import annotations

import io
import json
import uuid
from pathlib import Path
from typing import Any

from viki_agent import agent_cli

SAMPLE_GRANT = "11111111-1111-4111-8111-111111111111"


def _status_env() -> dict[str, str]:
    return {
        "VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{SAMPLE_GRANT}",
        "VIKI_AGENT_KEY": "k" * 20,
    }


def _run(argv: list[str], send: agent_cli._Call | None = None) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    code = agent_cli.main(argv, env=_status_env(), send=send, out=out, err=err)
    return code, out.getvalue(), err.getvalue()


def _unused_send(calls: list[Any]) -> agent_cli._Call:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return 200, {}

    return send


def _settings_view(keys: dict[str, dict[str, Any]], revision: int = 7) -> dict[str, Any]:
    return {
        "revision": revision,
        "read_only": False,
        "values": {},
        "effective": {},
        "sources": {},
        "keys": keys,
    }


# --- settings set: typed values ------------------------------------------------------------


def test_settings_set_types_a_bool_value() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"decision.enabled": {"kind": "bool"}})
        sent.update(body or {})
        return 200, {"applied": True, "revision": 8}

    code, _out, _err = _run(["settings", "set", "decision.enabled", "true", "--json"], send)
    assert code == 0
    assert sent == {
        "command_id": sent["command_id"],
        "expected_revision": 7,
        "key": "decision.enabled",
        "value": True,
    }
    uuid.UUID(sent["command_id"])  # a real uuid4 command id


def test_settings_set_types_an_int_value() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"decision.limit.daily": {"kind": "number"}})
        sent.update(body or {})
        return 200, {"applied": True}

    code, _out, _err = _run(["settings", "set", "decision.limit.daily", "42", "--json"], send)
    assert code == 0
    assert sent["value"] == 42
    assert isinstance(sent["value"], int)


def test_settings_set_types_a_float_value() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"x": {"kind": "number"}})
        sent.update(body or {})
        return 200, {"applied": True}

    code, _out, _err = _run(["settings", "set", "x", "1.5", "--json"], send)
    assert code == 0
    assert sent["value"] == 1.5
    assert isinstance(sent["value"], float)


def test_settings_set_keeps_a_string_value_as_is() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"chat.default_mode": {"kind": "string"}})
        sent.update(body or {})
        return 200, {"applied": True}

    code, _out, _err = _run(["settings", "set", "chat.default_mode", "auto", "--json"], send)
    assert code == 0
    assert sent["value"] == "auto"


def test_settings_set_reset_sends_null() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"chat.default_mode": {"kind": "string"}})
        sent.update(body or {})
        return 200, {"applied": True}

    code, _out, _err = _run(["settings", "set", "chat.default_mode", "--reset", "--json"], send)
    assert code == 0
    assert sent["value"] is None


def test_settings_set_unknown_key_exits_1_without_patch() -> None:
    patched = False

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        nonlocal patched
        if method == "GET":
            return 200, _settings_view({})
        patched = True
        return 200, {}

    code, _out, _err = _run(["settings", "set", "nope.nope", "x"], send)
    assert code == 1
    assert patched is False


def test_settings_set_invalid_settings_fix_names_the_key() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"chat.default_mode": {"kind": "string"}})
        return 400, {"error": {"code": "invalid_settings", "message": "bad", "fields": ["x"]}}

    code, _out, err = _run(["settings", "set", "chat.default_mode", "nope"], send)
    assert code == 1
    assert "fix: Run `viki-agent settings get chat.default_mode --json`.\n" in err


def test_settings_set_invalid_settings_surfaces_fields() -> None:
    """W4: `invalid_settings`'s `fields` (field name -> problem code) must reach the chat."""

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"chat.default_mode": {"kind": "string"}})
        return 400, {
            "error": {
                "code": "invalid_settings",
                "message": "bad",
                "fields": {"chat.default_mode": "invalid_type"},
            }
        }

    code, out, _err = _run(["settings", "set", "chat.default_mode", "nope", "--json"], send)
    assert code == 1
    payload = json.loads(out)
    assert payload["error"]["fields"] == {"chat.default_mode": "invalid_type"}

    code, _out, err = _run(["settings", "set", "chat.default_mode", "nope"], send)
    assert code == 1
    assert "fields: chat.default_mode=invalid_type\n" in err
    assert "fix: Run `viki-agent settings get chat.default_mode --json`.\n" in err


def test_settings_get_with_key_filters_to_that_key() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 200, _settings_view({"a": {"kind": "string"}, "b": {"kind": "bool"}})

    code, out, _err = _run(["settings", "get", "a", "--json"], send)
    assert code == 0
    payload = json.loads(out)
    assert set(payload["keys"]) == {"a"}


def test_settings_get_unknown_key_exits_1() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 200, _settings_view({"a": {"kind": "string"}})

    code, _out, _err = _run(["settings", "get", "nope"], send)
    assert code == 1


# --- routines add: document shapes ----------------------------------------------------------


def _created_routine() -> tuple[int, dict[str, Any]]:
    return 201, {
        "routine": {"routine_id": "r1", "revision": 1, "state": "draft", "state_revision": 1}
    }


def test_routines_add_manual_document() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent.update(body or {})
        return _created_routine()

    code, _out, _err = _run(
        [
            "routines",
            "add",
            "--name",
            "Morning review",
            "--prompt",
            "Summarize today.",
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--json",
        ],
        send,
    )
    assert code == 0
    document = sent["document"]
    assert document["name"] == "Morning review"
    assert document["prompt"] == "Summarize today."
    assert document["profile_id"] == "p1"
    assert document["workspace_id"] == "w1"
    assert document["deadline_minutes"] == 30
    assert document["schedule"] == {
        "kind": "manual",
        "times": [],
        "days": [],
        "timezone": None,
        "start_date": None,
        "end_date": None,
        "catch_up": "skip",
    }
    assert "on_confirmation" not in document


def test_routines_add_stop_at_confirmation_sets_on_confirmation() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent.update(body or {})
        return _created_routine()

    code, _out, _err = _run(
        [
            "routines",
            "add",
            "--name",
            "N",
            "--prompt",
            "Go.",
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--stop-at-confirmation",
            "--json",
        ],
        send,
    )
    assert code == 0
    assert sent["document"]["on_confirmation"] == "stop"


def test_routines_add_daily_document() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent.update(body or {})
        return _created_routine()

    code, _out, _err = _run(
        [
            "routines",
            "add",
            "--name",
            "Daily",
            "--prompt",
            "Go.",
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--daily",
            "18:00,09:00,09:00",
            "--timezone",
            "Asia/Tokyo",
            "--json",
        ],
        send,
    )
    assert code == 0
    schedule = sent["document"]["schedule"]
    assert schedule["kind"] == "daily"
    assert schedule["times"] == ["09:00", "18:00"]  # sorted, deduped
    assert schedule["days"] == []
    assert schedule["timezone"] == "Asia/Tokyo"


def test_routines_add_weekly_document() -> None:
    """Weekly's times come from --at, not --daily; this fails if that wiring is broken."""
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent.update(body or {})
        return _created_routine()

    code, _out, _err = _run(
        [
            "routines",
            "add",
            "--name",
            "Weekly",
            "--prompt",
            "Go.",
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--weekly",
            "5,1,1,3",
            "--at",
            "09:00,08:00",
            "--timezone",
            "Asia/Tokyo",
            "--json",
        ],
        send,
    )
    assert code == 0
    schedule = sent["document"]["schedule"]
    assert schedule["kind"] == "weekly"
    assert schedule["days"] == [1, 3, 5]  # sorted, deduped
    assert schedule["times"] == ["08:00", "09:00"]  # from --at, sorted, deduped


def test_routines_add_weekly_without_at_exits_1() -> None:
    calls: list[Any] = []
    code, _out, err = _run(
        [
            "routines",
            "add",
            "--name",
            "Weekly",
            "--prompt",
            "Go.",
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--weekly",
            "1,3",
            "--timezone",
            "Asia/Tokyo",
        ],
        _unused_send(calls),
    )
    assert code == 1
    assert calls == []
    assert "--weekly needs --at" in err


def test_routines_add_prompt_file_is_read_as_utf8(tmp_path: Path) -> None:
    prompt_file = tmp_path / "prompt.txt"
    prompt_file.write_text("日次レビューをお願い。", encoding="utf-8")
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent.update(body or {})
        return _created_routine()

    code, _out, _err = _run(
        [
            "routines",
            "add",
            "--name",
            "From file",
            "--prompt-file",
            str(prompt_file),
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--json",
        ],
        send,
    )
    assert code == 0
    assert sent["document"]["prompt"] == "日次レビューをお願い。"


def test_routines_add_daily_without_timezone_exits_1_with_fix() -> None:
    calls: list[Any] = []
    code, _out, err = _run(
        [
            "routines",
            "add",
            "--name",
            "Daily",
            "--prompt",
            "Go.",
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--daily",
            "09:00",
        ],
        _unused_send(calls),
    )
    assert code == 1
    assert calls == []
    assert "fix: Add --timezone, for example --timezone Asia/Tokyo\n" in err


def test_routines_add_weekly_without_timezone_exits_1_with_fix() -> None:
    calls: list[Any] = []
    code, _out, err = _run(
        [
            "routines",
            "add",
            "--name",
            "Weekly",
            "--prompt",
            "Go.",
            "--profile",
            "p1",
            "--workspace",
            "w1",
            "--weekly",
            "1",
            "--at",
            "09:00",
        ],
        _unused_send(calls),
    )
    assert code == 1
    assert calls == []
    assert "fix: Add --timezone, for example --timezone Asia/Tokyo\n" in err


def test_routines_add_without_workspace_uses_the_active_one() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, {
                "workspaces": [
                    {"workspace_id": "w0", "name": "x", "policy": "ordinary", "active": False},
                    {"workspace_id": "w1", "name": "y", "policy": "ordinary", "active": True},
                ]
            }
        sent.update(body or {})
        return _created_routine()

    code, _out, _err = _run(
        ["routines", "add", "--name", "N", "--prompt", "Go.", "--profile", "p1", "--json"], send
    )
    assert code == 0
    assert sent["document"]["workspace_id"] == "w1"


# --- routines test/enable: the revisions read, and enable's fix -----------------------------


def _routines_list(current_revision: int = 3, state_revision: int = 9) -> dict[str, Any]:
    return {
        "routines": [
            {
                "routine_id": "r1",
                "name": "N",
                "state": "tested",
                "current_revision": current_revision,
                "state_revision": state_revision,
            }
        ]
    }


def test_routines_test_sends_the_current_revision() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/routines"):
            return 200, _routines_list()
        sent["path"], sent["body"] = path, body
        return 202, {"run": {"occurrence_id": "o1", "attempt_id": "a1", "session_id": "s1"}}

    code, _out, _err = _run(["routines", "test", "r1", "--json"], send)
    assert code == 0  # 202 with "run": the test run has started, not a held safety change
    assert sent["path"].endswith("/routines/r1/run")
    assert sent["body"]["expected_revision"] == 3


def test_routines_enable_sends_the_state_revision() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/routines"):
            return 200, _routines_list()
        sent["path"], sent["body"] = path, body
        return 202, {"pending": {"change_id": "c1", "expires_in_s": 600}}

    code, _out, _err = _run(["routines", "enable", "r1", "--json"], send)
    assert code == 3
    assert sent["path"].endswith("/routines/r1/enable")
    assert sent["body"]["expected_state_revision"] == 9


def test_routines_test_run_active_from_the_server_gets_the_wait_fix() -> None:
    """W9: unlike `enable`, the real `run` route can answer 409 `run_active` -- an attempt for
    this routine is already open (tasks.py's `occupancy`) -- and it must get the wait fix, not
    the generic default (fails without the fix_for mapping in _cmd_routines_test)."""

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/routines"):
            return 200, _routines_list()
        return 409, {"error": {"code": "run_active", "message": "busy"}}

    code, _out, err = _run(["routines", "test", "r1"], send)
    assert code == 1
    assert (
        'fix: Check `viki-agent status --json` until the routine shows "running": false. Then '
        "tested: enable it. Still draft: the test failed, tell the owner.\n" in err
    )


def test_routines_test_refusals_name_the_owner_s_way_instead() -> None:
    """The agent surface's narrowing: a routine another chat or the owner added, and one whose
    profile has since gained MCP servers, a Bot or a pinned mode that skips asking, each get a fix
    that sends the chat to the owner rather than "again"."""
    for refused, fix in (
        (
            "not_added_here",
            "Only a routine this chat added can be tested from a chat. "
            "Ask the owner to run it from Routines.",
        ),
        (
            "profile_not_allowed",
            "This routine's profile now has MCP servers or a permission mode that skips asking "
            "(Accept edits or Auto), and no Bot in its vault. Ask the owner to run it from "
            "Routines.",
        ),
        (
            "routine_paused",
            "The owner paused this routine. Leave it off until they turn it back on, and don't "
            "run it again.",
        ),
    ):

        def send(
            method: str, path: str, body: dict[str, Any] | None, code_: str = refused
        ) -> tuple[int, dict[str, Any]]:
            if method == "GET" and path.endswith("/routines"):
                return 200, _routines_list()
            return 403, {"error": {"code": code_, "message": "refused"}}

        code, out, _err = _run(["routines", "test", "r1", "--json"], send)
        assert code == 1
        assert json.loads(out)["error"] == {"code": refused, "message": "refused", "fix": fix}


def test_routines_add_for_a_profile_a_chat_may_not_use_gets_its_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 403, {"error": {"code": "profile_not_allowed", "message": "refused"}}

    code, _out, err = _run(
        [
            "routines",
            "add",
            "--name",
            "N",
            "--prompt",
            "P",
            "--profile",
            "p1",
            "--workspace",
            "w1",
        ],
        send,
    )
    assert code == 1
    assert (
        "fix: A chat can add a routine only for a profile with no MCP servers and no permission "
        "mode that skips asking (Accept edits or Auto), or for one whose Bot works in the "
        "routine's vault. Ask the owner to add it in Routines.\n" in err
    )


def test_routines_test_unknown_id_exits_1() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 200, _routines_list()

    code, _out, err = _run(["routines", "test", "unknown-id"], send)
    assert code == 1
    assert "fix: Check the ID with viki-agent status --json\n" in err


def test_routines_enable_invalid_transition_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/routines"):
            return 200, _routines_list()
        return 409, {"error": {"code": "invalid_transition", "message": "not ready"}}

    code, _out, err = _run(["routines", "enable", "r1"], send)
    assert code == 1
    assert "fix: Test it first: viki-agent routines test ID\n" in err


def test_routines_enable_not_ready_names_the_blockers_and_a_fix() -> None:
    """W4: `not_ready`'s `blockers` must reach the chat, with a fix that says to act on them,
    not the generic default."""

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/routines"):
            return 200, _routines_list()
        return 422, {
            "error": {
                "code": "not_ready",
                "message": "blocked",
                "blockers": ["profile_archived", "workspace_missing"],
            }
        }

    code, out, _err = _run(["routines", "enable", "r1", "--json"], send)
    assert code == 1
    payload = json.loads(out)
    assert payload["error"]["blockers"] == ["profile_archived", "workspace_missing"]

    code, _out, err = _run(["routines", "enable", "r1"], send)
    assert code == 1
    assert "blockers: profile_archived, workspace_missing\n" in err
    assert (
        "fix: Change what the blockers name in VIKI Agent (for example a profile's "
        "permission mode or the vault), then try again.\n" in err
    )


def test_routines_enable_while_the_test_run_is_active_exits_1_without_enabling() -> None:
    """W3/W7/W9: the routine list already shows an open test run (`running: true`, the shape
    the real server sends); enable must refuse locally with the wait fix -- naming "running":
    false and the draft case, since a running test need not end tested -- never send the enable
    request, and never say "Test it first" (the run has already started)."""
    posted = False

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        nonlocal posted
        if method == "GET" and path.endswith("/routines"):
            routines = _routines_list()
            routines["routines"][0]["running"] = True
            return 200, routines
        posted = True
        return 202, {"pending": {"change_id": "c1", "expires_in_s": 600}}

    code, _out, err = _run(["routines", "enable", "r1"], send)
    assert code == 1
    assert posted is False
    assert "error: The test run has not finished yet.\n" in err
    assert (
        'fix: Check `viki-agent status --json` until the routine shows "running": false. Then '
        "tested: enable it. Still draft: the test failed, tell the owner.\n" in err
    )


def test_routines_enable_run_active_from_the_server_is_not_specially_mapped() -> None:
    """W9: `RoutineService._change` and `enabling` never raise `run_active` for the enable op
    (only `run`'s `occupancy` check does), so `_cmd_routines_enable`'s fix_for no longer maps
    it; an unexpected one falls through to the generic fix, like any other unmapped code."""

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/routines"):
            return 200, _routines_list()
        return 409, {"error": {"code": "run_active", "message": "busy"}}

    code, _out, err = _run(["routines", "enable", "r1"], send)
    assert code == 1
    assert "fix: Try again, or use the VIKI Agent window.\n" in err


# --- bots create: the bot id shape -----------------------------------------------------------


def test_bots_create_sends_a_fresh_uuid4_bot_id_and_profile_revision() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/status"):
            return 200, {
                "profiles": [{"profile_id": "p1", "name": "x", "current_revision": 4}],
                "workspaces": [
                    {"workspace_id": "w1", "name": "x", "policy": "ordinary", "active": True}
                ],
            }
        sent.update(body or {})
        return 201, {
            "bot": {"bot_id": sent.get("bot_id"), "profile_id": "p1", "workspace_id": "w1"}
        }

    code, _out, _err = _run(["bots", "create", "--profile", "p1", "--json"], send)
    assert code == 0
    assert sent["profile_id"] == "p1"
    assert sent["expected_profile_revision"] == 4
    assert sent["workspace_id"] == "w1"
    assert isinstance(sent["bot_id"], str)
    assert uuid.UUID(sent["bot_id"]).version == 4


def test_bots_create_unknown_profile_exits_1() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 200, {"profiles": [], "workspaces": []}

    code, _out, err = _run(["bots", "create", "--profile", "nope"], send)
    assert code == 1
    assert "fix: Check the ID with viki-agent status --json\n" in err


def test_bots_create_without_bots_feature_exits_1() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, {
                "profiles": [{"profile_id": "p1", "name": "x", "current_revision": 1}],
                "workspaces": [
                    {"workspace_id": "w1", "name": "x", "policy": "ordinary", "active": True}
                ],
            }
        return 503, {"error": {"code": "unavailable", "message": "Bots are off."}}

    code, _out, err = _run(["bots", "create", "--profile", "p1"], send)
    assert code == 1
    assert "fix: Try again, or use the VIKI Agent window.\n" in err


def test_bots_create_conflict_names_status_check_not_run_again() -> None:
    """A duplicate profile+workspace Bot is a 409 `conflict` that can never clear by retrying
    (a fresh bot_id each time still collides); the fix must point at status, not "again" (R7b).
    """

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, {
                "profiles": [{"profile_id": "p1", "name": "x", "current_revision": 1}],
                "workspaces": [
                    {"workspace_id": "w1", "name": "x", "policy": "ordinary", "active": True}
                ],
            }
        return 409, {"error": {"code": "conflict", "message": "A Bot already exists."}}

    code, _out, err = _run(["bots", "create", "--profile", "p1"], send)
    assert code == 1
    assert (
        "fix: A Bot already exists for that profile and vault; check "
        "`viki-agent status --json`.\n" in err
    )


def test_bots_create_for_a_profile_that_runs_routines_gets_its_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, {
                "profiles": [{"profile_id": "p1", "name": "x", "current_revision": 1}],
                "workspaces": [
                    {"workspace_id": "w1", "name": "x", "policy": "ordinary", "active": True}
                ],
            }
        return 409, {"error": {"code": "profile_has_routines", "message": "refused"}}

    code, _out, err = _run(["bots", "create", "--profile", "p1"], send)
    assert code == 1
    assert (
        "fix: That profile already runs routines. Ask the owner to create this Bot in Agents.\n"
        in err
    )


def test_bots_create_for_a_profile_with_mcp_servers_or_a_skipping_mode_gets_its_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, {
                "profiles": [{"profile_id": "p1", "name": "x", "current_revision": 1}],
                "workspaces": [
                    {"workspace_id": "w1", "name": "x", "policy": "ordinary", "active": True}
                ],
            }
        return 403, {"error": {"code": "bot_profile_not_allowed", "message": "refused"}}

    code, _out, err = _run(["bots", "create", "--profile", "p1"], send)
    assert code == 1
    assert (
        "fix: That profile has MCP servers or a permission mode that skips asking. "
        "Ask the owner to create this Bot in Agents.\n" in err
    )


def test_a_setting_too_long_to_review_gets_its_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET":
            return 200, _settings_view({"identity.display_name": {"kind": "string"}})
        return 422, {"error": {"code": "too_long_to_review", "message": "refused"}}

    code, _out, err = _run(["settings", "set", "identity.display_name", "x"], send)
    assert code == 1
    assert "fix: Too long to review here; change it in Settings.\n" in err


def test_other_commands_conflict_fix_is_unchanged() -> None:
    """R7b's override is scoped to `bots create`; `routines test`'s own 409 conflict keeps the
    generic fix from _FIX_BY_CODE."""

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        if method == "GET" and path.endswith("/routines"):
            return 200, _routines_list()
        return 409, {"error": {"code": "conflict", "message": "stale"}}

    code, _out, err = _run(["routines", "test", "r1"], send)
    assert code == 1
    assert "fix: Run the command again.\n" in err


# --- bots usage / trace: the op path and default days -----------------------------------------


def test_bots_usage_defaults_to_30_days() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent["method"], sent["path"] = method, path
        return 200, {"days": 30}

    code, out, _err = _run(["bots", "usage", "--json"], send)
    assert code == 0
    assert sent["method"] == "GET"
    assert sent["path"].endswith("/usage/30")
    assert json.loads(out) == {"days": 30}


def test_bots_usage_days_sends_the_chosen_value() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent["path"] = path
        return 200, {"days": 7}

    code, _out, _err = _run(["bots", "usage", "--days", "7", "--json"], send)
    assert code == 0
    assert sent["path"].endswith("/usage/7")


def test_bots_usage_rejects_a_day_count_outside_the_choices() -> None:
    calls: list[Any] = []
    code, _out, _err = _run(["bots", "usage", "--days", "10"], _unused_send(calls))
    assert code == 2
    assert calls == []


def test_bots_usage_without_the_usage_feature_exits_1() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 503, {"error": {"code": "unavailable", "message": "Bot usage isn't available."}}

    code, _out, err = _run(["bots", "usage"], send)
    assert code == 1
    assert "fix: Try again, or use the VIKI Agent window.\n" in err


def test_bots_trace_sends_the_session_id_in_the_op_path() -> None:
    sent: dict[str, Any] = {}
    session_id = "11111111-1111-4111-8111-111111111111"

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent["method"], sent["path"] = method, path
        return 200, {"session_id": session_id}

    code, out, _err = _run(["bots", "trace", session_id, "--json"], send)
    assert code == 0
    assert sent["method"] == "GET"
    assert sent["path"].endswith(f"/usage/sessions/{session_id}")
    assert json.loads(out) == {"session_id": session_id}


def test_bots_trace_not_found_exits_1() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 404, {"error": {"code": "not_found", "message": "not found"}}

    code, _out, err = _run(["bots", "trace", "11111111-1111-4111-8111-111111111111"], send)
    assert code == 1
    assert "fix: Try again, or use the VIKI Agent window.\n" in err


def test_bots_files_sends_the_bot_id_in_the_op_path_and_prints_the_body_compact() -> None:
    sent: dict[str, Any] = {}
    bot_id = "11111111-1111-4111-8111-111111111111"
    answer = {
        "bot_id": bot_id,
        "files": [],
        "state": "ready",
        "reason": "",
        "scanned": 1,
        "total": 1,
    }

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent["method"], sent["path"], sent["body"] = method, path, body
        return 200, answer

    code, out, _err = _run(["bots", "files", bot_id, "--json"], send)
    assert code == 0
    assert sent["method"] == "GET" and sent["body"] is None
    assert sent["path"].endswith(f"/bots/{bot_id}/files")
    assert json.loads(out) == answer
    assert out.strip() == json.dumps(answer, separators=(",", ":"))


def test_bots_files_without_an_id_exits_2() -> None:
    calls: list[Any] = []
    code, _out, _err = _run(["bots", "files"], _unused_send(calls))
    assert code == 2
    assert calls == []


def test_bots_files_for_an_unknown_bot_exits_1() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 404, {"error": {"code": "not_found", "message": "not found"}}

    code, _out, err = _run(["bots", "files", "11111111-1111-4111-8111-111111111111"], send)
    assert code == 1
    assert "fix: Try again, or use the VIKI Agent window.\n" in err


# --- dictation: status/install/cancel op names and bodies, and install's own fixes -----------


def test_dictation_status_sends_a_bodyless_get() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent["method"], sent["path"], sent["body"] = method, path, body
        return 200, {"setup": {"models": [], "free_bytes": 1}}

    code, out, _err = _run(["dictation", "status", "--json"], send)
    assert code == 0
    assert sent["method"] == "GET"
    assert sent["path"].endswith("/dictation")
    assert sent["body"] is None
    assert json.loads(out) == {"setup": {"models": [], "free_bytes": 1}}


def test_dictation_install_sends_the_model_in_the_body() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent["method"], sent["path"], sent["body"] = method, path, body
        return 200, {"setup": {"models": [], "free_bytes": 1}}

    code, out, _err = _run(["dictation", "install", "small-q8_0", "--json"], send)
    assert code == 0
    assert sent["method"] == "POST"
    assert sent["path"].endswith("/dictation/install")
    assert sent["body"] == {"model": "small-q8_0"}
    assert json.loads(out) == {"setup": {"models": [], "free_bytes": 1}}


def test_dictation_cancel_sends_a_bodyless_post() -> None:
    sent: dict[str, Any] = {}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        sent["method"], sent["path"], sent["body"] = method, path, body
        return 200, {"setup": {"models": [], "free_bytes": 1}}

    code, _out, _err = _run(["dictation", "cancel", "--json"], send)
    assert code == 0
    assert sent["method"] == "POST"
    assert sent["path"].endswith("/dictation/cancel")
    assert sent["body"] is None


def test_dictation_install_busy_exits_1_with_its_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 409, {"error": {"code": "dictation_busy", "message": "busy"}}

    code, _out, err = _run(["dictation", "install", "small-q8_0"], send)
    assert code == 1
    assert (
        "fix: Another dictation download is running; check "
        "`viki-agent dictation status --json`.\n" in err
    )


def test_dictation_install_invalid_input_exits_1_with_its_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 400, {"error": {"code": "invalid_input", "message": "Check the request."}}

    code, _out, err = _run(["dictation", "install", "nope"], send)
    assert code == 1
    assert "fix: Use small-q8_0, or large-v3-turbo-q8_0 for Japanese.\n" in err


# --- issues: list/view op paths, the project they need, and their fixes -----------------

FOLDER = "22222222-2222-4222-8222-222222222222"


def test_issues_list_names_the_folder_and_prints_the_reply() -> None:
    calls: list[Any] = []
    reply = {"issues": [{"number": 7, "title": "Crash"}]}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return 200, reply

    code, out, _err = _run(["issues", "list", "--workspace", FOLDER, "--json"], send)
    assert (code, json.loads(out)) == (0, reply)
    assert calls == [("GET", f"/api/agent/{SAMPLE_GRANT}/issues/{FOLDER}", None)]


def test_issues_view_names_the_number_and_needs_a_project() -> None:
    calls: list[Any] = []

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return 200, {"issue": {"number": 12}}

    code, out, _err = _run(["issues", "view", "12", "--workspace", FOLDER, "--json"], send)
    assert (code, json.loads(out)) == (0, {"issue": {"number": 12}})
    assert [path for _method, path, _body in calls] == [
        f"/api/agent/{SAMPLE_GRANT}/issues/{FOLDER}/12"
    ]
    # Without --workspace there is no fallback to the active vault: it is refused before sending.
    unsent: list[Any] = []
    code, out, _err = _run(["issues", "view", "12", "--json"], _unused_send(unsent))
    assert code == agent_cli.EXIT_REFUSED and unsent == []
    assert json.loads(out)["error"]["code"] == "workspace_required"


def test_issues_view_refuses_a_number_below_one_without_sending() -> None:
    calls: list[Any] = []
    code, out, _err = _run(
        ["issues", "view", "0", "--workspace", FOLDER, "--json"], _unused_send(calls)
    )
    assert code == agent_cli.EXIT_REFUSED and calls == []
    assert json.loads(out)["error"]["code"] == "invalid_number"
    assert _run(["issues", "view", "seven", "--workspace", FOLDER])[0] == agent_cli.EXIT_USAGE


def test_issues_refusals_carry_their_own_fixes() -> None:
    for code_name, fix in (
        (
            "gh_missing",
            "Ask the owner to install the GitHub CLI (gh) and sign in with gh auth login.",
        ),
        ("gh_signed_out", "Ask the owner to run gh auth login in a terminal."),
        (
            "unknown_workspace",
            "Pass the ID of a vault (routines, Bots) or a project (issues, pull) as --workspace; "
            "vault IDs are in `viki-agent status --json`, "
            "project IDs in `viki-agent project list`.",
        ),
    ):

        def send(
            method: str, path: str, body: dict[str, Any] | None, code_name: str = code_name
        ) -> tuple[int, dict[str, Any]]:
            return 409, {"error": {"code": code_name, "message": "refused"}}

        code, _out, err = _run(["issues", "list", "--workspace", FOLDER], send)
        assert code == agent_cli.EXIT_REFUSED
        assert f"fix: {fix}\n" in err


# --- pull: the status and comments op paths, and the project they need -----------------


def test_pull_names_the_folder_and_prints_the_reply() -> None:
    calls: list[Any] = []
    reply = {"pull": None, "others": [], "head_matches": False}

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return 200, reply

    code, out, _err = _run(["pull", "--workspace", FOLDER, "--json"], send)
    assert (code, json.loads(out)) == (0, reply)
    assert calls == [("GET", f"/api/agent/{SAMPLE_GRANT}/pull/{FOLDER}", None)]


def test_pull_comments_names_the_project_and_needs_one() -> None:
    calls: list[Any] = []

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return 200, {"pull": {"number": 7}, "reviews": []}

    code, out, _err = _run(["pull", "--comments", "--workspace", FOLDER, "--json"], send)
    assert (code, json.loads(out)) == (0, {"pull": {"number": 7}, "reviews": []})
    assert [path for _method, path, _body in calls] == [
        f"/api/agent/{SAMPLE_GRANT}/pull/{FOLDER}/comments"
    ]
    # Without --workspace there is no fallback to the active vault: it is refused before sending.
    unsent: list[Any] = []
    code, out, _err = _run(["pull", "--comments", "--json"], _unused_send(unsent))
    assert code == agent_cli.EXIT_REFUSED and unsent == []
    assert json.loads(out)["error"]["code"] == "workspace_required"


def test_pull_refusals_carry_the_gh_fixes() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 409, {"error": {"code": "gh_signed_out", "message": "refused"}}

    code, _out, err = _run(["pull", "--workspace", FOLDER], send)
    assert code == agent_cli.EXIT_REFUSED
    assert "fix: Ask the owner to run gh auth login in a terminal.\n" in err
    assert _run(["pull", "7", "--workspace", FOLDER])[0] == agent_cli.EXIT_USAGE


# --- project and worktree: op paths, bodies, exit codes and fixes -------------------------------

TREE = "33333333-3333-4333-8333-333333333333"
TREE_PATH = f"/api/agent/{SAMPLE_GRANT}/worktrees"


def _replying(calls: list[Any], status: int, reply: dict[str, Any]) -> agent_cli._Call:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return status, reply

    return send


def test_project_list_and_show_send_bodyless_gets() -> None:
    calls: list[Any] = []
    reply = {"projects": []}
    code, out, _err = _run(["project", "list", "--json"], _replying(calls, 200, reply))
    assert (code, json.loads(out)) == (0, reply)
    assert _run(["project", "show", "demo-app", "--json"], _replying(calls, 200, reply))[0] == 0
    assert calls == [
        ("GET", f"/api/agent/{SAMPLE_GRANT}/projects", None),
        ("GET", f"/api/agent/{SAMPLE_GRANT}/projects/demo-app", None),
    ]


def test_worktree_list_sends_a_bodyless_get() -> None:
    calls: list[Any] = []
    code, _out, _err = _run(["worktree", "list"], _replying(calls, 200, {"worktrees": []}))
    assert code == 0 and calls == [("GET", TREE_PATH, None)]


def test_worktree_new_sends_all_six_keys_and_prints_where_to_work() -> None:
    calls: list[Any] = []
    tree = {
        "worktree_id": TREE,
        "path": "C:/home/viki-work/demo/proof-1",
        "scratch": "C:/home/viki-work/demo/.scratch/proof-1",
        "branch": "viki/proof-1",
        "base_oid": "a" * 40,
    }
    code, out, _err = _run(
        ["worktree", "new", "--project", "demo", "--name", "proof-1", "--json"],
        _replying(calls, 201, {"worktree": tree, "mine": True}),
    )
    assert code == 0
    assert calls == [
        (
            "POST",
            TREE_PATH,
            {
                "project": "demo",
                "name": "proof-1",
                "from": None,
                "branch": None,
                "purpose": None,
                "card": None,
            },
        )
    ]
    shown = json.loads(out)["worktree"]
    assert {key: shown[key] for key in tree} == tree


def test_worktree_new_passes_from_branch_and_purpose() -> None:
    calls: list[Any] = []
    argv = ["worktree", "new", "--project", "demo", "--name", "x", "--from", "main"]
    argv += ["--branch", "feat/x", "--purpose", "try it"]
    assert _run(argv, _replying(calls, 201, {"worktree": {}}))[0] == 0
    assert calls[0][2] == {
        "project": "demo",
        "name": "x",
        "from": "main",
        "branch": "feat/x",
        "purpose": "try it",
        "card": None,
    }


def test_worktree_new_sends_the_card_it_names() -> None:
    calls: list[Any] = []
    argv = ["worktree", "new", "--project", "demo", "--name", "x"]
    argv += ["--card", "kanban/Fix login loop.md"]
    assert _run(argv, _replying(calls, 201, {"worktree": {}}))[0] == 0
    assert calls[0][2]["card"] == "kanban/Fix login loop.md"


def test_worktree_new_card_refusals_carry_their_own_fixes() -> None:
    argv = ["worktree", "new", "--project", "demo", "--name", "x", "--card", "kanban/a.md"]
    for code_name, status, fix in (
        (
            "card_not_found",
            404,
            "Pass the card's path as Kanban lists it, such as `kanban/<card>.md`.",
        ),
        ("card_other_project", 409, "Use a --project its project/ tags name, or fix its tags."),
        (
            "vault_unavailable",
            409,
            "Run it again in a moment; if VIKI Agent has no vault open, ask the owner to open one "
            "and restart the app.",
        ),
    ):
        reply = {"error": {"code": code_name, "message": "refused"}}
        code, _out, err = _run(argv, _replying([], status, reply))
        assert code == agent_cli.EXIT_REFUSED
        assert f"fix: {fix}\n" in err, code_name


def test_worktree_new_needs_a_project_and_a_name() -> None:
    calls: list[Any] = []
    for argv in (["worktree", "new", "--name", "x"], ["worktree", "new", "--project", "demo"]):
        assert _run(argv, _unused_send(calls))[0] == agent_cli.EXIT_USAGE
    assert calls == []


def test_worktree_set_sends_purpose_and_pin_as_a_pair() -> None:
    calls: list[Any] = []
    send = _replying(calls, 200, {"worktree": {}})
    assert _run(["worktree", "set", TREE, "--purpose", "p"], send)[0] == 0
    assert _run(["worktree", "set", TREE, "--pin"], send)[0] == 0
    assert _run(["worktree", "set", TREE, "--unpin", "--purpose", ""], send)[0] == 0
    assert calls == [
        ("POST", f"{TREE_PATH}/{TREE}/set", {"purpose": "p", "pinned": None}),
        ("POST", f"{TREE_PATH}/{TREE}/set", {"purpose": None, "pinned": True}),
        ("POST", f"{TREE_PATH}/{TREE}/set", {"purpose": "", "pinned": False}),
    ]


def test_worktree_set_needs_one_change_and_pin_unpin_are_exclusive() -> None:
    calls: list[Any] = []
    assert _run(["worktree", "set", TREE], _unused_send(calls))[0] == agent_cli.EXIT_USAGE
    both = ["worktree", "set", TREE, "--pin", "--unpin"]
    assert _run(both, _unused_send(calls))[0] == agent_cli.EXIT_USAGE
    assert calls == []


def test_worktree_done_and_restore_send_bodyless_posts() -> None:
    calls: list[Any] = []
    done = {"worktree": {}, "outcome": "removed", "reason": "clean"}
    assert _run(["worktree", "done", TREE], _replying(calls, 200, done))[0] == 0
    assert _run(["worktree", "restore", TREE], _replying(calls, 200, {"worktree": {}}))[0] == 0
    assert calls == [
        ("POST", f"{TREE_PATH}/{TREE}/done", None),
        ("POST", f"{TREE_PATH}/{TREE}/restore", None),
    ]


def test_worktree_done_of_another_chat_s_tree_is_held_and_exits_3() -> None:
    pending = {"pending": {"change_id": "c1", "expires_in_s": 600}}
    code, out, _err = _run(["worktree", "done", TREE, "--json"], _replying([], 202, pending))
    assert (code, json.loads(out)) == (agent_cli.EXIT_PENDING, pending)


def test_worktree_refusals_carry_their_own_fixes() -> None:
    for code_name, status, fix in (
        ("name_taken", 409, "Choose another --name."),
        ("invalid_name", 400, "Use lowercase letters, numbers and . _ - (up to 64 characters)."),
        (
            "work_home_unusable",
            409,
            "Ask the owner to set a work home in Settings \u203a General.",
        ),
        ("low_disk", 507, "Free some disk space, or ask the owner to, then run it again."),
        ("trust_required", 409, "Ask the owner to trust this project in VIKI Agent."),
        ("ref_not_found", 404, "Check --from with git branch or git log, then run it again."),
        ("pinned", 409, "Unpin it first: viki-agent worktree set <id> --unpin"),
        (
            "worktree_in_use",
            409,
            "A chat or task is using this worktree. Finish that first, then try again.",
        ),
        (
            "bot_copy_root",
            409,
            "This is an agent's private copy; it can't be changed from a chat.",
        ),
    ):
        reply = {"error": {"code": code_name, "message": "refused"}}
        code, _out, err = _run(["worktree", "done", TREE], _replying([], status, reply))
        assert code == agent_cli.EXIT_REFUSED
        assert f"fix: {fix}\n" in err, code_name


def test_unknown_project_and_worktree_name_the_listing_commands() -> None:
    for argv, code_name, fix in (
        (
            ["project", "show", "nope"],
            "unknown_workspace",
            "Check the project name with viki-agent project list.",
        ),
        (
            ["worktree", "new", "--project", "nope", "--name", "x"],
            "unknown_workspace",
            "Check the project name with viki-agent project list.",
        ),
        (
            ["worktree", "restore", TREE],
            "unknown_worktree",
            "Check the ID with viki-agent worktree list.",
        ),
    ):
        reply = {"error": {"code": code_name, "message": "refused"}}
        code, _out, err = _run(argv, _replying([], 404, reply))
        assert code == agent_cli.EXIT_REFUSED
        assert f"fix: {fix}\n" in err


# --- outside worktrees: list, adopt, move, outside-remove ---------------------------------------

OUTSIDE_PENDING = {"pending": {"change_id": "c1", "expires_in_s": 600}}


def test_worktree_outside_sends_a_bodyless_get_for_the_project() -> None:
    calls: list[Any] = []
    reply = {"rows": [], "claude_count": 0, "base": ["main"]}
    code, out, _err = _run(
        ["worktree", "outside", "--project", "demo", "--json"], _replying(calls, 200, reply)
    )
    assert (code, json.loads(out)) == (0, reply)
    assert calls == [("GET", f"/api/agent/{SAMPLE_GRANT}/projects/demo/outside", None)]


def test_worktree_adopt_sends_project_path_and_name() -> None:
    calls: list[Any] = []
    send = _replying(calls, 202, OUTSIDE_PENDING)
    assert _run(["worktree", "adopt", "C:/home/x/feat", "--project", "demo"], send)[0] == 3
    argv = ["worktree", "adopt", "C:/home/x/feat", "--project", "demo", "--name", "feat"]
    assert _run(argv, send)[0] == agent_cli.EXIT_PENDING
    assert calls == [
        (
            "POST",
            f"{TREE_PATH}/adopt",
            {"project": "demo", "path": "C:/home/x/feat", "name": None},
        ),
        (
            "POST",
            f"{TREE_PATH}/adopt",
            {"project": "demo", "path": "C:/home/x/feat", "name": "feat"},
        ),
    ]


def test_worktree_outside_remove_sends_unlock_only_when_asked() -> None:
    calls: list[Any] = []
    send = _replying(calls, 202, OUTSIDE_PENDING)
    base = ["worktree", "outside-remove", "C:/old/tree", "--project", "demo"]
    assert _run(base, send)[0] == agent_cli.EXIT_PENDING
    assert _run([*base, "--unlock"], send)[0] == agent_cli.EXIT_PENDING
    assert [call[2] for call in calls] == [
        {"project": "demo", "path": "C:/old/tree", "unlock": False},
        {"project": "demo", "path": "C:/old/tree", "unlock": True},
    ]
    assert all(call[1] == f"{TREE_PATH}/outside-remove" for call in calls)


def test_worktree_move_sends_the_name_and_a_held_change_exits_3() -> None:
    calls: list[Any] = []
    code, out, _err = _run(
        ["worktree", "move", TREE, "--name", "feat", "--json"],
        _replying(calls, 202, OUTSIDE_PENDING),
    )
    assert (code, json.loads(out)) == (agent_cli.EXIT_PENDING, OUTSIDE_PENDING)
    assert calls == [("POST", f"{TREE_PATH}/{TREE}/move", {"name": "feat"})]


def test_outside_commands_need_their_arguments() -> None:
    calls: list[Any] = []
    for argv in (
        ["worktree", "outside"],
        ["worktree", "adopt", "C:/x"],
        ["worktree", "adopt", "--project", "demo"],
        ["worktree", "outside-remove", "C:/x"],
        ["worktree", "move", TREE],
    ):
        assert _run(argv, _unused_send(calls))[0] == agent_cli.EXIT_USAGE, argv
    assert calls == []


def test_outside_refusals_carry_their_own_fixes() -> None:
    for code_name, status, fix in (
        (
            "locked",
            409,
            "It is locked; add --unlock and the owner still decides in the window.",
        ),
        ("not_listed", 409, "List the folders again with viki-agent worktree outside."),
        ("holds_base", 409, "That folder holds the base branch; it cannot be removed or adopted."),
        ("denied_location", 409, "VIKI Agent cannot adopt a folder in that place."),
        ("detached_head", 409, "It has no branch (detached HEAD); leave it where it is."),
        ("not_adopted", 409, "Only an adopted folder can be moved in."),
    ):
        reply = {"error": {"code": code_name, "message": "refused"}}
        argv = ["worktree", "outside-remove", "C:/x", "--project", "demo"]
        code, _out, err = _run(argv, _replying([], status, reply))
        assert code == agent_cli.EXIT_REFUSED
        assert f"fix: {fix}\n" in err, code_name


# --- Git sync: health, fetch, update, abort -------------------------------------------------------

HEAD = "a" * 40


def _health(head: str = HEAD, error: str | None = None) -> dict[str, Any]:
    row: dict[str, Any] = (
        {"worktree_id": TREE, "error": error}
        if error is not None
        else {"worktree_id": TREE, "branch": "viki/x", "head_oid": head, "changes": 0}
    )
    return {"workspace_id": "w", "base": None, "main": None, "worktrees": [row]}


def _scripted(calls: list[Any], *replies: tuple[int, dict[str, Any]]) -> agent_cli._Call:
    """Answers each call with the next reply, in order."""
    queue = list(replies)

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return queue.pop(0)

    return send


def test_project_health_and_fetch_and_worktree_health_send_bodyless_calls() -> None:
    calls: list[Any] = []
    reply = {"workspace_id": "w", "base": None, "main": None, "worktrees": []}
    code, out, _err = _run(["project", "health", "demo", "--json"], _replying(calls, 200, reply))
    assert (code, json.loads(out)) == (0, reply)
    fetched = {"outcome": "fetched", "base": "origin/main", "oid": HEAD}
    assert _run(["project", "fetch", "demo"], _replying(calls, 200, fetched))[0] == 0
    assert _run(["worktree", "health", TREE], _replying(calls, 200, _health()))[0] == 0
    assert calls == [
        ("GET", f"/api/agent/{SAMPLE_GRANT}/projects/demo/health", None),
        ("POST", f"/api/agent/{SAMPLE_GRANT}/projects/demo/fetch", None),
        ("GET", f"{TREE_PATH}/{TREE}/health", None),
    ]


def test_worktree_update_reads_the_head_itself_and_sends_it_with_the_source() -> None:
    merged = {"outcome": "merged", "head_oid": "b" * 40, "fetched": True, "source": "origin/main"}
    for argv, source in (
        ([], "base"),
        (["--from", "remote"], "remote"),
        (["--from", "base"], "base"),
    ):
        calls: list[Any] = []
        send = _scripted(calls, (200, _health()), (200, merged))
        code, out, _err = _run(["worktree", "update", TREE, *argv, "--json"], send)
        assert (code, json.loads(out)) == (0, merged)
        assert calls == [
            ("GET", f"{TREE_PATH}/{TREE}/health", None),
            ("POST", f"{TREE_PATH}/{TREE}/update", {"source": source, "head_oid": HEAD}),
        ]


def test_worktree_abort_reads_the_head_itself_and_sends_it() -> None:
    calls: list[Any] = []
    aborted = {"outcome": "aborted", "head_oid": HEAD}
    send = _scripted(calls, (200, _health()), (200, aborted))
    code, out, _err = _run(["worktree", "abort", TREE, "--json"], send)
    assert (code, json.loads(out)) == (0, aborted)
    assert calls[1] == ("POST", f"{TREE_PATH}/{TREE}/abort", {"head_oid": HEAD})


def test_update_and_abort_of_another_chats_tree_are_held_and_exit_3() -> None:
    pending = {"pending": {"change_id": "c1", "expires_in_s": 600}}
    for argv in (["worktree", "update", TREE], ["worktree", "abort", TREE]):
        send = _scripted([], (200, _health()), (202, pending))
        code, out, _err = _run([*argv, "--json"], send)
        assert (code, json.loads(out)) == (agent_cli.EXIT_PENDING, pending), argv


def test_update_takes_only_base_or_remote() -> None:
    calls: list[Any] = []
    argv = ["worktree", "update", TREE, "--from", "main"]
    assert _run(argv, _unused_send(calls))[0] == agent_cli.EXIT_USAGE
    for argv in (["worktree", "update"], ["worktree", "abort"], ["worktree", "health"]):
        assert _run(argv, _unused_send(calls))[0] == agent_cli.EXIT_USAGE, argv
    for argv in (["project", "health"], ["project", "fetch"]):
        assert _run(argv, _unused_send(calls))[0] == agent_cli.EXIT_USAGE, argv
    assert calls == []


def test_a_row_git_cannot_read_stops_before_the_change() -> None:
    for error, fix in (
        ("worktree_not_ready", "Check its state with viki-agent worktree list."),
        ("git_unavailable", "Ask the owner to check that Git is installed, then run it again."),
        ("skipped", "Run it again in a moment."),
    ):
        calls: list[Any] = []
        send = _scripted(calls, (200, _health(error=error)))
        code, _out, err = _run(["worktree", "update", TREE], send)
        assert code == agent_cli.EXIT_REFUSED, error
        assert f"fix: {fix}\n" in err, error
        assert [call[0] for call in calls] == ["GET"]
    code, out, _err = _run(
        ["worktree", "abort", TREE, "--json"],
        _scripted([], (200, _health(error="git_failed"))),
    )
    assert code == agent_cli.EXIT_REFUSED
    assert json.loads(out)["error"]["code"] == "git_failed"


def test_a_health_reply_without_its_row_is_refused_before_the_change() -> None:
    calls: list[Any] = []
    empty = {"workspace_id": "w", "base": None, "main": None, "worktrees": []}
    code, _out, err = _run(["worktree", "update", TREE], _scripted(calls, (200, empty)))
    assert code == agent_cli.EXIT_REFUSED and len(calls) == 1
    assert "fix: " in err


def test_a_refused_head_read_names_the_listing_command() -> None:
    reply = {"error": {"code": "unknown_worktree", "message": "refused"}}
    code, _out, err = _run(["worktree", "update", TREE], _scripted([], (404, reply)))
    assert code == agent_cli.EXIT_REFUSED
    assert "fix: Check the ID with viki-agent worktree list.\n" in err
    reply = {"error": {"code": "bot_copy_root", "message": "refused"}}
    code, _out, err = _run(["worktree", "health", TREE], _replying([], 409, reply))
    assert "fix: This is an agent's private copy; it can't be changed from a chat.\n" in err


# Every §4 refusal of fetch, update and abort, with the fix line the CLI prints for it.
SYNC_FIXES = {
    "bot_copy": "This is a Bot's worktree; only its Bot changes it.",
    "dirty_worktree": "Commit or discard the worktree's changes, then run it again.",
    "source_missing": (
        "Nothing to merge yet: fetch the base with viki-agent project fetch <project>, or push "
        "the branch before --from remote."
    ),
    "update_refused": (
        "Run git status in the worktree to see what Git refused; nothing changed, so fix that "
        "and run it again."
    ),
    "update_failed": (
        "Undo the stopped merge with git reset --merge in the worktree, then run it again."
    ),
    "update_stopped": (
        "Abort it with viki-agent worktree abort <id>, or finish the merge in the worktree."
    ),
    "merge_committed": (
        "The merge is already in the branch; check with viki-agent worktree health <id>."
    ),
    "no_merge": "Nothing to abort; check with viki-agent worktree health <id>.",
    "other_operation": (
        "Finish or abort that rebase, cherry-pick or revert with git in the worktree."
    ),
    "abort_failed": "Run git status in the worktree, then git merge --abort there.",
    "checkout_busy": (
        "Another chat's turn is running in this worktree; run it again once that turn ends."
    ),
    "stale_review": "The worktree moved since its head was read; run the command again.",
    "in_progress": (
        "A merge, rebase or cherry-pick is already in progress; check viki-agent worktree "
        "health <id>."
    ),
    "detached_head": "Check out a branch in the worktree, then run it again.",
    "detached_target": (
        "The project's main checkout has no branch checked out; ask the owner to check one out."
    ),
    "identity_missing": "Ask the owner to set Git's user.name and user.email, then run it again.",
    "no_remote": "This branch has no remote; push it first, or use --from base.",
    "remote_unsupported": "VIKI Agent can't fetch from this remote; use git in the worktree.",
    "unsupported_branch": "VIKI Agent can't use this branch name; use git in the worktree.",
    "no_commits": "The project's main checkout has no commits yet.",
    "workspace_changed": "The project changed since it was read; run the command again.",
    "vault_locked": "VIKI Agent is busy with another change here; run it again in a moment.",
    "worktree_not_ready": "Check its state with viki-agent worktree list.",
    "worktree_moved": "The worktree changed while it was read; run the command again.",
    "git_failed": "Git failed; run git status in the worktree, then run it again.",
    "git_unavailable": "Ask the owner to check that Git is installed, then run it again.",
    "git_settings_changed": (
        "The project's Git settings changed; ask the owner to review them in the window."
    ),
    "trust_required": "Ask the owner to trust this project in VIKI Agent.",
}


def test_every_sync_refusal_carries_a_fix_line_in_plain_words() -> None:
    from tests.test_retired_words import find_retired

    for code_name, fix in SYNC_FIXES.items():
        assert not find_retired(fix), code_name
        reply = {"error": {"code": code_name, "message": "refused"}}
        for argv in (
            ["worktree", "update", TREE],
            ["worktree", "abort", TREE],
        ):
            send = _scripted([], (200, _health()), (409, reply))
            code, _out, err = _run(argv, send)
            assert code == agent_cli.EXIT_REFUSED
            assert f"fix: {fix}\n" in err, (code_name, argv)
        for argv in (["project", "fetch", "demo"], ["project", "health", "demo"]):
            code, _out, err = _run(argv, _replying([], 409, reply))
            assert f"fix: {fix}\n" in err, (code_name, argv)
