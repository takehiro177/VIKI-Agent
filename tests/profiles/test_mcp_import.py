"""The one-field MCP parser and its route use synthetic input and never connect to a server."""

from __future__ import annotations

import json
import logging
from pathlib import Path

import pytest

from tests.profiles.test_profiles_api import HEADERS, client
from viki_agent.profiles.mcp_config import (
    MAX_IMPORT_BYTES,
    MAX_SERVERS,
    McpConfigError,
    parse_source,
)

URL = "/api/v2/profiles/mcp/parse"


def server(
    name: str,
    *,
    url: str | None = None,
    command: str | None = None,
    args: list[str] | None = None,
) -> dict[str, object]:
    return {
        "name": name,
        "transport": "http" if url is not None else "stdio",
        "command": command,
        "args": args or [],
        "url": url,
        "note": None,
    }


@pytest.mark.parametrize("root", ["mcpServers", "servers"])
def test_json_block_keeps_names_and_arguments(root: str) -> None:
    result = parse_source(
        json.dumps(
            {
                root: {
                    "remote": {"type": "http", "url": "https://example.com/mcp"},
                    "echo": {"command": "example-mcp", "args": ["a b", "--stdio", ""]},
                }
            }
        ),
        [],
    )
    assert result == {
        "servers": [
            server("remote", url="https://example.com/mcp"),
            server("echo", command="example-mcp", args=["a b", "--stdio", ""]),
        ]
    }


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("https://example.com/mcp", server("example", url="https://example.com/mcp")),
        ("  https://mcp.example.com/v1\n", server("example", url="https://mcp.example.com/v1")),
        (
            "https://www.api.mcp.Example.com/x",
            server("example", url="https://www.api.mcp.Example.com/x"),
        ),
        ("http://localhost:8000/mcp", server("localhost", url="http://localhost:8000/mcp")),
        ("http://127.0.0.1:9/mcp", server("server", url="http://127.0.0.1:9/mcp")),
        ("https://mcp.api/x", server("server", url="https://mcp.api/x")),
        ("https://9lives.example/x", server("lives", url="https://9lives.example/x")),
    ],
)
def test_one_url_names_itself_from_the_host(text: str, expected: dict[str, object]) -> None:
    assert parse_source(text, []) == {"servers": [expected]}


def test_a_name_is_numbered_against_taken_names() -> None:
    result = parse_source("https://example.com/mcp", ["example", "example-2", "other"])
    assert result["servers"] == [server("example-3", url="https://example.com/mcp")]


def test_a_long_host_label_still_fits_the_name_pattern_after_numbering() -> None:
    label = "a" * 30  # over 26, under the 32-character run that reads as a secret
    taken = [label[:26]]
    (entry,) = parse_source(f"https://{label}.example/x", taken)["servers"]  # type: ignore[misc]
    assert entry["name"] == label[:24] + "-2"


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "claude mcp add --transport http docs https://example.com/mcp",
            server("docs", url="https://example.com/mcp"),
        ),
        (
            "claude mcp add -t http -s user docs https://example.com/mcp",
            server("docs", url="https://example.com/mcp"),
        ),
        (
            "claude mcp add docs https://example.com/mcp --scope project",
            server("docs", url="https://example.com/mcp"),
        ),
        (
            "claude mcp add --transport=http docs https://example.com/x",
            server("docs", url="https://example.com/x"),
        ),
        (
            "claude mcp add -s local files -- npx -y @scope/server-files C:\\work\\data",
            server("files", command="npx", args=["-y", "@scope/server-files", "C:\\work\\data"]),
        ),
        (
            "claude mcp add --transport stdio files -- example-mcp --flag 'a b'",
            server("files", command="example-mcp", args=["--flag", "a b"]),
        ),
    ],
)
def test_claude_mcp_add_line(text: str, expected: dict[str, object]) -> None:
    assert parse_source(text, []) == {"servers": [expected]}


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "npx -y @modelcontextprotocol/server-filesystem /work/data",
            server(
                "filesystem",
                command="npx",
                args=["-y", "@modelcontextprotocol/server-filesystem", "/work/data"],
            ),
        ),
        ("uvx mcp-server-git@1.2.3", server("git", command="uvx", args=["mcp-server-git@1.2.3"])),
        ("npx context7-mcp", server("context7", command="npx", args=["context7-mcp"])),
        (
            "C:\\work\\bin\\Example.exe",
            server("example", command="C:\\work\\bin\\Example.exe"),
        ),
        ("example-mcp --stdio", server("example-mcp", command="example-mcp", args=["--stdio"])),
        (
            'node "/work/my server/index.js"',
            server("index", command="node", args=["/work/my server/index.js"]),
        ),
    ],
)
def test_bare_command_line(text: str, expected: dict[str, object]) -> None:
    assert parse_source(text, []) == {"servers": [expected]}


