"""The app's own tools in a chat, as every driver sees them.

The app gives a driver one `AppTools` (`DriverConfig.app_tools`); the driver shows its tools to the
agent and brings each call back. What a driver promises: `call` runs only for the chat's own agent,
never for its subagents; it is cancelled when the agent withdraws the call, when the turn ends and
when the process closes; an exception from it reaches the agent as a refusal and the log as a code;
and the agent meets a permission card for these tools only through `ask`.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any, Protocol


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
