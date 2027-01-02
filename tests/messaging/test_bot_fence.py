"""The Bot write fence: which writes it refuses, in which sessions, and how its hooks behave."""

from __future__ import annotations

import asyncio
import os
import re
import sys
import threading
import time
import unicodedata
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import pytest
from claude_agent_sdk import HookContext, HookInput

from tests.messaging import test_push_guard as pushes
from tests.messaging import test_shell_paths as shell
from viki_agent.app.settings import McpOff, SettingsError
from viki_agent.drivers.claude.control import Launch, build_argv
from viki_agent.messaging import bot_fence
from viki_agent.messaging.bot_fence import (
    MSG_BOT_MEMORY,
    MSG_CARD_RUN,
    MSG_CLAUDE_HOME_WRITE,
    MSG_DATA_WRITE,
    MSG_FAILED,
    MSG_MCP_ALL,
    MSG_MCP_FAILED,
    MSG_MCP_NAME_SERVER,
    MSG_RECORDS,
    MSG_SPELLING,
    MSG_TAINTED,
    MSG_WORKER_GIT,
    MSG_WORKER_MCP,
    MSG_WORKER_WRITE,
    FenceRoots,
    WriteFence,
    _windows_path_problem,
    claude_code_homes,
    fence_reason,
    mcp_gate_reason,
    msg_mcp_off,
)
from viki_agent.messaging.bot_taint import join_sources, taint_source
from viki_agent.messaging.push_guard import (
    MSG_CLAUDE_HOME,
    MSG_DATA,
    MSG_GITHUB,
    MSG_GUARD_FAILED,
    MSG_PUSH,
    MSG_VAULT,
    push_reason,
)
from viki_agent.messaging.shell_paths import SESSION_TMP, vault_reason
from viki_agent.winproc import run as winproc_run

RESOURCE_TOOLS = ("ListMcpResourcesTool", "ReadMcpResourceTool", "ReadMcpResourceDirTool")

HANG_GUARD_S = 30


@pytest.fixture
def roots(tmp_path: Path) -> FenceRoots:
    vault = tmp_path / "vault"
    (vault / "notes").mkdir(parents=True)
    return FenceRoots(cwd=vault, vault=vault, app_memory=tmp_path / "data" / "bot-memory")


def _write(path: Path | str) -> dict[str, Any]:
    return {"file_path": str(path), "content": "x"}


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_bot_memory_and_records_are_refused_in_every_session(roots: FenceRoots, tool: str) -> None:
    vault = roots.vault
    for tainted in (False, True):
        assert (
            fence_reason(tool, _write(vault / "bot-memory" / "b" / "x.md"), roots, tainted=tainted)
            == MSG_BOT_MEMORY
        )
        assert (
            fence_reason(
                tool, _write(roots.app_memory / "w" / "b" / "MEMORY.md"), roots, tainted=tainted
            )
            == MSG_BOT_MEMORY
        )
        assert (
            fence_reason(tool, _write(vault / "memory" / "r.md"), roots, tainted=tainted)
            == MSG_RECORDS
        )
        assert fence_reason(tool, _write(vault / "notes" / "a.md"), roots, tainted=tainted) is None


@pytest.mark.parametrize(
    "ref",
    [
        "app.sqlite3",
        "app.sqlite3-wal",
        "app.sqlite3-journal",
        "bot-memory-settings/a.json",
        "run/redirect.html",
        "logs/viki-agent.log",
        "captures/x.jsonl",
        "session-tmp-x/a.txt",
        "session-tmp/../app.sqlite3",
    ],
)
def test_the_apps_data_folder_is_refused_in_every_session(roots: FenceRoots, ref: str) -> None:
    data = roots.app_memory.parent
    for tainted in (False, True):
        assert fence_reason("Write", _write(data / ref), roots, tainted=tainted) == MSG_DATA_WRITE
        assert fence_reason("Edit", _write(str(data / ref)), roots, tainted=tainted) == (
            MSG_DATA_WRITE
        )


def test_a_folder_name_is_one_name_in_both_unicode_spellings(tmp_path: Path) -> None:
    """macOS lists such a folder decomposed, and opens it by either spelling."""
    name = "ヴォルト"
    assert unicodedata.normalize("NFD", name) != name
    vault = tmp_path / unicodedata.normalize("NFD", name)
    roots = FenceRoots(cwd=vault, vault=vault, app_memory=tmp_path / "data" / "bot-memory")
    typed = tmp_path / name / "bot-memory" / "x.md"
    assert fence_reason("Write", _write(typed), roots, tainted=False) == MSG_BOT_MEMORY


def test_the_session_temp_folders_stay_writable(roots: FenceRoots) -> None:
    temp = roots.app_memory.parent / "session-tmp"
    for ref in ("ab12cd34/claude/x/scratchpad/n.txt", "ab12cd34/a.txt"):
        for tainted in (False, True):
            assert fence_reason("Write", _write(temp / ref), roots, tainted=tainted) is None
    # The Bot copy area beside the data folder is not in it.
    beside = roots.app_memory.parent.parent / "data-worktrees" / "w1" / "src" / "x.py"
    assert fence_reason("Write", _write(beside), roots, tainted=False) is None


def test_a_relative_path_and_a_respelled_folder_are_judged_where_they_land(
    roots: FenceRoots,
) -> None:
    assert fence_reason("Write", _write("Bot-Memory/b/x.md"), roots, tainted=False) == (
        MSG_BOT_MEMORY
    )
    assert fence_reason("Write", _write("notes/../memory/r.md"), roots, tainted=False) == (
        MSG_RECORDS
    )
    assert (
        fence_reason("NotebookEdit", {"notebook_path": "memory/n.ipynb"}, roots, tainted=False)
        == MSG_RECORDS
    )


@pytest.mark.skipif(os.name == "nt", reason="symlinks need privileges on Windows")
def test_a_link_into_bot_memory_is_followed(roots: FenceRoots) -> None:
    target = roots.vault / "bot-memory"
    target.mkdir()
    (roots.vault / "notes" / "alias").symlink_to(target, target_is_directory=True)
    assert fence_reason("Write", _write("notes/alias/x.md"), roots, tainted=False) == (
        MSG_BOT_MEMORY
    )


@pytest.mark.parametrize(
    "ref",
    [
        "system/memory/lessons.md",
        ".claude/skills/kanban/SKILL.md",
        "projects/x/.Claude/settings.json",
        ".agents/skills/kanban/SKILL.md",
        "projects/x/.Codex/config.toml",
        "CLAUDE.md",
        "deep/folder/agents.md",
        "AGENTS.override.md",
        "GEMINI.md",
        "CLAUDE.local.md",
    ],
)
def test_a_tainted_session_cannot_change_instructions_skills_or_learned_memory(
    roots: FenceRoots, ref: str
) -> None:
    assert fence_reason("Edit", _write(roots.vault / ref), roots, tainted=False) is None
    assert fence_reason("Edit", _write(roots.vault / ref), roots, tainted=True) == MSG_TAINTED


def test_other_tools_and_shapes_pass(roots: FenceRoots) -> None:
    assert (
        fence_reason("Read", _write(roots.vault / "memory" / "r.md"), roots, tainted=True) is None
    )
    assert fence_reason("Bash", {"command": "echo > memory/r.md"}, roots, tainted=True) is None
    assert fence_reason("Write", {"content": "x"}, roots, tainted=True) is None
    assert fence_reason("Write", {"file_path": 3}, roots, tainted=True) is None


def test_every_resource_tool_a_real_start_lists_is_an_mcp_tool() -> None:
    folder = Path(__file__).parents[1] / "fixtures" / "claude"
    listed = {
        tool
        for path in folder.glob("*.jsonl")
        for tool in re.findall(r'"(\w*McpResource\w*)"', path.read_text(encoding="utf-8"))
    }
    assert listed == set(RESOURCE_TOOLS)


def test_taint_sources_and_their_stored_spelling() -> None:
    assert taint_source("WebFetch") == taint_source("WebSearch") == "web"
    assert taint_source("mcp__viki_notes__search") == "mcp"
    assert {taint_source(tool) for tool in RESOURCE_TOOLS} == {"mcp"}
    assert taint_source("Read") is None and taint_source(None) is None
    assert join_sources(["mcp", "web", "web"]) == "web,mcp"
    with pytest.raises(ValueError):
        join_sources([])


def test_the_taint_matcher_regex_matches_the_web_tools_and_leaves_mcp_to_the_gate() -> None:
    for tool in ("WebFetch", "WebSearch"):
        assert re.fullmatch(bot_fence.TAINT_MATCHER, tool) is not None
    for tool in (*RESOURCE_TOOLS, "mcp__x__y"):
        assert re.fullmatch(bot_fence.TAINT_MATCHER, tool) is None
        assert re.fullmatch(bot_fence.MCP_MATCHER, tool) is not None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("notes/a.md", False),
        ("notes\\a.md", False),
        ("C:", False),
        ("C:\\", False),
        (".", False),
        ("..", False),
        ("notes\\..\\memory\\r.md", False),
        ("CLAUDE.local.md::$DATA", True),
        ("notes\\x.md::$DATA", True),
        ("notes\\x.md:stream", True),
        ("notes\\x.md:stream:$DATA", True),
        ("kanban\\CLAUDE.md.", True),
        ("bot-memory.\\x.md", True),
        ("notes\\x.md ", True),
        ("foo\\.claude.\\bar.md", True),
        ("\\\\?\\C:\\notes\\a.md", True),
        ("\\\\?\\C:\\notes\\bad.\\x.md", True),
        ("\\\\.\\C:\\notes\\x.md", True),
        ("\\\\server\\share\\notes\\a.md", True),
        ("\\\\server\\share\\x.md", True),
        ("\\\\?\\UNC\\server\\share\\x.md", True),
        ("\\\\localhost\\C$\\x.md", True),
    ],
)
def test_windows_path_problem_is_a_pure_function_over_the_path(raw: str, expected: bool) -> None:
    assert _windows_path_problem(raw) is expected


@pytest.mark.skipif(os.name != "nt", reason="the spelling check only runs on Windows")
def test_a_stream_name_is_refused_even_in_a_tainted_session(roots: FenceRoots) -> None:
    target = roots.vault / "CLAUDE.local.md::$DATA"
    assert fence_reason("Write", _write(target), roots, tainted=True) == MSG_SPELLING


@pytest.mark.skipif(os.name != "nt", reason="the spelling check only runs on Windows")
def test_a_trailing_dot_file_is_refused_even_in_a_tainted_session(roots: FenceRoots) -> None:
    target = roots.vault / "kanban" / "CLAUDE.md."
    assert fence_reason("Write", _write(target), roots, tainted=True) == MSG_SPELLING


@pytest.mark.skipif(os.name != "nt", reason="the spelling check only runs on Windows")
def test_a_trailing_dot_folder_is_refused_even_untainted(roots: FenceRoots) -> None:
    target = roots.vault / "bot-memory." / "x.md"
    assert fence_reason("Write", _write(target), roots, tainted=False) == MSG_SPELLING


@pytest.mark.skipif(os.name != "nt", reason="the spelling check only runs on Windows")
def test_an_ordinary_note_write_still_passes_on_windows(roots: FenceRoots) -> None:
    assert fence_reason("Write", _write(roots.vault / "notes" / "a.md"), roots, tainted=True) is (
        None
    )


@pytest.mark.skipif(os.name != "nt", reason="the spelling check only runs on Windows")
def test_a_backslash_backslash_question_mark_path_into_memory_is_refused_untainted(
    roots: FenceRoots,
) -> None:
    target = "\\\\?\\" + str(roots.vault / "memory" / "x.md")
    assert fence_reason("Write", _write(target), roots, tainted=False) == MSG_SPELLING