def test_the_name_argument_wins_and_must_be_free() -> None:
    assert parse_source("https://example.com/mcp", ["example"], "mine") == {
        "servers": [server("mine", url="https://example.com/mcp")]
    }
    assert parse_source("claude mcp add docs https://example.com/x", [], "mine")["servers"] == [
        server("mine", url="https://example.com/x")
    ]
    with pytest.raises(McpConfigError) as caught:
        parse_source("https://example.com/mcp", ["mine"], "mine")
    assert caught.value.code == "duplicate_name"
    with pytest.raises(McpConfigError) as caught:
        parse_source("https://example.com/mcp", [], "Bad Name")
    assert caught.value.code == "invalid_name"


def test_an_explicit_name_that_is_taken_is_refused() -> None:
    for text in (
        "claude mcp add docs https://example.com/x",
        '{"mcpServers":{"docs":{"command":"a"}}}',
    ):
        with pytest.raises(McpConfigError) as caught:
            parse_source(text, ["docs"])
        assert caught.value.code == "duplicate_name"


def test_the_total_stays_within_the_server_cap() -> None:
    taken = [f"s{i}" for i in range(MAX_SERVERS)]
    with pytest.raises(McpConfigError) as caught:
        parse_source("https://example.com/mcp", taken)
    assert caught.value.code == "invalid_count"
    assert parse_source("https://example.com/mcp", taken[:-1])["servers"]


