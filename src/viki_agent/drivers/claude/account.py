"""The account service that opens Claude Code's own sign-in, `claude auth login --claudeai`,
in a terminal window of its own on the user's click: Windows PowerShell on Windows, Terminal on
macOS, the desktop's terminal on Linux (`winproc.open_console`).

`--claudeai` keeps the sign-in on the subscription route, and the CLI writes its own credential
store: VIKI reads no output, stores nothing and logs no path or text. `winproc.open_console`
starts the console outside any Job, since the CLI may read a pasted code from it and it outlives
VIKI. Its environment is the server's, scrubbed, with `DISABLE_AUTOUPDATER=1` only for the SDK's
copy of the CLI (`config.BUNDLED_CLI`); the user's own install keeps its own update setting.
On macOS Terminal's own environment applies instead. Refusals come first, in a fixed order, and
none starts anything; the start then runs in a shielded task of its own, so a client that leaves
does not cancel it midway. Every answer carries `Cache-Control: no-store` and a fixed message,
and the request body is not read.

The one query a sign-in takes is `account=<id>`, one of the extra Claude accounts
(`accounts.ClaudeAccounts`) or "default": an extra account's console gets that account's folder
as `CLAUDE_CONFIG_DIR` (on macOS the `.command` file exports it), so the CLI signs in there; no
argv element changes. The accounts themselves are listed, with no path, in
`/api/v2/capabilities` (`provider.claude.accounts`).
"""

from __future__ import annotations

import asyncio
import functools
import logging
import os
import sys
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path

import anyio
from anyio.to_thread import run_sync
from starlette.responses import Response

from viki_agent import config, winproc
from viki_agent.accounts import DEFAULT, ClaudeAccounts
from viki_agent.api_json import failure, json_response
from viki_agent.drivers.account import AccountUsage
from viki_agent.drivers.claude import control

# Read at call time, so tests can patch it.
LOGIN_SUPPORTED = sys.platform in ("win32", "darwin", "linux")
MAX_LOGIN_REQUESTS = 2
_LOGGER = logging.getLogger(__name__)


class ClaudeAccount:
    """The CLI is unavailable while readiness says no Claude may start.
    Without accounts a sign-in takes no query.
    """

    refusals: Mapping[str, tuple[int, str]] = {
        # The limits route's original messages. Sign-in uses the common window messages.
        "unauthorized": (401, "Authentication is required."),
        "forbidden_origin": (403, "This origin is not allowed."),
        "invalid_query": (400, "The limits request is invalid."),
        "unknown_account": (400, "This Claude account is no longer set up. Check Settings › Chat."),
        "unsupported_platform": (
            409,
            "Signing in from VIKI Agent works on Windows, macOS and Linux.",
        ),
        "provider_unavailable": (409, "VIKI Agent can't start Claude Code right now."),
        "overloaded": (429, "Busy right now. Wait a moment, then try again."),
        "start_failed": (503, "Couldn't start the sign-in."),
    }

    def __init__(
        self,
        cli: Callable[[], Path | None],
        reading: Callable[[str | None, str | None], Awaitable[AccountUsage | None]],
        accounts: ClaudeAccounts | None,
    ) -> None:
        self._cli = cli
        self._reading = reading
        self._accounts = accounts
        self._capacity = anyio.CapacityLimiter(MAX_LOGIN_REQUESTS)
        self.workers: set[asyncio.Task[Response]] = set()

    async def limits(
        self, session_id: str | None = None, bot_id: str | None = None
    ) -> AccountUsage | None:
        return await self._reading(session_id, bot_id)

    async def open_sign_in(self, exe: Path, home: Path | None) -> Response:
        # Not child_env: its SDK markers are for SDK sessions only. Only the SDK's copy is
        # pinned against auto-update; the user's own install keeps its own setting.
        env = winproc.scrub_env(os.environ)
        if exe == config.BUNDLED_CLI:
            env["DISABLE_AUTOUPDATER"] = "1"
        # Looked up at call time, so tests can patch them.
        start = functools.partial(
            winproc.open_console,
            # Absolute: readiness checked it from the server's cwd, not the console's home folder.
            control.login_argv((str(exe.absolute()),)),
            cwd=Path.home(),
            env=env,
            **({} if home is None else {"exports": {"CLAUDE_CONFIG_DIR": str(home)}}),
        )
        try:
            await run_sync(start)
        except OSError, ValueError:
            status, message = self.refusals["start_failed"]
            return failure("start_failed", message, status)
        return json_response({"opened": True})

    async def begin(self, account: str | None = None) -> str | None:
        if not LOGIN_SUPPORTED:
            return "unsupported_platform"
        home = None
        if account is not None:
            if self._accounts is None:
                return "invalid_query"
            home = self._accounts.home_for(account)
            if home is None:
                return "unknown_account"
            if account == DEFAULT:
                home = None
        exe = self._cli()
        if exe is None:
            return "provider_unavailable"
        permit = object()
        try:
            self._capacity.acquire_on_behalf_of_nowait(permit)
        except anyio.WouldBlock:
            return "overloaded"
        worker = asyncio.create_task(self.open_sign_in(exe, home))
        self.workers.add(worker)

        def done(task: asyncio.Task[Response]) -> None:
            self.workers.discard(task)
            self._capacity.release_on_behalf_of(permit)
            if not task.cancelled():
                task.exception()

        worker.add_done_callback(done)
        try:
            response = await asyncio.shield(worker)
            return None if response.status_code == 200 else "start_failed"
        except Exception as error:
            _LOGGER.warning("sign-in console failed (%s)", type(error).__name__)
            return "start_failed"

    async def close(self) -> None:
        if self.workers:
            await asyncio.gather(*self.workers, return_exceptions=True)