@pytest.mark.skipif(os.name != "nt", reason="the spelling check only runs on Windows")
def test_a_backslash_backslash_question_mark_dotdot_path_into_memory_is_refused_untainted(
    roots: FenceRoots,
) -> None:
    target = "\\\\?\\" + str(roots.vault / "notes" / ".." / "memory" / "x.md")
    assert fence_reason("Write", _write(target), roots, tainted=False) == MSG_SPELLING


class _Taint:
    def __init__(self) -> None:
        self.stored: list[str] = []
        self.fail = False

    def tainted(self) -> bool:
        if self.fail:
            raise OSError("store")
        return bool(self.stored)

    def mark(self, source: str) -> None:
        if self.fail:
            raise OSError("store")
        self.stored.append(source)


def _input(tool: str, tool_input: dict[str, Any]) -> HookInput:
    return cast(
        HookInput,
        {
            "hook_event_name": "PreToolUse",
            "tool_name": tool,
            "tool_input": tool_input,
            "tool_use_id": "toolu_1",
            "session_id": "s",
            "transcript_path": "t",
            "cwd": ".",
        },
    )


_CONTEXT = cast(HookContext, {"signal": None})
NOTHING_OFF = McpOff(all=False, names=frozenset())


def _fence(
    roots: FenceRoots,
    taint: _Taint,
    *,
    mcp_off: Callable[[], McpOff] = lambda: NOTHING_OFF,
    own: frozenset[str] = frozenset(),
) -> WriteFence:
    return WriteFence(roots, tainted=taint.tainted, mark=taint.mark, mcp_off=mcp_off, own=own)


def _decision(output: object) -> dict[str, Any]:
    return cast(dict[str, Any], output)["hookSpecificOutput"]


async def test_the_hooks_record_taint_first_then_fence_on_it(roots: FenceRoots) -> None:
    taint = _Taint()
    fence = _fence(roots, taint)
    hooks = fence.hooks()["PreToolUse"]
    assert [m.matcher for m in hooks] == [
        bot_fence.TAINT_MATCHER,
        bot_fence.WRITE_MATCHER,
        bot_fence.MCP_MATCHER,
        bot_fence.GUARD_MATCHER,
    ]
    assert hooks[2].hooks == [fence.gate]
    assert hooks[3].hooks == [fence.guard]

    skill = _write(roots.vault / ".claude" / "skills" / "x" / "SKILL.md")
    assert await fence.fence(_input("Write", skill), "t1", _CONTEXT) == {}
    assert await fence.observe(_input("WebFetch", {"url": "https://x"}), "t2", _CONTEXT) == {}
    assert taint.stored == ["web"]
    denied = _decision(await fence.fence(_input("Write", skill), "t3", _CONTEXT))
    assert denied == {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": MSG_TAINTED,
    }


async def test_observe_stores_a_source_only_the_first_time_it_is_seen(roots: FenceRoots) -> None:
    taint = _Taint()
    fence = _fence(roots, taint)
    assert await fence.observe(_input("WebFetch", {"url": "https://x"}), "t1", _CONTEXT) == {}
    assert await fence.observe(_input("WebFetch", {"url": "https://y"}), "t2", _CONTEXT) == {}
    assert taint.stored == ["web"]
    assert await fence.gate(_input("mcp__x__y", {}), "t3", _CONTEXT) == {}
    assert taint.stored == ["web", "mcp"]
    assert await fence.gate(_input("mcp__x__z", {}), "t4", _CONTEXT) == {}
    assert taint.stored == ["web", "mcp"]


async def test_a_store_fault_keeps_the_taint_in_memory_and_refuses_writes(
    roots: FenceRoots,
) -> None:
    taint = _Taint()
    taint.fail = True
    fence = _fence(roots, taint)
    assert await fence.gate(_input("mcp__x__y", {}), "t1", _CONTEXT) == {}
    assert fence.is_tainted()  # held in this process though the store refused it
    fresh = _fence(roots, taint)
    note = _input("Write", _write(roots.vault / "notes" / "a.md"))
    denied = _decision(await fresh.fence(note, "t", _CONTEXT))
    assert denied["permissionDecisionReason"] == MSG_FAILED


def test_hooks_ride_only_a_bot_launch(tmp_path: Path) -> None:
    settings = tmp_path / "bot-memory-settings" / ("a" * 64 + ".json")
    hooks = WriteFence(
        FenceRoots(tmp_path, tmp_path, tmp_path / "m"),
        tainted=lambda: False,
        mark=lambda _s: None,
        mcp_off=lambda: NOTHING_OFF,
        own=frozenset(),
    ).hooks()
    sid = "6c1a4f2e-0d6b-4c8b-9b1e-2f3a4b5c6d7e"
    argv = build_argv(
        ["claude"],
        Launch(sid, bot_memory_settings=str(settings), hooks=hooks),
        mode="default",
        effort="low",
    )
    # No element of their own: the SDK names them in initialize.
    assert argv == build_argv(
        ["claude"], Launch(sid, bot_memory_settings=str(settings)), mode="default", effort="low"
    )
    with pytest.raises(ValueError, match="app hooks"):
        build_argv(["claude"], Launch(sid, hooks=hooks), mode="default", effort="low")
    assert "hooks" not in repr(Launch(sid, hooks=hooks))


CALENDAR = (
    "claude.ai Example Calendar"  # paired with its tool name in tests/fixtures/claude/fork.jsonl
)
CALENDAR_TOOL = "mcp__claude_ai_Example_Calendar__list_events"
ALL_OFF = McpOff(all=True, names=frozenset())


def _off(*names: str, every: bool = False) -> McpOff:
    return McpOff(all=every, names=frozenset(names))


@pytest.mark.parametrize("tool", ["mcp__x__y", "mcp__a__b__c", *RESOURCE_TOOLS])
def test_the_mcp_matcher_matches_every_mcp_tool_and_no_other(tool: str) -> None:
    assert re.fullmatch(bot_fence.MCP_MATCHER, tool) is not None
    assert re.fullmatch(bot_fence.MCP_MATCHER, "WebFetch") is None
    assert re.fullmatch(bot_fence.MCP_MATCHER, "Write") is None


def test_a_server_off_for_one_bot_is_refused_by_the_name_claude_code_gives_its_tools() -> None:
    assert mcp_gate_reason(CALENDAR_TOOL, {}, _off(CALENDAR), frozenset()) == msg_mcp_off(CALENDAR)
    assert mcp_gate_reason(CALENDAR_TOOL, {}, NOTHING_OFF, frozenset()) is None
    assert "'claude.ai Example Calendar'" in msg_mcp_off(CALENDAR)


def test_a_name_with_runs_of_punctuation_is_refused_in_both_spellings() -> None:
    off = _off("Acme.. Docs")
    for tool in ("mcp__Acme___Docs__search", "mcp__Acme_Docs__search"):
        assert mcp_gate_reason(tool, {}, off, frozenset()) == msg_mcp_off("Acme.. Docs")
    assert mcp_gate_reason("mcp__Acme_Docsx__search", {}, off, frozenset()) is None


@pytest.mark.parametrize(
    ("name", "tool"),
    [
        ("notes\U0001f4ddv2", "mcp__notes__v2__search"),
        ("a\U0001f600b", "mcp__a__b__search"),
        ("\U0001f4c5 calendar", "mcp_____calendar__t"),
    ],
    ids=["memo-inside", "face-inside", "calendar-first"],
)
def test_a_character_outside_the_bmp_counts_as_two_underscores_as_the_cli_writes_it(
    name: str, tool: str
) -> None:
    # Claude Code replaces per UTF-16 code unit, so an astral character is two underscores.
    assert mcp_gate_reason(tool, {}, _off(name), frozenset()) == msg_mcp_off(name)
    assert mcp_gate_reason(tool, {}, NOTHING_OFF, frozenset()) is None


def test_reading_a_resource_of_an_off_server_with_an_astral_name_is_refused() -> None:
    name = "notes\U0001f4ddv2"
    read = {"server": name, "uri": "u"}
    assert mcp_gate_reason("ReadMcpResourceDirTool", read, _off(name), frozenset()) == msg_mcp_off(
        name
    )


def test_an_off_name_that_prefixes_another_server_leaves_that_server_alone() -> None:
    off = _off("git")
    assert mcp_gate_reason("mcp__github__x", {}, off, frozenset()) is None
    assert mcp_gate_reason("mcp__git__x", {}, off, frozenset()) == msg_mcp_off("git")


def test_the_group_switch_refuses_every_server_but_the_sessions_own() -> None:
    own = frozenset({"viki_x"})
    assert mcp_gate_reason("mcp__viki_x__search", {}, ALL_OFF, own) is None
    # Not a prefix test: a Claude Code server named viki_y, or viki_xy, is not this session's.
    assert mcp_gate_reason("mcp__viki_y__search", {}, ALL_OFF, own) == MSG_MCP_ALL
    assert mcp_gate_reason("mcp__viki_xy__search", {}, ALL_OFF, own) == MSG_MCP_ALL
    assert mcp_gate_reason(CALENDAR_TOOL, {}, ALL_OFF, own) == MSG_MCP_ALL
    assert mcp_gate_reason(CALENDAR_TOOL, {}, _off(CALENDAR, every=True), own) == msg_mcp_off(
        CALENDAR
    )
    # Never gated, even when the owner's list names it.
    assert mcp_gate_reason("mcp__viki_x__search", {}, _off("viki_x", every=True), own) is None


@pytest.mark.parametrize(
    ("tool", "server"),
    [("mcp__viki_x__y__t", "viki_x  y"), ("mcp__viki_x___y", "viki_x.")],
    ids=["double-underscore-server", "trailing-underscore-server"],
)
def test_a_claude_code_server_confusable_with_an_own_server_is_not_taken_as_own(
    tool: str, server: str
) -> None:
    own = frozenset({"viki_x"})
    assert mcp_gate_reason(tool, {}, ALL_OFF, own) == MSG_MCP_ALL
    assert mcp_gate_reason(tool, {}, _off(server), own) == msg_mcp_off(server)
    assert mcp_gate_reason(tool, {}, NOTHING_OFF, own) is None
    for off in (NOTHING_OFF, _off(server), ALL_OFF, _off("viki_x", every=True)):
        assert mcp_gate_reason("mcp__viki_x__list", {}, off, own) is None


def test_an_own_name_holding_a_double_underscore_is_refused_only_under_the_group_switch() -> None:
    own = frozenset({"viki_a__b"})
    assert mcp_gate_reason("mcp__viki_a__b__t", {}, ALL_OFF, own) == MSG_MCP_ALL
    assert mcp_gate_reason("mcp__viki_a__b__t", {}, NOTHING_OFF, own) is None


def test_reading_a_resource_follows_its_servers_switch() -> None:
    read = "ReadMcpResourceTool"
    off = _off(CALENDAR)
    assert mcp_gate_reason(read, {"server": CALENDAR, "uri": "u"}, off, frozenset()) == (
        msg_mcp_off(CALENDAR)
    )
    assert mcp_gate_reason(read, {"server": "notes", "uri": "u"}, off, frozenset()) is None
    assert mcp_gate_reason(read, {"uri": "u"}, off, frozenset()) == MSG_MCP_NAME_SERVER
    assert mcp_gate_reason(read, {"uri": "u"}, NOTHING_OFF, frozenset()) is None
    assert mcp_gate_reason(read, {"server": "notes"}, ALL_OFF, frozenset()) == MSG_MCP_ALL
    assert mcp_gate_reason(read, {"server": "viki_x"}, ALL_OFF, frozenset({"viki_x"})) is None


