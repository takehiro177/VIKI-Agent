"""The app's own tools in a Claude Code chat: which calls reach the app, and when they end."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_session import interrupt_ack, interrupt_in
from viki_agent.drivers.app_tools import AppTool, AppToolAnswer, AppToolCall, AppToolCard, Ask
from viki_agent.drivers.base import McpControlError, PermissionAnswer
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import (
    CARD_TEXT_LIMIT,
    ClaudeDriver,
    DriverConfig,
    context_snapshot,
)
from viki_agent.events import (
    Event,
    PermissionRequested,
    RequestAnswered,
    RequestCancelled,
    TurnDone,
)

from replay import (
    SID,
    Entry,
    FakeSpawner,
    Frame,
    init_frame,
    out,
    permission_request,
    permission_response_in,
    result_frame,
    user_in,
)

CARD = AppToolCard(question="May I?", label="Hand over", text="Add parser tests")
TASK = {"agent": "codex", "title": "Add parser tests", "task": "Cover the empty file."}
Answer = Callable[[AppToolCall, Ask], Awaitable[AppToolAnswer]]


class Tools:
    """The app's side: one tool, and what became of each call."""

    tools = (AppTool(name="hand_over", description="Hand over", schema={"type": "object"}),)

    def __init__(self, answer: Answer | None = None) -> None:
        self.calls: list[AppToolCall] = []
        self.ended: list[str] = []
        self.started = asyncio.Event()
        self._answer = answer

    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        self.calls.append(call)
        self.started.set()
        try:
            return await self._answer(call, ask) if self._answer else AppToolAnswer("started")
        except asyncio.CancelledError:
            self.ended.append(call.call_id)
            raise


async def forever(call: AppToolCall, ask: Ask) -> AppToolAnswer:
    await asyncio.Event().wait()
    raise AssertionError


async def ask_first(call: AppToolCall, ask: Ask) -> AppToolAnswer:
    return AppToolAnswer("allowed") if await ask(CARD) else AppToolAnswer("declined", ok=False)


def mcp(request_id: str, message: dict[str, Any]) -> Entry:
    request = {"subtype": "mcp_message", "server_name": "viki", "message": message}
    return out({"type": "control_request", "request_id": request_id, "request": request})


def reply(request_id: str) -> Entry:
    return permission_response_in(request_id)  # matched by the request id alone


