"""Bounded JSON-RPC over the installed Codex CLI's stdio app-server transport."""

from __future__ import annotations

import asyncio
import importlib.metadata
import json
import os
import platform
import re
import sys
import tomllib
from collections.abc import Awaitable, Callable
from contextlib import suppress
from pathlib import Path
from typing import Any, Literal

from viki_agent import protection, winproc
from viki_agent.api_json import unique_object
from viki_agent.drivers.account import valid_reasoning_effort
from viki_agent.events import CodexModelOption, ModelOption

# This release includes paginated native history and the stable browser login exchange.
_MIN_VERSION = (0, 166, 0)
MIN_VERSION = ".".join(map(str, _MIN_VERSION))
CHUNK = 64 * 1024
MAX_FRAME = 16 * 1024 * 1024
QUESTION_FEATURE = "default_mode_request_user_input"
CALL_TIMEOUT_S = 30.0
CLOSE_GRACE_S = 3.0
_SERVER_VERSION = re.compile(r"^\S+/(\d{1,8}\.\d{1,8}\.\d{1,8})(?:\s|$)")
_FAULT_MESSAGES = {
    "closed": "Codex disconnected.",
    "timeout": "Codex did not answer in time.",
    "protocol": "Codex returned an invalid app-server message.",
    "refused": "Codex refused the request.",
    "missing": "Codex CLI could not be started.",
    "incompatible": f"VIKI Agent requires Codex CLI {MIN_VERSION} or later.",
    "profile": "The private Codex profile is unavailable.",
}

Object = dict[str, Any]
Notification = Callable[[str, Object], Awaitable[None] | None]
_RuleSubject = Literal["Bot", "worker"]
Reply = Callable[[], Awaitable[Object | None]]
Request = Callable[[str | int, str, Object], Object | None | Reply]
Failure = Literal["closed", "timeout", "protocol", "refused", "missing", "incompatible", "profile"]


class CodexRPCError(Exception):
    """A safe failure. Codex error data, stderr and request bodies do not travel with it."""

    def __init__(
        self,
        reason: Failure,
        *,
        code: int | None = None,
        notify_path: Path | None = None,
        rules: tuple[_RuleSubject, Path] | None = None,
        unreadable: bool = False,
        question_feature_refused: bool = False,
    ) -> None:
        message = _FAULT_MESSAGES[reason]
        if notify_path is not None:
            message = (
                "Codex can't start: its settings file in VIKI Agent's data folder names a program "
                f"to run after each turn. Remove the notify line from {notify_path}, "
                "then try again."
            )
        if rules is not None:
            role, folder = rules
            message = (
                f"Codex can't start this {role}: VIKI Agent couldn't check {folder} for rules "
                "files. Make sure the folder is readable, then try again."
                if unreadable
                else f"Codex can't start this {role}: a rules file in {folder} could let commands "
                "skip VIKI Agent's checks. Remove it, then try again."
            )
        super().__init__(message)
        self.reason: Failure = reason
        self.code = code
        self.question_feature_refused = question_feature_refused
        self.notify_path = notify_path


