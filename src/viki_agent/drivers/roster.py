"""The chat providers: one static table in the source, never read from disk or settings.

See "Add a chat provider" in CONTRIBUTING.md.
"""

from __future__ import annotations

from typing import assert_never

from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.copilot.record import COPILOT
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider, Provider


def provider(agent: AgentProvider) -> Provider:
    match agent:
        case "claude":
            return CLAUDE
        case "codex":
            return CODEX
        case "copilot":
            return COPILOT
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


# Kept off limits until its provider can declare it.
_GEMINI_INSTRUCTION = "gemini.md"
# Every agent's instruction files, in lower case. One that has its place in a folder is a path.
INSTRUCTIONS = frozenset(
    path.casefold() for record in PROVIDERS for path in record.instructions
) | {_GEMINI_INSTRUCTION}


def instruction_file(relative: str) -> bool:
    """Whether a path in a vault or a project, with `/` between its parts, is an agent's
    instruction file, in whichever folder the agent would work."""
    name = f"/{relative.casefold()}"
    return any(name.endswith(f"/{path}") for path in INSTRUCTIONS)


_AGENT_PLACES = PROVIDER_HOMES | {
    path.casefold() for record in PROVIDERS for path in record.project_paths
}


def agent_place(relative: str) -> bool:
    """Whether a path in a project, with `/` between its parts, is or lies in a place where an
    agent finds settings, hooks, servers or skills."""
    name = f"/{relative.casefold()}/"
    return any(f"/{place}/" in name for place in _AGENT_PLACES)
