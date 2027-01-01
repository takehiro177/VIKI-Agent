"""Whether an agent is signed in, which models it has, and its own sign-in.

The agent's program keeps its sign-in. This app starts it in an empty folder, asks for a session to
see whether one opens, and never sends a message in it.
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Callable, Mapping
from dataclasses import replace
from pathlib import Path
from typing import Literal

from viki_agent import winproc
from viki_agent.drivers.account import AccountHeldUp, AccountStatus, AccountUsage
from viki_agent.drivers.acp import updates
from viki_agent.drivers.acp.dialect import AUTH_REQUIRED, Dialect, Launch
from viki_agent.drivers.acp.driver import (
    MSG_SILENT,
    START_TIMEOUT_S,
    environment,
    hello,
    version_of,
)
from viki_agent.drivers.kit import home as homes
from viki_agent.drivers.kit.hook import hook_argv
from viki_agent.drivers.kit.rpc import Object, Rpc, RpcError
from viki_agent.events import CodexModelOption
from viki_agent.workspaces import root_key

LOGIN_TIMEOUT_S = 600.0
MAX_MODELS = 64

log = logging.getLogger(__name__)

_Program = tuple[Path, str]


class AcpAccount:
    def __init__(
        self, dialect: type[Dialect], find_cli: Callable[[], Path | None], data_dir: Path
    ) -> None:
        self._agent, self._find_cli = dialect.agent, find_cli
        name = self._agent.record.name
        oldest = ".".join(map(str, self._agent.oldest))
        self.refusals: Mapping[str, tuple[int, str]] = {
            "provider_unavailable": (409, f"VIKI Agent can't find an installed {name}."),
            "incompatible": (409, f"Update {name} to {oldest} or later."),
            "overloaded": (429, f"A {name} account operation is already running."),
            "start_failed": (503, f"Couldn't start the {name} sign-in."),
            "limits_unread": (503, f"Couldn't read {name}'s usage."),
        }
        self._home = homes.PrivateHome(
            data_dir, self._agent.record.id, self._agent.unwanted_settings
        )
        # Where the program runs without a project.
        self._empty = self._home.path / "no-project"
        self._dialect = dialect(
            Launch(
                home=self._home.path,
                own=self._empty,
                cwd=self._empty,
                folders=(),
                reach="ask",
                guidance="",
            )
        )
        # The same as a chat's: they share the folder.
        silent = self._dialect.hook_answer("no", MSG_SILENT)
        self._files = self._dialect.settings_files(hook_argv(silent))
        self.known: AccountStatus | None = None
        self._probe: asyncio.Task[AccountStatus] | None = None
        self._login: asyncio.Task[str] | None = None
        self._login_failed = False
        self._closed = False
        # Told of the program and the version that are ready for a chat.
        self.on_ready: Callable[[Path, str], None] = lambda program, version: None
        self._opened: Path | None = None  # the notes of the chat that the running check opened
        # The models as they were read, with what they were read from.
        self._models: list[CodexModelOption] = []
        self._read: tuple[_Program, tuple[str, ...]] | None = None

    async def status(self) -> AccountStatus:
        if self._closed:
            return AccountStatus("unavailable")
        if self._login is not None:
            return AccountStatus("unavailable", login_pending=True)
        if self._probe is None or self._probe.done():
            self._probe = asyncio.create_task(self._check())
        failed = self._login_failed  # the account of before can still be ready
        # A chat can stop waiting before the shared check is done.
        status = await asyncio.shield(self._probe)
        return replace(status, login_failed=failed)

    async def _check(self) -> AccountStatus:
        rpc = Rpc(on_notification=lambda method, params: None)
        status = AccountStatus("unavailable")
        exe: Path | None = None
        try:
            async with asyncio.timeout(START_TIMEOUT_S):
                exe = await asyncio.to_thread(self._find_cli)
                status = AccountStatus("missing") if exe is None else await self._ask(exe, rpc)
        except homes.StrangerError as exc:
            status = AccountHeldUp(reason="settings", config_path=str(exc.path))
        except RpcError, OSError, TimeoutError:
            pass
        finally:
            await rpc.close()
            await asyncio.to_thread(self._clear)
        known = status.state in ("ready", "signed_out") and not self._closed
        self.known = status if known else None
        if known and status.state == "ready" and exe is not None and status.version:
            self.on_ready(exe, status.version)
        return status

    async def _prepare(self) -> dict[str, str]:
        """An empty folder and the environment to start the program in it."""

        def prepare() -> None:
            self._home.prepare(self._files)
            self._empty.mkdir(exist_ok=True)
            runs = homes.brought((self._empty,), self._agent.runs_from_projects)
            if runs is not None:
                raise homes.StrangerError(runs)

        await asyncio.to_thread(prepare)
        return {
            **environment(self._agent, dict(os.environ), self._empty),
            **self._dialect.environment(),
        }

    def _clear(self) -> None:
        """Take away what a check leaves: its empty folder, and the chat that it opened there."""
        opened, self._opened = self._opened, None
        for folder in filter(None, (self._empty, opened)):
            try:
                self._home.remove(folder)
            except OSError as exc:
                log.warning("a check's folder stays (%s)", type(exc).__name__)

    def _noted(self) -> set[str]:
        """The chats that have a folder for their notes."""
        one = self._dialect.workspace("one")
        return set() if one is None else {root_key(path.name) for path in one.parent.glob("*")}

    async def _ask(self, exe: Path, rpc: Rpc) -> AccountStatus:
        env = await self._prepare()
        await rpc.start([str(exe), *self._agent.arguments], cwd=self._empty, env=env)
        number = version_of(
            await rpc.call("initialize", hello(self._dialect), timeout_s=START_TIMEOUT_S)
        )
        if number is None or number < self._agent.oldest:
            return AccountStatus("outdated")
        version = ".".join(map(str, number))
        before = await asyncio.to_thread(self._noted)
        try:
            session = await rpc.call(
                "session/new",
                {"cwd": str(self._empty), "mcpServers": []},
                timeout_s=START_TIMEOUT_S,
            )
        except RpcError as exc:
            if exc.code != AUTH_REQUIRED:
                raise
            return AccountStatus("signed_out", version=version)
        opened = self._dialect.workspace(updates.text(session.get("sessionId")))
        if opened is not None and root_key(opened.name) not in before:
            self._opened = opened
        models = await self._list(rpc, session, (exe, version))
        return AccountStatus("ready", [*models], version=version)

    async def _list(self, rpc: Rpc, session: Object, program: _Program) -> list[CodexModelOption]:
        """The models with their thinking levels. An agent tells only those of the model that
        runs, so each is set once, for as long as the program and its list stay the same."""
        listed = list(updates.model_choices(updates.choices(session)))[:MAX_MODELS]
        source = (program, tuple(option.value for option in listed))
        setting = updates.choices(session).get("model")
        if source == self._read or setting is None:
            return self._models if source == self._read else listed
        models = []
        for option in listed:
            try:
                answer = await rpc.call(
                    "session/set_config_option",
                    {
                        "sessionId": session.get("sessionId"),
                        "configId": setting.id,
                        "value": option.value,
                    },
                )
            except RpcError as exc:
                if exc.reason != "refused":
                    raise
                continue  # the plan or its owner does not allow this one
            now = {found.value: found for found in updates.model_choices(updates.choices(answer))}
            models.append(replace(now.get(option.value, option), is_default=option.is_default))
        self._models, self._read = models, source
        return models

    async def limits(
        self, session_id: str | None = None, bot_id: str | None = None
    ) -> AccountUsage | Literal["unread"] | None:
        return None

    async def begin(self, account: str | None = None) -> str | None:
        if account is not None:
            return "invalid_query"
        if self._closed:
            return "start_failed"
        if self._login is not None or (self._probe is not None and not self._probe.done()):
            return "overloaded"
        self.known = self._read = None
        self._login_failed = False
        opened: asyncio.Future[str | None] = asyncio.get_running_loop().create_future()
        self._login = asyncio.create_task(self._sign_in(opened))

        def over(login: asyncio.Task[str]) -> None:
            # Of one that was cancelled before it ran, nothing else tells.
            self._login = None
            if not opened.done():
                failed = login.cancelled() or login.exception() is not None
                opened.set_result("start_failed" if failed else login.result())

        self._login.add_done_callback(over)
        return await asyncio.shield(opened)

    async def _sign_in(self, opened: asyncio.Future[str | None]) -> str:
        """Run the agent's own sign-in, which opens the browser and ends with the outcome.
        Returns why it did not open."""
        child: winproc.Child | None = None
        done = False
        try:
            exe = await asyncio.to_thread(self._find_cli)
            if exe is None:
                return "provider_unavailable"
            child = await winproc.spawn(
                [str(exe), *self._agent.sign_in],
                cwd=self._empty,
                env=await self._prepare(),
                pipes=False,
            )
            opened.set_result(None)
            async with asyncio.timeout(LOGIN_TIMEOUT_S):
                done = await child.process.wait() == 0
        except OSError, TimeoutError, homes.StrangerError:
            pass
        except asyncio.CancelledError:
            done = True  # left by the user, so nothing failed
            raise
        finally:
            if child is not None:
                child.kill_tree()
                child.release()
            if opened.done():
                self._login_failed = not done
            await asyncio.to_thread(self._clear)
        return "start_failed"

    async def cancel(self) -> None:
        if (login := self._login) is not None:
            login.cancel()
            await asyncio.gather(login, return_exceptions=True)

    async def close(self) -> None:
        self._closed = True
        self.known = None
        await self.cancel()
        if self._probe is not None and not self._probe.done():
            await asyncio.shield(self._probe)
