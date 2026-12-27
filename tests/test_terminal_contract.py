"""terminal_messages.py and frontend/src/state/terminalProtocol.ts describe the same `terminal.*`
wire contract, the parsing approach of test_contract.py::test_client_messages_match."""

from __future__ import annotations

import re
import uuid
from pathlib import Path

from viki_agent import events
from viki_agent.code import terminal_messages

PROTOCOL = (
    Path(__file__).parents[1] / "frontend" / "src" / "state" / "terminalProtocol.ts"
).read_text(encoding="utf-8")


def _variant_fields(body: str) -> dict[str, set[str]]:
    """Every `{ type: "kind"; field: T; ... }` union member in `body` → its field names, `type`
    itself excluded. Tolerates one level of brace nesting (a `data: { ... }` payload)."""
    found: dict[str, set[str]] = {}
    for variant in re.findall(r"\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}", body):
        kind = re.search(r'type: "([\w.]+)"', variant)
        if kind:
            fields = re.findall(r"(\w+)(\??):", variant)
            found[kind.group(1)] = {name for name, opt in fields if name != "type"}
    return found


def test_client_messages_match_terminal_protocol() -> None:
    body = PROTOCOL.split("export type TerminalClientMessage =", 1)[1].split(
        "export type TerminalFrame =", 1
    )[0]
    ts = _variant_fields(body)
    expected = {kind: set(keys) for kind, keys in terminal_messages.CLIENT_MESSAGES.items()}
    assert ts == expected


def test_server_types_match_terminal_frame() -> None:
    body = PROTOCOL.split("export type TerminalFrame =", 1)[1]
    kinds = set(re.findall(r'type: "([\w.]+)"', body))
    assert kinds == set(terminal_messages.SERVER_TYPES)


def test_the_chat_socket_has_no_terminal_message() -> None:
    """events.CLIENT_MESSAGES (the chat socket's dict) must never grow a `terminal.` name: the
    socket uses `type` alone to decide whether a message is chat or terminal
    (`terminal_messages.is_terminal`), so the two dicts must stay disjoint (as
    test_the_chat_socket_has_no_check_message checks for `check` names)."""
    assert [name for name in events.CLIENT_MESSAGES if name.startswith("terminal.")] == []


def test_the_window_holds_a_size_to_the_servers_limits() -> None:
    limits = dict(re.findall(r"export const (MAX_COLS|MAX_ROWS) = (\d+);", PROTOCOL))
    cols, rows = int(limits["MAX_COLS"]), int(limits["MAX_ROWS"])

    def takes(c: int, r: int) -> bool:
        raw = {"type": "terminal.resize", "terminal_id": str(uuid.UUID(int=1))}
        raw |= {"cols": c, "rows": r}
        return terminal_messages.parse(raw) is not None

    assert takes(cols, rows)
    assert not takes(cols + 1, rows) and not takes(cols, rows + 1)