@pytest.mark.parametrize(
    ("tool_input", "off", "expected"),
    [
        ({}, NOTHING_OFF, None),
        ({}, _off(CALENDAR), MSG_MCP_NAME_SERVER),
        ({}, ALL_OFF, MSG_MCP_NAME_SERVER),
        ({"server": ""}, _off(CALENDAR), MSG_MCP_NAME_SERVER),
        ({"server": CALENDAR}, NOTHING_OFF, None),
        ({"server": CALENDAR}, _off(CALENDAR), msg_mcp_off(CALENDAR)),
        ({"server": "notes"}, _off(CALENDAR), None),
        ({"server": "notes"}, ALL_OFF, MSG_MCP_ALL),
        ({"server": "viki_x"}, ALL_OFF, None),
    ],
    ids=["none-off", "one-off", "all-off", "empty-server", "on", "off", "other", "group", "own"],
)
def test_listing_resources_must_name_its_server_while_anything_is_off(
    tool_input: dict[str, Any], off: McpOff, expected: str | None
) -> None:
    own = frozenset({"viki_x"})
    assert mcp_gate_reason("ListMcpResourcesTool", tool_input, off, own) == expected


@pytest.mark.parametrize("tool_input", [None, "server", ["x"], {"server": 3}])
def test_a_resource_call_the_gate_cannot_parse_is_refused_while_anything_is_off(
    tool_input: object,
) -> None:
    for tool in RESOURCE_TOOLS:
        assert mcp_gate_reason(tool, tool_input, _off(CALENDAR), frozenset()) == MSG_MCP_FAILED
        assert mcp_gate_reason(tool, tool_input, NOTHING_OFF, frozenset()) is None


def test_a_server_tool_is_judged_by_its_name_whatever_its_input() -> None:
    assert mcp_gate_reason(CALENDAR_TOOL, None, _off(CALENDAR), frozenset()) == msg_mcp_off(
        CALENDAR
    )
    assert mcp_gate_reason("mcp__notes__x", "text", _off(CALENDAR), frozenset()) is None


@pytest.mark.parametrize("tool", ["mcp__", "mcp__x", "mcp__x__", "mcp____x"])
def test_an_mcp_tool_name_the_gate_cannot_parse_is_refused_while_anything_is_off(
    tool: str,
) -> None:
    assert mcp_gate_reason(tool, {}, _off(CALENDAR), frozenset()) == MSG_MCP_FAILED
    assert mcp_gate_reason(tool, {}, NOTHING_OFF, frozenset()) is None


@pytest.mark.parametrize("tool", [None, 3, "Read", "WebFetch", "Write"])
def test_a_call_that_is_not_an_mcp_call_passes(tool: object) -> None:
    assert mcp_gate_reason(tool, {"server": CALENDAR}, _off(CALENDAR, every=True), frozenset()) is (
        None
    )


class _Reader:
    """Answers the given outcomes in turn, the last one for every later read."""

    def __init__(self, *outcomes: McpOff | Exception) -> None:
        self.outcomes = list(outcomes)
        self.reads = 0

    def __call__(self) -> McpOff:
        outcome = self.outcomes[min(self.reads, len(self.outcomes) - 1)]
        self.reads += 1
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def _is_deny_or_nothing(output: object) -> bool:
    if output == {}:
        return True
    decision = _decision(output)
    return (
        set(cast(dict[str, Any], output)) == {"hookSpecificOutput"}
        and set(decision)
        == {
            "hookEventName",
            "permissionDecision",
            "permissionDecisionReason",
        }
        and decision["permissionDecision"] == "deny"
    )


async def test_the_gate_refuses_only_the_bot_that_turned_a_server_off(roots: FenceRoots) -> None:
    bot_a = _fence(roots, _Taint(), mcp_off=lambda: _off(CALENDAR), own=frozenset({"viki_x"}))
    bot_b = _fence(roots, _Taint(), mcp_off=lambda: NOTHING_OFF)
    call = _input(CALENDAR_TOOL, {})
    assert _decision(await bot_a.gate(call, "t", _CONTEXT)) == {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": msg_mcp_off(CALENDAR),
    }
    assert await bot_b.gate(call, "t", _CONTEXT) == {}
    assert await bot_a.gate(_input("mcp__viki_x__search", {}), "t", _CONTEXT) == {}


async def test_the_gate_reads_the_switches_at_every_call(roots: FenceRoots) -> None:
    reader = _Reader(NOTHING_OFF, _off(CALENDAR), NOTHING_OFF)
    fence = _fence(roots, _Taint(), mcp_off=reader)
    call = _input(CALENDAR_TOOL, {})
    assert await fence.gate(call, "t1", _CONTEXT) == {}
    assert _decision(await fence.gate(call, "t2", _CONTEXT))["permissionDecision"] == "deny"
    assert await fence.gate(call, "t3", _CONTEXT) == {}
    assert reader.reads == 3


async def test_the_gate_answers_only_nothing_or_a_deny(roots: FenceRoots) -> None:
    calls = [
        _input(CALENDAR_TOOL, {}),
        _input("mcp__notes__x", {}),
        _input("mcp__viki_x__y", {}),
        _input("ListMcpResourcesTool", {}),
        _input("ReadMcpResourceTool", {"server": "notes"}),
        _input("mcp__x", {}),
    ]
    for off in (NOTHING_OFF, _off(CALENDAR), ALL_OFF):
        fence = _fence(roots, _Taint(), mcp_off=lambda off=off: off, own=frozenset({"viki_x"}))
        for call in calls:
            assert _is_deny_or_nothing(await fence.gate(call, "t", _CONTEXT))


async def test_a_busy_store_gets_three_reads_before_the_gate_refuses(roots: FenceRoots) -> None:
    busy = SettingsError("busy")
    reader = _Reader(busy, busy, NOTHING_OFF)
    fence = _fence(roots, _Taint(), mcp_off=reader)
    assert await fence.gate(_input(CALENDAR_TOOL, {}), "t", _CONTEXT) == {}
    assert reader.reads == 3

    reader = _Reader(busy, busy, busy, NOTHING_OFF)
    fence = _fence(roots, _Taint(), mcp_off=reader)
    denied = _decision(await fence.gate(_input(CALENDAR_TOOL, {}), "t", _CONTEXT))
    assert denied["permissionDecisionReason"] == MSG_MCP_FAILED
    assert reader.reads == 3


async def test_any_reader_exception_refuses_but_never_the_sessions_own_servers(
    roots: FenceRoots,
) -> None:
    reader = _Reader(RuntimeError("corrupt"))
    fence = _fence(roots, _Taint(), mcp_off=reader, own=frozenset({"viki_x"}))
    denied = _decision(await fence.gate(_input("mcp__notes__x", {}), "t", _CONTEXT))
    assert denied["permissionDecisionReason"] == MSG_MCP_FAILED
    reads = reader.reads
    assert await fence.gate(_input("mcp__viki_x__y", {}), "t", _CONTEXT) == {}
    assert reader.reads == reads


async def test_a_call_the_gate_refuses_marks_nothing(roots: FenceRoots) -> None:
    taint = _Taint()
    fence = _fence(roots, taint, mcp_off=lambda: _off(CALENDAR))
    assert _decision(await fence.gate(_input(CALENDAR_TOOL, {}), "t1", _CONTEXT))
    assert _decision(await fence.gate(_input("ListMcpResourcesTool", {}), "t2", _CONTEXT))
    assert taint.stored == [] and not fence.is_tainted()


async def test_an_allowed_call_is_marked_before_the_gate_answers_after_one_read(
    roots: FenceRoots,
) -> None:
    taint = _Taint()
    reader = _Reader(_off(CALENDAR))
    fence = _fence(roots, taint, mcp_off=reader)
    # Stored by the time the gate's own await returns, so before Claude Code runs the call.
    assert await fence.gate(_input("mcp__notes__x", {}), "t", _CONTEXT) == {}
    assert taint.stored == ["mcp"] and reader.reads == 1


async def test_an_own_call_is_marked_and_reads_nothing(roots: FenceRoots) -> None:
    taint = _Taint()
    reader = _Reader(RuntimeError("never read"))
    fence = _fence(roots, taint, mcp_off=reader, own=frozenset({"viki_x"}))
    assert await fence.gate(_input("mcp__viki_x__search", {}), "t", _CONTEXT) == {}
    assert taint.stored == ["mcp"] and reader.reads == 0


async def test_three_failed_reads_refuse_and_mark_nothing(roots: FenceRoots) -> None:
    taint = _Taint()
    busy = SettingsError("busy")
    fence = _fence(roots, taint, mcp_off=_Reader(busy, busy, busy, NOTHING_OFF))
    denied = _decision(await fence.gate(_input(CALENDAR_TOOL, {}), "t", _CONTEXT))
    assert denied["permissionDecisionReason"] == MSG_MCP_FAILED
    assert taint.stored == [] and not fence.is_tainted()


async def test_two_failed_reads_then_a_value_let_the_call_through_and_mark_it(
    roots: FenceRoots,
) -> None:
    taint = _Taint()
    busy = SettingsError("busy")
    fence = _fence(roots, taint, mcp_off=_Reader(busy, busy, NOTHING_OFF))
    assert await fence.gate(_input(CALENDAR_TOOL, {}), "t", _CONTEXT) == {}
    assert taint.stored == ["mcp"]


async def test_web_calls_still_taint_through_observe(roots: FenceRoots) -> None:
    taint = _Taint()
    reader = _Reader(NOTHING_OFF)
    fence = _fence(roots, taint, mcp_off=reader)
    assert await fence.observe(_input("WebSearch", {"query": "q"}), "t1", _CONTEXT) == {}
    assert taint.stored == ["web"] and reader.reads == 0
    # MCP calls reach the gate and the guard: the taint hook's matcher no longer names them.
    hooks = fence.hooks()["PreToolUse"]
    routed = [m.hooks for m in hooks if re.fullmatch(cast(str, m.matcher), CALENDAR_TOOL)]
    assert routed == [[fence.gate], [fence.guard]]


async def test_a_tainted_session_still_has_its_mcp_calls_gated(roots: FenceRoots) -> None:
    taint = _Taint()
    taint.stored.append("web")  # tainted as stored, before this process
    fence = _fence(roots, taint, mcp_off=lambda: _off(CALENDAR))
    assert fence.is_tainted()
    assert await fence.gate(_input("mcp__notes__x", {}), "t1", _CONTEXT) == {}
    denied = _decision(await fence.gate(_input(CALENDAR_TOOL, {}), "t2", _CONTEXT))
    assert denied["permissionDecisionReason"] == msg_mcp_off(CALENDAR)


def _denied_with(reason: str) -> dict[str, Any]:
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }


def test_the_guard_matcher_is_the_regex_that_matches_every_tool_name() -> None:
    # Claude Code 2.1.332 treats an empty matcher, `*` and `.*` as "every tool" (its hook
    # registration) and tests any other matcher as a regular expression against the tool name,
    # where `.*` matches every name. `.*` is also a valid Python regex, so the routing tests here
    # read it as Claude Code does.
    assert bot_fence.GUARD_MATCHER == ".*"
    for tool in ("Bash", "PowerShell", "Monitor", "mcp__x__run", "mcp__a_b__c__d", "Zz9_new-Tool"):
        assert re.fullmatch(bot_fence.GUARD_MATCHER, tool) is not None


