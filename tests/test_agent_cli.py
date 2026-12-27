"""Transport-level behavior of the viki-agent CLI: env/URL checks, exit-code mapping, AST pins
on the import allowlist and the single HTTPConnection call, and the real loopback headers."""

from __future__ import annotations

import ast
import http.server
import io
import json
import socket
import threading
from pathlib import Path
from typing import Any

import pytest

from viki_agent import agent_cli

SAMPLE_GRANT = "11111111-1111-4111-8111-111111111111"
HANG_GUARD_S = 30.0

_ALLOWED_IMPORTS = frozenset(
    {
        "__future__",
        "argparse",
        "collections.abc",
        "http.client",
        "json",
        "os",
        "re",
        "sys",
        "typing",
        "urllib.parse",
        "uuid",
    }
)


def _agent_cli_source() -> str:
    path = agent_cli.__file__
    assert path is not None
    return Path(path).read_text(encoding="utf-8")


def _imported_modules(source: str) -> set[str]:
    found: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            found |= {alias.name for alias in node.names}
        elif isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module)
    return found


def test_agent_cli_imports_only_the_allowed_stdlib_modules() -> None:
    assert _imported_modules(_agent_cli_source()) <= _ALLOWED_IMPORTS


def _httpconnection_call_sites(tree: ast.AST) -> list[ast.Call]:
    sites = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            name = (
                func.attr
                if isinstance(func, ast.Attribute)
                else (func.id if isinstance(func, ast.Name) else None)
            )
            if name == "HTTPConnection":
                sites.append(node)
    return sites


def test_the_only_httpconnection_call_uses_127_0_0_1_first() -> None:
    sites = _httpconnection_call_sites(ast.parse(_agent_cli_source()))
    assert len(sites) == 1
    first_arg = sites[0].args[0]
    assert isinstance(first_arg, ast.Constant)
    assert first_arg.value == "127.0.0.1"


def test_no_interactive_input() -> None:
    source = _agent_cli_source()
    assert "getpass" not in source
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            assert node.func.id != "input"
        if isinstance(node, ast.Attribute) and node.attr == "stdin":
            assert not (isinstance(node.value, ast.Name) and node.value.id == "sys")


def _unused_send(calls: list[Any]) -> agent_cli._Call:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        calls.append((method, path, body))
        return 200, {}

    return send


def _run(
    argv: list[str], env: dict[str, str], send: agent_cli._Call | None = None
) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    code = agent_cli.main(argv, env=env, send=send, out=out, err=err)
    return code, out.getvalue(), err.getvalue()


def _status_env() -> dict[str, str]:
    return {
        "VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{SAMPLE_GRANT}",
        "VIKI_AGENT_KEY": "k" * 20,
    }


def test_missing_env_exits_5_without_sending() -> None:
    calls: list[Any] = []
    code, _out, _err = _run(["status", "--json"], {}, _unused_send(calls))
    assert code == 5
    assert calls == []


BAD_URLS = [
    pytest.param(f"http://localhost:8765/api/agent/{SAMPLE_GRANT}", id="localhost"),
    pytest.param(f"http://[::1]:8765/api/agent/{SAMPLE_GRANT}", id="ipv6"),
    pytest.param(f"https://127.0.0.1:8765/api/agent/{SAMPLE_GRANT}", id="https"),
    pytest.param(f"http://10.0.0.5:8765/api/agent/{SAMPLE_GRANT}", id="other-host"),
    pytest.param(f"http://user@127.0.0.1:8765/api/agent/{SAMPLE_GRANT}", id="userinfo"),
    pytest.param(f"http://127.0.0.1:8765/api/agent/{SAMPLE_GRANT}?x=1", id="query"),
    pytest.param(f"http://127.0.0.1:99999/api/agent/{SAMPLE_GRANT}", id="port-over-65535"),
    pytest.param("http://127.0.0.1:8765/api/agent/not-a-grant", id="short-grant"),
]


@pytest.mark.parametrize("url", BAD_URLS)
def test_bad_url_exits_5_without_sending(url: str) -> None:
    calls: list[Any] = []
    env = {"VIKI_AGENT_URL": url, "VIKI_AGENT_KEY": "k" * 20}
    code, _out, _err = _run(["status", "--json"], env, _unused_send(calls))
    assert code == 5
    assert calls == []


BAD_KEYS = [
    pytest.param("short", id="too-short"),
    pytest.param("k" * 129, id="too-long"),
    pytest.param("has a space" + "x" * 10, id="bad-chars"),
]


