"""GitHub Copilot's installed program and its updater."""

from __future__ import annotations

import os
import platform
import sys
from contextlib import suppress
from pathlib import Path

from viki_agent import winproc

# An editor's own `copilot` is on PATH too. It is a script that offers to install this program.
_NOT_THIS = "github.copilot-chat"


def find_cli() -> Path | None:
    """The first Copilot program on PATH, without running anything."""
    windows = sys.platform == "win32"
    override = os.environ.get("VIKI_COPILOT_CLI")
    if override is not None:
        exe = Path(override)
        if not exe.is_absolute() or (windows and exe.suffix.lower() != ".exe"):
            return None
        places = [exe]
    else:
        names = [Path("copilot.exe"), *_npm_places()] if windows else [Path("copilot")]
        places = [
            Path(entry) / name
            for entry in winproc.path_entries(os.environ.get("PATH"))
            if _NOT_THIS not in entry.casefold()
            for name in names
        ]
    for place in places:
        with suppress(OSError, ValueError):
            return winproc.resolve_exe(place)
    return None


def _npm_places() -> list[Path]:
    """On Windows, npm puts a batch file on PATH and the program into a package beside it."""
    arm = platform.machine().lower() in {"arm64", "aarch64"}
    modules = Path("node_modules", "@github")
    program = Path(f"copilot-win32-{'arm64' if arm else 'x64'}", "copilot.exe")
    return [modules / program, modules / "copilot" / modules / program]


class CopilotCli:
    def find(self) -> Path | None:
        return find_cli()

    def update_argv(self, exe: str) -> list[str]:
        return [exe, "update"]

    def environment(self, env: dict[str, str], real: str) -> dict[str, str]:
        return env

    def updated(self, exe: Path | None, version: str) -> None:
        pass
