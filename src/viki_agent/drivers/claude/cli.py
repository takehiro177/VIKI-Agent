"""Claude Code's installed updater and the chat CLI's readiness."""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path

from viki_agent import config
from viki_agent.drivers.claude import control


class ClaudeCli:
    def __init__(
        self,
        may_spawn: Callable[[], bool],
        observe_version: Callable[[str], None],
        chat_cli: Path | None,
    ) -> None:
        self._may_spawn = may_spawn
        self._observe_version = observe_version
        self._chat_cli = None if chat_cli is None else chat_cli.absolute()

    def find(self) -> Path | None:
        return config.update_target(os.environ) if self._may_spawn() else None

    def update_argv(self, exe: str) -> list[str]:
        return control.update_argv((exe,))

    def environment(self, env: dict[str, str], real: str) -> dict[str, str]:
        return env

    def updated(self, exe: Path | None, version: str) -> None:
        if exe is not None and exe == self._chat_cli:
            self._observe_version(version)
