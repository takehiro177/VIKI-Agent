"""Shared presentation of shell invocations. Never used for execution or approvals."""

from __future__ import annotations

import re

from viki_agent.events import ToolRow

ROW_LIMIT = 160
_COMMAND_LIMIT = 8192
# A shell path can be quoted and can contain spaces. Only unwrap known shell options and
# a single payload. Ambiguous quoting stays visible. The original accompanies the row.
_WRAPPER = re.compile(
    r"""(?ix)
    (?:"(?:[^"]*[/\\])?(?:powershell|pwsh|bash|sh|zsh)(?:\.exe)?"
       |(?:[^\s'"]*[/\\])?(?:powershell|pwsh|bash|sh|zsh)(?:\.exe)?)
    \s+(?:-(?:noprofile|nologo|noninteractive)\s+)*-(?:command|lc|c)\s+(.+)
    """
)


def command_detail(command: object) -> str | None:
    if not isinstance(command, str) or not command.strip():
        return None
    if len(command) > _COMMAND_LIMIT:
        return command[:_COMMAND_LIMIT] + "\n[Command truncated]"
    return command


def compact(text: str) -> str:
    return text if len(text) <= ROW_LIMIT else text[: ROW_LIMIT - 1] + "\u2026"


def shell_row(command: str) -> ToolRow:
    line = " ".join(command.split())
    if wrapper := _WRAPPER.fullmatch(line):
        payload = wrapper[1]
        if payload[0] not in "\"'":
            line = payload
        elif payload.count(payload[0]) == 2 and payload[-1] == payload[0]:
            line = payload[1:-1].strip()
    head, _, rest = line.partition(" ")
    return ToolRow(head=compact(head), rest=compact(rest))