HELLO = {
    "protocolVersion": "2025-11-25",
    "capabilities": {},
    "clientInfo": {"name": "claude-code", "version": "2.1.358"},
}
# The turn begins: Claude Code connects to the app's server, then enters the turn.
BEGIN = [
    user_in(),
    mcp("hello", {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": HELLO}),
    reply("hello"),
    mcp("ready", {"jsonrpc": "2.0", "method": "notifications/initialized"}),
    reply("ready"),
    mcp("list", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
    reply("list"),
    out(init_frame()),
]
END = out(result_frame())


def block(call_id: str = "toolu_1", parent: str | None = None) -> Entry:
    use = {"type": "tool_use", "id": call_id, "name": "mcp__viki__hand_over", "input": TASK}
    message = {"id": f"msg_{call_id}", "role": "assistant", "content": [use]}
    return out(
        {"type": "assistant", "message": message, "parent_tool_use_id": parent, "session_id": SID}
    )


def call(call_id: str = "toolu_1", number: int = 2) -> Entry:
    params = {
        "name": "hand_over",
        "arguments": TASK,
        "_meta": {"claudecode/toolUseId": call_id, "progressToken": number},
    }
    message = {"jsonrpc": "2.0", "id": number, "method": "tools/call", "params": params}
    return mcp(f"call-{call_id}", message)


def withdrawn(number: int = 2) -> Entry:
    params = {"requestId": number, "reason": "AbortError: remote-cancel"}
    return mcp("gone", {"jsonrpc": "2.0", "method": "notifications/cancelled", "params": params})


def may_i(call_id: str = "toolu_1", tool: str = "mcp__viki__hand_over", **extra: str) -> Entry:
    request = {"subtype": "can_use_tool", "tool_name": tool, "input": TASK, "tool_use_id": call_id}
    return out({"type": "control_request", "request_id": "may", "request": request | extra})


class Chat:
    def __init__(
        self,
        script: list[Entry],
        tools: Tools | None,
        *,
        launch: Launch | None = None,
        mode: str = "auto",
    ) -> None:
        self.events: list[Event] = []
        self.spawner = FakeSpawner(script)
        self.driver = ClaudeDriver(
            launch or Launch(SID),
            mode=mode,
            effort="low",
            model=None,
            config=DriverConfig(
                cli=("claude.exe",),
                vault=Path("C:/SyntheticVault"),
                env={},
                spawner=self.spawner,
                grace_s=0.1,
                poll_s=0.01,
                app_tools=tools,
            ),
            emit=self.events.append,
        )

    async def __aenter__(self) -> Chat:
        await self.driver.open()
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.driver.close()

    @property
    def heard(self) -> list[Frame]:
        return self.spawner.children[0].process.replayer.seen

    def reply(self, request_id: str) -> Any:
        """What claude got for its request, or None when nothing was written."""
        for frame in self.heard:
            response = frame.get("response", {})
            if frame["type"] == "control_response" and response["request_id"] == request_id:
                return response["response"]
        return None

    def answer(self, call_id: str = "toolu_1") -> tuple[str, bool] | None:
        """The tool result the agent reads: its text, and whether it is an error."""
        found = self.reply(f"call-{call_id}")
        if found is None or "result" not in found["mcp_response"]:
            return None
        result = found["mcp_response"]["result"]
        return result["content"][0]["text"], result["isError"]

    async def until(self, done: Callable[[], object]) -> None:
        async with asyncio.timeout(10):
            while not done():
                await asyncio.sleep(0.005)

    async def event(self, kind: type[Event]) -> Any:
        await self.until(lambda: any(isinstance(event, kind) for event in self.events))
        return next(event for event in self.events if isinstance(event, kind))


async def test_the_process_learns_of_one_server_and_only_when_the_app_has_tools() -> None:
    async with Chat([], None) as plain, Chat([], Tools()) as chat:
        (without,), (with_tools,) = plain.spawner.children, chat.spawner.children
        assert with_tools.argv == without.argv
        before, after = plain.heard[0]["request"], chat.heard[0]["request"]
        assert before == {"subtype": "initialize", "hooks": before["hooks"]} | {
            "perTaskStopAffordance": True
        }
        assert after == before | {"sdkMcpServers": ["viki"]}


async def test_the_agent_s_call_reaches_the_app_with_its_transcript_id() -> None:
    tools = Tools()
    async with Chat([*BEGIN, block(), call(), reply("call-toolu_1"), END], tools) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        assert tools.calls == [AppToolCall(call_id="toolu_1", name="hand_over", arguments=TASK)]
        assert chat.answer() == ("started", False)
        (listed,) = chat.reply("list")["mcp_response"]["result"]["tools"]
        assert listed["name"] == "hand_over"
        assert listed["_meta"] == {"anthropic/alwaysLoad": True}
        assert not [e for e in chat.events if isinstance(e, PermissionRequested)]


async def test_two_calls_in_one_reply_both_work() -> None:
    tools = Tools()
    script = [*BEGIN, block("toolu_1"), block("toolu_2")]
    script += [call("toolu_1", 2), reply("call-toolu_1"), call("toolu_2", 3), reply("call-toolu_2")]
    async with Chat([*script, END], tools) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        assert [made.call_id for made in tools.calls] == ["toolu_1", "toolu_2"]
        assert chat.answer("toolu_1") == chat.answer("toolu_2") == ("started", False)


@pytest.mark.parametrize(
    "shown", [[block(parent="toolu_task")], []], ids=["a subagent's block", "no block seen"]
)
async def test_a_call_not_known_to_be_the_agent_s_own_never_reaches_the_app(
    shown: list[Entry],
) -> None:
    """No permission request comes first: this is a mode that asks for none."""
    tools = Tools()
    async with Chat([*BEGIN, *shown, call(), reply("call-toolu_1"), END], tools) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        text, is_error = chat.answer() or ("", False)
        assert is_error and text.startswith("Not done:")
        assert tools.calls == []


@pytest.mark.parametrize(
    ("script", "behavior"),
    [
        ([block(), may_i()], "allow"),
        ([block(), may_i(agent_id="a1")], "deny"),
        ([block(parent="toolu_task"), may_i()], "deny"),
    ],
    ids=["own", "subagent named in the request", "subagent's block"],
)
async def test_a_permission_request_for_an_app_tool_never_shows_a_card(
    script: list[Entry], behavior: str
) -> None:
    async with Chat([*BEGIN, *script, reply("may"), END], Tools()) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        assert chat.reply("may")["behavior"] == behavior
        assert not [e for e in chat.events if isinstance(e, PermissionRequested)]


async def test_another_tool_still_asks_the_owner() -> None:
    async with Chat(
        [*BEGIN, may_i(tool="mcp__other__hand_over"), reply("may"), END], Tools()
    ) as chat:
        await chat.driver.send("hello")
        await chat.event(PermissionRequested)
        assert chat.driver.respond("toolu_1", PermissionAnswer(allow=False))
        await chat.event(TurnDone)
        assert chat.reply("may")["behavior"] == "deny"


async def test_a_reader_is_refused_every_request_at_once_and_no_card_shows() -> None:
    """A read outside its folder asks too, so every kind of request gets the same answer."""
    tools = ("Read", "Write", "Bash", "mcp__other__post")
    asks = [
        entry
        for tool in tools
        for entry in (out(permission_request(tool, tool, f"toolu_{tool}")), reply(tool))
    ]
    launch = Launch(SID, cwd=Path("C:/SyntheticCopy"), read_only_tools=True, reader=True)
    script = [user_in(), out(init_frame()), *asks, END]
    async with Chat(script, None, launch=launch, mode="manual") as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        assert [chat.reply(tool)["behavior"] for tool in tools] == ["deny"] * len(tools)
        assert chat.driver.pending() == []
        shown = (PermissionRequested, RequestAnswered, RequestCancelled)
        assert not [event for event in chat.events if isinstance(event, shown)]


@pytest.mark.parametrize(
    ("allow", "answer"), [(True, ("allowed", False)), (False, ("declined", True))]
)
async def test_ask_shows_the_card_and_returns_the_owner_s_answer(
    allow: bool, answer: tuple[str, bool]
) -> None:
    script = [*BEGIN, block(), call(), reply("call-toolu_1"), END]
    async with Chat(script, Tools(ask_first)) as chat:
        await chat.driver.send("hello")
        card = await chat.event(PermissionRequested)
        assert card.tool_use_id == "toolu_1"
        assert (card.tool, card.summary, card.question) == (CARD.label, CARD.text, CARD.question)
        assert card.from_app
        assert "mcp__" not in str(card.data())
        assert chat.driver.pending() == ["toolu_1"]
        assert chat.driver.respond("toolu_1", PermissionAnswer(allow=allow))
        await chat.event(TurnDone)
        assert chat.answer() == answer
        assert [e.tool_use_id for e in chat.events if isinstance(e, RequestAnswered)] == ["toolu_1"]


async def test_a_card_too_long_to_show_whole_is_a_no() -> None:
    async def ask_at_length(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        allowed = await ask(replace(CARD, text="x" * (CARD_TEXT_LIMIT + 1)))
        return AppToolAnswer(str(allowed))

    script = [*BEGIN, block(), call(), reply("call-toolu_1"), END]
    async with Chat(script, Tools(ask_at_length)) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        assert chat.answer() == ("False", False)
        assert not [e for e in chat.events if isinstance(e, PermissionRequested)]


@pytest.mark.parametrize("answer", [forever, ask_first], ids=["waiting", "asking"])
async def test_stop_ends_a_running_call_and_its_card(answer: Answer) -> None:
    tools = Tools(answer)
    script = [*BEGIN, block(), call(), interrupt_in(), withdrawn(), reply("gone")]
    script += [reply("call-toolu_1"), interrupt_ack(), END]
    async with Chat(script, tools) as chat:
        await chat.driver.send("hello")
        await chat.until(tools.started.is_set)
        if answer is ask_first:
            await chat.event(PermissionRequested)
        await chat.driver.interrupt()
        await chat.event(TurnDone)
        assert tools.ended == ["toolu_1"]
        assert chat.answer() is None
        assert chat.driver.pending() == []
        cancelled = [e.tool_use_id for e in chat.events if isinstance(e, RequestCancelled)]
        assert cancelled == (["toolu_1"] if answer is ask_first else [])


async def test_claude_code_withdrawing_a_call_ends_it() -> None:
    tools = Tools(forever)
    script = [*BEGIN, block(), call(), withdrawn(), reply("gone"), reply("call-toolu_1"), END]
    async with Chat(script, tools) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        assert tools.ended == ["toolu_1"] and chat.answer() is None


async def test_the_end_of_the_turn_ends_a_running_call_with_no_late_answer() -> None:
    tools = Tools(forever)
    script = [*BEGIN, block(), call(), out({"type": "fake.sleep", "s": 0.05}), END]
    async with Chat(script, tools) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        await chat.until(lambda: tools.ended)
        assert chat.reply("call-toolu_1") is None


async def test_close_ends_a_running_call_with_no_late_answer(
    caplog: pytest.LogCaptureFixture,
) -> None:
    still_there: list[bool] = []

    async def note_the_end(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        try:
            return await forever(call, ask)
        finally:
            still_there.append(chat.spawner.children[0].process.returncode is None)

    tools = Tools(note_the_end)
    before = asyncio.all_tasks()
    async with Chat([*BEGIN, block(), call()], tools) as chat:
        await chat.driver.send("hello")
        await chat.until(tools.started.is_set)
    assert tools.ended == ["toolu_1"]
    assert still_there == [True]  # it ended at once, not when Claude Code had gone
    assert chat.reply("call-toolu_1") is None
    await chat.until(lambda: not (asyncio.all_tasks() - before))
    assert not caplog.records


async def test_an_exit_ends_a_running_call() -> None:
    tools = Tools(forever)
    script = [*BEGIN, block(), call(), out({"type": "fake.sleep", "s": 0.05})]
    async with Chat([*script, out({"type": "fake.exit", "code": 1})], tools) as chat:
        await chat.driver.send("hello")
        await chat.event(TurnDone)
        assert tools.ended == ["toolu_1"]


async def test_a_failing_tool_answers_a_refusal_and_logs_no_content(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def fail(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        raise ValueError("private words")

    script = [*BEGIN, block(), call(), reply("call-toolu_1"), END]
    with caplog.at_level(logging.DEBUG):
        async with Chat(script, Tools(fail)) as chat:
            await chat.driver.send("hello")
            await chat.event(TurnDone)
    text, is_error = chat.answer() or ("", False)
    assert is_error and text.startswith("Not answered:")
    assert "private words" not in text + caplog.text
    assert "app tool failed: ValueError" in caplog.text


async def test_the_app_s_server_cannot_be_switched_off_from_the_chat() -> None:
    async with Chat([], Tools()) as chat:
        with pytest.raises(McpControlError) as refused:
            await chat.driver.set_mcp_server("viki", False)
        assert refused.value.code == "managed"


async def test_the_app_s_server_is_not_listed_among_the_user_s() -> None:
    def server(name: str) -> dict[str, Any]:
        return {"name": name, "status": "connected", "scope": "user", "tools": [{"name": "a"}]}

    async def status() -> dict[str, Any]:
        return {"mcpServers": [server("viki"), server("github")]}

    tool = {"name": "a", "isLoaded": True}
    usage = {"mcpTools": [{**tool, "serverName": "viki"}, {**tool, "serverName": "github"}]}
    listed = []
    for tools in (Tools(), None):
        async with Chat([], tools) as chat:
            chat.driver._control.mcp_status = status  # type: ignore[method-assign]
            chat.driver._context_snapshot = context_snapshot(usage, "now")
            found: Any = await chat.driver.inventory()
            servers = [row["name"] for row in found["mcp_servers"]]
            listed.append((servers, [row["server"] for row in found["mcp_tools"]]))
    # A server of the user's own that has this name stays listed in a chat without the tools.
    assert listed == [(["github"], ["github"]), (["viki", "github"], ["viki", "github"])]