@pytest.mark.parametrize("key", BAD_KEYS)
def test_bad_key_exits_5_without_sending(key: str) -> None:
    calls: list[Any] = []
    env = {
        "VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{SAMPLE_GRANT}",
        "VIKI_AGENT_KEY": key,
    }
    code, _out, _err = _run(["status", "--json"], env, _unused_send(calls))
    assert code == 5
    assert calls == []


def test_2xx_exits_0_and_prints_the_body() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 200, {"chat": {"session_id": "s"}}

    code, out, err = _run(["status", "--json"], _status_env(), send)
    assert code == 0
    assert err == ""
    assert json.loads(out) == {"chat": {"session_id": "s"}}


def test_success_without_json_is_indented() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 200, {"a": 1}

    code, out, err = _run(["status"], _status_env(), send)
    assert code == 0
    assert out == '{\n  "a": 1\n}\n'
    assert err == ""


def test_202_exits_3_and_prints_the_pending_body() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 202, {"pending": {"change_id": "c", "expires_in_s": 600}}

    code, out, _err = _run(["status", "--json"], _status_env(), send)
    assert code == 3
    assert json.loads(out)["pending"]["change_id"] == "c"


def test_202_with_a_run_body_exits_0() -> None:
    """A 202 without `pending` (a run already under way, not a held safety change) is not
    "waiting for Apply": it exits 0 like any other success."""

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 202, {"run": {"occurrence_id": "o1", "attempt_id": "a1", "session_id": "s1"}}

    code, out, _err = _run(["status", "--json"], _status_env(), send)
    assert code == 0
    assert json.loads(out)["run"]["occurrence_id"] == "o1"


def test_401_exits_5() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 401, {"error": {"code": "unauthorized", "message": "no"}}

    code, _out, _err = _run(["status", "--json"], _status_env(), send)
    assert code == 5


def test_409_exits_1_with_exactly_code_message_fix() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 409, {"error": {"code": "conflict", "message": "stale"}}

    code, out, err = _run(["status", "--json"], _status_env(), send)
    assert code == 1
    assert err == ""
    payload = json.loads(out)
    assert set(payload["error"]) == {"code", "message", "fix"}
    assert payload["error"] == {
        "code": "conflict",
        "message": "stale",
        "fix": "Run the command again.",
    }


def test_refused_connection_exits_4_without_json() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        raise ConnectionRefusedError

    code, out, err = _run(["status"], _status_env(), send)
    assert code == 4
    assert out == ""
    assert "error: VIKI Agent is not answering.\n" in err
    assert "fix: Open VIKI Agent, then run the command again.\n" in err


def test_refused_connection_exits_4_with_json() -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        raise ConnectionRefusedError

    code, out, err = _run(["status", "--json"], _status_env(), send)
    assert code == 4
    assert err == ""
    payload = json.loads(out)
    assert payload["error"]["code"] == "unreachable"
    assert payload["error"]["fix"] == "Open VIKI Agent, then run the command again."


def test_no_reply_after_sending_exits_4_with_its_own_message() -> None:
    """`_NoReply` is `_default_sender`'s own signal that the request may have landed; `main`
    must route it to its own message, code and fix, never the refused-connection branch."""

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        raise agent_cli._NoReply("boom")

    code, out, err = _run(["status", "--json"], _status_env(), send)
    assert code == 4
    assert err == ""
    payload = json.loads(out)
    assert payload["error"]["code"] == "no_reply"
    assert payload["error"]["message"] == (
        "VIKI Agent did not answer in time; the change may have been made."
    )
    assert payload["error"]["fix"] == (
        "Run `viki-agent status --json` to check before running it again."
    )


@pytest.mark.parametrize(
    ("argv", "listing"),
    [
        (["worktree", "new", "--project", "p", "--name", "n"], "worktree list"),
        (["worktree", "done", "x"], "worktree list"),
        (["worktree", "restore", "x"], "worktree list"),
        (["worktree", "set", "x", "--pin"], "worktree list"),
        (["worktree", "abort", "x"], "worktree health <id>"),
        (["worktree", "update", "x"], "worktree health <id>"),
        (["project", "fetch", "x"], "project health <id>"),
        (["chat", "start", "--worktree", "x", "--message", "go"], "chat list"),
        (["chat", "send", "x", "--message", "go"], "chat list"),
        (["chat", "stop", "x"], "chat list"),
    ],
)
def test_no_reply_names_the_list_that_shows_what_the_command_changed(
    argv: list[str], listing: str
) -> None:
    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        raise agent_cli._NoReply("boom")

    code, out, _err = _run([*argv, "--json"], _status_env(), send)
    error = json.loads(out)["error"]
    assert (code, error["code"]) == (4, "no_reply")
    assert error["fix"] == f"Run `viki-agent {listing}` to check before running it again."


