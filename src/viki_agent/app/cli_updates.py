"""Update all: on the user's click, the installed Claude Code and Codex run their own updaters.

`CliUpdates` runs `claude update`, then `codex update`, each in a `winproc.spawn` Job, and judges
each by the version read before and after it. It never updates the Agent SDK's copy
(`config.update_target`) and runs no package manager itself: an install that WinGet, Homebrew or
the system owns gets its command to copy. Results live in memory for one launch. An updater's
output goes only to the window, cleaned and cut; the log gets an exception's type name at most.

A status read also asks the npm registry for both packages' newest release, at most once an hour
and only while the `updates.check` setting is on. Nothing here runs at startup or on a timer.

The two routes are owner gates (`OWNER_GATES`): they answer only the window's own token, and the
POST only a listed Origin.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import sys
import time
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any

import httpx2
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent import config, winproc
from viki_agent.api_json import failure, json_response
from viki_agent.app.diagnostics import Readiness, redact_secrets
from viki_agent.drivers.claude import control
from viki_agent.drivers.codex.transport import find_cli

_PATH = "/api/v2/cli-updates"
OWNER_GATES: frozenset[tuple[str, str]] = frozenset({("GET", _PATH), ("POST", _PATH)})
_LOG = logging.getLogger(__name__)

_REFUSALS = {
    "unauthorized": (401, "Can't authenticate. Open VIKI Agent again."),
    "forbidden_origin": (403, "This window can't do that."),
    "invalid_query": (400, "Check what was sent."),
}

_AGENTS = ("claude", "codex")  # the order they update in: both may use npm's global folder
_PACKAGES = {"claude": "@anthropic-ai/claude-code", "codex": "@openai/codex"}
_WINGET = {"claude": "Anthropic.ClaudeCode", "codex": "OpenAI.Codex"}
_INSTALLERS = {  # Windows, then macOS and Linux
    "claude": (
        "irm https://claude.ai/install.ps1 | iex",
        "curl -fsSL https://claude.ai/install.sh | bash",
    ),
    "codex": (
        "irm https://chatgpt.com/codex/install.ps1 | iex",
        "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    ),
}
_BREW = re.compile(r"/(?:caskroom|cellar)/([^/]+)/", re.IGNORECASE)
_BREW_NAME = re.compile(r"[A-Za-z0-9@._+-]+")
_APP_OWNED = ("/windowsapps/", ".app/contents/resources/")
_CODEX_RELEASES = re.compile(r"/packages/standalone/releases/", re.IGNORECASE)

_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
_OFFLINE = "Couldn't get the latest version"
_LOCKED = re.compile(r"EBUSY|EPERM|ETXTBSY|(?i:resource busy|being used by another process)")
# Terminal escapes (OSC, CSI, the two-character ones), then any control character left but \t.
_ESCAPES = re.compile(
    r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]"
    r"|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]"
)
_TAIL_BYTES = 64 * 1024
_SHOWN_LINES = 20
_SHOWN_CHARS = 2000
_EXIT_POLL_S = 0.05

_REGISTRY = "https://registry.npmjs.org/-/package/{package}/dist-tags"
_MAX_REPLY = 64 * 1024
_LOOKUP_TTL_S = 3600.0


@dataclass(frozen=True)
class CliRow:
    """One agent as the window reads it."""

    id: str
    plan: str = "missing"  # update | command | missing
    command: str = ""
    version: str = ""
    latest: str = ""
    state: str = "idle"  # idle | waiting | updating | updated | unchanged | failed | broken
    previous: str = ""
    reason: str = ""  # with failed: locked | offline | timeout | start | exit
    output: str = ""


@dataclass(frozen=True)
class _Install:
    exe: Path | None
    real: str
    plan: str
    command: str


@dataclass(frozen=True)
class _Ended:
    timed_out: bool
    code: int | None
    text: str


def _plan(agent: str, real: str, platform: str) -> tuple[str, str]:
    """How the install at `real` updates, and the command the window shows for it."""
    path = real.replace("\\", "/")
    lower = path.lower()
    package = _WINGET[agent]
    if f"/winget/packages/{package.lower()}_" in lower:
        return "command", f"winget upgrade --id {package} -e"
    if brew := _BREW.search(path):
        name = brew[1]
        return "command", f"brew upgrade {name}" if _BREW_NAME.fullmatch(name) else ""
    if any(owned in lower for owned in _APP_OWNED):
        return "command", ""
    if platform != "win32" and not os.access(os.path.dirname(real), os.W_OK):
        return "command", ""
    return "update", f"{agent} update"


def _repair(agent: str, real: str) -> str:
    """The command that installs the agent again the way it was installed."""
    if "/node_modules/" in real.replace("\\", "/"):
        return f"npm install -g {_PACKAGES[agent]}@latest"
    windows, posix = _INSTALLERS[agent]
    return windows if sys.platform == "win32" else posix


def _environment(agent: str, real: str) -> dict[str, str]:
    env = winproc.scrub_env(os.environ)
    if agent != "codex":
        return env
    env["CODEX_NON_INTERACTIVE"] = "1"
    if standalone := _CODEX_RELEASES.search(real.replace("\\", "/")):
        # Its installer writes to CODEX_HOME: the home this copy already lives in.
        env["CODEX_HOME"] = real[: standalone.start()]
    if sys.platform == "win32":
        # Its installer runs `tar`, and Git's own, when first on PATH, breaks it.
        name = next((key for key in env if key.upper() == "PATH"), "PATH")
        env[name] = os.pathsep.join([str(winproc.system_dir()), env.get(name, "")])
    return env


def _shown(text: str) -> str:
    """The updater's last lines, for the window: the last frame of each, no credential line."""
    frames = "\n".join(line.rstrip("\r").rpartition("\r")[2].rstrip() for line in text.split("\n"))
    lines = redact_secrets(frames)[0].strip("\n").split("\n")
    return "\n".join(lines[-_SHOWN_LINES:])[-_SHOWN_CHARS:]


