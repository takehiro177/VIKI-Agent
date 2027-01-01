"""The chats of an agent that speaks the protocol: its sessions, and this app's record of them."""

from __future__ import annotations

from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Unpack

from viki_agent.drivers import own_chats
from viki_agent.drivers.acp.account import AcpAccount
from viki_agent.drivers.acp.dialect import Dialect
from viki_agent.drivers.acp.driver import AcpDriver
from viki_agent.drivers.acp.rehearsal import rehearse
from viki_agent.drivers.base import StartError
from viki_agent.drivers.kit.chat_log import ChatLogs
from viki_agent.drivers.kit.check import VersionChecks
from viki_agent.drivers.kit.home import PrivateHome
from viki_agent.drivers.own_chats import OpenOptions, OwnChats, OwnServices, OwnStart
from viki_agent.events import ModelOption
from viki_agent.session import SessionActor
from viki_agent.storage import ProviderSessionRow


class AcpChats(OwnChats):
    def __init__(
        self,
        dialect: type[Dialect],
        find_cli: Callable[[], Path | None],
        services: OwnServices,
    ) -> None:
        agent = dialect.agent
        self._logs = ChatLogs(services.data_dir / "chats" / agent.record.id, agent.record)
        super().__init__(agent.record, self._logs, services)
        self._dialect, self._find_cli = dialect, find_cli
        self._home = PrivateHome(services.data_dir, agent.record.id, agent.unwanted_settings)
        self._checks = VersionChecks(
            services.data_dir / f"{agent.record.id}-checks.json",
            partial(rehearse, dialect, parent=services.data_dir),
            lambda: (
                services.settings is not None
                and agent.record.defaults.unchecked is not None
                and services.settings.flag(agent.record.defaults.unchecked)
            ),
        )

        if isinstance(services.login, AcpAccount):
            services.login.on_ready = self._checks.expect

    def open(self, binding: ProviderSessionRow, **how: Unpack[OpenOptions]) -> SessionActor:
        return own_chats.open_own(
            self._record,
            self._services.manager,
            binding,
            find_cli=self._find_cli,
            driver=partial(self._driver, binding["session_id"]),
            **how,
        )

    async def close(self) -> None:
        await self._checks.close()

    def _driver(self, session_id: str, start: OwnStart) -> AcpDriver:
        temp = self._services.manager.temp_folder()
        if temp is None:
            raise StartError(
                "bad_request",
                f"VIKI Agent couldn't make a private folder for {self._record.name}'s own files.",
            )
        try:
            return AcpDriver(
                self._dialect,
                start,
                home=self._home,
                temp=temp,
                record=self._logs.log(session_id),
                checks=self._checks,
                known_models=self._models,
            )
        except BaseException:
            temp.release()
            raise

    def _models(self) -> list[ModelOption]:
        known = self._services.login.known
        return known.models if known is not None and known.state == "ready" else []
