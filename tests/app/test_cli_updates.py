"""Update all: the installed CLIs' own updaters, against scripted children that install nothing."""

from __future__ import annotations

import asyncio
import inspect
import logging
import os
import sys
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any

import httpx
import httpx2
import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.test_server import _p1_app
from viki_agent import config, winproc
from viki_agent.app import cli_updates
from viki_agent.app.cli_updates import CliUpdates, cli_update_routes, fetch_latest
from viki_agent.app.diagnostics import Readiness
from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.codex import cli as codex_cli
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider, Cli

HANG_GUARD_S = 30
BASE = "http://127.0.0.1:8765"
BEARER = {"authorization": "Bearer window-token"}
ORIGIN = {**BEARER, "origin": BASE}
PATH = "/api/v2/cli-updates"
_READ_ENV = (
    "CLAUDE_CODE_SESSION_ID",
    "CODEX_HOME",
    "CODEX_NON_INTERACTIVE",
    "DISABLE_AUTOUPDATER",
    "PATH",
)
CLAUDE_NPM = "npm install -g @anthropic-ai/claude-code@latest"


def _exe(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"")
    path.chmod(0o755)
    return path


@dataclass
class Rig:
    """Two installed CLIs. `scripts` is what each fake updater runs, `after` the version each
    one has once its updater was started."""

    claude: Path | None
    codex: Path | None
    readiness: Readiness
    versions: dict[str, str]
    after: dict[str, str] = field(default_factory=dict)
    scripts: dict[str, str] = field(default_factory=dict)
    runs: list[tuple[list[str], Path]] = field(default_factory=list)
    envs: list[dict[str, str]] = field(default_factory=list)
    children: list[winproc.Child] = field(default_factory=list)
    probes: list[str] = field(default_factory=list)
    started: asyncio.Event = field(default_factory=asyncio.Event)

    def name(self, exe: str) -> str:
        return "claude" if self.claude is not None and exe == str(self.claude) else "codex"

    def version(self, argv: Sequence[str]) -> str:
        assert len(argv) == 1
        name = self.name(argv[0])
        self.probes.append(name)
        return self.versions[name]

    async def spawn(
        self, argv: Sequence[str], *, cwd: Path, env: Mapping[str, str]
    ) -> winproc.Child:
        name = self.name(argv[0])
        self.runs.append((list(argv), cwd))
        # Only the variables a test reads: a failed assertion prints what is kept here.
        self.envs.append({key: env[key] for key in _READ_ENV if key in env})
        self.versions[name] = self.after.get(name, self.versions[name])
        script = self.scripts.get(name, "")
        child = await winproc.spawn([sys.executable, "-I", "-c", script], cwd=cwd, env=env)
        self.children.append(child)
        self.started.set()
        return child

    def updates(self, **options: Any) -> CliUpdates:
        given: dict[str, Any] = {
            "readiness": self.readiness,
            "chat_cli": self.claude,
            "version": self.version,
            "spawn": self.spawn,
            "fetch": _no_fetch,
        }
        return CliUpdates(**(given | options))


async def _no_fetch(_package: str) -> str:
    pytest.fail("no lookup may run here")