@pytest.mark.parametrize(
    ("method", "operation", "slow"),
    [
        ("POST", "worktrees", True),
        ("POST", "worktrees/x/done", True),
        ("POST", "worktrees/x/restore", True),
        ("POST", "worktrees/x/update", True),
        ("POST", "worktrees/x/abort", True),
        ("GET", "projects/x/outside", True),
        ("GET", "projects/x/pulls", True),
        ("POST", "chats", True),
        ("GET", "worktrees", False),
        ("GET", "projects/x/health", False),
        ("GET", "chats", False),
        ("POST", "worktrees/x/set", False),
        ("POST", "chats/x/send", False),
    ],
)
def test_only_the_slow_operations_wait_longer_for_their_reply(
    monkeypatch: pytest.MonkeyPatch, method: str, operation: str, slow: bool
) -> None:
    waits: list[float] = []

    class Connection:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            self.sock = self

        def connect(self) -> None:
            pass

        def close(self) -> None:
            pass

        def settimeout(self, seconds: float) -> None:
            waits.append(seconds)

        def request(self, *_args: Any, **_kwargs: Any) -> None:
            raise TimeoutError

    monkeypatch.setattr(agent_cli.http.client, "HTTPConnection", Connection)
    with pytest.raises(agent_cli._NoReply):
        agent_cli._default_sender(1, "k")(method, f"/api/agent/{SAMPLE_GRANT}/{operation}", None)
    assert waits == [110 if slow else 60]


