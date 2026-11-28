"""`terminal_messages.parse` validates untrusted `terminal.*` client messages; `terminal_messages
.frame` builds the server envelope. Field rules come from the plan's section 4, mirrored in
`frontend/src/state/terminalProtocol.ts` (checked against this module in
tests/test_terminal_contract.py, not here)."""

from __future__ import annotations

import ast
import base64
from pathlib import Path
from typing import Any

import pytest

from viki_agent.code import terminal_messages
from viki_agent.code.terminal_messages import (
    CLIENT_MESSAGES,
    MAX_INPUT_BYTES,
    SERVER_TYPES,
    frame,
    is_terminal,
    parse,
)

_REQUEST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"  # hex letters: .upper() must change the value
_WORKSPACE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
_TERMINAL_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"


def _b64(payload: bytes) -> str:
    return base64.b64encode(payload).decode("ascii")


# One good-form message per `terminal.*` client type, keyed by type.
VALID: dict[str, dict[str, Any]] = {
    "terminal.list": {"type": "terminal.list", "request_id": _REQUEST_ID},
    "terminal.agents": {"type": "terminal.agents", "request_id": _REQUEST_ID},
    "terminal.start": {
        "type": "terminal.start",
        "request_id": _REQUEST_ID,
        "workspace_id": _WORKSPACE_ID,
        "worktree_id": None,
        "agent": "claude",
        "cols": 80,
        "rows": 24,
    },
    "terminal.attach": {
        "type": "terminal.attach",
        "terminal_id": _TERMINAL_ID,
        "request_id": _REQUEST_ID,
        "cols": 80,
        "rows": 24,
    },
    "terminal.detach": {
        "type": "terminal.detach",
        "terminal_id": _TERMINAL_ID,
        "request_id": _REQUEST_ID,
    },
    "terminal.ack": {
        "type": "terminal.ack",
        "terminal_id": _TERMINAL_ID,
        "request_id": _REQUEST_ID,
        "bytes": 1024,
    },
    "terminal.input": {
        "type": "terminal.input",
        "terminal_id": _TERMINAL_ID,
        "data": _b64(b"hello"),
    },
    "terminal.resize": {
        "type": "terminal.resize",
        "terminal_id": _TERMINAL_ID,
        "cols": 80,
        "rows": 24,
    },
    "terminal.close": {"type": "terminal.close", "terminal_id": _TERMINAL_ID},
}


def test_client_messages_and_server_types_are_the_expected_shape() -> None:
    assert set(CLIENT_MESSAGES) == set(VALID)
    assert all(isinstance(fields, frozenset) for fields in CLIENT_MESSAGES.values())
    assert {
        "terminal.list",
        "terminal.agents",
        "terminal.started",
        "terminal.refused",
        "terminal.output",
    } == SERVER_TYPES
    assert MAX_INPUT_BYTES == 65536


@pytest.mark.parametrize("message_type", sorted(VALID))
def test_good_form_parses(message_type: str) -> None:
    raw = VALID[message_type]
    result = parse(raw)
    assert result is not None
    parsed_type, fields = result
    assert parsed_type == message_type
    expected = {k: v for k, v in raw.items() if k != "type"}
    if message_type == "terminal.input":
        expected["data"] = b"hello"
    assert fields == expected


@pytest.mark.parametrize("message_type", sorted(VALID))
def test_is_terminal_is_true_for_every_known_type(message_type: str) -> None:
    assert is_terminal(VALID[message_type]) is True


def test_is_terminal_is_true_for_an_unrecognized_terminal_type_too() -> None:
    assert is_terminal({"type": "terminal.bogus"}) is True  # routes here; parse() rejects it


@pytest.mark.parametrize(
    "raw", [None, [], "terminal.list", 42, {"type": "chat.message"}, {}, {"no_type": 1}]
)
def test_is_terminal_is_false_for_non_terminal_or_non_dict(raw: Any) -> None:
    assert is_terminal(raw) is False


@pytest.mark.parametrize("raw", [None, [], "terminal.list", 42, True])
def test_parse_rejects_non_dict(raw: Any) -> None:
    assert parse(raw) is None


@pytest.mark.parametrize(
    "raw",
    [
        {},
        {"type": "terminal.unknown", "request_id": _REQUEST_ID},
        {"type": "chat.message"},
        {"type": 1},
        {"type": ["terminal.list"]},
    ],
)
def test_parse_rejects_missing_or_unknown_type(raw: dict[str, Any]) -> None:
    assert parse(raw) is None


def test_parse_rejects_a_missing_required_key() -> None:
    for missing in CLIENT_MESSAGES["terminal.start"]:
        raw = {k: v for k, v in VALID["terminal.start"].items() if k != missing}
        assert parse(raw) is None, missing
    # The single-field case too.
    assert parse({"type": "terminal.close"}) is None


def test_parse_rejects_an_extra_key() -> None:
    raw = {**VALID["terminal.list"], "extra": "nope"}
    assert parse(raw) is None


@pytest.mark.parametrize("bad", [True, False])
def test_parse_rejects_bool_as_int_for_cols_rows_bytes(bad: bool) -> None:
    assert parse({**VALID["terminal.start"], "cols": bad}) is None
    assert parse({**VALID["terminal.resize"], "rows": bad}) is None
    assert parse({**VALID["terminal.ack"], "bytes": bad}) is None


def test_parse_rejects_float_for_cols_rows_bytes() -> None:
    assert parse({**VALID["terminal.start"], "cols": 80.0}) is None
    assert parse({**VALID["terminal.resize"], "rows": 24.0}) is None
    assert parse({**VALID["terminal.ack"], "bytes": 1024.0}) is None


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("cols", 1),
        ("cols", 501),
        ("rows", 0),
        ("rows", 201),
    ],
)
def test_parse_rejects_cols_and_rows_out_of_range(field: str, value: int) -> None:
    assert parse({**VALID["terminal.resize"], field: value}) is None


