"""The same display semantics on Claude tool_use and Codex commandExecution."""

from __future__ import annotations

import pytest

from viki_agent.drivers.claude.mapper import CARD_REST_LIMIT, Mapper, tool_row
from viki_agent.drivers.codex.driver import history_events
from viki_agent.events import ToolDone, ToolStarted


@pytest.mark.parametrize(
    ("tool", "command", "head", "rest"),
    [
        ("Bash", "git status --short", "git", "status --short"),
        ("Bash", "bash -lc 'ls | count'", "ls", "| count"),
        ("Bash", '/bin/zsh -lc "rg  x  src"', "rg", "x src"),
        ("Bash", 'sh -c "echo one" && echo two', "sh", '-c "echo one" && echo two'),
        (
            "PowerShell",
            r'"C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -Command "Get-Item a"',
            "Get-Item",
            "a",
        ),
        ("PowerShell", "Get-Content a\nGet-Item b", "Get-Content", "a Get-Item b"),
        ("Bash", "x" * 500, "x" * 159 + "\u2026", ""),
        ("Bash", "echo " + "x" * 8400, "echo", "x" * 159 + "\u2026"),
    ],
)
def test_shell_actions_show_the_invocation_with_independent_output(
    tool: str, command: str, head: str, rest: str
) -> None:
    mapper = Mapper(vault="sample", mode="default", artifacts_enabled=True)
    args = {"command": command}
    call = {"type": "tool_use", "name": tool, "id": "x", "input": args}
    (claude,) = mapper.frame({"type": "assistant", "message": {"id": "m", "content": [call]}})
    item = {"id": "x", "type": "commandExecution", **args, "aggregatedOutput": "visible"}
    _, codex, output, _ = history_events([{"id": "t", "items": [item]}])
    assert isinstance(codex, ToolStarted) and isinstance(claude, ToolStarted)
    assert codex.row == claude.row
    assert (codex.row.head, codex.row.rest) == (head, rest)
    expected = command if len(command) <= 8192 else command[:8192] + "\n[Command truncated]"
    assert claude.data()["command"] == codex.data()["command"] == expected
    assert isinstance(output, ToolDone) and output.preview == "visible"
    # A terse row must not replace the actual command on a review card.
    card = tool_row(tool, args, "sample", limit=CARD_REST_LIMIT)
    assert card.head == command.split()[0]