def encoded(frame: Object) -> bytes:
    try:
        data = json.dumps(frame, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except ValueError, TypeError, RecursionError:
        raise CodexRPCError("protocol") from None
    if len(data) > MAX_FRAME:
        raise CodexRPCError("protocol")
    return data


def find_cli() -> Path | None:
    """Find a native binary or POSIX launcher, with no shell or provider file reads."""
    windows = sys.platform == "win32"
    override = os.environ.get("VIKI_CODEX_CLI")
    if override is not None:
        exe = Path(override)
        if not exe.is_absolute() or (windows and exe.suffix.lower() != ".exe"):
            return None
        try:
            return winproc.resolve_exe(exe)
        except OSError, ValueError:
            return None
    path = os.environ.get("PATH")
    found = winproc.find_on_path("codex.exe" if windows else "codex", path)
    if found is not None or not windows:
        return found
    # A Windows global npm install puts a batch shim on PATH. Its stock platform package ships
    # an executable alongside it. Check only these fixed locations and never run the shim.
    arm = platform.machine().lower() in {"arm64", "aarch64"}
    arch = "arm64" if arm else "x64"
    target = "aarch64-pc-windows-msvc" if arm else "x86_64-pc-windows-msvc"
    modules = Path("node_modules") / "@openai"
    package = f"codex-win32-{arch}"
    tail = Path("vendor") / target / "bin" / "codex.exe"
    for candidate in (modules / package, modules / "codex" / modules / package, modules / "codex"):
        found = winproc.find_on_path(str(candidate / tail), path)
        if found is not None:
            return found
    return None


def _system_rules() -> Path:
    if sys.platform == "win32":
        data = os.environ.get("PROGRAMDATA") or r"C:\ProgramData"
        return Path(data) / "OpenAI" / "Codex" / "rules"
    return Path("/etc/codex/rules")


def _check_rules(home: Path, role: _RuleSubject) -> None:
    for folder in (home / "rules", _system_rules()):
        try:
            with os.scandir(folder) as entries:
                if any(entry.name.casefold().endswith(".rules") for entry in entries):
                    raise CodexRPCError("profile", rules=(role, folder))
        except FileNotFoundError:
            continue
        except OSError:
            raise CodexRPCError("profile", rules=(role, folder), unreadable=True) from None


def _private_environment(home: Path, rules_for: _RuleSubject | None = None) -> dict[str, str]:
    if not home.is_absolute() or ".." in home.parts:
        raise CodexRPCError("profile")
    try:
        protection.require_private_directory(home.parent)
        protection.create_private_directory(home)  # An existing leaf is only checked below.
        protection.require_private_directory(home)
    except OSError, protection.ProtectionError:
        raise CodexRPCError("profile") from None
    config = home / "config.toml"
    try:
        notify = tomllib.loads(config.read_text(encoding="utf-8-sig")).get("notify")
    except OSError, ValueError:
        pass  # Leave missing, unreadable or invalid settings to Codex.
    else:
        if isinstance(notify, (list, str)) and notify:
            raise CodexRPCError("profile", notify_path=config)
    if rules_for is not None:
        _check_rules(home, rules_for)
    # Login and sessions share a CLI-owned profile. An outer Codex session or API route
    # must not supply this process's account, endpoints or provider settings.
    env = {
        name: value
        for name, value in winproc.scrub_env(os.environ).items()
        if not name.upper().startswith(("CODEX_", "OPENAI_", "CHATGPT_"))
    }
    env["CODEX_HOME"] = str(home)
    return env


def matches_folder(expected: Path, value: object) -> bool:
    if not isinstance(value, str) or not value or len(value) > 32767:
        return False
    try:
        path = Path(value)
        return path.is_absolute() and path.resolve(strict=True) == expected.resolve(strict=True)
    except OSError, ValueError, RuntimeError:
        return False


class CodexRPC:
    """One process and its requests. A winproc Job owns the process tree."""

    def __init__(
        self,
        exe: Path,
        cwd: Path,
        *,
        home: Path,
        bot: bool = False,
        on_notification: Notification | None = None,
        on_request: Request | None = None,
        on_exit: Callable[[], None] | None = None,
        frame_limit: int | None = None,
        rules_for: _RuleSubject | None = None,
        experimental: bool = False,
    ) -> None:
        self._exe = exe
        self._cwd = cwd
        self._home = home
        self._bot = bot
        self._on_notification = on_notification
        self._listens_next: Notification | None = None
        self._on_request = on_request
        self._on_exit = on_exit
        # Only what Codex sends. Frames written to it stay under MAX_FRAME.
        self._frame_limit = MAX_FRAME if frame_limit is None else frame_limit
        self._rules_for: _RuleSubject | None = rules_for
        self._experimental = experimental  # Codex takes the app's own tools only then.
        self._child: winproc.Child | None = None
        self._reader: asyncio.Task[None] | None = None
        self._reaper: asyncio.Task[None] | None = None
        self._closer: asyncio.Task[None] | None = None
        self._spawn_lock = asyncio.Lock()
        self._write_lock = asyncio.Lock()
        self._requests: dict[int, asyncio.Future[Object]] = {}
        self._replies: dict[int | str, asyncio.Task[None]] = {}
        self._next_id = 0
        self._closing = False
        self._ended = False
        self.version = ""

    @property
    def active(self) -> bool:
        return (
            not self._closing
            and not self._ended
            and self._child is not None
            and self._child.process.returncode is None
        )

    @property
    def pid(self) -> int | None:
        return self._child.pid if self._child is not None else None

    def listen(self, on_notification: Notification) -> None:
        """Hear Codex from its next answer on. What it said before is part of that answer."""
        self._listens_next = on_notification

    async def open(self) -> None:
        async with self._spawn_lock:
            if self._child is not None or self._closing:
                raise CodexRPCError("closed")
            try:
                version = await asyncio.to_thread(importlib.metadata.version, "viki-agent")
            except importlib.metadata.PackageNotFoundError:
                version = "0.0.0"
            env = await asyncio.to_thread(_private_environment, self._home, self._rules_for)
            if self._bot:
                env = winproc.bot_env(env, self._home)
            if self._closing:
                raise CodexRPCError("closed")
            try:
                child = await winproc.spawn(
                    [str(self._exe), "app-server"],
                    cwd=self._cwd,
                    env=env,
                )
            except OSError, ValueError:
                raise CodexRPCError("missing") from None
            self._child = child
            self._reader = asyncio.create_task(self._read(child))
        try:
            params: Object = {
                "clientInfo": {"name": "viki-agent", "title": "VIKI Agent", "version": version}
            }
            if self._experimental:
                params["capabilities"] = {"experimentalApi": True}
            result = await self.call("initialize", params)
            user_agent = result.get("userAgent")
            match = _SERVER_VERSION.match(user_agent) if isinstance(user_agent, str) else None
            if match is None or tuple(map(int, match[1].split("."))) < _MIN_VERSION:
                raise CodexRPCError("incompatible")
            if not matches_folder(self._home, result.get("codexHome")):
                raise CodexRPCError("profile")
            self.version = match[1]
            await self._write({"method": "initialized"})
        except CodexRPCError, asyncio.CancelledError:
            await self.close()
            raise

    async def call(self, method: str, params: Object | None = None) -> Object:
        self._next_id += 1
        request_id = self._next_id
        waiter = asyncio.get_running_loop().create_future()
        self._requests[request_id] = waiter
        frame: Object = {"id": request_id, "method": method}
        if params is not None:
            frame["params"] = params
        try:
            async with asyncio.timeout(CALL_TIMEOUT_S):
                await self._write(frame)
                return await waiter
        except TimeoutError:
            raise CodexRPCError("timeout") from None
        finally:
            self._requests.pop(request_id, None)
            if waiter.done() and not waiter.cancelled():
                waiter.exception()  # A pipe error can race an RPC error.

    async def _write(self, frame: Object) -> None:
        async with self._write_lock:
            stdin = self._child.process.stdin if self._child is not None else None
            if not self.active or stdin is None or stdin.is_closing():
                raise CodexRPCError("closed")
            data = encoded(frame)
            try:
                stdin.write(data + b"\n")
                await stdin.drain()
            except OSError, RuntimeError:
                raise CodexRPCError("closed") from None

    async def _reply(self, request_id: int | str, answer: Object | None) -> None:
        reply = (
            {"result": answer}
            if answer is not None
            else {"error": {"code": -32601, "message": "Request is unsupported."}}
        )
        async with asyncio.timeout(CALL_TIMEOUT_S):
            await self._write({"id": request_id, **reply})

    async def _deferred_reply(self, request_id: int | str, answer: Reply) -> None:
        try:
            await self._reply(request_id, await answer())
        except Exception:
            # Treat a failed deferred reply like a broken pipe and let the reader reap the Job.
            if self.active and self._child is not None and self._child.process.stdin is not None:
                self._child.process.stdin.close()

    async def _dispatch(self, line: bytes) -> None:
        if len(line) > self._frame_limit:
            raise CodexRPCError("protocol")
        if not line.strip():
            return
        try:
            frame = json.loads(line.decode("utf-8"), object_pairs_hook=unique_object)
        except ValueError, RecursionError:
            raise CodexRPCError("protocol") from None
        if not isinstance(frame, dict):
            raise CodexRPCError("protocol")
        method, request_id = frame.get("method"), frame.get("id")
        if isinstance(method, str):
            params = frame.get("params", {})
            if not isinstance(params, dict):
                raise CodexRPCError("protocol")
            if "id" not in frame:
                if self._on_notification is not None:
                    pending = self._on_notification(method, params)
                    if pending is not None:
                        await pending
                return
            if not (isinstance(request_id, str) or type(request_id) is int):
                raise CodexRPCError("protocol")
            if self._closing:
                return  # stdin has closed; keep draining both output pipes during shutdown.
            if request_id in self._replies:
                raise CodexRPCError("protocol")
            answer = self._on_request(request_id, method, params) if self._on_request else None
            if callable(answer):
                task = asyncio.create_task(self._deferred_reply(request_id, answer))
                self._replies[request_id] = task
                task.add_done_callback(lambda _: self._replies.pop(request_id, None))
            else:
                await self._reply(request_id, answer)
            return
        if type(request_id) is not int:
            raise CodexRPCError("protocol")
        waiter = self._requests.get(request_id)
        if waiter is None or waiter.done():
            return
        if self._listens_next is not None:
            # Here and not where the answer is awaited: the next frame can be read before that.
            self._on_notification, self._listens_next = self._listens_next, None
        result, failure = frame.get("result"), frame.get("error")
        if isinstance(result, dict) and "error" not in frame:
            waiter.set_result(result)
        elif isinstance(failure, dict) and "result" not in frame:
            code = failure.get("code")
            message = failure.get("message")
            waiter.set_exception(
                CodexRPCError(
                    "refused",
                    code=code if type(code) is int else None,
                    question_feature_refused=(
                        code in (-32600, -32602)
                        and isinstance(message, str)
                        and QUESTION_FEATURE in message
                    ),
                )
            )
        else:
            raise CodexRPCError("protocol")

    async def _read(self, child: winproc.Child) -> None:
        process = child.process
        stderr = asyncio.create_task(self._discard_pipe(process.stderr))
        reason: Failure = "closed"
        try:
            stdout = process.stdout
            if stdout is None:
                raise CodexRPCError("closed")
            partial = bytearray()
            while True:
                try:
                    chunk = await asyncio.wait_for(stdout.read(CHUNK), 1.0)
                except TimeoutError:
                    if process.returncode is not None:
                        break
                    continue
                if not chunk:
                    await self._dispatch(bytes(partial))
                    break
                lines = chunk.split(b"\n")
                for line in lines[:-1]:
                    if partial:
                        line = bytes(partial) + line
                        partial.clear()
                    await self._dispatch(line)
                partial.extend(lines[-1])
                if len(partial) > self._frame_limit:
                    raise CodexRPCError("protocol")
                await asyncio.sleep(0)  # Let Stop and window events run between buffered chunks.
        except CodexRPCError as exc:
            reason = exc.reason
        except OSError, TimeoutError:
            pass
        except Exception:
            reason = "protocol"  # Callback errors must also retire the process without details.
        finally:
            self._ended = True
            for reply in self._replies.values():
                reply.cancel()
            for waiter in self._requests.values():
                if not waiter.done():
                    waiter.set_exception(CodexRPCError(reason))
            try:
                if not self._closing and self._on_exit is not None:
                    with suppress(Exception):
                        self._on_exit()
            finally:
                self._reaper = asyncio.create_task(self._reap(child, stderr))
                await asyncio.shield(self._reaper)

    @staticmethod
    async def _discard_pipe(reader: asyncio.StreamReader | None) -> None:
        if reader is not None:
            while await reader.read(CHUNK):
                await asyncio.sleep(0)

    async def _reap(self, child: winproc.Child, stderr: asyncio.Task[None]) -> None:
        """Wait for the process and its pipes to settle before releasing the Job."""
        process = child.process
        stdin = process.stdin
        if stdin is not None:
            stdin.close()
        tasks = {
            stderr,
            asyncio.create_task(process.wait()),
            asyncio.create_task(self._discard_pipe(process.stdout)),
        }
        if isinstance(stdin, asyncio.StreamWriter):
            tasks.add(asyncio.create_task(stdin.wait_closed()))
        try:
            _, pending = await asyncio.wait(tasks, timeout=CLOSE_GRACE_S)
            # Reap descendants too, including a child that inherited a pipe from Codex.
            with suppress(OSError):
                child.kill_tree()
            if pending:
                await asyncio.wait(pending, timeout=CLOSE_GRACE_S)
        finally:
            child.release()
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _shutdown(self) -> None:
        async with self._spawn_lock:
            child, reader = self._child, self._reader
        if child is None or reader is None:
            return
        if child.process.stdin is not None:
            child.process.stdin.close()
        try:
            await asyncio.wait_for(asyncio.shield(reader), CLOSE_GRACE_S)
        except TimeoutError:
            if not self._ended:
                with suppress(OSError):
                    child.kill_tree()
            try:
                await asyncio.wait_for(asyncio.shield(reader), CLOSE_GRACE_S)
            except TimeoutError:
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)
        if self._reaper is not None:
            await asyncio.shield(self._reaper)

    async def close(self) -> None:
        if self._closer is None:
            self._closing = True
            self._closer = asyncio.create_task(self._shutdown())
        await asyncio.shield(self._closer)


