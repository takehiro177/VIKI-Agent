"""The window's Codex account check and managed ChatGPT sign-in.

The installed app-server owns the browser callback and credentials in VIKI's private
Codex profile. A separate process serves each check or sign-in, with no thread or turn.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any, Literal, TypeGuard
from urllib.parse import parse_qs, urlsplit

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent import protection, winproc
from viki_agent.api_json import failure, json_response
from viki_agent.drivers.codex.transport import (
    MIN_VERSION,
    CodexRPC,
    CodexRPCError,
    find_cli,
    list_models,
    read_account,
)
from viki_agent.events import ModelOption

_SETUP_TIMEOUT_S = 20.0
_LIMITS_TIMEOUT_S = 12.0
_LOGIN_TIMEOUT_S = 300.0
_CANCEL_TIMEOUT_S = 3.0
_FIVE_HOURS = 5 * 60
_WEEK_MINUTES = 7 * 24 * 60
_MAX_RESET_S = 253402300799
_ACCOUNT_PATH = "/api/v2/provider/codex"
_LOG = logging.getLogger(__name__)

_REFUSALS = {
    "unauthorized": (401, "Can't authenticate. Open VIKI Agent again."),
    "forbidden_origin": (403, "This window can't do that."),
    "invalid_query": (400, "Check what was sent."),
    "provider_unavailable": (409, "VIKI Agent can't find an installed Codex CLI."),
    "incompatible": (409, f"Update Codex CLI to {MIN_VERSION} or later."),
    "overloaded": (429, "A Codex account operation is already running."),
    "start_failed": (503, "Couldn't start Codex sign-in."),
    "limits_unread": (503, "Couldn't read Codex usage."),
}


@dataclass(frozen=True)
class CodexStatus:
    state: Literal["missing", "outdated", "signed_out", "ready", "unavailable"]
    models: list[ModelOption] = field(default_factory=list)
    login_pending: bool = False
    version: str | None = None
    login_failed: bool = False


@dataclass(frozen=True, kw_only=True)
class _NotifyStatus(CodexStatus):
    reason: Literal["notify"] = "notify"
    config_path: str


@dataclass(frozen=True)
class CodexWindow:
    used_percent: int
    resets_at: int | None


@dataclass(frozen=True)
class CodexLimits:
    five_hour_limit: CodexWindow | None = None
    weekly_limit: CodexWindow | None = None


def _limits(result: dict[str, Any]) -> CodexLimits | None:
    buckets = result.get("rateLimitsByLimitId")
    if isinstance(buckets, dict) and "codex" in buckets:
        bucket = buckets["codex"]
    else:
        bucket = result.get("rateLimits")
    if not isinstance(bucket, dict) or bucket.get("limitId") not in (None, "codex"):
        return None
    # Slot order is not a duration. Some plans report only one window.
    return CodexLimits(_window(bucket, _FIVE_HOURS), _window(bucket, _WEEK_MINUTES))


def _window(bucket: dict[str, Any], minutes: int) -> CodexWindow | None:
    for name in ("primary", "secondary"):
        window = bucket.get(name)
        if not isinstance(window, dict):
            continue
        duration = window.get("windowDurationMins")
        if type(duration) is not int or duration != minutes:
            continue
        used = window.get("usedPercent")
        if type(used) is not int or not 0 <= used <= 100:
            continue
        reset = window.get("resetsAt")
        return CodexWindow(
            used, reset if type(reset) is int and 0 < reset <= _MAX_RESET_S else None
        )
    return None


@dataclass
class _SignIn:
    opened: asyncio.Future[str | None]
    changed: asyncio.Event = field(default_factory=asyncio.Event)
    completions: dict[str, bool] = field(default_factory=dict)
    stopped: bool = False
    cancelled: bool = False
    worker: asyncio.Task[None] | None = None

    def notification(self, method: str, params: dict[str, Any]) -> None:
        if method == "account/login/completed":
            login_id, success = params.get("loginId"), params.get("success")
            if _valid_id(login_id) and isinstance(success, bool) and len(self.completions) < 8:
                self.completions.setdefault(login_id, success)
                self.changed.set()

    def stop(self) -> None:
        self.stopped = True
        self.changed.set()

    async def completed(self, login_id: str) -> bool | None:
        while login_id not in self.completions and not self.stopped:
            self.changed.clear()
            await self.changed.wait()
        return self.completions.get(login_id)


def _valid_id(value: object) -> TypeGuard[str]:
    return isinstance(value, str) and 0 < len(value) <= 128


def _browser_url(value: object) -> str | None:
    """Only forward the native OAuth entry point with a local Codex callback."""
    if (
        not isinstance(value, str)
        or len(value) > 8192
        or not value.isascii()
        or any(ord(char) <= 32 or ord(char) == 127 for char in value)
        or "\\" in value
    ):
        return None
    try:
        url = urlsplit(value)
        if (
            url.scheme != "https"
            or url.netloc.lower() not in {"auth.openai.com", "chatgpt.com"}
            or url.path != "/oauth/authorize"
            or url.fragment
        ):
            return None
        callbacks = parse_qs(url.query, keep_blank_values=True, max_num_fields=32).get(
            "redirect_uri", []
        )
        if len(callbacks) != 1:
            return None
        callback = urlsplit(callbacks[0])
        if (
            callback.scheme != "http"
            or callback.hostname not in {"127.0.0.1", "localhost"}
            or callback.username is not None
            or not callback.port
            or callback.path != "/auth/callback"
            or callback.query
            or callback.fragment
        ):
            return None
    except ValueError:
        return None
    return value


class CodexLogin:
    def __init__(self, data_dir: Path) -> None:
        self._cwd = data_dir.absolute()
        self._probe: asyncio.Task[CodexStatus] | None = None
        self._limits_probes: dict[int, asyncio.Task[CodexLimits | Literal["unread"] | None]] = {}
        self._account_revision = 0
        self._attempt: _SignIn | None = None
        self._login_failed = False
        self._closed = False
        # The last answers, for a caller that cannot wait for a check; None once they may be wrong.
        self.known: CodexStatus | None = None
        self.known_limits: CodexLimits | None = None

    async def status(self) -> CodexStatus:
        if self._closed:
            return CodexStatus("unavailable")
        if self._attempt is not None:
            # The callback can change the account any time while it is listening.
            return CodexStatus("unavailable", login_pending=True)
        if self._probe is None or self._probe.done():
            self._probe = asyncio.create_task(self._check())
        # A failed sign-in can leave the previous account ready.
        failed = self._login_failed
        revision = self._account_revision
        status = await asyncio.shield(self._probe)
        if revision == self._account_revision:
            self.known = status if status.state in ("ready", "signed_out") else None
        return replace(status, login_failed=failed)

    async def _check(self) -> CodexStatus:
        rpc: CodexRPC | None = None
        try:
            async with asyncio.timeout(_SETUP_TIMEOUT_S):
                exe = await asyncio.to_thread(find_cli)
                if exe is None:
                    return CodexStatus("missing")
                await asyncio.to_thread(protection.require_private_directory, self._cwd)
                rpc = CodexRPC(exe, self._cwd, home=self._cwd / "codex")
                await rpc.open()
                ready, _mode = await read_account(rpc)
                if not ready:
                    return CodexStatus("signed_out", version=rpc.version)
                return CodexStatus("ready", await list_models(rpc), version=rpc.version)
        except CodexRPCError as exc:
            if exc.reason == "incompatible":
                return CodexStatus("outdated")
            config = self._cwd / "codex" / "config.toml"
            if exc.notify_path == config:
                return _NotifyStatus("unavailable", config_path=str(config))
            return CodexStatus("unavailable")
        except OSError, protection.ProtectionError, TimeoutError:
            return CodexStatus("unavailable")
        finally:
            if rpc is not None:
                await rpc.close()

    async def limits(self) -> CodexLimits | Literal["unread"] | None:
        """This account's usage: None when it has none, "unread" when Codex gave no answer."""
        if self._closed or self._attempt is not None:
            return None
        revision = self._account_revision
        probe = self._limits_probes.get(revision)
        if probe is None or probe.done():
            probe = asyncio.create_task(self._check_limits())
            self._limits_probes[revision] = probe

            def remove(done: asyncio.Task[CodexLimits | Literal["unread"] | None]) -> None:
                if self._limits_probes.get(revision) is done:
                    del self._limits_probes[revision]

            probe.add_done_callback(remove)
        limit = await asyncio.shield(probe)
        # Another VIKI window can start sign-in while the old account's read is in flight.
        if self._closed or revision != self._account_revision:
            return None
        if isinstance(limit, CodexLimits):
            self.known_limits = limit
        return limit

    async def _check_limits(self) -> CodexLimits | Literal["unread"] | None:
        rpc: CodexRPC | None = None
        changed = False

        def account_changed(method: str, params: dict[str, Any]) -> None:
            nonlocal changed
            if method == "account/updated" and params.get("reason") != "workspaceRoutingReady":
                changed = True

        try:
            async with asyncio.timeout(_LIMITS_TIMEOUT_S):
                exe = await asyncio.to_thread(find_cli)
                if exe is None:
                    return None
                await asyncio.to_thread(protection.require_private_directory, self._cwd)
                rpc = CodexRPC(
                    exe, self._cwd, home=self._cwd / "codex", on_notification=account_changed
                )
                await rpc.open()
                changed = False
                ready, mode = await read_account(rpc)
                if changed or not ready or mode != "chatgpt":
                    return None
                usage = await rpc.call(
                    "account/rateLimits/read", {"excludeResetCreditDetails": True}
                )
                return None if changed else _limits(usage)
        except CodexRPCError as exc:
            lost = exc.reason in ("closed", "timeout", "protocol")
            return "unread" if lost and not changed else None
        except TimeoutError:
            return None if changed else "unread"
        except OSError, protection.ProtectionError:
            return None
        finally:
            if rpc is not None:
                await rpc.close()

    async def begin(self) -> str | None:
        if self._closed:
            return "start_failed"
        if self._attempt is not None or (self._probe is not None and not self._probe.done()):
            return "overloaded"
        self._account_revision += 1
        self.known = self.known_limits = None
        self._login_failed = False
        attempt = _SignIn(asyncio.get_running_loop().create_future())
        self._attempt = attempt
        attempt.worker = asyncio.create_task(self._sign_in(attempt))
        return await asyncio.shield(attempt.opened)

    async def _sign_in(self, attempt: _SignIn) -> None:
        rpc: CodexRPC | None = None
        login_id: str | None = None
        confirmed = False
        refusal = "start_failed"
        try:
            async with asyncio.timeout(_SETUP_TIMEOUT_S):
                exe = await asyncio.to_thread(find_cli)
                if exe is None:
                    refusal = "provider_unavailable"
                    return
                await asyncio.to_thread(protection.require_private_directory, self._cwd)
                if attempt.stopped:
                    return
                rpc = CodexRPC(
                    exe,
                    self._cwd,
                    home=self._cwd / "codex",
                    on_notification=attempt.notification,
                    on_exit=attempt.stop,
                )
                await rpc.open()
                if attempt.stopped:
                    return
                started = await rpc.call("account/login/start", {"type": "chatgpt"})
            identifier = started.get("loginId")
            if started.get("type") != "chatgpt" or not _valid_id(identifier):
                return
            login_id = identifier
            url = _browser_url(started.get("authUrl"))
            if url is None or attempt.stopped:
                return
            await asyncio.to_thread(winproc.open_external, url)
            attempt.opened.set_result(None)
            async with asyncio.timeout(_LOGIN_TIMEOUT_S):
                completed = await attempt.completed(login_id)
            if completed is not None:
                login_id = None  # The callback already ended.
                if completed:
                    ready, mode = await read_account(rpc)
                    confirmed = ready and mode == "chatgpt"
                    if not confirmed:
                        _LOG.warning("Codex did not confirm ChatGPT sign-in")
        except CodexRPCError as exc:
            if exc.reason == "incompatible":
                refusal = "incompatible"
        except OSError, protection.ProtectionError, TimeoutError:
            pass
        except Exception as exc:
            _LOG.warning("Codex sign-in failed (%s)", type(exc).__name__)
        finally:
            try:
                if rpc is not None:
                    try:
                        if login_id is not None and rpc.active:
                            with contextlib.suppress(CodexRPCError, TimeoutError):
                                async with asyncio.timeout(_CANCEL_TIMEOUT_S):
                                    await rpc.call("account/login/cancel", {"loginId": login_id})
                    finally:
                        await rpc.close()
            finally:
                self._attempt = None
                if not attempt.opened.done():
                    attempt.opened.set_result(refusal)
                else:
                    self._login_failed = not confirmed and not attempt.cancelled

    async def cancel(self) -> None:
        attempt = self._attempt
        if attempt is not None and attempt.worker is not None:
            attempt.cancelled = True
            attempt.stop()
            await asyncio.shield(attempt.worker)

    async def close(self) -> None:
        self._closed = True
        await self.cancel()
        if self._probe is not None and not self._probe.done():
            await asyncio.shield(self._probe)
        await asyncio.gather(*(asyncio.shield(probe) for probe in self._limits_probes.values()))


def codex_login_routes(
    login: CodexLogin,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
) -> list[Route]:
    async def dispatch(request: Request) -> Response:
        code = None
        if not authorized(request):
            code = "unauthorized"
        elif request.method != "GET" and request.headers.get("origin") not in origins:
            code = "forbidden_origin"
        elif request.url.query:
            code = "invalid_query"
        elif request.url.path == f"{_ACCOUNT_PATH}/limits":
            limits = await login.limits()
            if limits != "unread":
                return json_response(asdict(limits or CodexLimits()))
            code = "limits_unread"
        elif request.method == "GET":
            return json_response(asdict(await login.status()))
        elif request.method == "DELETE":
            await login.cancel()
            return json_response({"cancelled": True})
        else:
            code = await login.begin()
            if code is None:
                return json_response({"opened": True})
        status, message = _REFUSALS[code]
        return failure(code, message, status)

    async def handler(request: Request) -> Response:
        response = await dispatch(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    return [
        Route(_ACCOUNT_PATH, handler, methods=["GET"]),
        Route(f"{_ACCOUNT_PATH}/limits", handler, methods=["GET"]),
        Route(f"{_ACCOUNT_PATH}/login", handler, methods=["POST", "DELETE"]),
    ]
