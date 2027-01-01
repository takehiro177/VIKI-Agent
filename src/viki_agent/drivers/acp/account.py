"""Whether an agent is signed in, which models it has, and its own sign-in.

The agent's program keeps its sign-in. This app starts it in an empty folder, asks for a session to
see whether one opens, and never sends a message in it.
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import Callable, Mapping
from dataclasses import replace
from pathlib import Path
from typing import Literal

from viki_agent import osfs, winproc
from viki_agent.drivers.account import AccountStatus, AccountUsage
from viki_agent.drivers.acp import updates
from viki_agent.drivers.acp.dialect import AUTH_REQUIRED, Dialect, Launch
from viki_agent.drivers.acp.driver import START_TIMEOUT_S, environment, hello, version_of
from viki_agent.drivers.kit import home as homes
from viki_agent.drivers.kit.hook import hook_argv
from viki_agent.drivers.kit.rpc import Object, Rpc, RpcError
from viki_agent.events import CodexModelOption

LOGIN_TIMEOUT_S = 600.0
MAX_MODELS = 64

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
        self._files = self._dialect.settings_files(hook_argv(self._dialect.hook_answer("no")))
        self.known: AccountStatus | None = None
        self._probe: asyncio.Task[AccountStatus] | None = None
        self._login: asyncio.Task[None] | None = None
        self._login_failed = False
        self._closed = False
        # Told of the program and the version that are ready for a chat.
        self.on_ready: Callable[[Path, str], None] = lambda program, version: None
        self._session = ""  # the chat that the running check opened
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
        self._session = ""
        try:
            async with asyncio.timeout(START_TIMEOUT_S):
                exe = await asyncio.to_thread(self._find_cli)
                status = AccountStatus("missing") if exe is None else await self._ask(exe, rpc)
        except RpcError, OSError, TimeoutError, homes.StrangerError:
            pass
        finally:
            await rpc.close()
            await asyncio.to_thread(self._clear, self._session)
        known = status.state in ("ready", "signed_out") and not self._closed
        self.known = status if known else None
        if known and status.state == "ready" and exe is not None and status.version:
            self.on_ready(exe, status.version)
        return status

    async def _prepare(self) -> dict[str, str]:
        """An empty folder and the environment to start the program in it."""

        def prepare() -> Path | None:
            self._home.prepare(self._files)
            self._empty.mkdir(exist_ok=True)
            return homes.brought((self._empty,), self._agent.runs_from_projects)

        if await asyncio.to_thread(prepare) is not None:
            raise OSError("a file above the data folder would run")
        return {
            **environment(self._agent, dict(os.environ), self._empty),
            **self._dialect.environment(),
        }

    def _clear(self, session: str = "") -> None:
        """Take away what a check leaves: its empty folder, and the chat that it opened there."""
        opened = self._dialect.workspace(session) if session else None
        for folder in (self._empty, opened):
            if folder and folder.is_dir() and not folder.is_symlink() and not folder.is_junction():
                osfs.remove_tree(folder)

    async def _ask(self, exe: Path, rpc: Rpc) -> AccountStatus:
        env = await self._prepare()
        await rpc.start([str(exe), *self._agent.arguments], cwd=self._empty, env=env)
        number = version_of(
            await rpc.call("initialize", hello(self._dialect), timeout_s=START_TIMEOUT_S)
        )
        if number is None or number < self._agent.oldest:
            return AccountStatus("outdated")
        version = ".".join(map(str, number))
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
        self._session = updates.text(session.get("sessionId"))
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
        return await asyncio.shield(opened)

    async def _sign_in(self, opened: asyncio.Future[str | None]) -> None:
        """Run the agent's own sign-in, which opens the browser and ends with the outcome."""
        child: winproc.Child | None = None
        refusal, done = "start_failed", False
        try:
            exe = await asyncio.to_thread(self._find_cli)
            if exe is None:
                refusal = "provider_unavailable"
                return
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
            self._login = None
            if opened.done():
                self._login_failed = not done
            else:
                opened.set_result(refusal)
            await asyncio.to_thread(self._clear)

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