@pytest.mark.parametrize(("cols", "rows"), [(2, 1), (500, 200)])
def test_parse_accepts_cols_and_rows_at_the_boundary(cols: int, rows: int) -> None:
    assert parse({**VALID["terminal.resize"], "cols": cols, "rows": rows}) is not None


@pytest.mark.parametrize("value", [-1, 1 << 53])
def test_parse_rejects_bytes_out_of_range(value: int) -> None:
    assert parse({**VALID["terminal.ack"], "bytes": value}) is None


@pytest.mark.parametrize("value", [0, (1 << 53) - 1])
def test_parse_accepts_bytes_at_the_boundary(value: int) -> None:
    assert parse({**VALID["terminal.ack"], "bytes": value}) is not None


@pytest.mark.parametrize(
    ("message_type", "field"),
    [
        ("terminal.list", "request_id"),
        ("terminal.start", "workspace_id"),
        ("terminal.close", "terminal_id"),
    ],
)
def test_parse_rejects_an_upper_case_uuid(message_type: str, field: str) -> None:
    raw = dict(VALID[message_type])
    raw[field] = raw[field].upper()
    assert parse(raw) is None


def test_parse_rejects_a_non_uuid_id() -> None:
    assert parse({**VALID["terminal.list"], "request_id": "not-a-uuid"}) is None


def test_parse_accepts_worktree_id_null_and_rejects_bad_worktree_id() -> None:
    assert parse({**VALID["terminal.start"], "worktree_id": None}) is not None
    ok = {**VALID["terminal.start"], "worktree_id": _WORKSPACE_ID}
    assert parse(ok) is not None
    assert parse({**VALID["terminal.start"], "worktree_id": "not-a-uuid"}) is None
    assert parse({**VALID["terminal.start"], "worktree_id": _WORKSPACE_ID.upper()}) is None


@pytest.mark.parametrize("agent", ["Claude", "has_underscore", "", "a" * 33, "space here"])
def test_parse_rejects_a_malformed_agent(agent: str) -> None:
    assert parse({**VALID["terminal.start"], "agent": agent}) is None


@pytest.mark.parametrize("agent", ["claude", "a", "a" * 32, "gpt-5-codex"])
def test_parse_accepts_a_well_formed_agent(agent: str) -> None:
    assert parse({**VALID["terminal.start"], "agent": agent}) is not None


@pytest.mark.parametrize("data", ["not base64!!!", "éééé", "aGk=é", "\ud800"])
def test_parse_rejects_base64_junk(data: str) -> None:
    # A non-ASCII character or a lone surrogate fails before base64 decoding, as a ValueError.
    assert parse({**VALID["terminal.input"], "data": data}) is None


# JSON values a field refuses, or that belong to another field.
_HOSTILE: list[Any] = [
    "",
    "éééé",
    "\ud800",
    "٠" * 32,  # Arabic-Indic zeros: int(..., 16) reads them as hex digits
    "A" * (2 * MAX_INPUT_BYTES),
    None,
    True,
    -1,
    1 << 64,
    1.5,
    float("nan"),
    [],
    {"type": "terminal.list"},
]


@pytest.mark.parametrize("message_type", sorted(VALID))
def test_parse_answers_none_or_its_fields_for_any_json_value_in_any_field(
    message_type: str,
) -> None:
    for name in VALID[message_type]:
        for value in _HOSTILE:
            result = parse({**VALID[message_type], name: value})
            assert result is None or result[0] == message_type, (name, value)


def test_parse_rejects_zero_decoded_bytes() -> None:
    assert parse({**VALID["terminal.input"], "data": _b64(b"")}) is None


def test_parse_rejects_65537_decoded_bytes() -> None:
    assert parse({**VALID["terminal.input"], "data": _b64(b"x" * (MAX_INPUT_BYTES + 1))}) is None


def test_parse_accepts_1_and_max_decoded_bytes() -> None:
    one = parse({**VALID["terminal.input"], "data": _b64(b"x")})
    assert one is not None
    assert one[1]["data"] == b"x"
    full = parse({**VALID["terminal.input"], "data": _b64(b"x" * MAX_INPUT_BYTES)})
    assert full is not None
    assert full[1]["data"] == b"x" * MAX_INPUT_BYTES


def test_frame_builds_the_v2_envelope_with_empty_session_id() -> None:
    assert frame(
        "terminal.output",
        generation="gen-1",
        request_id="req-1",
        seq=3,
        data={"terminal_id": _TERMINAL_ID, "reset": False, "data": "aGk="},
    ) == {
        "v": 2,
        "type": "terminal.output",
        "session_id": "",
        "generation": "gen-1",
        "request_id": "req-1",
        "seq": 3,
        "data": {"terminal_id": _TERMINAL_ID, "reset": False, "data": "aGk="},
    }


def test_frame_defaults_request_id_and_seq() -> None:
    result = frame("terminal.list", generation="gen-1", data={"terminals": []})
    assert result["request_id"] == ""
    assert result["seq"] == 0


def test_code_terminal_messages_does_not_import_server() -> None:
    """Spec: `code/` does not import `server.py`. The parser for untrusted terminal input must
    stay independent of the transport module it is validated against."""
    tree = ast.parse(Path(terminal_messages.__file__).read_text(encoding="utf-8"))
    modules = {
        alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.Import)
        for alias in node.names
    } | {node.module for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module}
    assert not any("server" in module for module in modules)
