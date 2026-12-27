"""Select the installed CLI adapter and account service for each chat provider."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol, assert_never

from viki_agent.drivers.account import AskedAccount
from viki_agent.drivers.claude.cli import ClaudeCli
from viki_agent.drivers.codex.account import CodexAccount
from viki_agent.drivers.codex.cli import CodexCli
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
        case _:
            assert_never(agent)


def provider_account(agent: AgentProvider, data_dir: Path) -> AskedAccount | None:
    match agent:
        case "claude":
            # Its account needs the running app.
            return None
        case "codex":
            return CodexAccount(data_dir)
        case _:
            assert_never(agent)
