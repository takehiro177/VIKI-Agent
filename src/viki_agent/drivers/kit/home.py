"""An agent's private folder in this app's data: its sign-in, its chats and this app's settings.

The agent reads its settings there and not where the user keeps their own, so neither side changes
the other. The settings decide whether the agent asks before a step. So this app alone writes them,
before every start, and puts a changed one right.
"""

from __future__ import annotations

import os
import secrets
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path

from viki_agent import osfs, protection


class StrangerError(Exception):
    """Someone else's file in the folder could let steps skip this app's checks."""

    def __init__(self, path: Path) -> None:
        super().__init__(str(path))
        self.path = path


class PrivateHome:
    def __init__(self, data: Path, name: str, unwanted: Sequence[str] = ()) -> None:
        """`data` is the app's data folder. `unwanted` are patterns of settings files that only
        this app may put into the agent's folder."""
        self.data = data
        self.path = data / name
        self._unwanted = tuple(unwanted)

    def prepare(self, files: Mapping[str, str]) -> None:
        """Make the folder ready for a process that is about to start. `files` are this app's
        settings, by path in it. Raises `StrangerError` or `OSError`."""
        try:
            protection.require_private_directory(self.data)
            protection.create_private_directory(self.path)  # False when it is there already
        except protection.ProtectionError:
            raise OSError("not private") from None
        self.restore(files)

    def restore(self, files: Mapping[str, str]) -> bool:
        """Put `files` right while chats run. Returns whether one had changed. Raises as
        `prepare` does."""
        self._require()
        own = {self.path / name for name in files}
        for pattern in self._unwanted:
            for found in self.path.glob(pattern):
                if found not in own:
                    raise StrangerError(found)
        return write(self.path, files)

    def remove(self, folder: Path) -> None:
        """Delete a folder in this one with all that is in it. One that is not there, or is
        reached through a link, stays as it is."""
        if folder == self.path or not folder.is_relative_to(self.path):
            raise ValueError("not in the private folder")
        self._require()
        way = (folder, *folder.parents[: len(folder.relative_to(self.path).parts) - 1])
        if all(map(_plain, way)):
            osfs.remove_tree(folder)

    def _require(self) -> None:
        """The folder can have been replaced since this app made it."""
        try:
            protection.require_private_directory(self.path)
        except protection.ProtectionError:
            raise OSError("not private") from None


def _plain(folder: Path) -> bool:
    return folder.is_dir() and not folder.is_symlink() and not folder.is_junction()


def write(folder: Path, files: Mapping[str, str]) -> bool:
    """Make each file hold exactly its text, whole at every moment. Returns whether one did not."""
    changed = False
    for name, text in files.items():
        path, data = folder / name, text.encode()
        for parent in reversed(path.relative_to(folder).parents[:-1]):
            place = folder / parent
            place.mkdir(exist_ok=True)
            if place.is_symlink() or place.is_junction():
                raise OSError("a link")
        if _holds(path, data):
            continue
        stage = path.with_name(f"{path.name}.{secrets.token_hex(4)}.new")
        try:
            with osfs.open_new_private(stage) as file:
                file.write(data)
            os.replace(stage, path)
        finally:
            stage.unlink(missing_ok=True)
        changed = True
    return changed


def _holds(path: Path, data: bytes) -> bool:
    try:
        held = osfs.read_regular(path, len(data) + 1, follow_symlinks=False)
        return held == data and not path.is_symlink()  # Windows follows one all the same
    except OSError, ValueError:
        return False


def brought(folders: Iterable[Path], patterns: Sequence[str]) -> Path | None:
    """The first file that matches one of `patterns` in one of `folders` or in a folder above it:
    what a project would have the agent run by itself."""
    places = dict.fromkeys(place for folder in folders for place in (folder, *folder.parents))
    return next(
        (found for place in places for pattern in patterns for found in place.glob(pattern)), None
    )
