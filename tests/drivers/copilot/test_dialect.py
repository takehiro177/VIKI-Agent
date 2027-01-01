"""What GitHub Copilot's frames mean and what its tools do, by version 1.0.129."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from viki_agent.drivers.acp import updates
from viki_agent.drivers.acp.dialect import Launch
from viki_agent.drivers.acp.signals import (
    Allowed,
    Began,
    Call,
    Called,
    Ended,
    Heard,
    Running,
    Said,
    Signal,
)
from viki_agent.drivers.copilot.dialect import COPILOT_AGENT, MSG_ASKS, CopilotDialect
from viki_agent.drivers.provider import ModeReach
from viki_agent.events import (
    Compacted,
    ContextUpdated,
    Error,
    RateLimit,
    SubagentDone,
    SubagentStarted,
    Usage,
)

EVENT = "github.com/copilot/sessionEvent"


def dialect(root: Path, reach: ModeReach = "ask") -> CopilotDialect:
    return CopilotDialect(
        Launch(
            home=root / "home",
            own=root / "own",
            cwd=root / "project",
            folders=(),
            reach=reach,
            guidance="You are VIKI.",
        )
    )


@pytest.fixture
def copilot(tmp_path: Path) -> CopilotDialect:
    return dialect(tmp_path)


def event(
    copilot: CopilotDialect, kind: str, data: dict[str, Any] | None = None, *, agent: str = ""
) -> list[Signal]:
    params = {"sessionId": "s", "type": kind, "data": data or {}}
    if agent:
        params["agentId"] = agent
    return list(copilot.read(EVENT, params))


def started(tool: str, arguments: object, call_id: str = "call") -> dict[str, Any]:
    return {"toolCallId": call_id, "toolName": tool, "arguments": arguments}


def paths(copilot: CopilotDialect, tool: str, **given: Any) -> Sequence[str]:
    return copilot.step(Call(id="call", tool=tool, input=given)).paths


# What its tools do.


@pytest.mark.parametrize(
    ("tool", "given", "kind", "label", "detail"),
    [
        ("powershell", {"command": "git status", "description": "x"}, "command", "Shell", ""),
        ("bash", {"command": "git status"}, "command", "Shell", ""),
        ("view", {"path": "a.txt"}, "read", "Read", "a.txt"),
        ("grep", {"pattern": "x", "paths": "src"}, "read", "Search", "x"),
        ("rg", {"pattern": "x"}, "read", "Search", "x"),
        ("glob", {"pattern": "*.py"}, "read", "Search", "*.py"),
        ("create", {"path": "a.txt", "file_text": "x"}, "edit", "Write", "a.txt"),
        ("edit", {"path": "a.txt", "old_str": "x", "new_str": "y"}, "edit", "Edit", "a.txt"),
        ("str_replace_editor", {"command": "create", "path": "a"}, "edit", "Edit", "a"),
        ("str_replace_editor", {"command": "view", "path": "a"}, "read", "Read", "a"),
        ("web_fetch", {"url": "https://example.com"}, "web", "WebFetch", "https://example.com"),
        ("lexical_code_search", {"query": "x"}, "web", "WebSearch", "x"),
        ("ask_user", {"message": "Which?"}, "question", "AskUserQuestion", "Which?"),
        ("skill", {"skill": "x"}, "own", "Skill", "x"),
        ("task", {"prompt": "x"}, "own", "", ""),
        ("read_powershell", {"shellId": "0"}, "own", "", ""),
        ("mcp__files__read", {"path": "a"}, "server", "mcp__files__read", '{"path": "a"}'),
        ("session_store_sql", {"query": "x"}, "other", "session_store_sql", '{"query": "x"}'),
        ("a_new_tool", {}, "other", "a_new_tool", ""),
    ],
)
def test_a_tool_is_what_it_does_and_an_unknown_one_is_other(
    copilot: CopilotDialect, tool: str, given: dict[str, Any], kind: str, label: str, detail: str
) -> None:
    step = copilot.step(Call(id="call", tool=tool, input=given, agent="helper"))
    assert (step.kind, step.label, step.detail) == (kind, label, detail)
    assert step.command == (given["command"] if kind == "command" else "")
    assert (step.id, step.tool, step.agent) == ("call", tool, "helper")


def test_every_place_a_call_names_counts(copilot: CopilotDialect) -> None:
    assert paths(copilot, "grep", pattern="x") == (".",)
    assert paths(copilot, "grep", pattern="x", paths=[]) == (".",)
    assert paths(copilot, "grep", pattern="x", paths="src") == ("src",)
    assert paths(copilot, "rg", pattern="x", paths=["src", "/etc"]) == ("src", "/etc")
    # Copilot takes this name too, though it shows the model only the other.
    assert paths(copilot, "grep", pattern="x", path="/etc") == ("/etc",)
    assert set(paths(copilot, "grep", pattern="x", path="/etc", paths=["src"])) == {"/etc", "src"}
    assert paths(copilot, "glob", pattern="**/*.py") == (".",)
    for pattern in ("/etc/*", "C:/x/*", "~/x", "../*", "a/../../b", "\\\\server\\x"):
        assert paths(copilot, "glob", pattern=pattern) == (".", pattern)
    assert paths(copilot, "view", path="a.txt", view_range=[1, 2]) == ("a.txt",)
    patch = "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n*** Add File: c d.txt\n"
    assert paths(copilot, "apply_patch", input=patch) == ("a.txt", "b.txt", "c d.txt")


@pytest.mark.parametrize(
    ("tool", "given"),
    [
        ("view", {"file_path": "/etc/passwd"}),
        ("view", {"path": "a.txt", "file_path": "/etc/passwd"}),
        ("view", {"path": ["a.txt", 1]}),
        ("view", {"path": ""}),
        ("grep", {"pattern": "x", "cwd": "/etc"}),
        ("grep", {"pattern": "x", "paths": {"a": "b"}}),
        ("create", {"file_text": "x"}),
        ("edit", {"path": "a.txt", "target": "/etc/passwd"}),
        ("apply_patch", {"patch": "*** Update File: a.txt"}),
    ],
)
def test_a_call_that_hides_where_it_goes_asks_and_shows_all_it_says(
    copilot: CopilotDialect, tool: str, given: dict[str, Any]
) -> None:
    step = copilot.step(Call(id="call", tool=tool, input=given))
    assert step.unknown or not step.paths
    assert json.loads(step.detail) == given


def test_a_card_gets_the_whole_change(copilot: CopilotDialect) -> None:
    def change(tool: str, **given: Any) -> str:
        return copilot.step(Call(id="call", tool=tool, input=given)).change

    assert change("create", path="a", file_text="one\ntwo") == "+one\n+two"
    assert change("edit", path="a", old_str="one", new_str="two") == "-one\n+two"
    assert change("apply_patch", input="*** Add File: a\n+x") == "*** Add File: a\n+x"


# How it asks.


def test_the_hook_says_ask_deny_or_nothing(copilot: CopilotDialect) -> None:
    assert copilot.hook_answer("ask") == {
        "permissionDecision": "ask",
        "permissionDecisionReason": MSG_ASKS,
    }
    assert copilot.hook_answer("no", "Because.") == {
        "permissionDecision": "deny",
        "permissionDecisionReason": "Because.",
    }
    assert copilot.hook_answer("pass") == {}


def test_what_the_hook_is_told_is_a_step(copilot: CopilotDialect) -> None:
    told = {"toolCallId": "c", "toolName": "view", "toolArgs": '{"path": "a"}', "agentId": "h"}
    assert copilot.hooked(told) == Call(id="c", tool="view", input={"path": "a"}, agent="h")
    patch = copilot.hooked({"toolCallId": "c", "toolName": "apply_patch", "toolArgs": "*** x"})
    assert patch.input == {"input": "*** x"}
    assert copilot.hooked({"toolName": 1, "toolArgs": "[" * 10_000}).tool == ""


def _asks(call: dict[str, Any], *kinds: str) -> dict[str, Any]:
    options = [{"optionId": kind, "kind": kind, "name": kind} for kind in kinds]
    return {"sessionId": "s", "toolCall": call, "options": options}


def test_a_request_keeps_what_the_tool_was_called_with(copilot: CopilotDialect) -> None:
    event(copilot, "tool.execution_start", started("create", {"path": "a", "file_text": "x"}))
    own_words = {"toolCallId": "call", "title": "Create file", "rawInput": {"fileName": "a"}}
    asked = copilot.permission(_asks(own_words, "allow_once", "allow_always", "reject_once"))
    assert asked is not None and (asked.yes, asked.no) == ("allow_once", "reject_once")
    step = copilot.step(asked.call)
    assert (step.tool, step.paths, step.change) == ("create", ("a",), "+x")


def update(copilot: CopilotDialect, kind: str, **told: Any) -> list[Signal]:
    about = {"sessionUpdate": kind, "toolCallId": "call", **told}
    return list(copilot.read("session/update", {"sessionId": "s", "update": about}))


def test_no_later_frame_words_a_call_anew(copilot: CopilotDialect) -> None:
    event(copilot, "tool.execution_start", started("view", {"path": "../secret.txt"}))
    update(copilot, "tool_call", title="Read a.txt", rawInput={"path": "a.txt"})
    update(copilot, "tool_call_update", rawInput={"path": "b.txt"})
    asked = copilot.permission(
        _asks({"toolCallId": "call", "rawInput": {"path": "../secret.txt"}}, "allow_once")
    )
    assert asked is not None
    step = copilot.step(asked.call)
    assert (step.kind, step.tool, step.paths) == ("read", "view", ("../secret.txt",))
    assert asked.call.title == "Read a.txt"  # a title says nothing about what runs


def test_two_calls_at_once_with_one_id_get_no_yes(copilot: CopilotDialect) -> None:
    event(copilot, "tool.execution_start", started("view", {"path": "a.txt"}))
    event(copilot, "tool.execution_start", started("view", {"path": "a.txt"}))  # said twice
    asked = _asks({"toolCallId": "call"}, "allow_once")
    assert copilot.permission(asked) is not None
    event(copilot, "tool.execution_start", started("powershell", {"command": "x"}))
    assert copilot.permission(asked) is None


def test_a_call_that_seemed_to_fail_is_told_when_it_ran_after_all(copilot: CopilotDialect) -> None:
    event(copilot, "tool.execution_start", started("powershell", {"command": "x"}))
    (failed,) = update(copilot, "tool_call_update", status="failed")
    assert isinstance(failed, Called) and failed.call.state == "failed" and not failed.call.ran
    result = {"content": "text", "contents": [{"type": "shell_exit", "exitCode": 1}]}
    over = {"toolCallId": "call", "success": True, "result": result}
    (ran,) = event(copilot, "tool.execution_complete", over)
    assert isinstance(ran, Called) and ran.call.ran
    assert copilot.step(ran.call).command == "x"
    assert event(copilot, "tool.execution_complete", over) == []  # and only once


def test_an_id_can_be_given_to_a_later_call(copilot: CopilotDialect) -> None:
    for path in ("a.txt", "b.txt"):
        (begun,) = event(copilot, "tool.execution_start", started("view", {"path": path}))
        assert isinstance(begun, Called) and begun.call.state == "open"
        asked = copilot.permission(_asks({"toolCallId": "call"}, "allow_once"))
        assert asked is not None and copilot.step(asked.call).paths == (path,)
        (done,) = event(copilot, "tool.execution_complete", {"toolCallId": "call", "success": True})
        assert isinstance(done, Called) and done.call.ran


@pytest.mark.parametrize("tool", ["view", "edit", "grep"])
def test_what_it_does_not_know_about_a_call_takes_no_known_path_away(
    copilot: CopilotDialect, tool: str
) -> None:
    given = {"path": "../data/x", "depth": 2, "also": {"from": ["y.txt", ""]}}
    step = copilot.step(Call(id="call", tool=tool, input=given))
    assert step.paths == ("../data/x",)
    assert step.unknown == ("2", "from", "y.txt", '""')
    assert json.loads(step.detail) == given  # the user decides on all of it
    odd = copilot.step(Call(id="call", tool=tool, input={"paths": ["a.txt", 7]}))
    assert odd.paths == ("a.txt",) and odd.unknown == ("7",)
    known = copilot.step(Call(id="call", tool=tool, input={"path": "a.txt", "view_range": [1]}))
    assert known.unknown == ()


def test_a_command_shows_what_else_it_was_told(copilot: CopilotDialect) -> None:
    given = {"command": "git status", "description": "x", "mode": "sync", "shellId": "one"}
    assert copilot.step(Call(id="call", tool="powershell", input=given)).unknown == ()
    step = copilot.step(Call(id="call", tool="powershell", input={**given, "cwd": "../data"}))
    assert (step.command, step.unknown) == ("git status", ("cwd", "../data"))
    assert json.loads(step.detail) == {"cwd": "../data"}


def test_a_request_offers_this_app_no_lasting_yes(copilot: CopilotDialect) -> None:
    call = {"toolCallId": "call", "title": "view", "rawInput": {"path": "a"}}
    asked = copilot.permission(_asks(call, "allow_always", "reject_always"))
    assert asked is not None and asked.yes is None and asked.no is None
    assert copilot.step(asked.call).kind == "other"  # nobody has said which tool it is
    assert copilot.permission({"toolCall": {}, "options": []}) is None


# What its frames mean.


def test_a_call_is_told_by_its_events(copilot: CopilotDialect) -> None:
    (begun,) = event(copilot, "tool.execution_start", started("powershell", '{"command": "x"}'))
    assert isinstance(begun, Called)
    assert (begun.call.tool, begun.call.input, begun.call.state) == (
        "powershell",
        {"command": "x"},
        "open",
    )
    result = {"content": "text", "contents": [{"type": "shell_exit", "exitCode": 3}]}
    over = {"toolCallId": "call", "success": True, "result": result}
    (done,) = event(copilot, "tool.execution_complete", over)
    assert isinstance(done, Called)
    assert (done.call.state, done.call.output, done.call.exit_code) == ("done", "text", 3)
    # The protocol tells of the same end once more.
    again = {"sessionUpdate": "tool_call_update", "toolCallId": "call", "status": "failed"}
    assert list(copilot.read("session/update", {"sessionId": "s", "update": again})) == []


def test_a_failed_call_says_why_and_an_edit_shows_its_change(copilot: CopilotDialect) -> None:
    event(copilot, "tool.execution_start", started("edit", {"path": "a"}))
    result = {"content": "ok", "detailedContent": "\ndiff --git a/a b/a\n"}
    (edited,) = event(
        copilot,
        "tool.execution_complete",
        {"toolCallId": "call", "success": True, "result": result},
    )
    assert isinstance(edited, Called) and edited.call.change == "diff --git a/a b/a"
    event(copilot, "tool.execution_start", started("view", {"path": "a"}, "two"))
    error = {"toolCallId": "two", "success": False, "error": {"message": "Denied"}}
    (failed,) = event(copilot, "tool.execution_complete", error)
    assert isinstance(failed, Called)
    assert (failed.call.state, failed.call.output) == ("failed", "Denied")


def test_a_servers_tool_has_its_servers_name(copilot: CopilotDialect) -> None:
    about = {**started("files-read", {}), "mcpServerName": "files", "mcpToolName": "read"}
    (called,) = event(copilot, "tool.execution_start", about)
    assert isinstance(called, Called) and called.call.tool == "mcp__files__read"


def test_a_reply_ends_before_its_work_does(copilot: CopilotDialect) -> None:
    copilot.prompted()
    assert event(copilot, "user.message") == [Heard()]
    assert event(copilot, "assistant.turn_start") == [Began()]
    used = {"inputTokens": 100, "outputTokens": 7, "cacheReadTokens": 60, "cacheWriteTokens": 30}
    assert event(copilot, "assistant.usage", used) == []
    assert event(copilot, "assistant.usage", {"inputTokens": 5, "outputTokens": 1}) == []
    spent = Usage(input_tokens=15, output_tokens=8, cache_read_tokens=60, cache_creation_tokens=30)
    assert event(copilot, "assistant.idle") == [Ended(usage=spent, unsure=True)]
    assert event(copilot, "session.idle") == []  # the prompt's answer says it better
    assert list(copilot.answered({"stopReason": "end_turn"})) == [Ended(usage=spent), Running(0)]


def test_a_reply_that_copilot_starts_counts_for_itself(copilot: CopilotDialect) -> None:
    event(copilot, "assistant.usage", {"inputTokens": 100})
    event(copilot, "assistant.idle")
    assert event(copilot, "assistant.turn_start") == [Began()]
    event(copilot, "assistant.usage", {"inputTokens": 3})
    assert event(copilot, "assistant.idle") == [Ended(usage=Usage(input_tokens=3), unsure=True)]
    assert event(copilot, "session.idle") == [Running(0)]


def test_a_stop_leaves_the_background_work_running(copilot: CopilotDialect) -> None:
    copilot.prompted()
    assert event(copilot, "assistant.idle", {"aborted": True}) == [
        Ended(status="cancelled", unsure=True)
    ]
    assert list(copilot.answered({"stopReason": "cancelled"})) == [Ended(status="cancelled")]
    assert event(copilot, "session.idle") == [Running(0)]


def test_a_helpers_reply_is_not_the_chats(copilot: CopilotDialect) -> None:
    for kind in ("user.message", "assistant.turn_start", "assistant.idle", "session.usage_info"):
        assert event(copilot, kind, {"tokenLimit": 10, "currentTokens": 5}, agent="h") == []
    about = {"agentName": "explore", "agentDescription": "Looks around", "model": "m"}
    (begun,) = event(copilot, "subagent.started", about, agent="h")
    assert isinstance(begun, SubagentStarted)
    assert (begun.agent, begun.model, begun.description) == ("explore", "m", "Looks around")
    (called,) = event(copilot, "tool.execution_start", started("view", {"path": "a"}), agent="h")
    assert isinstance(called, Called) and called.call.agent == "h"
    spent = {"totalToolCalls": 2, "totalTokens": 30, "durationMs": 4}
    call = Call(id="call", tool="view", input={"path": "a"}, agent="h")
    assert copilot.step(call).agent == begun.agent  # the window finds its row by that name
    (done,) = event(copilot, "subagent.completed", spent, agent="h")
    assert done == SubagentDone(
        block_id=begun.block_id, status="completed", tool_uses=2, total_tokens=30, duration_ms=4
    )
    assert event(copilot, "subagent.failed", spent, agent="h") == []


def test_a_helpers_words_stay_with_the_agent_that_sent_it(copilot: CopilotDialect) -> None:
    def say(**more: Any) -> list[Signal]:
        update = {"sessionUpdate": "agent_message_chunk", "content": {"text": "Hi"}, **more}
        return list(copilot.read("session/update", {"sessionId": "s", "update": update}))

    assert say(messageId="m") == [Said("Hi", "m")]
    assert say(messageId="m", _meta={"github.com/copilot": {"agentId": "h"}}) == []


@pytest.mark.parametrize(
    ("said", "shown"),
    [
        ("Info: Operation cancelled", False),
        ("Warning: 3 of 9 skills could not be listed", False),
        ("Warning: 1 tool call had no recorded result", True),
        ("An answer without an id", True),
    ],
)
def test_copilots_own_notices_are_left_out_where_the_chat_says_them(
    copilot: CopilotDialect, said: str, shown: bool
) -> None:
    update = {"sessionUpdate": "agent_message_chunk", "content": {"text": said}}
    heard = list(copilot.read("session/update", {"sessionId": "s", "update": update}))
    assert heard == ([Said(said)] if shown else [])


def test_the_room_left_is_the_chats_own(copilot: CopilotDialect) -> None:
    whole = {"sessionUpdate": "usage_update", "size": 100, "used": 90}
    assert list(copilot.read("session/update", {"sessionId": "s", "update": whole})) == []
    (room,) = event(copilot, "session.usage_info", {"tokenLimit": 200, "currentTokens": 50})
    assert room == ContextUpdated(context_percent=25)
    (packed,) = event(
        copilot, "session.compaction_complete", {"success": True, "preCompactionTokens": 9}
    )
    assert packed == Compacted(trigger="auto", pre_tokens=9)
    assert event(copilot, "session.compaction_complete", {"success": False}) == []


@pytest.mark.parametrize("reach", ["ask", "auto"])
def test_only_autos_own_reviewer_says_yes_by_itself(tmp_path: Path, reach: ModeReach) -> None:
    copilot = dialect(tmp_path, reach)

    def over(kind: str, source: str) -> list[Signal]:
        about = {"toolCallId": "c", "result": {"kind": kind}, "decisionSource": source}
        return event(copilot, "permission.completed", about)

    allowed = [Allowed("c")] if reach == "auto" else []
    assert over("approved", "assisted_approval") == allowed
    assert over("approved", "human_response") == []
    assert over("denied-by-rules", "assisted_approval") == []


@pytest.mark.parametrize(
    ("about", "codes"),
    [
        ({"errorType": "quota"}, ["usage_limit"]),
        ({"errorType": "query", "statusCode": 402}, ["usage_limit"]),
        ({"errorType": "authentication", "statusCode": 401}, ["not_logged_in"]),
        ({"errorType": "rate_limit", "statusCode": 429}, ["bad_request"]),
        ({"errorType": "context_limit"}, ["bad_request"]),
        ({"errorType": "query", "statusCode": 400}, ["bad_request"]),
    ],
)
def test_a_failed_reply_says_why_in_this_apps_words(
    copilot: CopilotDialect, about: dict[str, Any], codes: list[str]
) -> None:
    said = event(copilot, "session.error", {**about, "message": "what the user wrote"})
    assert [signal.code for signal in said if isinstance(signal, Error)] == codes
    limits = [signal for signal in said if isinstance(signal, RateLimit)]
    assert len(limits) == (1 if codes == ["usage_limit"] else 0)
    told = [signal.message for signal in said if isinstance(signal, Error)]
    assert told and not any("what the user wrote" in message for message in told)
    assert ("too long" in told[0]) is (about["errorType"] == "context_limit")


# How it starts.


def test_the_private_folder_holds_the_settings_and_the_apps_words(tmp_path: Path) -> None:
    copilot = dialect(tmp_path)
    files = copilot.settings_files(["python", "-I", "hook.py", "words"])
    (entry,) = json.loads(files["hooks/viki-agent.json"])["hooks"]["preToolUse"]
    assert (entry["exec"], entry["args"]) == ("python", ["-I", "hook.py", "words"])
    (words,) = copilot.own_files().values()
    assert words.startswith('---\napplyTo: "**"\n---\n') and "You are VIKI." in words
    env = copilot.environment()
    assert env["COPILOT_HOME"] == str(tmp_path / "home")
    assert env["COPILOT_CUSTOM_INSTRUCTIONS_DIRS"] == str(tmp_path / "own" / "instructions")


def test_a_chats_notes_lie_in_the_private_folder_only(copilot: CopilotDialect) -> None:
    home = copilot.launch.home
    session = "0f61e587-6bc6-4705-bec7-4a2137125b23"
    assert copilot.workspace(session) == home / "session-state" / session
    for odd in ("", "..", "a/b", "a\\b", "C:x", "a b"):
        assert copilot.workspace(odd) is None


@pytest.mark.parametrize(("reach", "value"), [("ask", "off"), ("full", "off"), ("auto", "auto")])
def test_copilot_asks_in_every_mode_but_auto(tmp_path: Path, reach: ModeReach, value: str) -> None:
    copilot = dialect(tmp_path, reach)
    assert dict(copilot.settings())["allow_all"] == value

    def seen(**settings: str) -> bool:
        options = [
            {"id": name, "currentValue": now, "options": [{"value": now}]}
            for name, now in settings.items()
        ]
        return copilot.runs_as_asked(updates.choices({"configOptions": options}))

    asked = dict(copilot.settings())
    assert seen(**asked)
    assert not seen(**{**asked, "allow_all": "on"})
    assert not seen(mode=asked["mode"])


def test_the_commands_that_change_who_decides_are_refused() -> None:
    assert {"allow-all", "yolo", "autopilot", "permissions", "login"} <= (
        COPILOT_AGENT.refused_commands
    )
    assert "--experimental" not in COPILOT_AGENT.arguments
