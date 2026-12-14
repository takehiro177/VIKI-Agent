"""A private temp folder for each Claude process the session manager starts.

Claude Code writes its temp files under `CLAUDE_CODE_TMPDIR` when that names a folder, so each
process gets `<root>/<8 hex>`, made for it alone, and the folder goes with its contents once the
process has exited. A folder that cannot be made means no variable: the chat starts anyway.
What a crash of the app itself leaves behind, `purge_leftovers` deletes at the next launch, by
the names noted before this run made any of its own.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import stat
import threading
from collections.abc import Callable
from pathlib import Path
from secrets import token_hex

from viki_agent import protection
from viki_agent.protection import ProtectionError

ENV = "CLAUDE_CODE_TMPDIR"
MAKE_TRIES = 8
_NAME = re.compile(r"[0-9a-f]{8}")

log = logging.getLogger(__name__)


def _plain_folder(path: Path) -> bool:
    """A real folder: no link, junction or other reparse point."""
    try:
        info = os.lstat(path)
    except OSError:
        return False
    reparse = getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    return stat.S_ISDIR(info.st_mode) and not reparse


def _writable_again(function: Callable[..., object], path: str, _exc: BaseException) -> None:
    """`shutil.rmtree`'s `onexc`: Windows refuses to delete a read-only entry, so make it
    writable, without following a link, and retry that step once."""
    os.chmod(path, stat.S_IMODE(os.lstat(path).st_mode) | stat.S_IWRITE, follow_symlinks=False)
    function(path)


def _remove(path: Path) -> None:
    """Delete a plain folder with its contents; a link inside goes as a link, its target kept.
    A folder that turned into a link, or a failure, stays and is logged by type."""
    if not _plain_folder(path):
        return
    try:
        shutil.rmtree(path, onexc=_writable_again)
    except Exception as exc:  # OSError, or whatever the retry raised
        log.warning("session temp: folder not deleted (%s)", type(exc).__name__)


class TempFolder:
    """One process's folder. `release` deletes it once, from any thread."""

    __slots__ = ("_lock", "_released", "path")

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._released = False

    def release(self) -> None:
        with self._lock:
            if self._released:
                return
            self._released = True
            # Exit and close can race on different workers. Neither should report that
            # cleanup is complete while the other is still removing this folder.
            _remove(self.path)


class SessionTemp:
    """The root every process's folder is made in (`<data>/session-tmp`)."""

    def __init__(self, root: Path) -> None:
        self._root = root.absolute()
        self._leftovers = self._names()

    def _names(self) -> frozenset[str]:
        """The 8-hex names in the root now; a root that is a link or missing has none."""
        if not _plain_folder(self._root):
            return frozenset()
        try:
            with os.scandir(self._root) as entries:
                return frozenset(e.name for e in entries if _NAME.fullmatch(e.name))
        except OSError:
            return frozenset()

    def make(self) -> TempFolder | None:
        """A new private folder for one process, or None (logged by type) when none can be
        made. A name an earlier run left is never reused, so the purge cannot reach it."""
        try:
            protection.create_private_directory(self._root)  # False when it exists
            protection.require_private_directory(self._root)  # refuses a link or junction
            for _ in range(MAKE_TRIES):
                name = token_hex(4)
                if name not in self._leftovers and protection.create_private_directory(
                    self._root / name
                ):
                    return TempFolder(self._root / name)
        except (OSError, ProtectionError) as exc:
            log.warning("session temp: no folder (%s)", type(exc).__name__)
            return None
        log.warning("session temp: no free name")
        return None

    def purge_leftovers(self) -> None:
        """Delete what an earlier run left: only the names noted at construction that are
        still plain folders, in a root that is still a private folder."""
        if not self._leftovers:
            return
        try:
            protection.require_private_directory(self._root)
        except ProtectionError:
            log.warning("session temp: root not private, nothing purged")
            return
        for name in sorted(self._leftovers):
            _remove(self._root / name)
