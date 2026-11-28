"""Validates `terminal.*` client messages and builds `terminal.*` server frames: the wire
contract for the in-window terminal (Terminals), independent of the chat socket in `server.py`.
Field rules and the type lists mirror `frontend/src/state/terminalProtocol.ts`
(`TerminalClientMessage`, `TerminalFrame`); `tests/test_terminal_contract.py` keeps the two in
step. This module must not import `server.py`: it parses untrusted terminal input and stays
independent of the transport it is validated against.
"""

from __future__ import annotations

import base64
import re
import uuid
from typing import Any

MAX_INPUT_BYTES = 64 << 10  # 65536; terminal.input's `data`, decoded

_AGENT_RE = re.compile(r"[a-z0-9-]{1,32}")  # fullmatch, not match: no `$`-before-newline leniency

_UUID_FIELDS = frozenset({"request_id", "workspace_id", "terminal_id"})

_MAX_BYTES_FIELD = (1 << 53) - 1

# Required fields per `terminal.*` client type, excluding `type` itself. Every field is
# required: no variant of TerminalClientMessage has an optional member.
CLIENT_MESSAGES: dict[str, frozenset[str]] = {
    "terminal.list": frozenset({"request_id"}),
    "terminal.agents": frozenset({"request_id"}),
    "terminal.start": frozenset(
        {"request_id", "workspace_id", "worktree_id", "agent", "cols", "rows"}
    ),
    "terminal.attach": frozenset({"terminal_id", "request_id", "cols", "rows"}),
    "terminal.detach": frozenset({"terminal_id", "request_id"}),
    "terminal.ack": frozenset({"terminal_id", "request_id", "bytes"}),
    "terminal.input": frozenset({"terminal_id", "data"}),
    "terminal.resize": frozenset({"terminal_id", "cols", "rows"}),
    "terminal.close": frozenset({"terminal_id"}),
}

# The five `terminal.*` server frame types (TerminalFrame in terminalProtocol.ts).
SERVER_TYPES: frozenset[str] = frozenset(
    {"terminal.list", "terminal.agents", "terminal.started", "terminal.refused", "terminal.output"}
)


def is_terminal(raw: Any) -> bool:
    """True for any dict whose `type` is a `terminal.`-prefixed string, valid or not: the
    socket's signal to route the message to `parse` instead of the chat `events.CLIENT_MESSAGES`
    path."""
    return (
        isinstance(raw, dict)
        and isinstance(raw.get("type"), str)
        and raw["type"].startswith("terminal.")
    )


def _is_canonical_uuid(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        return False
    return str(parsed) == value


def _valid_field(name: str, value: Any) -> bool:
    if name in _UUID_FIELDS:
        return _is_canonical_uuid(value)
    if name == "worktree_id":
        return value is None or _is_canonical_uuid(value)
    if name == "agent":
        return isinstance(value, str) and _AGENT_RE.fullmatch(value) is not None
    if name == "cols":
        return type(value) is int and 2 <= value <= 500
    if name == "rows":
        return type(value) is int and 1 <= value <= 200
    if name == "bytes":
        return type(value) is int and 0 <= value <= _MAX_BYTES_FIELD
    if name == "data":
        return isinstance(value, str)
    return False


def parse(raw: Any) -> tuple[str, dict[str, Any]] | None:
    """A structurally valid `terminal.*` client message: a JSON object with exactly `type` plus
    its type's required keys, each field the shape section 4 of the plan gives it. `type(x) is
    int` for `cols`/`rows`/`bytes`, so a bool or a float is refused; id fields are canonical
    lower-case UUIDs; `worktree_id` is a UUID or None; `agent` matches `^[a-z0-9-]{1,32}$`.

    `terminal.input`'s `data` must additionally be strict base64
    (`base64.b64decode(..., validate=True)`) decoding to 1 to `MAX_INPUT_BYTES` bytes; those
    decoded bytes replace the base64 string under `data` in the returned fields. Anything else
    answers None, whatever JSON values its fields hold.
    """
    if not isinstance(raw, dict):
        return None
    type_ = raw.get("type")
    if not isinstance(type_, str) or type_ not in CLIENT_MESSAGES:
        return None
    required = CLIENT_MESSAGES[type_]
    if set(raw) != {"type", *required}:
        return None
    fields: dict[str, Any] = {}
    for name in required:
        value = raw[name]
        if not _valid_field(name, value):
            return None
        fields[name] = value
    if "data" in fields:
        try:
            decoded = base64.b64decode(fields["data"], validate=True)
        except ValueError:  # binascii.Error, or a str holding a non-ASCII character
            return None
        if not 1 <= len(decoded) <= MAX_INPUT_BYTES:
            return None
        fields["data"] = decoded
    return type_, fields


def frame(
    type_: str, *, generation: str, request_id: str = "", seq: int = 0, data: dict[str, Any]
) -> dict[str, Any]:
    """One `terminal.*` server frame, VIKI envelope v2. `session_id` is always "": a terminal is
    not a chat session."""
    return {
        "v": 2,
        "type": type_,
        "session_id": "",
        "generation": generation,
        "request_id": request_id,
        "seq": seq,
        "data": data,
    }