def _tail_text(tail: bytearray, *, cut: bool) -> str:
    text = _ESCAPES.sub("", tail.decode("utf-8", errors="replace"))
    # A cut first line could have lost the word that marks it as a credential.
    return text.partition("\n")[2] if cut else text


async def fetch_latest(package: str, *, transport: httpx2.AsyncBaseTransport | None = None) -> str:
    """The npm registry's `latest` tag of `package`, or "" for any reply that has none."""
    async with (
        httpx2.AsyncClient(transport=transport, trust_env=False, follow_redirects=False) as client,
        client.stream(
            "GET", _REGISTRY.format(package=package), headers={"Accept-Encoding": "identity"}
        ) as reply,
    ):
        if reply.status_code != 200:
            return ""
        raw = bytearray()
        async for chunk in reply.aiter_raw():
            raw += chunk
            if len(raw) > _MAX_REPLY:
                return ""
    tags = json.loads(raw)
    latest = tags.get("latest") if isinstance(tags, dict) else None
    return latest if isinstance(latest, str) else ""


class CliUpdates:
    """Both agents' rows and the one run that may be updating them."""

    def __init__(
        self,
        *,
        readiness: Readiness,
        chat_cli: Path | None,
        version: Callable[[Sequence[str]], str],
        spawn: Callable[..., Awaitable[winproc.Child]] = winproc.spawn,
        check_latest: Callable[[], bool | None] = lambda: False,
        fetch: Callable[[str], Awaitable[str]] = fetch_latest,
        clock: Callable[[], float] = time.monotonic,
        limit_s: float = 1800.0,
        after_exit_s: float = 5.0,
        close_s: float = 10.0,
        lookup_s: float = 5.0,
    ) -> None:
        self._readiness = readiness
        self._chat_cli = None if chat_cli is None else chat_cli.absolute()
        self._version = version
        self._spawn = spawn
        self._check_latest = check_latest
        self._fetch = fetch
        self._clock = clock
        self._limit_s = limit_s
        self._after_exit_s = after_exit_s
        self._close_s = close_s
        self._lookup_s = lookup_s
        self._rows = {agent: CliRow(agent) for agent in _AGENTS}
        self._tags: dict[str, tuple[float, str]] = {}
        self._starting = asyncio.Lock()
        self._probe: asyncio.Task[None] | None = None
        self._run: asyncio.Task[None] | None = None
        self._closed = False

    @property
    def running(self) -> bool:
        return self._run is not None and not self._run.done()

    def _document(self) -> dict[str, Any]:
        return {"running": self.running, "agents": [asdict(row) for row in self._rows.values()]}

    async def status(self) -> dict[str, Any]:
        """The rows, their versions read again unless an update is running."""
        if not self._closed and not self.running:
            if self._probe is None or self._probe.done():
                self._probe = asyncio.create_task(self._check())
            await asyncio.shield(self._probe)
        return self._document()

    async def start(self) -> dict[str, Any]:
        """Start updating every one-click install, or join the run in progress."""
        async with self._starting:
            if not self._closed and not self.running:
                installs = await asyncio.to_thread(self._find_all)
                if not self._closed:
                    self._begin(installs)
        return self._document()

    def _begin(self, installs: dict[str, _Install]) -> None:
        for agent, install in installs.items():
            row = self._rows[agent]
            if install.plan == "update":
                self._rows[agent] = CliRow(
                    agent, "update", install.command, row.version, row.latest, "waiting"
                )
            elif row.state == "idle":
                self._set(agent, plan=install.plan, command=install.command)
        waiting = {a: install for a, install in installs.items() if install.plan == "update"}
        if waiting:
            self._run = asyncio.create_task(self._update_all(waiting))

    async def close(self) -> None:
        """Refuse new runs, give the current one `close_s`, then end it and its processes."""
        self._closed = True
        pending = {task for task in (self._run, self._probe) if task is not None}
        if pending:
            _done, late = await asyncio.wait(pending, timeout=self._close_s)
            for task in late:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

    def _set(self, agent: str, **changes: Any) -> None:
        self._rows[agent] = replace(self._rows[agent], **changes)

    # --- what is installed ----------------------------------------------------------------------

    def _find(self, agent: str) -> _Install:
        """The install as it is now; blocking. No Claude Code while readiness refuses spawns."""
        if agent == "codex":
            exe = find_cli()
        else:
            exe = config.update_target(os.environ) if self._readiness.may_spawn() else None
        if exe is None:
            return _Install(None, "", "missing", "")
        real = os.path.realpath(exe)
        return _Install(exe, real, *_plan(agent, real, sys.platform))

    def _find_all(self) -> dict[str, _Install]:
        return {agent: self._find(agent) for agent in _AGENTS}

    async def _read_version(self, install: _Install) -> str:
        if install.exe is None:
            return ""
        match = _VERSION.match(await asyncio.to_thread(self._version, (str(install.exe),)))
        return match[0] if match else ""

    async def _check(self) -> None:
        installs = await asyncio.to_thread(self._find_all)
        versions, latest = await asyncio.gather(
            asyncio.gather(*(self._read_version(install) for install in installs.values())),
            self._latest([a for a, install in installs.items() if install.exe is not None]),
        )
        for (agent, install), version in zip(installs.items(), versions, strict=True):
            row, newest = self._rows[agent], latest.get(agent, "")
            if row.state in ("waiting", "updating"):  # a click came during this read
                self._set(agent, version=version, latest=newest)
            elif row.state == "idle" or (
                # A result stays until the install is changed some other way.
                version and version != row.version and (row.version or row.state == "broken")
            ):
                self._rows[agent] = CliRow(agent, install.plan, install.command, version, newest)
            else:
                self._set(agent, latest=newest)

    async def _latest(self, agents: Iterable[str]) -> dict[str, str]:
        """Each agent's newest release, or "" when the registry gave none; {} while the
        `updates.check` setting is off or unreadable."""

        async def look_up(agent: str) -> tuple[str, str]:
            now = self._clock()
            kept = self._tags.get(agent)
            if kept is None or now - kept[0] >= _LOOKUP_TTL_S:
                found = ""
                with contextlib.suppress(Exception):
                    async with asyncio.timeout(self._lookup_s):
                        found = await self._fetch(_PACKAGES[agent])
                kept = self._tags[agent] = (now, found if _VERSION.fullmatch(found) else "")
            return agent, kept[1]

        if await asyncio.to_thread(self._check_latest) is not True:
            return {}
        return dict(await asyncio.gather(*(look_up(agent) for agent in agents)))

    # --- the run --------------------------------------------------------------------------------

    async def _update_all(self, installs: dict[str, _Install]) -> None:
        if self._probe is not None and not self._probe.done():
            await asyncio.wait({self._probe})  # its `--version` holds the file an update replaces
        for agent, install in installs.items():
            if self._closed:
                return
            try:
                await self._update(agent)
            except Exception as exc:
                _LOG.warning("%s update failed (%s)", agent, type(exc).__name__)
                repair = _repair(agent, install.real)
                self._set(agent, state="failed", reason="start", command=repair)

    async def _update(self, agent: str) -> None:
        install = await asyncio.to_thread(self._find, agent)
        if install.exe is None or install.plan != "update":  # changed since the click
            latest = self._rows[agent].latest
            self._rows[agent] = CliRow(agent, install.plan, install.command, latest=latest)
            return
        before = await self._read_version(install)
        self._set(agent, state="updating", version=before)
        exe = str(install.exe)
        try:
            child = await self._spawn(
                control.update_argv((exe,)) if agent == "claude" else [exe, "update"],
                # Never the CLI's own folder: a working folder is held open on Windows.
                cwd=Path.home(),
                env=_environment(agent, install.real),
            )
        except OSError, ValueError:
            repair = _repair(agent, install.real)
            self._set(agent, state="failed", reason="start", previous=before, command=repair)
            return
        ended = await self._drive(child)
        now = await asyncio.to_thread(self._find, agent)
        after = await self._read_version(now)
        state, reason = _result(ended, before, after)
        self._set(
            agent,
            state=state,
            reason=reason,
            version=after,
            previous=before,
            command=(
                _repair(agent, install.real) if state in ("failed", "broken") else install.command
            ),
            output="" if state == "updated" else _shown(ended.text),
        )
        if agent == "claude" and state == "updated" and now.exe == self._chat_cli:
            self._readiness.observe_version(after)

    async def _drive(self, child: winproc.Child) -> _Ended:
        """Wait for the updater, at most `limit_s`, and end whatever it leaves running."""
        process = child.process
        if process.stdin is not None:
            process.stdin.close()
        streams = [stream for stream in (process.stdout, process.stderr) if stream is not None]
        tails = [bytearray() for _ in streams]
        cut = [False for _ in streams]

        async def drain(at: int) -> None:
            while data := await streams[at].read(_TAIL_BYTES):
                tails[at] += data
                if len(tails[at]) > _TAIL_BYTES:
                    del tails[at][:-_TAIL_BYTES]
                    cut[at] = True

        readers = [asyncio.create_task(drain(at)) for at in range(len(streams))]
        timed_out = False
        try:
            try:
                async with asyncio.timeout(self._limit_s):
                    # Not `process.wait()`: on macOS and Linux it also waits for the pipes to
                    # close, and a process the updater started can hold them open.
                    while process.returncode is None:
                        await asyncio.sleep(_EXIT_POLL_S)
            except TimeoutError:
                timed_out = True
                child.kill_tree()
            if readers:
                # A process it started can hold the output open after it exits.
                await asyncio.wait(readers, timeout=self._after_exit_s)
        finally:
            child.release()  # ends the Job's survivors
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(self._after_exit_s):
                    await process.wait()
            for reader in readers:
                reader.cancel()
            await asyncio.gather(*readers, return_exceptions=True)
        texts = (_tail_text(tail, cut=lost) for tail, lost in zip(tails, cut, strict=True))
        return _Ended(timed_out, process.returncode, "\n".join(texts))


def _result(ended: _Ended, before: str, after: str) -> tuple[str, str]:
    """The row's state and reason. A changed version counts whatever the exit code says."""
    if ended.timed_out:
        return "failed", "timeout"
    if not after:
        return "broken", ""
    if after != before:
        return "updated", ""
    if ended.code == 0:
        return "unchanged", ""
    if _OFFLINE in ended.text:
        return "failed", "offline"
    return "failed", "locked" if _LOCKED.search(ended.text) else "exit"


def cli_update_routes(
    updates: CliUpdates,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
) -> list[Route]:
    async def dispatch(request: Request) -> Response:
        if not authorized(request):
            code = "unauthorized"
        elif request.method == "POST" and request.headers.get("origin") not in origins:
            code = "forbidden_origin"
        elif request.url.query:
            code = "invalid_query"
        elif request.method == "POST":
            return json_response(await updates.start())
        else:
            return json_response(await updates.status())
        status, message = _REFUSALS[code]
        return failure(code, message, status)

    async def handler(request: Request) -> Response:
        response = await dispatch(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    return [Route(_PATH, handler, methods=["GET", "POST"])]