async def read_account(rpc: CodexRPC) -> tuple[bool, str]:
    result = await rpc.call("account/read", {"refreshToken": False})
    account, requires_auth = result.get("account"), result.get("requiresOpenaiAuth")
    if type(requires_auth) is not bool:
        raise CodexRPCError("protocol")
    if isinstance(account, dict):
        mode = account.get("type")
        return True, mode if mode in ("chatgpt", "apiKey") else "configured"
    if account is not None:
        raise CodexRPCError("protocol")
    return (False, "") if requires_auth else (True, "configured")


async def list_models(rpc: CodexRPC) -> list[ModelOption]:
    models: dict[str, ModelOption] = {}
    cursors: set[str] = set()
    params: Object = {"limit": 64, "includeHidden": False}
    for _ in range(8):
        result = await rpc.call("model/list", params)
        items = result.get("data")
        if not isinstance(items, list) or len(items) > 64:
            raise CodexRPCError("protocol")
        for item in items:
            if not isinstance(item, dict) or item.get("hidden") is True:
                continue
            model = item.get("model")
            if (
                not isinstance(model, str)
                or not model
                or len(model) > 128
                or not model.isprintable()
            ):
                continue
            label = item.get("displayName")
            display = " ".join(label[:128].split()) if isinstance(label, str) else ""
            raw_efforts = item.get("supportedReasoningEfforts")
            efforts = (
                tuple(
                    dict.fromkeys(
                        option["reasoningEffort"]
                        for option in raw_efforts[:32]
                        if isinstance(option, dict)
                        and valid_reasoning_effort(option.get("reasoningEffort"))
                    )
                )
                if isinstance(raw_efforts, list)
                else ()
            )
            default = item.get("defaultReasoningEffort")
            models.setdefault(
                model,
                CodexModelOption(
                    value=model,
                    label=display or model,
                    reasoning_efforts=efforts,
                    default_reasoning_effort=(
                        default
                        if valid_reasoning_effort(default) and (not efforts or default in efforts)
                        else None
                    ),
                    is_default=item.get("isDefault") is True,
                ),
            )
        cursor = result.get("nextCursor")
        if cursor is None:
            return list(models.values())
        if not isinstance(cursor, str) or not cursor or len(cursor) > 4096 or cursor in cursors:
            raise CodexRPCError("protocol")
        cursors.add(cursor)
        params["cursor"] = cursor
    raise CodexRPCError("protocol")
