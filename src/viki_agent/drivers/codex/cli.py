"""Codex's installed updater."""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

from viki_agent import winproc
from viki_agent.drivers.codex.transport import find_cli

_CODEX_RELEASES = re.compile(r"/packages/standalone/releases/", re.IGNORECASE)


class CodexCli:
    def find(self) -> Path | None:
        return find_cli()

    def update_argv(self, exe: str) -> list[str]:
        return [exe, "update"]

    def environment(self, env: dict[str, str], real: str) -> dict[str, str]:
        env["CODEX_NON_INTERACTIVE"] = "1"
        if standalone := _CODEX_RELEASES.search(real.replace("\\", "/")):
            # Its installer writes to CODEX_HOME: the home this copy already lives in.
            env["CODEX_HOME"] = real[: standalone.start()]
        if sys.platform == "win32":
            # Its installer runs `tar`, and Git's own, when first on PATH, breaks it.
            name = next((key for key in env if key.upper() == "PATH"), "PATH")
            env[name] = os.pathsep.join([str(winproc.system_dir()), env.get(name, "")])
        return env

    def updated(self, exe: Path | None, version: str) -> None:
        pass