@pytest.mark.parametrize("tool", ["Bash", "PowerShell", "Monitor", "mcp__x__run", "FutureShell"])
async def test_a_tool_with_an_unusual_name_reaches_the_guard_and_is_denied_for_git_push(
    roots: FenceRoots, tool: str
) -> None:
    fence = _fence(roots, _Taint())
    call = _input(tool, {"command": "git push origin main"})
    routed = [
        hook
        for m in fence.hooks()["PreToolUse"]
        if re.fullmatch(cast(str, m.matcher), tool)
        for hook in m.hooks
    ]
    assert fence.guard in routed
    assert await fence.guard(call, "t", _CONTEXT) == _denied_with(MSG_PUSH)


async def test_the_guard_denies_push_github_writes_and_vault_places_with_fixed_texts(
    roots: FenceRoots,
) -> None:
    fence = _fence(roots, _Taint())
    memory = str(roots.vault / "memory" / "r.md")
    cases = [
        ("git push", MSG_PUSH),
        ("git -C wt push origin x", MSG_PUSH),
        ("gh pr create --fill", MSG_GITHUB),
        (f"cat {memory}", MSG_VAULT),
        (f"echo x > {roots.app_memory / 'w' / 'MEMORY.md'}", MSG_VAULT),
        (f"sqlite3 {roots.app_memory.parent / 'app.sqlite3'} .dump", MSG_DATA),
        ('GIT_EXTERNAL_DIFF="git push origin HEAD #" git diff', MSG_PUSH),
    ]
    for command, reason in cases:
        output = await fence.guard(_input("Bash", {"command": command}), "t", _CONTEXT)
        assert output == _denied_with(reason), command


# Security review round 1: the spellings that hid git or gh, each through the shell that runs it.
@pytest.mark.parametrize(
    ("command", "reason", "tools"),
    [
        ("git${IFS}push", MSG_PUSH, ("Bash",)),
        ("gi$()t push", MSG_PUSH, ("Bash", "PowerShell")),
        ("g${x}it push", MSG_PUSH, ("Bash", "PowerShell")),
        ("& ‘git’ push", MSG_PUSH, ("PowerShell",)),
        ("& “git” push", MSG_PUSH, ("PowerShell",)),
        ('& "g$()it" push', MSG_PUSH, ("PowerShell",)),
        ("g$@it push", MSG_PUSH, ("Bash",)),
        ("g%PATH:~0,0%it push", MSG_PUSH, ("Bash", "PowerShell")),
        ("g${x}h pr create", MSG_GITHUB, ("Bash", "PowerShell")),
        # Security re-check round 2: nesting, a backtick substitution, `${IFS}` beside another.
        ("gi$(echo $(true))t push", MSG_PUSH, ("Bash",)),
        ("gi`true`t push", MSG_PUSH, ("Bash",)),
        ("gi`:`t push", MSG_PUSH, ("Bash",)),
        ("git${IFS}p${x}ush", MSG_PUSH, ("Bash",)),
    ],
)
async def test_the_guard_sees_git_through_an_expansion_or_typographic_quotes(
    roots: FenceRoots, command: str, reason: str, tools: tuple[str, ...]
) -> None:
    fence = _fence(roots, _Taint())
    for tool in tools:
        output = await fence.guard(_input(tool, {"command": command}), "t", _CONTEXT)
        assert output == _denied_with(reason), (tool, command)


# Fresh review R4: an empty quoted option value. Bash passes it on (git reads an empty `-C` as
# "stay here"); Windows PowerShell 5.1 drops it, so the next word becomes the value.
@pytest.mark.parametrize(
    ("command", "reason", "tools"),
    [
        ('git -C "" push origin main', MSG_PUSH, ("Bash", "PowerShell")),
        ("git -C '' push origin main", MSG_PUSH, ("Bash", "PowerShell")),
        ("git -C $'' push origin main", MSG_PUSH, ("Bash",)),
        ('git --namespace "" push origin HEAD:x', MSG_PUSH, ("Bash", "PowerShell")),
        ('git -c "" push origin main', MSG_PUSH, ("Bash", "PowerShell")),
        ('git --git-dir "" push origin main', MSG_PUSH, ("Bash", "PowerShell")),
        ('git -C "" x push', MSG_PUSH, ("PowerShell", "Bash")),
        ('git -C "" status', None, ("Bash", "PowerShell")),
        ('git commit -m ""', None, ("Bash", "PowerShell")),
        ('echo "" && git status', None, ("Bash",)),
    ],
)
async def test_the_guard_reads_an_empty_quoted_word_both_ways(
    roots: FenceRoots, command: str, reason: str | None, tools: tuple[str, ...]
) -> None:
    fence = _fence(roots, _Taint())
    for tool in tools:
        output = await fence.guard(_input(tool, {"command": command}), "t", _CONTEXT)
        assert output == ({} if reason is None else _denied_with(reason)), (tool, command)


# Fresh review R5: the shell removes a redirection before git sees its words, so a redirection
# in git's option area must not stand in the subcommand's place.
@pytest.mark.parametrize(
    ("command", "reason", "tools"),
    [
        ("git >x push origin", MSG_PUSH, ("Bash", "PowerShell")),
        ("git -C a >x push origin", MSG_PUSH, ("Bash", "PowerShell")),
        ("git 2>x push", MSG_PUSH, ("Bash", "PowerShell")),
        ("git 2>&1 push", MSG_PUSH, ("Bash", "PowerShell")),
        ("git >>x push", MSG_PUSH, ("Bash", "PowerShell")),
        ("git <in push", MSG_PUSH, ("Bash",)),
        ("git &>x push", MSG_PUSH, ("Bash",)),
        ("git *>x push", MSG_PUSH, ("PowerShell",)),
        ("git 2>$null push", MSG_PUSH, ("PowerShell",)),
        ("cmd /c git >nul push", MSG_PUSH, ("Bash", "PowerShell")),
        ("cmd /c git 2>nul push", MSG_PUSH, ("Bash", "PowerShell")),
        ('git -C "" >x push', MSG_PUSH, ("Bash", "PowerShell")),
        ("git -c a=b 2>/dev/null push", MSG_PUSH, ("Bash",)),
        ("gh 2>x pr create", MSG_GITHUB, ("Bash", "PowerShell")),
        ("gh >x api -X POST y", MSG_GITHUB, ("Bash", "PowerShell")),
        ("git status >x", None, ("Bash", "PowerShell")),
        ("git log --oneline >log.txt 2>&1", None, ("Bash", "PowerShell")),
        ("git diff > a.patch", None, ("Bash", "PowerShell")),
        ("git commit -m x 2>&1 | tail -3", None, ("Bash",)),
        ("gh pr view 1 >x", None, ("Bash", "PowerShell")),
        ("git rev-parse HEAD 2>/dev/null", None, ("Bash",)),
        ("git rev-parse HEAD 2>$null", None, ("PowerShell",)),
    ],
)
async def test_the_guard_skips_a_redirection_in_the_option_area(
    roots: FenceRoots, command: str, reason: str | None, tools: tuple[str, ...]
) -> None:
    fence = _fence(roots, _Taint())
    for tool in tools:
        output = await fence.guard(_input(tool, {"command": command}), "t", _CONTEXT)
        assert output == ({} if reason is None else _denied_with(reason)), (tool, command)


async def test_the_guard_reads_typographic_quotes_around_a_vault_place(roots: FenceRoots) -> None:
    fence = _fence(roots, _Taint())
    call = cast(dict[str, Any], _input("PowerShell", {"command": "Set-Content ‘memory/a.md’ x"}))
    call["cwd"] = str(roots.vault)
    assert await fence.guard(cast(HookInput, call), "t", _CONTEXT) == _denied_with(MSG_VAULT)