@pytest.fixture
def rig(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Rig:
    claude = _exe(tmp_path / "npm" / "node_modules" / "claude-code" / "claude.exe")
    codex = _exe(tmp_path / "codex-bin" / "codex.exe")
    settings = config.Config(
        vault=None, claude_home=tmp_path, cli=claude, edge=None, data_dir=tmp_path
    )
    readiness = Readiness(config=settings, launch_id="launch", git_available=lambda: False)
    readiness.observe_version("2.1.352")
    rig = Rig(claude, codex, readiness, {"claude": "2.1.352", "codex": "0.177.4"})
    monkeypatch.setattr(config, "update_target", lambda _env: rig.claude)
    monkeypatch.setattr(codex_cli, "find_cli", lambda: rig.codex)
    return rig


async def _finished(updates: CliUpdates) -> dict[str, dict[str, Any]]:
    """The rows by agent once the run ended."""
    async with asyncio.timeout(HANG_GUARD_S):
        while updates.running:
            await asyncio.sleep(0.01)  # polls real child processes
    return _rows(await updates.status())


def _rows(document: dict[str, Any]) -> dict[str, dict[str, Any]]:
    assert tuple(row["id"] for row in document["agents"]) == CHAT_AGENTS
    # The rig installs only these two. Every other CLI must stay missing and idle.
    rows = {row["id"]: row for row in document["agents"]}
    for agent in CHAT_AGENTS:
        if agent not in (CLAUDE.id, CODEX.id):
            assert rows.pop(agent) == asdict(cli_updates.CliRow(agent))
    assert list(rows) == ["claude", "codex"]
    return rows


def test_the_sdk_copy_is_never_the_target(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    name = "claude.exe" if sys.platform == "win32" else "claude"
    bundled = _exe(tmp_path / "sdk" / name)
    own = _exe(tmp_path / "home" / ".local" / "bin" / name)
    other = _exe(tmp_path / "other" / name)
    monkeypatch.setattr(config, "BUNDLED_CLI", bundled)
    monkeypatch.setattr(config, "_MAC_INSTALLS", ())
    home = {"USERPROFILE": str(tmp_path / "home"), "HOME": str(tmp_path / "home")}
    assert config.update_target(home) == own
    assert config.update_target({**home, "VIKI_CLAUDE_CLI": str(other)}) == other
    assert config.update_target({**home, "VIKI_CLAUDE_CLI": str(bundled)}) == own
    respelled = bundled.parent / ".." / "sdk" / name
    assert config.update_target({**home, "VIKI_CLAUDE_CLI": str(respelled)}) == own
    assert config.update_target({**home, "VIKI_CLAUDE_CLI": str(tmp_path / "none")}) is None
    assert config.update_target({"PATH": str(bundled.parent)}) is None


@pytest.mark.parametrize(
    ("agent", "platform", "real", "plan", "command"),
    [
        (
            "claude",
            "win32",
            r"C:\U\Microsoft\WinGet\Packages\Anthropic.ClaudeCode_X\claude.exe",
            "command",
            "winget upgrade --id Anthropic.ClaudeCode -e",
        ),
        (
            "codex",
            "win32",
            r"C:\U\Microsoft\WinGet\Packages\OpenAI.Codex_X\codex.exe",
            "command",
            "winget upgrade --id OpenAI.Codex -e",
        ),
        (
            "claude",
            "darwin",
            "/opt/homebrew/Caskroom/claude-code@latest/2.1/claude",
            "command",
            "brew upgrade claude-code@latest",
        ),
        ("codex", "linux", "/x/Cellar/codex/1/bin/codex", "command", "brew upgrade codex"),
        ("codex", "darwin", "/x/Caskroom/a b;c/1/codex", "command", ""),
        ("codex", "win32", r"C:\Program Files\WindowsApps\Codex\codex.exe", "command", ""),
        ("codex", "darwin", "/Applications/Codex.app/Contents/Resources/codex", "command", ""),
        (
            "claude",
            "win32",
            r"C:\U\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe",
            "update",
            "claude update",
        ),
        ("claude", "linux", "/h/.local/share/claude/versions/2.1", "update", "claude update"),
        ("codex", "linux", "/h/.bun/node_modules/@openai/codex/codex", "update", "codex update"),
        ("codex", "linux", "/locked/codex", "command", ""),
        ("codex", "win32", "/locked/codex", "update", "codex update"),
        ("copilot", "linux", "/local/bin/copilot", "update", "copilot update"),
        (
            "copilot",
            "win32",
            r"C:\U\Microsoft\WinGet\Packages\GitHub.Copilot_X\copilot.exe",
            "command",
            "winget upgrade --id GitHub.Copilot -e",
        ),
    ],
)
def test_the_plan_follows_the_real_path(
    monkeypatch: pytest.MonkeyPatch,
    agent: AgentProvider,
    platform: str,
    real: str,
    plan: str,
    command: str,
) -> None:
    monkeypatch.setattr(os, "access", lambda path, _mode: "locked" not in str(path))
    assert cli_updates._plan(agent, real, platform) == (plan, command)


def test_copilot_repair_commands(monkeypatch: pytest.MonkeyPatch) -> None:
    assert cli_updates._repair("copilot", "/node_modules/@github/copilot/bin/copilot") == (
        "npm install -g @github/copilot@latest"
    )
    monkeypatch.setattr(sys, "platform", "win32")
    assert cli_updates._repair("copilot", "copilot.exe") == "winget install GitHub.Copilot"
    monkeypatch.setattr(sys, "platform", "linux")
    assert cli_updates._repair("copilot", "copilot") == (
        "curl -fsSL https://gh.io/copilot-install | bash"
    )


async def test_a_package_manager_install_starts_nothing(rig: Rig, tmp_path: Path) -> None:
    rig.codex = _exe(tmp_path / "Caskroom" / "codex" / "1" / "codex.exe")
    rig.claude = None
    updates = rig.updates()
    rows = _rows(await updates.start())
    assert not updates.running and rig.runs == []
    assert (rows["codex"]["plan"], rows["codex"]["command"]) == ("command", "brew upgrade codex")
    assert rows["claude"]["plan"] == "missing"


async def test_no_claude_starts_while_readiness_refuses(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rig.readiness, "may_spawn", lambda: False)
    updates = rig.updates()
    assert _rows(await updates.status())["claude"]["plan"] == "missing"
    await updates.start()
    await _finished(updates)
    assert "claude" not in rig.probes
    assert [argv[0] for argv, _cwd in rig.runs] == [str(rig.codex)]


async def test_one_click_runs_claude_then_codex(rig: Rig) -> None:
    # Each updater reads stdin to its end, so an open stdin would never finish.
    rig.scripts = dict.fromkeys(("claude", "codex"), "import sys; sys.stdin.read()")
    rig.after = {"claude": "2.1.358", "codex": "0.180.0"}
    updates = rig.updates()
    rows = _rows(await updates.start())
    assert updates.running
    assert [row["state"] for row in rows.values()] == ["waiting", "waiting"]
    rows = await _finished(updates)
    assert rig.runs == [
        ([str(rig.claude), "update"], Path.home()),
        ([str(rig.codex), "update"], Path.home()),
    ]
    assert rows["claude"] == {
        "id": "claude",
        "plan": "update",
        "command": "claude update",
        "version": "2.1.358",
        "latest": "",
        "state": "updated",
        "previous": "2.1.352",
        "reason": "",
        "output": "",
    }
    assert (rows["codex"]["previous"], rows["codex"]["version"]) == ("0.177.4", "0.180.0")


async def test_codex_still_runs_after_claude_fails(rig: Rig) -> None:
    rig.scripts["claude"] = "import sys; print('no luck'); sys.exit(1)"
    rig.after = {"codex": "0.180.0"}
    updates = rig.updates()
    await updates.start()
    rows = await _finished(updates)
    assert len(rig.runs) == 2
    claude = rows["claude"]
    assert (claude["state"], claude["reason"], claude["output"]) == ("failed", "exit", "no luck")
    assert claude["command"] == CLAUDE_NPM
    assert rows["codex"]["state"] == "updated"
    assert _rows(await updates.status()) == rows  # the page reopened


async def test_an_exception_in_one_step_marks_that_row_and_goes_on(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    async def spawn(argv: Sequence[str], **options: Any) -> winproc.Child:
        if argv[0] == str(rig.claude):
            raise RuntimeError("private detail")
        return await rig.spawn(argv, **options)

    updates = rig.updates(spawn=spawn)
    await updates.start()
    rows = await _finished(updates)
    assert (rows["claude"]["state"], rows["claude"]["reason"]) == ("failed", "start")
    assert rows["codex"]["state"] == "unchanged"
    assert "RuntimeError" in caplog.text and "private detail" not in caplog.text


async def test_a_cli_that_cannot_start_says_so(rig: Rig) -> None:
    async def spawn(_argv: Sequence[str], **_options: Any) -> winproc.Child:
        raise FileNotFoundError

    updates = rig.updates(spawn=spawn)
    await updates.start()
    rows = await _finished(updates)
    assert [(row["state"], row["reason"]) for row in rows.values()] == [("failed", "start")] * 2
    assert "codex/install" in rows["codex"]["command"]


@pytest.mark.parametrize(
    ("code", "printed", "after", "state", "reason"),
    [
        (0, "", "2.1.352", "unchanged", ""),
        (0, "EPERM cleanup warning", "2.1.352", "unchanged", ""),
        (1, "EBUSY", "2.1.358", "updated", ""),
        (0, "", "", "broken", ""),
        (1, "npm error EBUSY: rename", "2.1.352", "failed", "locked"),
        (1, "is being used by another process", "2.1.352", "failed", "locked"),
        (1, "Couldn't get the latest version from npm", "2.1.352", "failed", "offline"),
        (3, "something else", "2.1.352", "failed", "exit"),
    ],
)
async def test_the_result_follows_the_versions(
    rig: Rig, code: int, printed: str, after: str, state: str, reason: str
) -> None:
    rig.codex = None
    rig.scripts["claude"] = f"import sys; print({printed!r}, file=sys.stderr); sys.exit({code})"
    rig.after["claude"] = after
    updates = rig.updates()
    await updates.start()
    row = (await _finished(updates))["claude"]
    assert (row["state"], row["reason"], row["version"]) == (state, reason, after)
    assert row["previous"] == "2.1.352"
    assert row["command"] == (CLAUDE_NPM if state in ("failed", "broken") else "claude update")
    assert row["output"] == ("" if state == "updated" else printed)


async def test_a_repaired_cli_drops_its_broken_result(rig: Rig) -> None:
    rig.codex = None
    rig.after["claude"] = ""
    updates = rig.updates()
    await updates.start()
    assert (await _finished(updates))["claude"]["state"] == "broken"
    rig.versions["claude"] = "2.1.358"
    row = _rows(await updates.status())["claude"]
    assert (row["state"], row["version"], row["command"]) == ("idle", "2.1.358", "claude update")


@pytest.mark.parametrize("chats_use_it", [True, False])
async def test_readiness_moves_only_when_chats_use_the_updated_cli(
    rig: Rig, tmp_path: Path, chats_use_it: bool
) -> None:
    rig.after["claude"] = "2.1.358"
    updates = rig.updates(chat_cli=rig.claude if chats_use_it else tmp_path / "sdk" / "claude.exe")
    await updates.start()
    await _finished(updates)
    assert rig.readiness.version == ("2.1.358" if chats_use_it else "2.1.352")


async def test_a_second_click_joins_the_run(rig: Rig) -> None:
    rig.scripts["claude"] = "import time; time.sleep(600)"
    updates = rig.updates(close_s=0)
    await asyncio.gather(updates.start(), updates.start())
    async with asyncio.timeout(HANG_GUARD_S):
        await rig.started.wait()
    probed = len(rig.probes)
    joined = _rows(await updates.start())
    assert joined == _rows(await updates.status())
    assert [row["state"] for row in joined.values()] == ["updating", "waiting"]
    assert len(rig.runs) == 1 and len(rig.probes) == probed
    await updates.close()


async def test_concurrent_reads_share_one_probe(rig: Rig) -> None:
    updates = rig.updates()
    await asyncio.gather(updates.status(), updates.status())
    assert sorted(rig.probes) == ["claude", "codex"]


_GRANDCHILD = (
    "import subprocess, sys; print('done', flush=True);"
    "subprocess.Popen([sys.executable, '-I', '-c', 'import time; time.sleep(600)'])"
)


async def _job_is_empty(child: winproc.Child) -> bool:
    return child.process.returncode is not None and child.job.active_processes() == 0


async def test_a_grandchild_holding_the_pipe_delays_the_result_by_the_bound_only(
    rig: Rig,
) -> None:
    rig.codex = None
    rig.scripts["claude"] = _GRANDCHILD
    updates = rig.updates()
    loop = asyncio.get_running_loop()
    await updates.start()
    async with asyncio.timeout(HANG_GUARD_S):
        await rig.started.wait()
        while rig.children[0].process.returncode is None:  # wait() waits for the pipes
            await asyncio.sleep(0.05)
        exited = loop.time()
    row = (await _finished(updates))["claude"]
    assert loop.time() - exited < 6
    assert (row["state"], row["output"]) == ("unchanged", "done")
    assert await _job_is_empty(rig.children[0])


async def test_only_the_limit_stops_an_updater_and_its_tree(rig: Rig) -> None:
    rig.codex = None
    rig.scripts["claude"] = _GRANDCHILD + ".wait()"
    updates = rig.updates(limit_s=1.0)
    await updates.start()
    row = (await _finished(updates))["claude"]
    assert (row["state"], row["reason"]) == ("failed", "timeout")
    assert await _job_is_empty(rig.children[0])
    # Silence is how a download looks: nothing shorter than this ends one.
    assert inspect.signature(CliUpdates).parameters["limit_s"].default == 1800


async def test_close_ends_the_updater_and_refuses_new_runs(rig: Rig) -> None:
    rig.scripts["claude"] = "import time; time.sleep(600)"
    updates = rig.updates(close_s=0)
    await updates.start()
    async with asyncio.timeout(HANG_GUARD_S):
        await rig.started.wait()
        await updates.close()
    assert not updates.running and await _job_is_empty(rig.children[0])
    await updates.start()
    assert not updates.running and len(rig.runs) == 1


async def test_close_waits_for_an_updater_about_to_finish(rig: Rig) -> None:
    rig.after["claude"] = "2.1.358"
    updates = rig.updates(close_s=HANG_GUARD_S)
    await updates.start()
    async with asyncio.timeout(HANG_GUARD_S):
        await rig.started.wait()
    await updates.close()
    assert _rows(await updates.status())["claude"]["state"] == "updated"
    assert len(rig.runs) == 1  # and Codex is not started while VIKI closes


async def test_codex_gets_its_own_home_and_the_system_tools_first(
    rig: Rig, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "outer")
    monkeypatch.setenv("DISABLE_AUTOUPDATER", "1")
    home = tmp_path / "dot-codex"
    rig.codex = _exe(home / "packages" / "standalone" / "releases" / "1" / "bin" / "codex.exe")
    updates = rig.updates()
    await updates.start()
    await _finished(updates)
    claude, codex = rig.envs
    for env in (claude, codex):
        assert "CLAUDE_CODE_SESSION_ID" not in env and env["DISABLE_AUTOUPDATER"] == "1"
    assert "CODEX_NON_INTERACTIVE" not in claude
    assert codex["CODEX_NON_INTERACTIVE"] == "1"
    assert codex["CODEX_HOME"] == os.path.realpath(home)
    if sys.platform == "win32":
        assert codex["PATH"].startswith(str(winproc.system_dir()) + os.pathsep)


async def test_output_reaches_the_window_cleaned_and_never_the_log(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    rig.codex = None
    rig.scripts["claude"] = (
        "import sys; print('\\x1b[31mred\\x1b[0m'); print('10%\\r50%\\rall');"
        "print('token=marker-secret'); sys.exit(1)"
    )
    updates = rig.updates()
    await updates.start()
    assert (await _finished(updates))["claude"]["output"] == "red\nall"
    assert "marker-secret" not in caplog.text and "red" not in caplog.text


def test_output_is_bounded() -> None:
    lines = cli_updates._shown("\n".join(f"line {n}" for n in range(50))).split("\n")
    assert lines == [f"line {n}" for n in range(30, 50)]
    assert len(cli_updates._shown("word " * 5000)) <= 2000


async def test_latest_is_looked_up_hourly_and_only_while_allowed(rig: Rig) -> None:
    asked: list[str] = []
    now, allowed = 0.0, False

    async def fetch(package: str) -> str:
        asked.append(package)
        return "9.9.9"

    updates = rig.updates(fetch=fetch, check_latest=lambda: allowed, clock=lambda: now)
    assert _rows(await updates.status())["claude"]["latest"] == ""
    allowed = True
    await updates.start()
    async with asyncio.timeout(HANG_GUARD_S):
        while updates.running:
            await asyncio.sleep(0.01)  # polls real child processes
    assert asked == []
    rows = _rows(await updates.status())
    assert [row["latest"] for row in rows.values()] == ["9.9.9", "9.9.9"]
    assert sorted(asked) == ["@anthropic-ai/claude-code", "@openai/codex"]
    now = 3599.0
    await updates.status()
    assert len(asked) == 2
    now = 3600.0
    await updates.status()
    assert len(asked) == 4
    allowed = False
    assert _rows(await updates.status())["codex"]["latest"] == ""


async def test_installer_only_cli_skips_registry_and_repairs_even_under_node_modules(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    cli = Cli(program="sample", npm=None, winget=None, installers=("install-win", "install-posix"))
    monkeypatch.setattr(cli_updates, "provider", lambda agent: replace(CLAUDE, cli=cli))
    rig.codex = None
    rows = _rows(await rig.updates(check_latest=lambda: True).status())
    assert rows["claude"]["command"] == "sample update"
    assert rows["claude"]["latest"] == ""
    assert cli_updates._repair("claude", "/node_modules/sample") == (
        "install-win" if sys.platform == "win32" else "install-posix"
    )


async def test_a_missing_cli_is_not_looked_up(rig: Rig) -> None:
    asked: list[str] = []

    async def fetch(package: str) -> str:
        asked.append(package)
        return "1.0.0"

    rig.claude = None
    await rig.updates(fetch=fetch, check_latest=lambda: True).status()
    assert asked == ["@openai/codex"]


async def test_a_slow_failing_or_odd_lookup_changes_nothing_else(rig: Rig) -> None:
    calls = 0

    async def fetch(package: str) -> str:
        nonlocal calls
        calls += 1
        if "claude" in package:
            await asyncio.Event().wait()
        return "1.2.3-beta <b>"

    async def broken(_package: str) -> str:
        raise OSError

    updates = rig.updates(fetch=fetch, check_latest=lambda: True, lookup_s=0.01)
    plain = await rig.updates().status()
    assert await updates.status() == plain
    assert await updates.status() == plain
    assert calls == 2
    assert await rig.updates(fetch=broken, check_latest=lambda: True).status() == plain


async def test_the_registry_read_is_bounded_and_follows_nothing() -> None:
    def reply(body: bytes) -> httpx2.Response:
        return httpx2.Response(200, stream=httpx2.ByteStream(body))  # not read in advance

    seen: list[httpx2.Request] = []
    replies = [
        reply(b'{"latest": "1.2.3", "stable": "1.0.0"}'),
        httpx2.Response(302, headers={"location": "https://example.com/"}),
        reply(b" " * (64 * 1024 + 1) + b'{"latest": "1.2.3"}'),
        reply(b'["1.2.3"]'),
    ]

    def answer(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return replies[len(seen) - 1]

    transport = httpx2.MockTransport(answer)
    got = [await fetch_latest("@openai/codex", transport=transport) for _ in replies]
    assert got == ["1.2.3", "", "", ""]
    url = "https://registry.npmjs.org/-/package/@openai/codex/dist-tags"
    assert [str(request.url) for request in seen] == [url] * 4
    assert not {"authorization", "cookie"} & set(seen[0].headers)


@pytest.fixture
async def client(rig: Rig) -> AsyncIterator[httpx.AsyncClient]:
    routes = cli_update_routes(
        rig.updates(),
        authorized=lambda request: request.headers.get("authorization") == BEARER["authorization"],
        origins=frozenset({BASE}),
    )
    transport = httpx.ASGITransport(app=Starlette(routes=routes))
    async with httpx.AsyncClient(transport=transport, base_url=BASE) as http:
        yield http


async def test_the_routes_answer_only_the_window(rig: Rig, client: httpx.AsyncClient) -> None:
    async def refused(send: Callable[..., Any], path: str, headers: dict[str, str]) -> Any:
        answer = await send(path, headers=headers)
        assert answer.headers["cache-control"] == "no-store"
        return answer.status_code, answer.json()["error"]["code"]

    assert await refused(client.get, PATH, {}) == (401, "unauthorized")
    assert await refused(client.post, PATH, {"origin": BASE}) == (401, "unauthorized")
    assert await refused(client.post, PATH, BEARER) == (403, "forbidden_origin")
    elsewhere = {**BEARER, "origin": "https://example.com"}
    assert await refused(client.post, PATH, elsewhere) == (403, "forbidden_origin")
    assert await refused(client.post, PATH + "?agent=codex", ORIGIN) == (400, "invalid_query")
    assert rig.runs == [] and rig.probes == []


async def test_the_routes_read_and_start(rig: Rig, client: httpx.AsyncClient) -> None:
    read = await client.get(PATH, headers=BEARER)
    assert (read.status_code, read.headers["cache-control"]) == (200, "no-store")
    assert read.json()["running"] is False
    started = await client.post(PATH, headers=ORIGIN)
    assert (started.status_code, started.headers["cache-control"]) == (200, "no-store")
    assert started.json()["running"] is True
    async with asyncio.timeout(HANG_GUARD_S):
        while (await client.get(PATH, headers=BEARER)).json()["running"]:
            await asyncio.sleep(0.01)  # polls real child processes
    assert len(rig.runs) == 2


def test_shutdown_awaits_the_update_close(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    async def close(_updates: CliUpdates) -> None:
        raise RuntimeError("close was awaited")

    monkeypatch.setattr(CliUpdates, "close", close)
    with (
        pytest.raises(RuntimeError, match="close was awaited"),
        TestClient(_p1_app(tmp_path), base_url=BASE),
    ):
        pass
