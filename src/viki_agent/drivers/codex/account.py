"""The window's Codex account check and managed ChatGPT sign-in.

The installed app-server owns the browser callback and credentials in VIKI's private
Codex profile. A separate process serves each check or sign-in, with no thread or turn.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Literal, TypeGuard
from urllib.parse import parse_qs, urlsplit

from viki_agent import protection, winproc
from viki_agent.drivers.account import AccountStatus, AccountUsage, AccountWindow
from viki_agent.drivers.codex.transport import (
    MIN_VERSION,
    CodexRPC,
    CodexRPCError,
    find_cli,
    list_models,
    read_account,
)

_SETUP_TIMEOUT_S = 20.0
_LIMITS_TIMEOUT_S = 12.0
_LOGIN_TIMEOUT_S = 300.0
_CANCEL_TIMEOUT_S = 3.0
_FIVE_HOURS = 5 * 60
_WEEK_MINUTES = 7 * 24 * 60
_MAX_RESET_S = 253402300799
_LOG = logging.getLogger(__name__)


@dataclass(frozen=True, kw_only=True)
class _NotifyStatus(AccountStatus):
    reason: Literal["notify"] = "notify"
    config_path: str


def _limits(result: dict[str, Any]) -> AccountUsage | None:
    buckets = result.get("rateLimitsByLimitId")
    if isinstance(buckets, dict) and "codex" in buckets:
        bucket = buckets["codex"]
    else:
        bucket = result.get("rateLimits")
    if not isinstance(bucket, dict) or bucket.get("limitId") not in (None, "codex"):
        return None
    # Slot order is not a duration. Some plans report only one window.
    return {
        "observed_at": None,
        "status": None,
        "limiting": None,
        "utilization": None,
        "resets_at": None,
        "windows": [
            bar
            for kind, minutes in (("five_hour", _FIVE_HOURS), ("seven_day", _WEEK_MINUTES))
            if (bar := _window(bucket, kind, minutes)) is not None
        ],
    }


def _window(bucket: dict[str, Any], kind: str, minutes: int) -> AccountWindow | None:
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
        return {
            "id": kind,
            "utilization": used / 100,
            "resets_at": reset if type(reset) is int and 0 < reset <= _MAX_RESET_S else None,
        }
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


class CodexAccount:
    refusals: Mapping[str, tuple[int, str]] = {
        "provider_unavailable": (409, "VIKI Agent can't find an installed Codex CLI."),
        "incompatible": (409, f"Update Codex CLI to {MIN_VERSION} or later."),
        "overloaded": (429, "A Codex account operation is already running."),
        "start_failed": (503, "Couldn't start Codex sign-in."),
        "limits_unread": (503, "Couldn't read Codex usage."),
    }

    def __init__(self, data_dir: Path) -> None:
        self._cwd = data_dir.absolute()
        self._probe: asyncio.Task[AccountStatus] | None = None
        self._limits_probes: dict[int, asyncio.Task[AccountUsage | Literal["unread"] | None]] = {}
        self._account_revision = 0
        self._attempt: _SignIn | None = None
        self._login_failed = False
        self._closed = False
        self.known: AccountStatus | None = None
        self._last_read: tuple[Path, str, bool] | None = None

    def _notification(self, method: str, params: dict[str, Any]) -> None:
        if method == "account/updated" and params.get("reason") != "workspaceRoutingReady":
            self._account_revision += 1
            self.known = None

    async def _read_account(self, exe: Path, rpc: CodexRPC) -> tuple[bool, str]:
        if self._last_read and self._last_read[0] != exe:
            self._last_read = self.known = None
        await rpc.open()
        if self._last_read and self._last_read[1] != rpc.version:
            self._last_read = self.known = None
        ready, mode = await read_account(rpc)
        if self._last_read != (exe, rpc.version, ready):
            self.known = None
            self._last_read = (exe, rpc.version, ready)
        return ready, mode

    async def status(self) -> AccountStatus:
        if self._closed:
            return AccountStatus("unavailable")
        if self._attempt is not None:
            # The callback can change the account any time while it is listening.
            return AccountStatus("unavailable", login_pending=True)
        revision = self._account_revision

        async def check() -> AccountStatus:
            # A chat can stop waiting before the shared check finishes.
            status = await self._check()
            if self._closed or revision != self._account_revision:
                return AccountStatus("unavailable")
            self.known = status if status.state in ("ready", "signed_out") else None
            return status

        if self._probe is None or self._probe.done():
            self._probe = asyncio.create_task(check())
        # A failed sign-in can leave the previous account ready.
        failed = self._login_failed
        status = await asyncio.shield(self._probe)
        if self._closed or revision != self._account_revision:
            return AccountStatus("unavailable")
        return replace(status, login_failed=failed)

    async def _check(self) -> AccountStatus:
        rpc: CodexRPC | None = None
        try:
            async with asyncio.timeout(_SETUP_TIMEOUT_S):
                exe = await asyncio.to_thread(find_cli)
                if exe is None:
                    return AccountStatus("missing")
                await asyncio.to_thread(protection.require_private_directory, self._cwd)
                rpc = CodexRPC(
                    exe, self._cwd, home=self._cwd / "codex", on_notification=self._notification
                )
                ready, _mode = await self._read_account(exe, rpc)
                version = rpc.version
                models = await list_models(rpc) if ready else []
        except CodexRPCError as exc:
            if exc.reason == "incompatible":
                return AccountStatus("outdated")
            config = self._cwd / "codex" / "config.toml"
            if exc.notify_path == config:
                return _NotifyStatus("unavailable", config_path=str(config))
            return AccountStatus("unavailable")
        except OSError, protection.ProtectionError, TimeoutError:
            return AccountStatus("unavailable")
        finally:
            if rpc is not None:
                await rpc.close()
        # A concurrent usage read can see a sign-out while Codex lists the models.
        if self._last_read != (exe, version, ready):
            return AccountStatus("unavailable")
        return AccountStatus("ready" if ready else "signed_out", models, version=version)

    async def limits(
        self, session_id: str | None = None, bot_id: str | None = None
    ) -> AccountUsage | Literal["unread"] | None:
        """This account's usage: None when it has none, "unread" when Codex gave no answer."""
        if self._closed or self._attempt is not None:
            return None
        revision = self._account_revision
        probe = self._limits_probes.get(revision)
        if probe is None or probe.done():
            probe = asyncio.create_task(self._check_limits())
            self._limits_probes[revision] = probe

            def remove(done: asyncio.Task[AccountUsage | Literal["unread"] | None]) -> None:
                if self._limits_probes.get(revision) is done:
                    del self._limits_probes[revision]

            probe.add_done_callback(remove)
        limit = await asyncio.shield(probe)
        # Another VIKI window can start sign-in while the old account's read is in flight.
        if self._closed or revision != self._account_revision:
            return None
        return limit

    async def _check_limits(self) -> AccountUsage | Literal["unread"] | None:
        rpc: CodexRPC | None = None
        try:
            async with asyncio.timeout(_LIMITS_TIMEOUT_S):
                exe = await asyncio.to_thread(find_cli)
                if exe is None:
                    self._last_read = self.known = None
                    return None
                await asyncio.to_thread(protection.require_private_directory, self._cwd)
                rpc = CodexRPC(
                    exe, self._cwd, home=self._cwd / "codex", on_notification=self._notification
                )
                ready, mode = await self._read_account(exe, rpc)
                if not ready or mode != "chatgpt":
                    return None
                usage = await rpc.call(
                    "account/rateLimits/read", {"excludeResetCreditDetails": True}
                )
                return _limits(usage)
        except CodexRPCError as exc:
            lost = exc.reason in ("closed", "timeout", "protocol")
            if exc.reason in ("missing", "incompatible"):
                self._last_read = self.known = None
            return "unread" if lost else None
        except TimeoutError:
            return "unread"
        except OSError, protection.ProtectionError:
            return None
        finally:
            if rpc is not None:
                await rpc.close()

    async def begin(self, account: str | None = None) -> str | None:
        if account is not None:
            return "invalid_query"
        if self._closed:
            return "start_failed"
        if self._attempt is not None or (self._probe is not None and not self._probe.done()):
            return "overloaded"
        self._account_revision += 1
        self.known = None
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
        self.known = None
        await self.cancel()
        if self._probe is not None and not self._probe.done():
            await asyncio.shield(self._probe)
        await asyncio.gather(*(asyncio.shield(probe) for probe in self._limits_probes.values()))