async def test_the_guard_refuses_a_check_that_outlasts_its_deadline(
    roots: FenceRoots, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = threading.Event()

    def slow(command: str) -> str | None:
        release.wait(10)
        return None

    monkeypatch.setattr(bot_fence, "push_reason", slow)
    monkeypatch.setattr(bot_fence, "GUARD_DEADLINE_S", 0.05)
    fence = _fence(roots, _Taint())
    started = time.perf_counter()
    try:
        output = await fence.guard(_input("Bash", {"command": "git status"}), "t", _CONTEXT)
    finally:
        release.set()
    assert output == _denied_with(MSG_GUARD_FAILED)
    assert time.perf_counter() - started < 5


async def test_the_guard_checks_off_the_event_loop(
    roots: FenceRoots, monkeypatch: pytest.MonkeyPatch
) -> None:
    loop_thread = threading.get_ident()
    seen: list[int] = []

    def check(command: str) -> str | None:
        seen.append(threading.get_ident())
        return None

    monkeypatch.setattr(bot_fence, "push_reason", check)
    fence = _fence(roots, _Taint())
    assert await fence.guard(_input("Bash", {"command": "git status"}), "t", _CONTEXT) == {}
    assert seen and seen[0] != loop_thread


async def test_the_guard_reads_the_hook_cwd_for_a_relative_vault_place(roots: FenceRoots) -> None:
    fence = _fence(roots, _Taint())
    call = cast(dict[str, Any], _input("Bash", {"command": "cat memory/r.md"}))
    call["cwd"] = str(roots.vault)
    assert await fence.guard(cast(HookInput, call), "t", _CONTEXT) == _denied_with(MSG_VAULT)
    call["cwd"] = str(roots.vault.parent / "elsewhere")
    assert await fence.guard(cast(HookInput, call), "t", _CONTEXT) == {}


@pytest.mark.parametrize(
    ("tool", "tool_input"),
    [
        ("Bash", {"command": "git status"}),
        ("Bash", {"command": "gh pr view 5"}),
        ("Bash", {"command": "cat {}/notes/a.md"}),
        ("Bash", {"command": "cat {}/../data/session-tmp/ab12cd34/a.txt"}),
        ("Read", {"file_path": "memory/r.md"}),
        ("mcp__x__run", {"query": "git push"}),
        ("Bash", {"command": 3}),
        ("Bash", {"command": ["git", "push"]}),
        ("Bash", {}),
        ("Bash", None),
        ("Bash", "git push"),
    ],
)
async def test_the_guard_says_nothing_for_a_safe_command_or_a_call_with_no_command(
    roots: FenceRoots, tool: str, tool_input: Any
) -> None:
    fence = _fence(roots, _Taint())
    if isinstance(tool_input, dict) and isinstance(tool_input.get("command"), str):
        tool_input = {"command": tool_input["command"].replace("{}", str(roots.vault))}
    assert await fence.guard(_input(tool, tool_input), "t", _CONTEXT) == {}


async def test_the_guard_refuses_when_it_cannot_check(
    roots: FenceRoots, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(command: str) -> str | None:
        raise RuntimeError("boom")

    monkeypatch.setattr(bot_fence, "push_reason", broken)
    fence = _fence(roots, _Taint())
    output = await fence.guard(_input("Bash", {"command": "git status"}), "t", _CONTEXT)
    assert output == _denied_with(MSG_GUARD_FAILED)
    assert await fence.check_command("git status", str(roots.cwd)) == MSG_GUARD_FAILED


async def test_the_guard_refuses_when_the_vault_check_cannot_run(
    roots: FenceRoots, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(command: str, roots: FenceRoots, cwd: str | None) -> str | None:
        raise RuntimeError("boom")

    monkeypatch.setattr(bot_fence, "vault_reason", broken)
    fence = _fence(roots, _Taint())
    output = await fence.guard(_input("PowerShell", {"command": "dir"}), "t", _CONTEXT)
    assert output == _denied_with(MSG_GUARD_FAILED)


@pytest.fixture
def worker_roots(tmp_path: Path) -> FenceRoots:
    vault, tree = tmp_path / "vault", tmp_path / "work" / "proj" / "tree1"
    for folder in (
        vault / ".claude",
        vault / "system" / "memory",
        tree / "src",
        tmp_path / "other",
    ):
        folder.mkdir(parents=True)
    return FenceRoots(cwd=tree, vault=vault, app_memory=tmp_path / "data" / "bot-memory")


def _worker_input(roots: FenceRoots, tool: str, tool_input: dict[str, Any]) -> HookInput:
    call = {**cast(dict[str, Any], _input(tool, tool_input)), "cwd": str(roots.cwd)}
    return cast(HookInput, call)


async def _run_routed(fence: WriteFence, call: HookInput) -> list[object]:
    """Every worker hook Claude Code would run for this call, in order, and their answers."""
    tool = cast(dict[str, Any], call)["tool_name"]
    return [
        await hook(call, "t", _CONTEXT)
        for m in fence.worker_hooks()["PreToolUse"]
        if re.fullmatch(cast(str, m.matcher), tool)
        for hook in m.hooks
    ]


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
def test_a_worker_writes_only_in_its_tree_and_the_session_temp_folders(
    worker_roots: FenceRoots, tool: str
) -> None:
    roots, tree, vault = worker_roots, worker_roots.cwd, worker_roots.vault
    base = vault.parent
    data = roots.app_memory.parent
    key = "notebook_path" if tool == "NotebookEdit" else "file_path"
    # `home` stands in for the user's home folder: its `.claude` is the user's Claude Code.
    refused = {
        vault / "AGENTS.md": MSG_WORKER_WRITE,
        vault / ".claude" / "settings.json": MSG_WORKER_WRITE,
        vault / "system" / "memory" / "lessons.md": MSG_WORKER_WRITE,
        vault / "30-knowledge" / "n.md": MSG_WORKER_WRITE,
        base / "home" / ".claude" / "settings.json": MSG_WORKER_WRITE,
        base / "other" / "main.py": MSG_WORKER_WRITE,
        tree.parent / "tree2" / "x.py": MSG_WORKER_WRITE,
        tree / ".." / "tree2" / "x.py": MSG_WORKER_WRITE,
        vault / "memory" / "x.md": MSG_RECORDS,
        data / "app.sqlite3": MSG_DATA_WRITE,
    }
    allowed = [
        tree / "AGENTS.md",
        tree / "CLAUDE.md",
        tree / ".claude" / "settings.json",
        tree / "src" / "x.py",
        "src/y.py",
        data / SESSION_TMP / "a1" / "f.txt",
    ]
    for tainted in (False, True):
        for path, reason in refused.items():
            got = fence_reason(tool, {key: str(path)}, roots, tainted=tainted, worker=True)
            assert got == reason, path
        for path in allowed:
            got = fence_reason(tool, {key: str(path)}, roots, tainted=tainted, worker=True)
            assert got is None, path


def test_a_worker_also_writes_in_the_folders_of_the_chat_that_handed_it_work(
    worker_roots: FenceRoots,
) -> None:
    base = worker_roots.vault.parent
    other = base / "other"
    (other / ".git").mkdir()
    roots = replace(worker_roots, beside=(other,))
    for path, reason in {
        other / "main.py": None,
        other / "docs" / "guide.md": None,
        roots.cwd / "src" / "x.py": None,
        other / ".git" / "config": MSG_WORKER_GIT,
        other / ".." / "third" / "x.py": MSG_WORKER_WRITE,
        base / "other2" / "x.py": MSG_WORKER_WRITE,
        roots.vault / "30-knowledge" / "n.md": MSG_WORKER_WRITE,
    }.items():
        for tainted in (False, True):
            got = fence_reason("Write", _write(path), roots, tainted=tainted, worker=True)
            assert got == reason, path


def test_a_bot_fence_keeps_its_own_rules(worker_roots: FenceRoots) -> None:
    # The worker rule is the worker's alone: a Bot with the same roots writes another project.
    other = worker_roots.vault.parent / "other" / "main.py"
    assert fence_reason("Write", _write(other), worker_roots, tainted=False) is None


async def test_worker_hooks_are_the_fence_the_all_off_gate_and_the_guard(
    worker_roots: FenceRoots,
) -> None:
    fence = WriteFence.for_worker(worker_roots)
    hooks = fence.worker_hooks()["PreToolUse"]
    assert [m.matcher for m in hooks] == [
        bot_fence.WRITE_MATCHER,
        bot_fence.MCP_MATCHER,
        bot_fence.GUARD_MATCHER,
    ]
    assert [m.hooks for m in hooks] == [[fence.fence], [fence.gate], [fence.guard]]
    assert not fence.is_tainted()
    with pytest.raises(ValueError, match="worker"):
        fence.hooks()
    with pytest.raises(ValueError, match="worker"):
        _fence(worker_roots, _Taint()).worker_hooks()


@pytest.mark.parametrize(
    ("tool", "tool_input"),
    [
        ("mcp__github__merge_pull_request", {"owner": "o", "repo": "r", "pull_number": 12}),
        ("mcp__github__create_pull_request", {"owner": "o", "repo": "r", "title": "t"}),
        ("mcp__viki_x__run", {}),
        ("ListMcpResourcesTool", {}),
        ("ReadMcpResourceTool", {"server": "github", "uri": "x"}),
    ],
)
async def test_the_worker_hooks_refuse_every_mcp_call(
    worker_roots: FenceRoots, tool: str, tool_input: dict[str, Any]
) -> None:
    fence = WriteFence.for_worker(worker_roots)
    answers = await _run_routed(fence, _worker_input(worker_roots, tool, tool_input))
    assert [a for a in answers if a != {}] == [_denied_with(MSG_WORKER_MCP)]


@pytest.mark.parametrize(
    ("tool", "command", "bots"),
    [
        ("Bash", "git push", MSG_PUSH),
        ("Bash", "git push origin HEAD", MSG_PUSH),
        ("Bash", "gh pr merge 12 --squash", MSG_GITHUB),
        ("PowerShell", "gh pr create --fill", MSG_GITHUB),
    ],
)
async def test_a_worker_may_push_and_change_github_and_a_bot_may_not(
    worker_roots: FenceRoots, tool: str, command: str, bots: str
) -> None:
    worker = WriteFence.for_worker(worker_roots)
    call = _worker_input(worker_roots, tool, {"command": command})
    assert all(answer == {} for answer in await _run_routed(worker, call))
    bot = _fence(worker_roots, _Taint())
    assert await bot.guard(call, "t", _CONTEXT) == _denied_with(bots)
    # The kept places stay refused, in a command that pushes too.
    kept = f'git push && echo x > "{(worker_roots.vault / "memory" / "a.md").as_posix()}"'
    call = _worker_input(worker_roots, tool, {"command": kept})
    assert await worker.guard(call, "t", _CONTEXT) == _denied_with(MSG_VAULT)


async def test_the_worker_hooks_fence_writes_outside_the_tree(worker_roots: FenceRoots) -> None:
    fence = WriteFence.for_worker(worker_roots)
    vault, tree = worker_roots.vault, worker_roots.cwd
    for target in (vault / "AGENTS.md", vault / ".claude" / "settings.json"):
        call = _worker_input(worker_roots, "Write", _write(target))
        assert await _run_routed(fence, call) == [_denied_with(MSG_WORKER_WRITE), {}]
    for target in (tree / "AGENTS.md", tree / ".claude" / "settings.json", tree / "src" / "a.py"):
        call = _worker_input(worker_roots, "Edit", _write(target))
        assert await _run_routed(fence, call) == [{}, {}]


# --- a worker's Git files (E3 fix round 5): Git config and hooks it wrote would run with VIKI's
# key when VIKI runs Git there, so its file tools leave every `.git` in its tree alone


def _git_tree(roots: FenceRoots) -> Path:
    """The worktree with a linked worktree's `.git` pointer file and a nested repository."""
    tree = roots.cwd
    (tree / ".git").write_text("gitdir: ../../.git/worktrees/tree1\n", encoding="utf-8")
    (tree / "sub" / ".git" / "hooks").mkdir(parents=True)
    return tree


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
def test_a_worker_cannot_write_a_git_file_in_its_tree(worker_roots: FenceRoots, tool: str) -> None:
    tree = _git_tree(worker_roots)
    key = "notebook_path" if tool == "NotebookEdit" else "file_path"
    refused = [
        tree / ".git",
        tree / ".GIT",
        tree / ".Git" / "config",
        tree / "sub" / ".git" / "config",
        tree / "sub" / ".git" / "hooks" / "pre-push",
        tree / "src" / ".." / ".git",
        ".git",
        "sub/.git/config",
        "sub\\.GIT\\hooks\\pre-push",
    ]
    allowed = [
        tree / ".gitignore",
        tree / ".gitattributes",
        tree / ".github" / "x.yml",
        tree / "sub" / ".gitmodules",
        tree / "src" / "git.py",
        tree / "src" / "a.git.md",
        tree / "src" / ".git-blame-ignore-revs",
    ]
    for tainted in (False, True):
        for path in refused:
            got = fence_reason(tool, {key: str(path)}, worker_roots, tainted=tainted, worker=True)
            assert got == MSG_WORKER_GIT, path
        for path in allowed:
            got = fence_reason(tool, {key: str(path)}, worker_roots, tainted=tainted, worker=True)
            assert got is None, path
    # A Bot is outside this rule: its card copies are its own.
    for path in (tree / ".git", tree / "sub" / ".git" / "config"):
        assert fence_reason(tool, {key: str(path)}, worker_roots, tainted=False) is None


async def test_the_worker_hooks_refuse_a_write_or_edit_to_the_trees_git(
    worker_roots: FenceRoots,
) -> None:
    tree = _git_tree(worker_roots)
    fence = WriteFence.for_worker(worker_roots)
    for tool in ("Write", "Edit"):
        for target in (tree / ".git", tree / ".GIT", tree / "sub" / ".git" / "config"):
            call = _worker_input(worker_roots, tool, _write(target))
            assert await _run_routed(fence, call) == [_denied_with(MSG_WORKER_GIT), {}], target
        for target in (tree / ".gitignore", tree / ".github" / "x.yml"):
            call = _worker_input(worker_roots, tool, _write(target))
            assert await _run_routed(fence, call) == [{}, {}], target


def test_a_link_in_the_tree_to_a_git_folder_is_refused(worker_roots: FenceRoots) -> None:
    tree = _git_tree(worker_roots)
    _make_junction(tree / "plain", tree / "sub" / ".git")
    for tool in ("Write", "Edit"):
        for target in (tree / "plain" / "config", tree / "plain" / "hooks" / "pre-push"):
            got = fence_reason(tool, _write(target), worker_roots, tainted=False, worker=True)
            assert got == MSG_WORKER_GIT, target


@pytest.mark.skipif(os.name != "nt", reason="8.3 short names are a Windows spelling")
def test_a_short_name_for_a_git_folder_is_refused(worker_roots: FenceRoots) -> None:
    import ctypes

    tree = _git_tree(worker_roots)
    long = str(tree / "sub" / ".git")
    buffer = ctypes.create_unicode_buffer(1024)
    size = ctypes.windll.kernel32.GetShortPathNameW(long, buffer, len(buffer))  # type: ignore[attr-defined]
    short = buffer.value if size else ""
    if not short or Path(short).name.casefold() == ".git":
        pytest.skip("this volume makes no 8.3 names")
    for target in (Path(short) / "config", Path(short) / "hooks" / "pre-push"):
        got = fence_reason("Write", _write(target), worker_roots, tainted=False, worker=True)
        assert got == MSG_WORKER_GIT, target


async def test_the_worker_guard_keeps_the_vaults_places_and_leaves_the_trees_alone(
    worker_roots: FenceRoots,
) -> None:
    fence = WriteFence.for_worker(worker_roots)
    vault, tree = worker_roots.vault, worker_roots.cwd
    refused = f'echo x > "{(vault / "AGENTS.md").as_posix()}"'
    allowed = f'echo x > "{(tree / "AGENTS.md").as_posix()}"'
    call = _worker_input(worker_roots, "Bash", {"command": refused})
    assert await fence.guard(call, "t", _CONTEXT) == _denied_with(MSG_VAULT)
    call = _worker_input(worker_roots, "Bash", {"command": allowed})
    assert await fence.guard(call, "t", _CONTEXT) == {}


def test_worker_hooks_ride_a_worker_launch(worker_roots: FenceRoots) -> None:
    hooks = WriteFence.for_worker(worker_roots).worker_hooks()
    sid = "6c1a4f2e-0d6b-4c8b-9b1e-2f3a4b5c6d7e"
    worker = Launch(sid, cwd=worker_roots.cwd, hooks=hooks, worker=True)
    assert build_argv(["claude"], worker, mode="auto", effort="low") == build_argv(
        ["claude"], Launch(sid), mode="auto", effort="low"
    )


@pytest.fixture
def fake_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = tmp_path / "home"
    (home / ".claude").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    return home


def test_claude_code_homes_name_the_users_home_the_apps_and_each_account(
    tmp_path: Path, fake_home: Path
) -> None:
    moved, account = tmp_path / "moved-home", tmp_path / "accounts" / "work"
    assert claude_code_homes(fake_home / ".claude") == (
        fake_home / ".claude",
        fake_home / ".claude.json",
    )
    assert claude_code_homes(moved, [account, moved]) == (
        fake_home / ".claude",
        fake_home / ".claude.json",
        moved,
        account,
    )


@pytest.fixture
def home_roots(worker_roots: FenceRoots, fake_home: Path, tmp_path: Path) -> FenceRoots:
    homes = claude_code_homes(fake_home / ".claude", [tmp_path / "accounts" / "work"])
    return replace(worker_roots, claude_homes=homes)


def _bot_roots(roots: FenceRoots) -> FenceRoots:
    return replace(roots, cwd=roots.vault)


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
def test_claude_homes_are_refused_to_a_bot_and_a_worker_file_tool(
    home_roots: FenceRoots, fake_home: Path, tmp_path: Path, tool: str
) -> None:
    key = "notebook_path" if tool == "NotebookEdit" else "file_path"
    refused = [
        fake_home / ".claude" / "settings.json",
        fake_home / ".claude" / "hooks" / "x.ps1",
        fake_home / ".claude" / "CLAUDE.md",
        fake_home / ".claude.json",
        tmp_path / "accounts" / "work" / "settings.json",
    ]
    for path in refused:
        for tainted in (False, True):
            bot = fence_reason(tool, {key: str(path)}, _bot_roots(home_roots), tainted=tainted)
            got = fence_reason(tool, {key: str(path)}, home_roots, tainted=tainted, worker=True)
            assert (bot, got) == (MSG_CLAUDE_HOME_WRITE, MSG_CLAUDE_HOME_WRITE), path
    tree, vault = home_roots.cwd, home_roots.vault
    for path in (tree / ".claude" / "settings.json", tree / "AGENTS.md", tree / "src" / "a.py"):
        assert fence_reason(tool, {key: str(path)}, home_roots, tainted=False, worker=True) is None
    for path in (vault / "notes" / "a.md", fake_home / "notes.md", fake_home / ".claude.json.bak"):
        assert fence_reason(tool, {key: str(path)}, _bot_roots(home_roots), tainted=False) is None


def _make_junction(link: Path, target: Path) -> None:
    if sys.platform != "win32":
        link.symlink_to(target, target_is_directory=True)
        return
    done = winproc_run(
        ["cmd", "/c", "mklink", "/J", str(link), str(target)], cwd=str(link.parent), timeout=10.0
    )
    if done.returncode != 0:
        pytest.skip("this volume refuses junctions")


def _plan_homes(fake_home: Path, tmp_path: Path) -> list[Path]:
    return [fake_home / ".claude", tmp_path / "accounts" / "work"]


SID = "0b6f1c2e-5a3d-4e8f-9a7b-1c2d3e4f5a6b"
OTHER_SID = "9f8e7d6c-1a2b-4c3d-8e4f-5a6b7c8d9e0f"


def _plan_reason(
    tool: str,
    roots: FenceRoots,
    path: Path,
    *,
    tainted: bool = False,
    worker: bool = False,
    session_id: str | None = SID,
) -> str | None:
    """The fence's answer for a file tool aimed at `path`, as the Bot (`roots` with the vault as
    its cwd) or as a worker chat, for the session `session_id`."""
    args = {"notebook_path" if tool == "NotebookEdit" else "file_path": str(path)}
    return fence_reason(
        tool,
        args,
        roots if worker else _bot_roots(roots),
        tainted=tainted,
        worker=worker,
        session_id=session_id,
    )


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_a_bot_may_write_its_own_sessions_plan_file(
    home_roots: FenceRoots, fake_home: Path, tmp_path: Path, tool: str
) -> None:
    names = (
        f"x-of-{SID}.md",
        f"x-of-{SID.upper()}-agent-a1.md",
        f"fix-the-bug-of-{SID}-agent-a_b-2.md",
    )
    for home in _plan_homes(fake_home, tmp_path):
        for name in names:
            assert _plan_reason(tool, home_roots, home / "plans" / name) is None, name


@pytest.mark.parametrize("json_exists", [True, False])
@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_everything_else_in_a_claude_home_stays_refused_to_a_bot(
    home_roots: FenceRoots, fake_home: Path, tmp_path: Path, tool: str, json_exists: bool
) -> None:
    if json_exists:
        (fake_home / ".claude.json").write_text("{}", encoding="utf-8")
    refused: list[Path] = [
        fake_home / ".claude.json" / "plans" / f"x-of-{SID}.md",
        fake_home / ".claude.json" / "plans" / f"x-of-{SID}-agent-a1.md",
    ]
    for home in _plan_homes(fake_home, tmp_path):
        plans = home / "plans"
        refused += [
            plans / f"x-of-{OTHER_SID}.md",
            plans / f"x-of-{OTHER_SID}-agent-a1.md",
            plans / "x.md",
            plans / f"of-{SID}.md",
            plans / f"x-of-{SID}",
            plans / f"x-of-{SID}.md.bak",
            plans / f"x-of-{SID}x.md",
            plans / f"x-of-{SID}-agent-.md",
            plans / f"x-of-{SID}-agent-a1.md.bak",
            plans / "sub" / f"x-of-{SID}.md",
            plans / "sub" / "deep" / f"x-of-{SID}.md",
            plans,
            home / f"x-of-{SID}.md",
            home / "settings.json",
            home / "hooks" / "x.ps1",
            plans / ".." / f"x-of-{SID}.md",
            plans / ".." / "settings.json",
            home / "PLANS" / ".." / "hooks" / "x.ps1",
            plans / f"x-of-{SID}.md" / ".." / ".." / "settings.json",
        ]
    for path in refused:
        assert _plan_reason(tool, home_roots, path) == MSG_CLAUDE_HOME_WRITE, path


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_a_bot_with_no_session_id_or_a_session_id_off_the_uuid_shape_gets_no_plan_file(
    home_roots: FenceRoots, fake_home: Path, tool: str
) -> None:
    plans = fake_home / ".claude" / "plans"
    for sid in (None, "", "s", "x", "-"):
        for name in (f"x-of-{SID}.md", f"x-of-{sid}.md", "x-of-.md"):
            got = _plan_reason(tool, home_roots, plans / name, session_id=sid)
            assert got == MSG_CLAUDE_HOME_WRITE, (sid, name)


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_a_worker_gets_no_plan_file_in_a_claude_home(
    home_roots: FenceRoots, fake_home: Path, tmp_path: Path, tool: str
) -> None:
    for home in _plan_homes(fake_home, tmp_path):
        for name in (f"x-of-{SID}.md", f"x-of-{SID.upper()}-agent-a1.md", "x.md"):
            for tainted in (False, True):
                got = _plan_reason(
                    tool, home_roots, home / "plans" / name, tainted=tainted, worker=True
                )
                assert got == MSG_CLAUDE_HOME_WRITE, name


def test_a_notebook_and_a_tainted_bot_get_no_plan_file(
    home_roots: FenceRoots, fake_home: Path, tmp_path: Path
) -> None:
    for home in _plan_homes(fake_home, tmp_path):
        path = home / "plans" / f"x-of-{SID}.md"
        assert _plan_reason("NotebookEdit", home_roots, path) == MSG_CLAUDE_HOME_WRITE
        for tool in ("Write", "Edit", "MultiEdit"):
            assert _plan_reason(tool, home_roots, path, tainted=True) == MSG_CLAUDE_HOME_WRITE


def test_a_link_in_plans_that_leaves_plans_is_refused(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    home = fake_home / ".claude"
    (home / "plans").mkdir()
    _make_junction(home / "plans" / "back", home)
    for rel in (f"back/x-of-{SID}.md", "back/settings.json", "back/hooks/x.ps1"):
        got = _plan_reason("Write", home_roots, home / "plans" / rel)
        assert got == MSG_CLAUDE_HOME_WRITE, rel


def test_a_plan_file_name_that_is_a_link_to_a_folder_opens_nothing_below_it(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    home = fake_home / ".claude"
    (home / "plans").mkdir()
    (home / "hooks").mkdir()
    _make_junction(home / "plans" / f"x-of-{SID}.md", home / "hooks")
    got = _plan_reason("Write", home_roots, home / "plans" / f"x-of-{SID}.md" / "x.ps1")
    assert got == MSG_CLAUDE_HOME_WRITE


def test_a_plans_folder_that_is_a_link_to_the_home_opens_nothing(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    home = fake_home / ".claude"
    _make_junction(home / "plans", home)
    for name in ("settings.json", f"x-of-{SID}.md"):
        assert _plan_reason("Write", home_roots, home / "plans" / name) == MSG_CLAUDE_HOME_WRITE


async def test_the_hook_reads_the_session_id_from_its_input_never_from_the_path(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    bot_roots = _bot_roots(home_roots)
    plan = str(fake_home / ".claude" / "plans" / f"x-of-{SID}.md")

    def call(session_id: object) -> HookInput:
        built = {**cast(dict[str, Any], _input("Write", {"file_path": plan}))}
        if session_id is not None:
            built["session_id"] = session_id
        else:
            built.pop("session_id")
        return cast(HookInput, built)

    fence = _fence(bot_roots, _Taint())
    assert await fence.fence(call(SID), "t", _CONTEXT) == {}
    assert await fence.check_write([plan], SID) is None
    assert await fence.check_write([plan], None) == MSG_CLAUDE_HOME_WRITE
    notebook = _input("NotebookEdit", {"notebook_path": plan})
    cast(dict[str, Any], notebook)["session_id"] = SID
    assert await fence.fence(notebook, "t", _CONTEXT) == _denied_with(MSG_CLAUDE_HOME_WRITE)
    assert await fence.fence(call(SID.upper()), "t", _CONTEXT) == {}
    for other in (OTHER_SID, "s", None, 7):
        assert await fence.fence(call(other), "t", _CONTEXT) == _denied_with(
            MSG_CLAUDE_HOME_WRITE
        ), other
    worker = WriteFence.for_worker(home_roots)
    assert await worker.fence(call(SID), "t", _CONTEXT) == _denied_with(MSG_CLAUDE_HOME_WRITE)
    taint = _Taint()
    taint.mark("web")
    tainted = _fence(bot_roots, taint)
    assert await tainted.fence(call(SID), "t", _CONTEXT) == _denied_with(MSG_CLAUDE_HOME_WRITE)


CARD_RUN_PLACES = [
    "system/memory/lessons.md",
    ".claude/skills/kanban/SKILL.md",
    "projects/x/.Claude/settings.json",
    ".agents/skills/kanban/SKILL.md",
    "projects/x/.Codex/config.toml",
    "CLAUDE.md",
    "deep/folder/agents.md",
    "AGENTS.override.md",
    "GEMINI.md",
    "CLAUDE.local.md",
]


def _card_run_fence(
    roots: FenceRoots, taint: _Taint, card_run: Callable[[], bool] = lambda: True
) -> WriteFence:
    return WriteFence(
        roots,
        tainted=taint.tainted,
        mark=taint.mark,
        mcp_off=lambda: NOTHING_OFF,
        own=frozenset(),
        card_run=card_run,
    )


async def test_a_card_run_is_refused_the_marked_places_without_marking(
    roots: FenceRoots,
) -> None:
    for ref in CARD_RUN_PLACES:
        target = _write(roots.vault / ref)
        assert fence_reason("Edit", target, roots, tainted=False) is None, ref
        got = fence_reason("Edit", target, roots, tainted=False, card_run=True)
        assert got == MSG_CARD_RUN, ref
    note = _write(roots.vault / "notes" / "a.md")
    assert fence_reason("Write", note, roots, tainted=False, card_run=True) is None

    taint = _Taint()
    fence = _card_run_fence(roots, taint)
    for ref in CARD_RUN_PLACES:
        denied = await fence.fence(_input("Write", _write(roots.vault / ref)), "t", _CONTEXT)
        assert denied == _denied_with(MSG_CARD_RUN), ref
    assert await fence.fence(_input("Write", note), "t", _CONTEXT) == {}
    assert taint.stored == []
    assert not fence.is_tainted()


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_a_card_run_keeps_its_plan_file(
    home_roots: FenceRoots, fake_home: Path, tmp_path: Path, tool: str
) -> None:
    roots = _bot_roots(home_roots)
    for home in _plan_homes(fake_home, tmp_path):
        own = {"file_path": str(home / "plans" / f"x-of-{SID}.md")}
        other = {"file_path": str(home / "plans" / f"x-of-{OTHER_SID}.md")}
        settings = {"file_path": str(home / "settings.json")}
        for card_run in (False, True):
            got = fence_reason(tool, own, roots, tainted=False, session_id=SID, card_run=card_run)
            assert got is None, (home, card_run)
            got = fence_reason(tool, other, roots, tainted=False, session_id=SID, card_run=card_run)
            assert got == MSG_CLAUDE_HOME_WRITE
            got = fence_reason(
                tool, settings, roots, tainted=False, session_id=SID, card_run=card_run
            )
            assert got == MSG_CLAUDE_HOME_WRITE
        # taint alone closes the exception, with or without a card run
        got = fence_reason(tool, own, roots, tainted=True, session_id=SID, card_run=True)
        assert got == MSG_CLAUDE_HOME_WRITE


async def test_a_card_run_hook_keeps_the_plan_file_and_refuses_the_rest_of_the_home(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    fence = _card_run_fence(_bot_roots(home_roots), _Taint())
    plans = fake_home / ".claude" / "plans"
    call = _input("Write", {"file_path": str(plans / f"x-of-{SID}.md")})
    call = cast(HookInput, {**cast(dict[str, Any], call), "session_id": SID})
    assert await fence.fence(call, "t", _CONTEXT) == {}
    other = _input("Write", {"file_path": str(fake_home / ".claude" / "settings.json")})
    assert await fence.fence(other, "t", _CONTEXT) == _denied_with(MSG_CLAUDE_HOME_WRITE)


def test_an_agents_instruction_file_counts_where_that_agent_reads_it(roots: FenceRoots) -> None:
    for folder, tainted, card_run, refused in (
        ("docs", True, True, None),
        (".github", False, False, None),
        (".github", False, True, MSG_CARD_RUN),
        ("projects/x/.GitHub", True, False, MSG_TAINTED),
    ):
        target = _write(roots.vault / folder / "copilot-instructions.md")
        got = fence_reason("Edit", target, roots, tainted=tainted, card_run=card_run)
        assert got == refused, folder


def test_taint_wins_over_card_run_in_the_message(roots: FenceRoots) -> None:
    for ref in CARD_RUN_PLACES:
        target = _write(roots.vault / ref)
        assert fence_reason("Edit", target, roots, tainted=True, card_run=True) == MSG_TAINTED, ref
        assert fence_reason("Edit", target, roots, tainted=True, card_run=False) == MSG_TAINTED
    assert MSG_CARD_RUN != MSG_TAINTED


def test_the_card_run_message_is_the_programs_text() -> None:
    assert MSG_CARD_RUN == (
        "This session works a Kanban card VIKI Agent started, so it can't change instruction, "
        "skill, settings or memory files. Say in your reply what should change; the owner "
        "makes it."
    )


async def test_a_run_bound_late_is_fenced_from_its_next_write(roots: FenceRoots) -> None:
    bound = [False]
    reads = [0]

    def card_run() -> bool:
        reads[0] += 1
        return bound[0]

    taint = _Taint()
    fence = _card_run_fence(roots, taint, card_run)
    skill = _input("Write", _write(roots.vault / ".claude" / "skills" / "x" / "SKILL.md"))
    assert await fence.fence(skill, "t1", _CONTEXT) == {}
    assert await fence.fence(skill, "t2", _CONTEXT) == {}
    assert reads[0] == 2  # read at each write while false
    bound[0] = True  # the run binds between two writes
    assert await fence.fence(skill, "t3", _CONTEXT) == _denied_with(MSG_CARD_RUN)
    bound[0] = False  # even a row that vanished later leaves the session fenced
    assert await fence.fence(skill, "t4", _CONTEXT) == _denied_with(MSG_CARD_RUN)
    assert reads[0] == 3  # latched once true: no further read
    assert taint.stored == []


async def test_a_failed_card_run_read_refuses_the_write_and_does_not_latch(
    roots: FenceRoots,
) -> None:
    failing = [True]

    def card_run() -> bool:
        if failing[0]:
            raise OSError("store")
        return False

    fence = _card_run_fence(roots, _Taint(), card_run)
    for target in (roots.vault / "notes" / "a.md", roots.vault / "AGENTS.md"):
        denied = await fence.fence(_input("Write", _write(target)), "t", _CONTEXT)
        assert denied == _denied_with(MSG_FAILED), target
        assert await fence.check_write([str(target)], None) == MSG_FAILED
    failing[0] = False
    agents = _input("Write", _write(roots.vault / "AGENTS.md"))
    assert await fence.fence(agents, "t", _CONTEXT) == {}


async def test_check_command_matches_the_hook_for_the_guard_tables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HOME", shell.U)
    monkeypatch.setenv("USERPROFILE", shell.U)

    async def compare(roots: FenceRoots, command: str, cwd: str | None) -> None:
        fence = _fence(roots, _Taint())
        call = _input("Bash", {"command": command})
        cast(dict[str, Any], call)["cwd"] = cwd
        output = await fence.guard(call, "t", _CONTEXT)
        reason = push_reason(command) or vault_reason(command, roots, cwd, tainted=False)
        assert await fence.check_command(command, cwd) == reason, (command, cwd)
        assert output == ({} if reason is None else _denied_with(reason)), (command, cwd)

    for command in pushes.ALLOWED + pushes.PUSH + pushes.GITHUB:
        await compare(shell.WIN_ROOTS, command, shell.WIN)
    for table in (
        shell.WIN_DENIED,
        shell.WIN_ALLOWED,
        shell.WIN_DATA_DENIED,
        shell.WIN_DATA_ALLOWED,
    ):
        for command, cwd in table:
            await compare(shell.WIN_ROOTS, command, cwd)
    for command, cwd in shell.POSIX_DENIED + shell.POSIX_ALLOWED:
        await compare(shell.POSIX_ROOTS, command, cwd)
    for cwd in (shell.HOME_TREE, shell.HOME_VAULT):
        for command, _ in shell.HOME_DENIED:
            await compare(shell._home_roots(cwd), command, cwd)
    for command in shell.HOME_ALLOWED:
        await compare(shell._home_roots(shell.HOME_TREE), command, shell.HOME_TREE)


@pytest.mark.parametrize("state", ["plain", "card", "web", "unreadable"])
async def test_commands_may_name_codex_folders_until_the_session_is_marked(
    roots: FenceRoots, state: str
) -> None:
    taint = _Taint()
    fence = _card_run_fence(roots, taint, lambda: state == "card")
    if state == "web":
        taint.mark("web")
    taint.fail = state == "unreadable"
    refused = MSG_VAULT if state in ("web", "unreadable") else None
    vault = str(roots.vault)
    for command in ("cat .agents/skills/x/SKILL.md", f'cat "{vault}/.codex/config.toml"'):
        call = _input("Bash", {"command": command})
        cast(dict[str, Any], call)["cwd"] = vault
        output = await fence.guard(call, "t", _CONTEXT)
        assert output == ({} if refused is None else _denied_with(refused)), command
        assert await fence.check_command(command, vault) == refused, command
    folder = str(roots.vault / ".agents" / "skills")
    assert await fence.check_command("ls", folder, judge_cwd=True) == refused
    assert await fence.check_command("ls", vault, judge_cwd=True) is None
    assert await fence.check_command("cat .claude/x", vault) == MSG_VAULT


async def test_check_command_keeps_a_mark_received_while_it_reads(
    roots: FenceRoots, monkeypatch: pytest.MonkeyPatch
) -> None:
    loop = asyncio.get_running_loop()
    fence = _fence(roots, _Taint())

    def judge(*args: Any, **kwargs: Any) -> str | None:
        loop.call_soon_threadsafe(fence.note, "web")
        return vault_reason(*args, **kwargs)

    monkeypatch.setattr(bot_fence, "vault_reason", judge)
    command = "cat .agents/skills/x/SKILL.md"
    assert await fence.check_command(command, str(roots.vault)) == MSG_VAULT


async def test_only_check_command_can_judge_the_working_folder(roots: FenceRoots) -> None:
    """Claude Code's hook reads the text alone, a limit docs/security.md states."""
    fence = _fence(roots, _Taint())
    call = _input("Bash", {"command": "git status"})
    folder = str(roots.vault / "memory")
    cast(dict[str, Any], call)["cwd"] = folder
    assert await fence.guard(call, "t", _CONTEXT) == {}
    assert await fence.check_command("git status", folder) is None
    # The folder is judged first, so its reason is the one given.
    for command in ("git status", "git push"):
        assert await fence.check_command(command, folder, judge_cwd=True) == MSG_VAULT
    vault = str(roots.vault)
    assert await fence.check_command("git status", vault, judge_cwd=True) is None
    assert await fence.check_command("git push", vault, judge_cwd=True) == MSG_PUSH


@pytest.mark.parametrize(("tainted", "card_run"), [(False, False), (True, False), (False, True)])
async def test_check_write_matches_the_hook_for_each_place(
    home_roots: FenceRoots, fake_home: Path, tainted: bool, card_run: bool
) -> None:
    roots = _bot_roots(home_roots)
    taint = _Taint()
    if tainted:
        taint.mark("web")
    fence = _card_run_fence(roots, taint, lambda: card_run)
    for path in (
        *(roots.vault / ref for ref in CARD_RUN_PLACES),
        roots.vault / "bot-memory" / "b" / "x.md",
        roots.app_memory / "w" / "b" / "MEMORY.md",
        roots.vault / "memory" / "r.md",
        roots.app_memory.parent / "app.sqlite3",
        fake_home / ".claude" / "settings.json",
        roots.app_memory.parent / SESSION_TMP / "ab12cd34" / "a.txt",
        roots.vault / "notes" / "a.md",
    ):
        output = await fence.fence(_input("Write", _write(path)), "t", _CONTEXT)
        reason = fence_reason("Write", _write(path), roots, tainted=tainted, card_run=card_run)
        assert await fence.check_write([str(path)], None) == reason, path
        assert output == ({} if reason is None else _denied_with(reason)), path


async def test_check_write_returns_the_first_refusal(roots: FenceRoots) -> None:
    fence = _fence(roots, _Taint())
    paths = ["notes/a.md", "memory/r.md", "bot-memory/b/x.md"]
    assert await fence.check_write(paths, None) == MSG_RECORDS
    assert await fence.check_write(paths[::-1], None) == MSG_BOT_MEMORY


async def test_check_write_resolves_paths_off_the_loop_and_keeps_a_new_mark(
    roots: FenceRoots, monkeypatch: pytest.MonkeyPatch
) -> None:
    loop = asyncio.get_running_loop()
    fence = _fence(roots, _Taint())
    threads: list[int] = []

    def check(*args: Any, **kwargs: Any) -> str | None:
        threads.append(threading.get_ident())
        if len(threads) == 1:
            loop.call_soon_threadsafe(fence.note, "web")
        return fence_reason(*args, **kwargs)

    monkeypatch.setattr(bot_fence, "fence_reason", check)
    assert await fence.check_write(["CLAUDE.md"], None) == MSG_TAINTED
    assert threads and threading.get_ident() not in threads


async def test_check_write_keeps_a_mark_received_during_the_card_read(roots: FenceRoots) -> None:
    loop = asyncio.get_running_loop()
    reading = asyncio.Event()
    release = threading.Event()

    def card_run() -> bool:
        loop.call_soon_threadsafe(reading.set)
        if not release.wait(HANG_GUARD_S):
            raise TimeoutError
        return False

    fence = _card_run_fence(roots, _Taint(), card_run)
    async with asyncio.timeout(HANG_GUARD_S):
        pending = asyncio.create_task(fence.check_write(["CLAUDE.md"], None))
        try:
            await reading.wait()
            fence.note("web")
        finally:
            release.set()
        assert await pending == MSG_TAINTED


async def test_cancelled_read_cannot_clear_a_newer_card_run(roots: FenceRoots) -> None:
    loop = asyncio.get_running_loop()
    reading = asyncio.Event()
    finished = asyncio.Event()
    release = threading.Event()
    reads = 0

    def card_run() -> bool:
        nonlocal reads
        reads += 1
        if reads == 1:
            loop.call_soon_threadsafe(reading.set)
            if not release.wait(HANG_GUARD_S):
                raise TimeoutError
            loop.call_soon_threadsafe(finished.set)
            return False
        return reads == 2

    fence = _card_run_fence(roots, _Taint(), card_run)
    async with asyncio.timeout(HANG_GUARD_S):
        pending = asyncio.create_task(fence.check_write(["CLAUDE.md"], None))
        try:
            await reading.wait()
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
            assert await fence.check_write(["CLAUDE.md"], None) == MSG_CARD_RUN
        finally:
            release.set()
        await finished.wait()
        assert await fence.check_write(["CLAUDE.md"], None) == MSG_CARD_RUN
        assert reads == 2


async def test_note_holds_taint_at_once_and_stores_it_once_off_the_loop(roots: FenceRoots) -> None:
    loop = asyncio.get_running_loop()
    stored: list[tuple[str, int]] = []
    done = asyncio.Event()

    def mark(source: str) -> None:
        stored.append((source, threading.get_ident()))
        loop.call_soon_threadsafe(done.set)

    fence = WriteFence(
        roots, tainted=lambda: False, mark=mark, mcp_off=lambda: NOTHING_OFF, own=frozenset()
    )
    fence.note("web")
    assert fence.is_tainted()
    fence.note("web")
    assert await fence.check_write(["CLAUDE.md"], None) == MSG_TAINTED
    async with asyncio.timeout(HANG_GUARD_S):
        await done.wait()
    assert len(stored) == 1
    assert stored[0][0] == "web"
    assert stored[0][1] != threading.get_ident()


async def test_a_worker_fence_leaves_the_trees_instruction_files_writable(
    worker_roots: FenceRoots,
) -> None:
    fence = WriteFence.for_worker(worker_roots)
    tree_file = _worker_input(worker_roots, "Write", _write(worker_roots.cwd / "AGENTS.md"))
    assert await fence.fence(tree_file, "t", _CONTEXT) == {}


async def test_the_guard_refuses_claude_homes_for_a_worker_and_a_bot(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    settings = "settings" + ".json"
    probe = [
        f'echo x >> "{fake_home / ".claude" / settings}"',
        f"echo x >> ~/.claude/{settings}",
        "echo {} > ~/.claude.json",
    ]
    bot_roots = _bot_roots(home_roots)
    fences = [
        (WriteFence.for_worker(home_roots), home_roots),
        (_fence(bot_roots, _Taint()), bot_roots),
    ]
    for fence, roots in fences:
        for command in probe:
            call = _worker_input(roots, "Bash", {"command": command})
            assert await fence.guard(call, "t", _CONTEXT) == _denied_with(MSG_CLAUDE_HOME)
    tree = home_roots.cwd
    worker = WriteFence.for_worker(home_roots)
    for command in (
        f'echo x > "{(tree / ".claude" / settings).as_posix()}"',
        f'echo x > "{(tree / "AGENTS.md").as_posix()}"',
        "echo x > .claude/settings.json",
    ):
        call = _worker_input(home_roots, "Bash", {"command": command})
        assert await worker.guard(call, "t", _CONTEXT) == {}


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
def test_a_tilde_home_target_is_judged_as_the_home_folder(
    home_roots: FenceRoots, fake_home: Path, tool: str
) -> None:
    key = "notebook_path" if tool == "NotebookEdit" else "file_path"
    targets = ["~/.claude/settings.json", "~/.claude.json"]
    if os.name == "nt":
        targets.append("~\\.claude\\settings.json")
    for target in targets:
        call = {key: target}
        bot = fence_reason(tool, call, _bot_roots(home_roots), tainted=False)
        worker = fence_reason(tool, call, home_roots, tainted=False, worker=True)
        assert (bot, worker) == (MSG_CLAUDE_HOME_WRITE, MSG_CLAUDE_HOME_WRITE), target
        # A tainted session is refused too; which message comes first is not the point.
        assert fence_reason(tool, call, _bot_roots(home_roots), tainted=True) is not None


@pytest.mark.parametrize("refused", ["first", "last"])
def test_a_target_is_refused_when_any_one_spelling_is_refused(
    home_roots: FenceRoots, monkeypatch: pytest.MonkeyPatch, refused: str
) -> None:
    spellings = bot_fence._spellings("  ~/notes.md  ")
    assert len(spellings) > 1
    odd = spellings[0] if refused == "first" else spellings[-1]

    def reason_for(raw: str, *args: object, **kwargs: object) -> str | None:
        return "refused" if raw == odd else None

    monkeypatch.setattr(bot_fence, "_reason_for", reason_for)
    got = fence_reason("Write", {"file_path": "  ~/notes.md  "}, home_roots, tainted=False)
    assert got == "refused"


def test_a_tilde_target_that_lands_in_an_ordinary_place_still_passes(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    bot = _bot_roots(home_roots)
    for target in ("~/notes.md", "~/.claude.json.bak", "~other/.claude/settings.json"):
        assert fence_reason("Write", {"file_path": target}, bot, tainted=False) is None, target


def test_a_workers_tilde_target_outside_its_tree_is_refused(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    for target in ("~/notes.md", "~", "  ~/notes.md"):
        got = fence_reason("Write", {"file_path": target}, home_roots, tainted=False, worker=True)
        assert got == MSG_WORKER_WRITE, target
    inside = fence_reason(
        "Write", {"file_path": "src/y.py"}, home_roots, tainted=False, worker=True
    )
    assert inside is None


def test_a_bots_own_plan_file_is_still_open_through_a_tilde_spelling(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    bot = _bot_roots(home_roots)
    own = {"file_path": f"~/.claude/plans/x-of-{SID}.md"}
    assert fence_reason("Write", own, bot, tainted=False, session_id=SID) is None
    other = {"file_path": f"~/.claude/plans/x-of-{OTHER_SID}.md"}
    assert fence_reason("Write", other, bot, tainted=False, session_id=SID) == (
        MSG_CLAUDE_HOME_WRITE
    )


@pytest.mark.skipif(os.name != "nt", reason="Git Bash drive paths are a Windows spelling")
@pytest.mark.parametrize("prefix", ["/", "/cygdrive/", "/proc/cygdrive/", "/mnt/"])
def test_a_git_bash_drive_path_is_judged_as_the_windows_path(
    home_roots: FenceRoots, fake_home: Path, prefix: str
) -> None:
    tail = str(fake_home / ".claude" / "settings.json")[2:].replace("\\", "/")
    target = {"file_path": f"{prefix}{fake_home.drive[0].lower()}{tail}"}
    bot = fence_reason("Write", target, _bot_roots(home_roots), tainted=False)
    assert bot == MSG_CLAUDE_HOME_WRITE, target
    assert fence_reason("Write", target, _bot_roots(home_roots), tainted=True) is not None
    assert fence_reason("Write", target, home_roots, tainted=False, worker=True) is not None


@pytest.mark.skipif(os.name == "nt", reason="the drive reading is a Windows spelling")
def test_a_slash_drive_path_is_read_as_it_is_off_windows(
    home_roots: FenceRoots, fake_home: Path
) -> None:
    tail = str(fake_home / ".claude" / "settings.json")
    for target in (f"/c{tail}", f"/mnt/c{tail}", "/c/x/.claude/settings.json"):
        got = fence_reason("Write", {"file_path": target}, _bot_roots(home_roots), tainted=False)
        assert got is None, target


@pytest.mark.parametrize("suffix", ["\n", "\r\n", "\t", " ", "﻿", " \n"])
def test_whitespace_after_a_target_does_not_hide_it_from_a_tainted_session(
    roots: FenceRoots, suffix: str
) -> None:
    for ref in ("CLAUDE.md", "system/memory/lessons.md", ".claude/skills/a.md"):
        target = _write(str(roots.vault / ref) + suffix)
        assert fence_reason("Write", target, roots, tainted=True) == MSG_TAINTED, ref
        assert fence_reason("Write", target, roots, tainted=False, card_run=True) == (
            MSG_CARD_RUN
        ), ref


def test_whitespace_after_an_ordinary_target_still_passes(roots: FenceRoots) -> None:
    note = str(roots.vault / "notes" / "a.md")
    for target in (note + "\n", note + "\t", note + " ", note + "﻿"):
        for tainted in (False, True):
            assert fence_reason("Write", _write(target), roots, tainted=tainted) is None
