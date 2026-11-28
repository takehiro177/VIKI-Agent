"""Sign in for one Claude account: `POST /api/v2/provider/login?account=<id>` starts the same
`control.login_argv` with that account's folder as `CLAUDE_CONFIG_DIR` in its console, and
`winproc.open_console` passes such a variable on every OS (the `.command` file exports it on
macOS)."""

from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.test_server import BEARER, ORIGIN
from tests.test_winproc import _program
from tests.workspace_code.test_open_terminal import _record
from viki_agent import winproc
from viki_agent.accounts import ClaudeAccounts
from viki_agent.app import provider_login
from viki_agent.app.provider_login import provider_login_routes
from viki_agent.drivers.claude import control

PATH = "/api/v2/provider/login"
CLICK = {**BEARER, "origin": ORIGIN}
WORK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
GONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
KEEP_OPEN = '"$0" "$@"; exec "${SHELL:-/bin/sh}"'


@pytest.fixture(autouse=True)
def supported(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(provider_login, "LOGIN_SUPPORTED", True)


def _app(tmp_path: Path, accounts: ClaudeAccounts | None) -> Starlette:
    workers: set[asyncio.Task[Any]] = set()
    return Starlette(
        routes=provider_login_routes(
            cli=lambda: tmp_path / "claude.exe",
            authorized=lambda request: (
                request.headers.get("authorization") == BEARER["authorization"]
            ),
            origins=frozenset({ORIGIN}),
            workers=workers,
            accounts=accounts,
        )
    )


def test_a_sign_in_for_an_account_sets_only_that_accounts_variable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    opened: list[tuple[list[str], dict[str, str]]] = []

    def record(
        argv: Sequence[str],
        *,
        cwd: str | os.PathLike[str],
        env: Mapping[str, str],
        exports: Mapping[str, str] | None = None,
    ) -> None:
        opened.append((list(argv), dict(exports or {})))

    monkeypatch.setattr(winproc, "open_console", record)
    work = tmp_path / "claude-work"
    accounts = ClaudeAccounts(
        tmp_path / "home", [{"id": WORK, "label": "Work", "folder": str(work)}]
    )
    with TestClient(_app(tmp_path, accounts)) as client:
        answers = [
            client.post(PATH + query, headers=CLICK)
            for query in ("", f"?account={WORK}", "?account=default")
        ]
        unknown = client.post(PATH + f"?account={GONE}", headers=CLICK)
        extra = client.post(PATH + f"?account={WORK}&x=1", headers=CLICK)
        other = client.post(PATH + "?who=me", headers=CLICK)
    assert [answer.status_code for answer in answers] == [200, 200, 200]
    argv = control.login_argv((str((tmp_path / "claude.exe").absolute()),))
    assert opened == [(argv, {}), (argv, {"CLAUDE_CONFIG_DIR": str(work)}), (argv, {})]
    assert (unknown.status_code, unknown.json()["error"]["code"]) == (400, "unknown_account")
    assert [r.json()["error"]["code"] for r in (extra, other)] == ["invalid_query"] * 2
    assert len(opened) == 3  # no refusal opened a console


def test_without_accounts_a_sign_in_takes_no_query(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(winproc, "open_console", lambda *_a, **_k: pytest.fail("opened"))
    with TestClient(_app(tmp_path, None)) as client:
        refused = client.post(PATH + f"?account={WORK}", headers=CLICK)
    assert (refused.status_code, refused.json()["error"]["code"]) == (400, "invalid_query")


def test_an_exported_variable_joins_the_linux_consoles_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _record(monkeypatch)
    monkeypatch.setattr(sys, "platform", "linux")
    terminal = _program(tmp_path / "bin" / "xdg-terminal-exec")
    env = {"PATH": str(terminal.parent), "CLAUDE_CONFIG_DIR": "/old"}
    argv = control.login_argv(["/opt/claude"])
    winproc.open_console(argv, cwd=tmp_path, env=env, exports={"CLAUDE_CONFIG_DIR": "/work"})
    assert calls == [
        {
            "argv": [str(terminal), "/bin/sh", "-c", KEEP_OPEN, *argv],
            "cwd": tmp_path,
            "env": {"PATH": str(terminal.parent), "CLAUDE_CONFIG_DIR": "/work"},
            "creationflags": 0,
        }
    ]
    assert env["CLAUDE_CONFIG_DIR"] == "/old"  # the caller's mapping is not changed


def test_the_macos_command_file_exports_the_variable_before_the_command(tmp_path: Path) -> None:
    """Terminal runs the file in its own environment, so the file itself sets the variable."""
    script = winproc._command_file(
        ["/Apps/claude", "auth"],
        tmp_path,
        str(tmp_path),
        exports={"CLAUDE_CONFIG_DIR": "/Users/a b/it's"},
    )
    lines = script.read_text(encoding="utf-8").splitlines()
    assert lines[3:5] == [
        "export CLAUDE_CONFIG_DIR='/Users/a b/it'\"'\"'s'",
        "/Apps/claude auth",
    ]


@pytest.mark.parametrize("platform", ["win32", "darwin", "linux"])
@pytest.mark.parametrize(
    "exports",
    [{"claude-config": "/x"}, {"CLAUDE_CONFIG_DIR": "/a\nb"}, {"": "/x"}],
    ids=["name", "newline", "empty-name"],
)
def test_an_export_that_cannot_be_passed_as_it_is_starts_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, platform: str, exports: dict[str, str]
) -> None:
    calls = _record(monkeypatch)
    monkeypatch.setattr(sys, "platform", platform)
    with pytest.raises(ValueError):
        winproc.open_console(["claude", "auth"], cwd=tmp_path, env={}, exports=exports)
    assert calls == []
