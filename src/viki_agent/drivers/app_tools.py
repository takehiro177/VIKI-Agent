"""The app's own tools in a chat, as every driver sees them.

The app gives a driver one `AppTools`; the driver shows its tools to the agent and brings each call
back. What a driver promises: `call` runs only for the chat's own agent, never for its subagents;
it is cancelled when the agent withdraws the call, when the turn ends and when the process closes;
an exception from it reaches the agent as a refusal and the log as a code; and the agent meets a
permission card for these tools only through `ask`.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

# Before a tool's name in the events of every provider, as Claude Code itself names these tools.
PREFIX = "mcp__viki__"
RESULT_TOOL = "handover_result"

# What the agent reads when a call does not reach the app, or comes back with no answer.
MSG_NOT_OWN = (
    "Not done: only this chat's main agent can use this tool, and this call could not be matched "
    "to it. A subagent does its own part and reports back to the agent that started it."
)
MSG_NOT_OFFERED = (
    "Not done: VIKI Agent does not offer this tool in this chat now. Go on without it."
)
MSG_FAILED = "Not answered: something went wrong in VIKI Agent. Tell the user."


@dataclass(frozen=True, kw_only=True)
class AppTool:
    name: str
    description: str
    schema: Mapping[str, Any]  # JSON schema of the input object


@dataclass(frozen=True, kw_only=True)
class AppToolCall:
    call_id: str  # the tool call's id in the agent's own transcript
    name: str
    arguments: Mapping[str, Any]
    # Whether the user wrote something into this reply that the agent reads only once a call is
    # answered. True once for each such message.
    unread: Callable[[], bool] = field(default=lambda: False, compare=False)


@dataclass(frozen=True)
class AppToolAnswer:
    text: str
    ok: bool = True


@dataclass(frozen=True, kw_only=True)
class AppToolCard:
    """What a call's permission card reads, in the app's words."""

    question: str
    label: str  # stands where another tool's card has the tool's name
    text: str  # shown whole, or the driver answers no


# Shows this call's permission card; True on Allow once.
Ask = Callable[[AppToolCard], Awaitable[bool]]


class AppTools(Protocol):
    """The app's own tools in one chat process."""

    @property
    def tools(self) -> tuple[AppTool, ...]: ...
    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer: ...


def reads_results(tools: AppTools | None) -> bool:
    """Whether an agent with these tools can read the result of work it handed over."""
    return tools is not None and any(tool.name == RESULT_TOOL for tool in tools.tools)
