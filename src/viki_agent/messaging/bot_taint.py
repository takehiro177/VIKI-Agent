"""Which tool calls taint a Bot session: text from outside the vault and its owner.

A Bot session is tainted once it runs WebFetch or WebSearch (`web`) or any MCP tool (`mcp`):
their results are text nobody here wrote, and it can carry instructions. "Any MCP tool" includes
Claude Code's built-in MCP resource tools (`ListMcpResourcesTool`, `ReadMcpResourceTool`,
`ReadMcpResourceDirTool`: `reads_mcp_resource`), which return MCP server text too
but, unlike a server's own tools, carry no `mcp__` prefix. Taint is kept per
session (`bot_session_taint`), reaches every member of the Bot thread a session takes part in,
and survives Bot removal until the owner clears it or removes the workspace.
The write fence (`bot_fence`) refuses a marked session's writes to
instruction, skill and memory files. Shell commands can fetch the web too. Bash is unchecked.

Task, check and fix claims inherit the vault's existing marks before the first file-tool call.
The fence also checks the vault's current marks at each write by a session with a card run.
The inherited mark still guards writes. For learning, an app card run's own use of web or MCP
tools excludes it, while an inherited mark alone does not. For other sessions, including Bot
threads, a mark still excludes their turns from reflect and dream (`bot_episodes`).
"""

from __future__ import annotations

from collections.abc import Iterable

WEB_TOOLS = frozenset({"WebFetch", "WebSearch"})
SOURCES = ("web", "mcp")


def reads_mcp_resource(tool: str) -> bool:
    """Whether `tool` is one of Claude Code's own MCP resource tools, by what their names share,
    so that one a later version adds is no exception."""
    return "McpResource" in tool


def taint_source(tool: object) -> str | None:
    """The taint a call to `tool` adds, or None for a tool that reads only the owner's files."""
    if not isinstance(tool, str):
        return None
    if tool in WEB_TOOLS:
        return "web"
    if tool.startswith("mcp__") or reads_mcp_resource(tool):
        return "mcp"
    return None


def join_sources(sources: Iterable[str]) -> str:
    """The stored spelling of a set of sources: `web`, `mcp` or `web,mcp`."""
    kept = set(sources)
    if not kept or not kept <= set(SOURCES):
        raise ValueError("invalid taint sources")
    return ",".join(source for source in SOURCES if source in kept)
