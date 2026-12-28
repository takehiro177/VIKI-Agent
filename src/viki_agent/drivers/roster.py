"""The chat providers: one static table in the source, never read from disk or settings.

To add one, add its id to `provider.AgentProvider` and to `AgentProvider` in the window's
`protocol.ts`. The type checkers then name what is missing, including `chats_of` in
`server.py` and the factories in `drivers/setup.py`.
"""

from __future__ import annotations

from typing import assert_never

from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider, Provider


def provider(agent: AgentProvider) -> Provider:
    match agent:
        case "claude":
            return CLAUDE
        case "codex":
            return CODEX
        case _:
            assert_never(agent)


def lookup(agent: object) -> Provider | None:
    """Look up a stored or sent id, which may belong to an agent this build lacks."""
    for known in CHAT_AGENTS:
        if agent == known:
            return provider(known)
    return None


PROVIDERS: tuple[Provider, ...] = tuple(provider(agent) for agent in CHAT_AGENTS)
PROVIDER_HOMES = frozenset(record.home for record in PROVIDERS)
