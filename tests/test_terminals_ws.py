"""The in-window terminals wired through `create_app`, over the window socket and a real
pseudoterminal: a window gets no terminal frame it did not ask for; it lists, starts, attaches to,
types into, acknowledges and closes a shell; a start in an untrusted folder is refused before any
shell starts; a terminal in a ready worktree blocks that worktree's removal; a window that leaves
closes its terminal socket; and leaving the app's lifespan ends a shell still running."""

from __future__ import annotations

import base64
import os
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import WebSocketTestSession

from tests.test_server import authed, recv
from tests.workspace_code.test_roots_server import (
    JSON_HEADERS,
    _build,
    _create_worktree,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    needs_git,
    running,
)
from tests.workspace_code.test_terminal_launch import _code, _untrusted
from viki_agent import winproc
from viki_agent.code.terminal_socket import TerminalSocket

HANG_GUARD_S = 10.0  # a guard on a real shell's start, output and end
MARKER = b"viki-e2e-41"


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The pid of every shell the app starts, each through the real `winproc.start_pty` (the
    terminal service looks it up at call time)."""
    pids: list[int] = []
    real = winproc.start_pty

    def record(
        argv: Sequence[str],
        *,
        cwd: str | os.PathLike[str],
        env: Mapping[str, str],
        cols: int,
        rows: int,
    ) -> winproc.Pty:
        pty = real(argv, cwd=cwd, env=env, cols=cols, rows=rows)
        pids.append(pty.pid)
        return pty

    monkeypatch.setattr(winproc, "start_pty", record)
    return pids


def _request(ws: WebSocketTestSession, type_: str, **fields: Any) -> str:
    """Send one terminal message under a fresh request id; that id."""
    request_id = str(uuid.uuid4())
    ws.send_json({"type": type_, "request_id": request_id, **fields})
    return request_id


def _until(ws: WebSocketTestSession, wanted: Callable[[dict[str, Any]], bool]) -> dict[str, Any]:
    """The first frame `wanted` accepts; the frames before it are dropped."""
    deadline = time.monotonic() + HANG_GUARD_S
    while not wanted(frame := recv(ws, HANG_GUARD_S)):
        assert time.monotonic() < deadline, "the frame did not come"
    return frame


def _next_terminal_frame(ws: WebSocketTestSession) -> dict[str, Any]:
    return _until(ws, lambda frame: frame["type"].startswith("terminal."))


def _start(
    ws: WebSocketTestSession, workspace_id: str, worktree_id: str | None = None
) -> dict[str, Any]:
    """The answer to a shell start: its `terminal.started` or `terminal.refused`."""
    request_id = _request(
        ws,
        "terminal.start",
        workspace_id=workspace_id,
        worktree_id=worktree_id,
        agent="shell",
        cols=80,
        rows=24,
    )
    return _until(
        ws,
        lambda frame: (
            frame["type"] in {"terminal.started", "terminal.refused"}
            and frame["request_id"] == request_id
        ),
    )


def _listed(frame: dict[str, Any]) -> list[str]:
    return [row["terminal_id"] for row in frame["data"]["terminals"]]


def _read_until(
    ws: WebSocketTestSession, terminal_id: str, attach_id: str, seen: bytearray, marker: bytes
) -> None:
    """Read the attachment's output into `seen` until it holds `marker`, acknowledging every
    frame with the running total of raw bytes received, as a window does."""
    deadline = time.monotonic() + HANG_GUARD_S
    while marker not in seen:
        assert time.monotonic() < deadline, bytes(seen)
        frame = recv(ws, HANG_GUARD_S)
        if frame["type"] == "terminal.output" and frame["request_id"] == attach_id:
            seen += base64.b64decode(frame["data"]["data"])
            ws.send_json(
                {
                    "type": "terminal.ack",
                    "terminal_id": terminal_id,
                    "request_id": attach_id,
                    "bytes": len(seen),
                }
            )


def test_a_window_lists_starts_types_into_and_closes_a_shell(
    tmp_path: Path, started: list[int]
) -> None:
    folders = _folders(tmp_path)
    with running(_build(folders)) as client, authed(client) as ws, authed(client) as quiet:
        asked = _request(ws, "terminal.list")
        listed = _next_terminal_frame(ws)  # the first terminal frame answers the window's ask
        assert (listed["type"], listed["request_id"]) == ("terminal.list", asked)
        assert listed["data"]["supported"] is True and listed["data"]["terminals"] == []

        answer = _start(ws, folders.code_id)
        assert answer["type"] == "terminal.started", answer
        terminal_id = answer["data"]["terminal_id"]
        [pid] = started
        # Asked, not awaited as a push: pushes are coalesced and skip a list equal to the one last
        # sent, so a terminal started and closed within one `terminal_socket.LIST_INTERVAL_S` may
        # push nothing. After this reply, the close below has to push.
        asked = _request(ws, "terminal.list")
        listed = _until(
            ws, lambda frame: frame["type"] == "terminal.list" and frame["request_id"] == asked
        )
        assert [(row["terminal_id"], row["agent"]) for row in listed["data"]["terminals"]] == [
            (terminal_id, "shell")
        ]

        attach_id = _request(ws, "terminal.attach", terminal_id=terminal_id, cols=80, rows=24)
        first = _until(
            ws,
            lambda frame: frame["type"] == "terminal.output" and frame["request_id"] == attach_id,
        )
        assert first["data"]["terminal_id"] == terminal_id
        assert (first["data"]["reset"], first["data"]["replay"]) == (True, True)
        seen = bytearray(base64.b64decode(first["data"]["data"]))
        # Windows PowerShell and a POSIX shell both drop the empty quotes, so only the shell's
        # answer holds MARKER, not the echo of the typed line.
        typed = base64.b64encode(b'echo viki-e2e-4""1\r').decode("ascii")
        ws.send_json({"type": "terminal.input", "terminal_id": terminal_id, "data": typed})
        _read_until(ws, terminal_id, attach_id, seen, MARKER)

        ws.send_json({"type": "terminal.close", "terminal_id": terminal_id})
        _until(
            ws, lambda frame: frame["type"] == "terminal.list" and terminal_id not in _listed(frame)
        )
        assert winproc.process_start_time(pid) is None  # the close ended the shell

        # The second window never asked, so nothing above reached it.
        asked = _request(quiet, "terminal.list")
        listed = _next_terminal_frame(quiet)
        assert (listed["type"], listed["request_id"]) == ("terminal.list", asked)
        assert listed["data"]["terminals"] == []


def test_a_start_in_an_untrusted_folder_is_refused_before_any_shell(
    tmp_path: Path, started: list[int]
) -> None:
    folders = _folders(tmp_path)
    built = _build(folders)
    workspace_id = _untrusted(built, folders.vault.parent)
    with running(built) as client, authed(client) as ws:
        answer = _start(ws, workspace_id)
    assert (answer["type"], answer["data"]) == ("terminal.refused", {"code": "trust_required"})
    assert started == []


@needs_git
def test_a_terminal_in_a_ready_worktree_blocks_its_removal(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    built = _build(folders)
    with running(built) as client, authed(client) as ws:
        worktree = _create_worktree(client, built, folders)
        worktree_id = worktree["worktree_id"]
        assert _start(ws, folders.code_id, worktree_id)["type"] == "terminal.started"
        workspace = built.spaces.get(folders.code_id, kind="code")
        response = client.post(
            f"/api/v2/worktrees/{worktree_id}/remove",
            json={
                "policy_revision": workspace.policy_revision,
                "root_physical_id": workspace.root.physical_id,
            },
            headers=JSON_HEADERS,
        )
        assert _code(response, 409) == "worktree_in_use"
        assert Path(worktree["path"]).is_dir()
        row = built.state.store.get_worktree(worktree_id)
        assert row is not None and row["state"] == "ready"


def test_a_window_that_leaves_closes_its_terminal_socket(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Else the closed window's socket stays subscribed and attached to the terminal."""
    closed: list[TerminalSocket] = []

    class Recording(TerminalSocket):
        def close(self) -> None:
            closed.append(self)
            super().close()

    # The window socket looks the class up in `viki_agent.server` as it connects.
    monkeypatch.setattr("viki_agent.server.TerminalSocket", Recording)
    folders = _folders(tmp_path)
    with running(_build(folders)) as client:
        with authed(client) as ws:
            asked = _request(ws, "terminal.list")
            assert _next_terminal_frame(ws)["request_id"] == asked
            answer = _start(ws, folders.code_id)
            assert answer["type"] == "terminal.started", answer
            terminal_id = answer["data"]["terminal_id"]
            attach_id = _request(ws, "terminal.attach", terminal_id=terminal_id, cols=80, rows=24)
            _until(
                ws,
                lambda frame: (
                    frame["type"] == "terminal.output" and frame["request_id"] == attach_id
                ),
            )
            assert closed == []
        # Leaving `authed` waits for the socket's handler, whose `finally` closes it.
        assert len(closed) == 1


def test_leaving_the_app_ends_a_shell_still_running(tmp_path: Path, started: list[int]) -> None:
    folders = _folders(tmp_path)
    with running(_build(folders)) as client, authed(client) as ws:
        assert _start(ws, folders.code_id)["type"] == "terminal.started"
        assert winproc.process_start_time(started[0]) is not None
    [pid] = started
    assert winproc.process_start_time(pid) is None