@pytest.mark.parametrize(
    "text",
    [
        "claude mcp add -e KEY=value docs -- npx pkg",
        "claude mcp add --env KEY=value docs -- npx pkg",
        "claude mcp add --env=KEY=value docs -- npx pkg",
        "claude mcp add -eKEY=value docs -- npx pkg",
        'claude mcp add --transport http docs https://example.com/x -H "X-A: b"',
        "claude mcp add --transport http docs https://example.com/x --header X",
        "claude mcp add --transport http docs https://example.com/x --client-id abc",
        "claude mcp add --transport http docs https://example.com/x --client-secret",
        "claude mcp add --transport http docs https://example.com/x --client-secret=abc",
        "docker run -e KEY image",
        "claude mcp add files -- example-mcp -e",
        '{"mcpServers":{"echo":{"command":"a","env":{}}}}',
        '{"mcpServers":{"echo":{"url":"https://example.com","headers":{}}}}',
        '{"mcpServers":{"echo":{"command":"a","args":["${EXAMPLE}"]}}}',
        "npx pkg ${EXAMPLE}",
        '{"mcpServers":{"echo":{"url":"https://example.com?token=value"}}}',
        "https://example.com/mcp?token=value",
        "npx pkg Bearer abc",
        "npx pkg " + "x" * 40,
    ],
)
def test_a_server_that_needs_a_key_is_refused(text: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(text, [])
    assert caught.value.code == "needs_key"


@pytest.mark.parametrize(
    "text",
    [
        "npx -y @acme/mcp-server --api-key sk_live_51Hx9",
        "npx -y @acme/mcp-server --api-key=sk_live_51Hx9",
        "npx -y @acme/mcp --token ghs_short123",
        "npx -y @acme/mcp --password hunter2",
        "claude mcp add acme -- npx -y @acme/mcp --access-token abc123",
        "uvx acme-mcp API_KEY=abc123",
        "claude mcp add acme -- npx -y @acme/mcp -eAPI_KEY=abc",
        "claude mcp add acme -- npx -y @acme/mcp -HAuthorization:x",
        "npx -y @acme/mcp --apikey abc",
        "npx -y @acme/mcp --auth abc",
        "npx -y @acme/mcp --authorization abc",
        "npx -y @acme/mcp --passwd abc",
        "npx -y @acme/mcp --secret abc",
        "npx -y @acme/mcp --client_secret abc",
        "npx -y @acme/mcp --bearer abc",
        "npx -y @acme/mcp --credential abc",
        "npx -y @acme/mcp --private-key abc",
        "npx -y @acme/mcp --api_key abc",
        "npx -y @acme/mcp ACCESS_TOKEN=abc",
        "npx -y @acme/mcp CLIENT_SECRET=abc",
        '{"mcpServers":{"acme":{"command":"npx","args":["-y","@acme/mcp","--api-key","abc"]}}}',
        "BRAVE_API_KEY=abc npx -y @acme/mcp",
        'BRAVE_API_KEY="abc" npx -y @acme/mcp',
        "'BRAVE_API_KEY=abc def' npx -y @acme/mcp",
        "DEBUG=abc LEVEL=2 npx -y @acme/mcp",
        "claude mcp add brave -- BRAVE_API_KEY=abc npx -y @acme/mcp",
        '{"mcpServers":{"acme":{"command":"API_KEY=abc","args":["npx"]}}}',
    ],
)
def test_a_key_passed_as_a_named_argument_is_refused(text: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(text, [])
    assert caught.value.code == "needs_key"
    assert "abc" not in str(caught.value) and "hunter2" not in str(caught.value)


KEY_SHAPED_ARGS = [
    "--secret-key abc",
    "--access-key abc",
    "--key abc",
    "--license-key abc",
    "--aws-secret-access-key abc",
    "--pat abc",
    "--passphrase abc",
    "--token:abc",
    "--Secret_Key=abc",
    "https://h.example.com/mcp?api_key=abc123",
    "https://h.example.com/mcp?apiKey=abc123",
    '"https://h.example.com/mcp?key=abc123"',
    "https://user:abc123@h.example.com/mcp",
    # The screen cannot tell a mode from a credential after a bare `--auth`; refusing costs the
    # user one step (adding the server in Claude Code instead).
    "--auth none",
]


@pytest.mark.parametrize("arg", KEY_SHAPED_ARGS)
@pytest.mark.parametrize(
    "shape",
    [
        "npx -y @acme/mcp {}",
        "npx mcp-remote {}",
        "claude mcp add acme -- npx -y @acme/mcp {}",
        "claude mcp add {} acme -- npx -y @acme/mcp",
    ],
    ids=["bare", "remote", "after-dashes", "before-dashes"],
)
def test_key_shaped_arguments_are_refused_in_every_position(shape: str, arg: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(shape.format(arg), [])
    assert caught.value.code == "needs_key"
    assert "abc" not in f"{caught.value} {caught.value.field}"


@pytest.mark.parametrize("arg", ["--secret-key=abc", "--token:abc", "--pat=abc"])
def test_key_shaped_json_arguments_are_refused(arg: str) -> None:
    source = json.dumps(
        {"mcpServers": {"acme": {"command": "npx", "args": ["-y", "@acme/mcp", arg]}}}
    )
    with pytest.raises(McpConfigError) as caught:
        parse_source(source, [])
    assert caught.value.code == "needs_key"


@pytest.mark.parametrize(
    "args",
    [
        ["-y", "@acme/mcp"],
        ["@acme/mcp", "--port", "3000"],
        ["@acme/mcp", "--stdio"],
        ["@acme/mcp", "--read-only"],
        ["@acme/mcp", "--config", "/work/acme.json"],
        ["@acme/mcp", "--allowed-directories", "/work/data"],
        ["@acme/mcp", "--author", "me"],
        ["@acme/mcp", "--auth-mode", "none"],
        ["@acme/mcp", "--oauth"],
        ["@acme/mcp", "--no-auth"],
        ["@acme/mcp", "--skip-auth"],
        ["@acme/mcp", "--disable-auth"],
        ["@acme/mcp", "--without-auth"],
        ["@acme/mcp", "-Hostname"],
        ["@acme/mcp", "--token-file", "/work/token.txt"],
        ["@acme/mcp", "--key-file", "/work/key.pem"],
        ["@acme/mcp", "--keyfile", "/work/key.pem"],
        ["@acme/mcp", "--public-key-path", "/work/key.pub"],
        ["@acme/mcp", "https://h.example.com/mcp"],
    ],
)
def test_ordinary_flags_are_not_taken_for_keys(args: list[str]) -> None:
    (entry,) = parse_source("npx " + " ".join(args), [])["servers"]  # type: ignore[misc]
    assert entry["args"] == args


def test_docker_run_without_keys_is_accepted() -> None:
    (entry,) = parse_source("docker run -i --rm image", [])["servers"]  # type: ignore[misc]
    assert entry["args"] == ["run", "-i", "--rm", "image"]


@pytest.mark.parametrize(
    "text",
    [
        "npx safe\u202e1lmth.exe",
        "npx -y @acme/mc\u200bp",
        "https://exa\u200bmple.com/mcp",
        "claude mcp add acme -- npx \u2066evil\u2069",
        '{"mcpServers":{"acme":{"command":"npx","args":["a\\u200bb"]}}}',
        '{"mcpServers":{"acme":{"command":"np\\u200bx"}}}',
    ],
    ids=["rlo-arg", "zwsp-arg", "zwsp-host", "isolates", "json-arg", "json-command"],
)
def test_unicode_format_characters_are_refused(text: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(text, [])
    assert caught.value.code == "forbidden_text"


@pytest.mark.parametrize(
    "text",
    [
        "claude mcp add --transport sse docs https://example.com/sse",
        "claude mcp add -t sse docs https://example.com/sse",
        "claude mcp add --transport=sse docs https://example.com/sse",
        '{"mcpServers":{"echo":{"type":"sse","url":"https://example.com"}}}',
    ],
)
def test_sse_is_refused(text: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(text, [])
    assert caught.value.code == "sse_unsupported"


@pytest.mark.parametrize(
    "text",
    [
        "[]",
        "(",
        "#comment",
        "ftp://example.com/x",
        "https://example.com/a b",
        "https://example.com/mcp https://example.com/other",
        "npx 'unclosed",
        'npx "unclosed',
        "npx -y pkg\nnpx -y other",
        "-y pkg",
        "claude",
        "claude mcp",
        "claude mcp list",
        "claude mcp add",
        "claude mcp add docs",
        "claude mcp add docs --",
        "claude mcp add docs -- ",
        "claude mcp add -t",
        "claude mcp add -t grpc docs https://example.com/x",
        "claude mcp add --bogus docs https://example.com/x",
        "claude mcp add docs https://example.com/x extra",
        "claude mcp add docs npx",
        "claude mcp add -t stdio docs https://example.com/x",
        "claude mcp add -t http docs -- npx pkg",
        "claude mcp add-json docs '{}'",
        "claude mcp add a b -- npx pkg",
        "   ",
    ],
)
def test_anything_else_is_unrecognized(text: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(text, [])
    assert caught.value.code in {"unrecognized", "invalid_length"}
    if text.strip():
        assert caught.value.code == "unrecognized"


@pytest.mark.parametrize(
    ("source", "reason"),
    [
        ('{"mcpServers":{"echo":{"command":"a","command":"b"}}}', "invalid_json"),
        ('{"mcpServers":{"echo":{},"echo":{}}}', "invalid_json"),
        ("{", "invalid_json"),
        ('{"mcpServers":{}}', "invalid_count"),
        ('{"mcpServers":{},"servers":{}}', "unknown_key"),
        ('{"servers":{},"inputs":[]}', "unknown_key"),
        ('{"mcpServers":{"bad name":{"command":"a"}}}', "invalid_name"),
        ('{"mcpServers":{"echo":{"type":"ws","url":"https://example.com"}}}', "invalid_transport"),
        ('{"mcpServers":{"echo":{"command":"a","cwd":"x"}}}', "unsupported_import"),
        ('{"mcpServers":{"echo":{"url":"http://remote.example/mcp"}}}', "invalid_url"),
        ("http://remote.example/mcp", "invalid_url"),
        (
            '{"mcpServers":{"echo":{"command":"a","url":"https://example.com"}}}',
            "invalid_combination",
        ),
        ('{"mcpServers":{"echo":{"command":"a","args":[NaN]}}}', "invalid_type"),
        ('{"mcpServers":{"echo":{"command":"a\\u0001"}}}', "forbidden_text"),
        pytest.param(" " * (MAX_IMPORT_BYTES + 1), "invalid_length", id="too-large"),
        ("", "invalid_length"),
        ("\ud800", "forbidden_text"),
    ],
)
def test_schema_refusals_keep_their_codes(source: str, reason: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(source, [])
    assert caught.value.code == reason


@pytest.mark.parametrize(
    ("text", "taken", "name"),
    [
        ("https://example.com/mcp", "example", None),
        ("https://example.com/mcp", [1], None),
        ("https://example.com/mcp", [], 5),
        (["https://example.com/mcp"], [], None),
        (None, [], None),
    ],
)
def test_arguments_of_the_wrong_type_are_refused(text: object, taken: object, name: object) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(text, taken, name)  # type: ignore[arg-type]
    assert caught.value.code == "invalid_type"


def test_the_profile_caps_and_secret_screening_hold() -> None:
    for entries in (
        {f"echo{i}": {"command": "a"} for i in range(9)},
        {"echo": {"command": "a", "args": ["x"] * 33}},
    ):
        with pytest.raises(McpConfigError):
            parse_source(json.dumps({"mcpServers": entries}), [])
    with pytest.raises(McpConfigError) as caught:
        parse_source("npx " + " ".join(["a"] * 40), [])
    assert caught.value.code == "invalid_count"


@pytest.mark.parametrize(
    "text",
    [
        "claude mcp add -e SECRET_VALUE_ONE=private-example-value docs -- npx pkg",
        "claude mcp add private-example-value https://example.com/x extra",
        "private-example-value 'unclosed",
        "ftp://private-example-value.example/x",
        '{"servers":{"echo":{"private-example-key":"private-example-value"}}}',
        '{"mcpServers":{"private example":{"command":"a"}}}',
        "https://private-example-value.example/a b",
        "http://private-example-value.example/mcp",
    ],
)
def test_no_error_echoes_the_input(text: str) -> None:
    with pytest.raises(McpConfigError) as caught:
        parse_source(text, [])
    shown = f"{caught.value} {caught.value.code} {caught.value.field} {caught.value!r}"
    assert "private" not in shown
    assert "example-value" not in shown


@pytest.mark.parametrize(
    "text",
    [
        '"' * (MAX_IMPORT_BYTES - 1),
        "-" * (MAX_IMPORT_BYTES - 1),
        "{" * (MAX_IMPORT_BYTES - 1),
        "\\" * (MAX_IMPORT_BYTES - 1),
        "'" * (MAX_IMPORT_BYTES - 1),
        "a " * (MAX_IMPORT_BYTES // 2 - 1),
        '{"a":' * (MAX_IMPORT_BYTES // 5 - 1),
        "[" * (MAX_IMPORT_BYTES - 1),
    ],
    ids=[
        "quotes",
        "dashes",
        "braces",
        "backslashes",
        "apostrophes",
        "tokens",
        "nested",
        "brackets",
    ],
)
def test_hostile_input_at_the_byte_cap_is_refused_fast(text: str) -> None:
    with pytest.raises(McpConfigError):
        parse_source(text, [])


def test_the_route_parses_and_errors_do_not_echo_source(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    with client(tmp_path) as api:
        response = api.post(
            URL,
            headers=HEADERS,
            json={"text": "npx -y example-mcp", "taken": ["other"], "name": None},
        )
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {
            "servers": [server("example", command="npx", args=["-y", "example-mcp"])]
        }
        refused = api.post(
            URL,
            headers=HEADERS,
            json={
                "text": "claude mcp add -e private-example-key=private-example-value d -- x",
                "taken": [],
                "name": None,
            },
        )
        assert refused.status_code == 400
        assert refused.json()["error"]["reason"] == "needs_key"
        assert "private-example" not in refused.text
        unknown = api.post(
            URL,
            headers=HEADERS,
            json={"text": "private-example-value 'x", "taken": [], "name": "a"},
        )
        assert unknown.json()["error"]["reason"] == "unrecognized"
        assert "private-example" not in unknown.text
        assert api.get("/api/v2/profiles", headers=HEADERS).json() == {"profiles": []}
    assert "private-example" not in caplog.text
    assert "example-mcp" not in caplog.text


def test_the_route_takes_exactly_text_taken_and_name(tmp_path: Path) -> None:
    with client(tmp_path) as api:
        for body in (
            {"text": "npx pkg", "taken": []},
            {"text": "npx pkg", "taken": [], "name": None, "extra": 1},
            {"json": "{}"},
        ):
            assert api.post(URL, headers=HEADERS, json=body).status_code == 400
        retired = api.post("/api/v2/profiles/mcp/import", headers=HEADERS, json={"json": "{}"})
        assert retired.status_code == 404


@pytest.mark.parametrize(
    ("headers", "status"),
    [
        ({}, 401),
        ({"Authorization": "Bearer synthetic"}, 403),
        ({**HEADERS, "Origin": "https://untrusted.example"}, 403),
    ],
)
def test_parse_requires_token_and_origin(tmp_path: Path, headers: dict, status: int) -> None:
    with client(tmp_path) as api:
        response = api.post(
            URL, headers=headers, json={"text": "npx pkg", "taken": [], "name": None}
        )
        assert response.status_code == status
        assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "text",
    [
        "C:/tools/a=b/server.exe --stdio",
        "./run=1 --stdio",
        "npx -y @acme/mcp https://example.com/a=b",
    ],
)
def test_an_equals_sign_that_is_not_an_assignment_stays(text: str) -> None:
    parse_source(text, [])
