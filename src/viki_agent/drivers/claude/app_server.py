"""The app's own tools inside one claude process: an in-process MCP server named `viki`.

The SDK serves it over the control channel (`ClaudeAgentOptions.mcp_servers`), and the transport
names it in initialize. This module decides which calls reach the app: only one whose `tool_use`
block an assistant frame of the chat's own agent has shown, once. A subagent sees the tools too,
and in a mode that asks no permission nothing but that block tells its call apart.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

import mcp.types as types
from claude_agent_sdk import McpSdkServerConfig
from mcp.server.lowlevel import Server

from viki_agent.drivers.app_tools import AppToolAnswer, AppToolCall, AppToolCard, AppTools
from viki_agent.drivers.claude.transport import EXIT

log = logging.getLogger(__name__)
SERVER = "viki"
PREFIX = f"mcp__{SERVER}__"

MSG_NOT_OWN = (
    "Not done: only this chat's main agent can use this tool, and this call could not be matched "
    "to it. A subagent does its own part and reports back to the agent that started it."
)
MSG_FAILED = "Not answered: something went wrong in VIKI Agent. Tell the user."


class AppServer:
    def __init__(
        self, tools: AppTools, ask: Callable[[AppToolCall, AppToolCard], Awaitable[bool]]
    ) -> None:
        self._tools = tools
        self._ask = ask
        self._own: set[str] = set()  # this turn's calls of the chat's own agent, not yet run
        self._running: set[asyncio.Task[AppToolAnswer]] = set()
        self._closed = False
        server = Server(SERVER, version="1", on_list_tools=self._list, on_call_tool=self._call)
        self.config = McpSdkServerConfig(type="sdk", name=SERVER, instance=server)

    def holds(self, tool: str) -> bool:
        return any(tool == PREFIX + own.name for own in self._tools.tools)

    def owns(self, tool_use_id: str | None) -> bool:
        return tool_use_id in self._own

    def sees(self, frame: Mapping[str, Any]) -> None:
        """Every frame, as the transport reads it: a call's control frame comes after the frame
        that shows its block, so the driver's queue would be too late to look."""
        kind = frame.get("type")
        if kind == EXIT:
            self.close()
        elif kind == "result":
            self.cancel()
        elif (
            kind == "assistant"
            and not self._closed
            and frame.get("parent_tool_use_id", "missing") is None
        ):
            message = frame.get("message")
            content = message.get("content") if isinstance(message, Mapping) else None
            for block in content if isinstance(content, list) else []:
                if not isinstance(block, Mapping) or block.get("type") != "tool_use":
                    continue
                name, call_id = block.get("name"), block.get("id")
                if isinstance(name, str) and isinstance(call_id, str) and self.holds(name):
                    self._own.add(call_id)

    def cancel(self) -> None:
        """The turn is over or being stopped: end every running call and run no waiting one."""
        self._own.clear()
        running, self._running = self._running, set()
        for task in running:
            task.cancel()

    def close(self) -> None:
        self._closed = True
        self.cancel()

    async def _list(self, ctx: Any, params: Any) -> types.ListToolsResult:
        return types.ListToolsResult(
            tools=[
                types.Tool(
                    name=tool.name,
                    description=tool.description,
                    input_schema=dict(tool.schema),
                    _meta={"anthropic/alwaysLoad": True},  # else it waits behind ToolSearch
                )
                for tool in self._tools.tools
            ]
        )

    async def _call(self, ctx: Any, params: types.CallToolRequestParams) -> types.CallToolResult:
        call_id = (ctx.meta or {}).get("claudecode/toolUseId")
        if not isinstance(call_id, str) or call_id not in self._own:
            return _result(AppToolAnswer(MSG_NOT_OWN, ok=False))
        self._own.discard(call_id)
        call = AppToolCall(call_id=call_id, name=params.name, arguments=params.arguments or {})
        task = asyncio.create_task(self._run(call))
        self._running.add(task)
        try:
            await asyncio.wait({task})
            if task not in self._running:
                # Ended by `cancel`. Claude Code is about to withdraw the call, or is gone, so an
                # answer would only come late: wait here for that, or for the server's end.
                await asyncio.Event().wait()
        finally:
            self._running.discard(task)
            task.cancel()
        return _result(AppToolAnswer(MSG_FAILED, ok=False) if task.cancelled() else task.result())

    async def _run(self, call: AppToolCall) -> AppToolAnswer:
        try:
            return await self._tools.call(call, lambda card: self._ask(call, card))
        except Exception as error:
            log.warning("app tool failed: %s", type(error).__name__)
            return AppToolAnswer(MSG_FAILED, ok=False)


def _result(answer: AppToolAnswer) -> types.CallToolResult:
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=answer.text)], is_error=not answer.ok
    )
