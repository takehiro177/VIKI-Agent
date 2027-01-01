"""Select the installed CLI adapter, account and chats for each chat provider."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol, assert_never

from viki_agent.conversations.codex import CodexConversations
from viki_agent.drivers.account import AskedAccount
from viki_agent.drivers.acp.account import AcpAccount
from viki_agent.drivers.acp.chats import AcpChats
from viki_agent.drivers.base import ChatProvider
from viki_agent.drivers.claude.cli import ClaudeCli
from viki_agent.drivers.codex.account import CodexAccount
from viki_agent.drivers.codex.chats import CodexChats
from viki_agent.drivers.codex.cli import CodexCli
from viki_agent.drivers.copilot.cli import CopilotCli
from viki_agent.drivers.copilot.cli import find_cli as find_copilot
from viki_agent.drivers.copilot.dialect import CopilotDialect
from viki_agent.drivers.own_chats import OwnServices
from viki_agent.drivers.provider import AgentProvider


class ProviderCli(Protocol):
    def find(self) -> Path | None: ...
    def update_argv(self, exe: str) -> list[str]: ...
    def environment(self, env: dict[str, str], real: str) -> dict[str, str]: ...
    def updated(self, exe: Path | None, version: str) -> None: ...


def provider_cli(
    agent: AgentProvider,
    *,
    may_spawn: Callable[[], bool],
    observe_version: Callable[[str], None],
    chat_cli: Path | None,
) -> ProviderCli:
    match agent:
        case "claude":
            return ClaudeCli(may_spawn, observe_version, chat_cli)
        case "codex":
            return CodexCli()
        case "copilot":
            return CopilotCli()
        case _:
            assert_never(agent)


def provider_account(agent: AgentProvider, data_dir: Path) -> AskedAccount | None:
    match agent:
        case "claude":
            # Its account needs the running app.
            return None
        case "codex":
            return CodexAccount(data_dir)
        case "copilot":
            return AcpAccount(CopilotDialect, find_copilot, data_dir)
        case _:
            assert_never(agent)


def provider_chats(agent: AgentProvider, services: OwnServices) -> ChatProvider | None:
    match agent:
        case "claude":
            # Its chats need the running app.
            return None
        case "codex":
            return CodexChats(
                CodexConversations(services.data_dir, services.history_media), services
            )
        case "copilot":
            return AcpChats(CopilotDialect, find_copilot, services)
        case _:
            assert_never(agent)