def test_key_never_appears_in_output() -> None:
    key = "s3cr3tkeyvalue0123456789ABCDEF"
    env = {
        "VIKI_AGENT_URL": f"http://127.0.0.1:8765/api/agent/{SAMPLE_GRANT}",
        "VIKI_AGENT_KEY": key,
    }

    def send(method: str, path: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        return 401, {"error": {"code": "unauthorized", "message": "The key is wrong or expired."}}

    out, err = io.StringIO(), io.StringIO()
    agent_cli.main(["status", "--json"], env=env, send=send, out=out, err=err)
    agent_cli.main(["status"], env=env, send=send, out=out, err=err)
    assert key not in out.getvalue()
    assert key not in err.getvalue()


def test_default_sender_sends_bearer_and_no_origin() -> None:
    seen: dict[str, str] = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen["authorization"] = self.headers.get("Authorization", "")
            seen["origin"] = self.headers.get("Origin", "<absent>")
            body = b'{"ok": true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            pass  # keep test output quiet

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        env = {
            "VIKI_AGENT_URL": f"http://127.0.0.1:{port}/api/agent/{SAMPLE_GRANT}",
            "VIKI_AGENT_KEY": "k" * 20,
        }
        code, out, _err = _run(["status", "--json"], env)  # send=None: the real transport
    finally:
        server.shutdown()
        thread.join(HANG_GUARD_S)
        server.server_close()

    assert code == 0
    assert json.loads(out) == {"ok": True}
    assert seen["authorization"] == "Bearer " + "k" * 20
    assert seen["origin"] == "<absent>"


def test_a_real_refused_connection_exits_4_with_the_unchanged_message() -> None:
    """Nothing was sent, through the real transport (not a fake `send` that merely raises
    ConnectionRefusedError): today's message, fix and code stay exactly as they were."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()  # bound a moment ago, never listened: the port now refuses a connection

    env = {
        "VIKI_AGENT_URL": f"http://127.0.0.1:{port}/api/agent/{SAMPLE_GRANT}",
        "VIKI_AGENT_KEY": "k" * 20,
    }
    code, out, err = _run(["status"], env)  # send=None: the real transport

    assert code == 4
    assert out == ""
    assert "error: VIKI Agent is not answering.\n" in err
    assert "fix: Open VIKI Agent, then run the command again.\n" in err


def test_timeout_after_the_request_was_sent_exits_4_with_its_own_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The server accepts the connection and reads the request whole; it just never answers
    (e.g. a slow admission lock). Only the reply-wait timeout can fire here, never the
    refused-connection path, so this pins the second branch of R7(a) through the real
    transport. REPLY_TIMEOUT_S is cut to 50ms so the test waits only that long for real."""
    monkeypatch.setattr(agent_cli, "REPLY_TIMEOUT_S", 0.05)
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    port = listener.getsockname()[1]
    accepted: list[socket.socket] = []

    def accept_and_read() -> None:
        connection, _addr = listener.accept()
        accepted.append(connection)
        connection.recv(65536)  # read the request whole; never reply

    thread = threading.Thread(target=accept_and_read, daemon=True)
    thread.start()
    try:
        env = {
            "VIKI_AGENT_URL": f"http://127.0.0.1:{port}/api/agent/{SAMPLE_GRANT}",
            "VIKI_AGENT_KEY": "k" * 20,
        }
        code, out, err = _run(["status"], env)  # send=None: the real transport
    finally:
        thread.join(HANG_GUARD_S)
        for connection in accepted:
            connection.close()
        listener.close()

    assert code == 4
    assert out == ""
    assert "error: VIKI Agent did not answer in time; the change may have been made.\n" in err
    assert "fix: Run `viki-agent status --json` to check before running it again.\n" in err


WS = "11111111-2222-4333-8444-555555555555"  # a project's id, as `project list` names it


@pytest.mark.parametrize(
    "argv", [["issues", "list"], ["issues", "view", "3"], ["pull"], ["pull", "--comments"]]
)
def test_issues_and_pull_need_a_project_id_and_send_nothing(argv: list[str]) -> None:
    calls: list[Any] = []
    code, out, _err = _run([*argv, "--json"], _status_env(), _unused_send(calls))
    assert code == agent_cli.EXIT_REFUSED
    error = json.loads(out)["error"]
    assert error["code"] == "workspace_required"
    assert "viki-agent project list" in error["fix"]
    assert calls == []


@pytest.mark.parametrize(
    ("argv", "operation"),
    [
        (["issues", "list", "--workspace", WS], f"issues/{WS}"),
        (["issues", "view", "3", "--workspace", WS], f"issues/{WS}/3"),
        (["pull", "--workspace", WS], f"pull/{WS}"),
        (["pull", "--comments", "--workspace", WS], f"pull/{WS}/comments"),
        (["project", "pulls", "demo"], "projects/demo/pulls"),
    ],
)
def test_issues_pull_and_project_pulls_call_their_operation(
    argv: list[str], operation: str
) -> None:
    calls: list[tuple[str, str]] = []

    def send(method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, Any]:
        calls.append((method, path))
        return 200, {}

    code, _out, _err = _run([*argv, "--json"], _status_env(), send)
    assert code == agent_cli.EXIT_OK
    assert calls == [("GET", f"/api/agent/{SAMPLE_GRANT}/{operation}")]


ODD = "a b/ü"  # a space, a slash and a non-ASCII letter: none may reach the path raw
ODD_Q = "a%20b%2F%C3%BC"
JAPANESE_Q = "%E7%A9%BA%E3%81%8D%E3%82%A6%E3%82%A9%E3%83%83%E3%83%81"


def _odd_send(calls: list[tuple[str, str]]) -> agent_cli._Call:
    """One reply that satisfies every command's preparatory read (routine list, worktree head)."""

    def send(method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, Any]:
        calls.append((method, path))
        routine = {"routine_id": ODD, "current_revision": 1, "state_revision": 1, "running": False}
        return 200, {"routines": [routine], "worktrees": [{"head_oid": "abc"}]}

    return send


@pytest.mark.parametrize(
    ("argv", "operation"),
    [
        (["routines", "test", ODD], f"routines/{ODD_Q}/run"),
        (["routines", "enable", ODD], f"routines/{ODD_Q}/enable"),
        (["bots", "trace", ODD], f"usage/sessions/{ODD_Q}"),
        (["bots", "files", ODD], f"bots/{ODD_Q}/files"),
        (["issues", "list", "--workspace", ODD], f"issues/{ODD_Q}"),
        (["issues", "view", "3", "--workspace", ODD], f"issues/{ODD_Q}/3"),
        (["pull", "--workspace", ODD, "--comments"], f"pull/{ODD_Q}/comments"),
        (["project", "show", ODD], f"projects/{ODD_Q}"),
        (["project", "health", ODD], f"projects/{ODD_Q}/health"),
        (["project", "pulls", ODD], f"projects/{ODD_Q}/pulls"),
        (["project", "fetch", ODD], f"projects/{ODD_Q}/fetch"),
        (["worktree", "set", ODD, "--pin"], f"worktrees/{ODD_Q}/set"),
        (["worktree", "done", ODD], f"worktrees/{ODD_Q}/done"),
        (["worktree", "restore", ODD], f"worktrees/{ODD_Q}/restore"),
        (["worktree", "health", ODD], f"worktrees/{ODD_Q}/health"),
        (["worktree", "update", ODD], f"worktrees/{ODD_Q}/update"),
        (["worktree", "abort", ODD], f"worktrees/{ODD_Q}/abort"),
        (["worktree", "move", ODD, "--name", "n"], f"worktrees/{ODD_Q}/move"),
        (["worktree", "outside", "--project", ODD], f"projects/{ODD_Q}/outside"),
        (["chat", "read", ODD], f"chats/{ODD_Q}"),
        (["chat", "send", ODD, "--message", "x"], f"chats/{ODD_Q}/send"),
        (["chat", "stop", ODD], f"chats/{ODD_Q}/stop"),
    ],
)
def test_every_path_segment_the_chat_gives_is_percent_encoded(
    argv: list[str], operation: str
) -> None:
    calls: list[tuple[str, str]] = []
    code, _out, _err = _run([*argv, "--json"], _status_env(), _odd_send(calls))
    assert code == agent_cli.EXIT_OK
    assert calls[-1][1] == f"/api/agent/{SAMPLE_GRANT}/{operation}"


@pytest.mark.parametrize(
    ("argv", "path"),
    [
        (["project", "show", "my project"], "projects/my%20project"),
        (["project", "show", "空きウォッチ"], f"projects/{JAPANESE_Q}"),
        (["chat", "stop", "abc def"], "chats/abc%20def/stop"),
        (["chat", "read", "a/b"], "chats/a%2Fb"),
    ],
)
def test_a_path_the_real_transport_could_not_send_raw_reaches_the_server_encoded(
    argv: list[str], path: str
) -> None:
    """Through the real transport: the server answers with its own refusal, not `no_reply` or a
    traceback (the request used to die before it was sent, or never get one)."""
    seen: list[str] = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def _answer(self) -> None:
            seen.append(self.path)
            body = json.dumps(
                {"error": {"code": "unknown_workspace", "message": "No such project."}}
            ).encode()
            self.send_response(404)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_GET = do_POST = _answer

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        env = {
            "VIKI_AGENT_URL": f"http://127.0.0.1:{server.server_address[1]}/api/agent/{SAMPLE_GRANT}",
            "VIKI_AGENT_KEY": "k" * 20,
        }
        code, out, _err = _run([*argv, "--json"], env)  # send=None: the real transport
    finally:
        server.shutdown()
        thread.join(HANG_GUARD_S)
        server.server_close()

    assert code == agent_cli.EXIT_REFUSED
    assert json.loads(out)["error"]["code"] == "unknown_workspace"
    assert seen == [f"/api/agent/{SAMPLE_GRANT}/{path}"]


def test_a_segment_that_cannot_be_encoded_is_refused_and_nothing_is_sent() -> None:
    calls: list[Any] = []
    code, out, _err = _run(
        ["project", "show", "\udc80", "--json"], _status_env(), _unused_send(calls)
    )  # a lone surrogate, as an undecodable command-line byte arrives
    assert code == agent_cli.EXIT_REFUSED
    error = json.loads(out)["error"]
    assert error["code"] == "invalid_input"
    assert error["code"] != "no_reply"
    assert calls == []


def test_exit_constants_match_the_design() -> None:
    assert (
        agent_cli.EXIT_OK,
        agent_cli.EXIT_REFUSED,
        agent_cli.EXIT_USAGE,
        agent_cli.EXIT_PENDING,
        agent_cli.EXIT_UNREACHABLE,
        agent_cli.EXIT_NO_KEY,
    ) == (0, 1, 2, 3, 4, 5)


def test_the_top_help_ends_with_the_code_work_sentence() -> None:
    ending = agent_cli.parser().epilog
    assert ending is not None and ending.startswith("Code changes go in a worktree: run viki-agent")
    assert ending in " ".join(agent_cli.parser().format_help().split())


@pytest.mark.parametrize(
    ("argv", "said"),
    [
        (["worktree", "--help"], "done deletes both"),
        (["worktree", "done", "--help"], "scratch folder is deleted, not archived"),
    ],
)
def test_the_worktree_help_says_done_deletes_the_scratch_folder(
    argv: list[str], said: str, capsys: pytest.CaptureFixture[str]
) -> None:
    code, _out, _err = _run(argv, {})

    assert code == 0
    assert said in " ".join(capsys.readouterr().out.split())


def test_help_exits_0() -> None:
    # argparse's own -h/--help action prints to the real stdout and exits; only the exit code
    # is this CLI's own contract to pin here.
    code, _out, _err = _run(["--help"], {})
    assert code == 0
