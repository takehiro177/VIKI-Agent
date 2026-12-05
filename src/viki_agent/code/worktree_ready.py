"""A new worktree made ready to run: the project's git-ignored local files copied in from the main
checkout, and the start and state of the folder's setup check.

The copy follows no link and writes only a new name inside the worktree. Every cap is checked on
the whole list before a byte is copied. A log line names a code or an exception type, never a path.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import stat
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from viki_agent.code import code_checks
from viki_agent.code.check_runs import CheckRunner
from viki_agent.code.code_checks import CodeRunError
from viki_agent.code.code_files import CodeError, split_ref
from viki_agent.code.code_git import CodeGit
from viki_agent.storage import SessionStore
from viki_agent.workspaces import WorkspaceService, _reparse

INCLUDE_FILE = ".worktreeinclude"
MAX_INCLUDE_BYTES = 64 * 1024
MAX_FILES = 2000
MAX_TOTAL_BYTES = 500 * 1024 * 1024
MAX_FILE_BYTES = 50 * 1024 * 1024
COPY_CHUNK = 1024 * 1024
# `ls-files` walks every ignored folder (a `node_modules`): measured under a second here.
LIST_TIMEOUT_S = 30.0

_LOGGER = logging.getLogger(__name__)
_SHORT_GIT = re.compile(r"git~\d+", re.IGNORECASE)


@dataclass(frozen=True)
class Included:
    """What the include copy did: files copied, names skipped (a link, a name that exists, one
    that is not a plain file), and the code of a refusal that copied nothing, else None."""

    copied: int
    skipped: int
    refused: str | None


# --- the include list ----------------------------------------------------------------------------


def _listed(git: CodeGit, root: Path, *options: str) -> list[str]:
    raw = git.output(
        root, "ls-files", "-z", "--others", "--ignored", *options, timeout=LIST_TIMEOUT_S
    )
    return [name for name in raw.split("\0") if name]


def _under(name: str, folders: set[str]) -> bool:
    return any(name[: at + 1] in folders for at, char in enumerate(name) if char == "/")


def readable_include(root: Path) -> Path | None:
    """`root`'s `.worktreeinclude`, None when there is none. One that cannot be read, is a link,
    is not a plain file or is over `MAX_INCLUDE_BYTES` is `include_unreadable`."""
    path = root / INCLUDE_FILE
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    except OSError:
        raise CodeError("include_unreadable") from None
    if _reparse(info) or not stat.S_ISREG(info.st_mode) or info.st_size > MAX_INCLUDE_BYTES:
        raise CodeError("include_unreadable")
    return path


def include_list(git: CodeGit, root: Path) -> list[str]:
    """The main checkout's files that Git ignores and `.worktreeinclude` names, sorted. Two
    reads of the same untracked files: one with the include file's patterns, one with the
    repository's own ignore rules (`--directory`, so a wholly ignored folder is one entry); a
    name stays when the second lists it or a folder above it. Git decides both, so a `**/`
    pattern reaches into an ignored folder, and a tracked file is never listed. No include
    file lists nothing; an unreadable one is `include_unreadable` (`readable_include`). A name
    with U+FFFD (Git's output was not UTF-8) is left out."""
    path = readable_include(root)
    if path is None:
        return []
    matching = _listed(git, root, f"--exclude-from={os.fspath(path)}")
    if not matching:
        return []
    ignored = _listed(git, root, "--exclude-standard", "--directory")
    folders = {name for name in ignored if name.endswith("/")}
    files = set(ignored)
    return sorted(
        {
            name
            for name in matching
            if not name.endswith("/")
            and "�" not in name
            and (name in files or _under(name, folders))
        }
    )


# --- the copy ------------------------------------------------------------------------------------


def parts(name: str) -> list[str] | None:
    """The name's folders and file, or None when any part could leave the tree, reach Git's own
    folder or stand for another file on Windows (`split_ref`'s rules, plus `.git` and its 8.3
    short name)."""
    try:
        found = list(split_ref(name))
    except CodeError:
        return None
    if not found or any(part.casefold() == ".git" or _SHORT_GIT.fullmatch(part) for part in found):
        return None
    return found


def _regular_source(root: Path, parts: list[str]) -> os.stat_result | None:
    """The stat of `root/<parts>` when it is a plain file reached through plain folders (no link,
    junction or other reparse point below `root`), else None."""
    here = root
    for part in parts[:-1]:
        here = here / part
        try:
            info = here.lstat()
        except OSError:
            return None
        if _reparse(info) or not stat.S_ISDIR(info.st_mode):
            return None
    try:
        info = (here / parts[-1]).lstat()
    except OSError:
        return None
    if _reparse(info) or not stat.S_ISREG(info.st_mode):
        return None
    return info


def _make_parents(tree: Path, folders: list[str]) -> Path | None:
    """`tree/<folders>`, each folder made when it is missing; None when one that exists is a link,
    junction or anything but a plain folder."""
    here = tree
    for part in folders:
        here = here / part
        try:
            info = here.lstat()
        except FileNotFoundError:
            try:
                here.mkdir()
            except OSError:
                return None
            continue
        except OSError:
            return None
        if _reparse(info) or not stat.S_ISDIR(info.st_mode):
            return None
    return here


def _inside(real_tree: str, target: Path) -> bool:
    real = os.path.normcase(os.path.realpath(target))
    return real.startswith(os.path.normcase(real_tree) + os.sep)


def _stream(source: BinaryIO, target: BinaryIO) -> bool:
    """Copy until the end; False once the file is past `MAX_FILE_BYTES`, as it grew after it was
    measured."""
    total = 0
    while chunk := source.read(COPY_CHUNK):
        total += len(chunk)
        if total > MAX_FILE_BYTES:
            return False
        target.write(chunk)
    return True


def _copy_one(
    root: Path, tree: Path, real_tree: str, parts: list[str], measured: os.stat_result
) -> bool:
    """Copy one file to a new name; False for any reason it was not. The destination is made with
    `x` (an existing name, a link included, is never opened), and what was made is removed again
    when it lands outside the tree or does not copy whole. The source is opened by path, so the
    file it names must be the one that was measured."""
    folder = _make_parents(tree, parts[:-1])
    if folder is None:
        return False
    destination = folder / parts[-1]
    made: str | None = None  # the real path of the file this call created
    whole = False
    try:
        with open(root.joinpath(*parts), "rb") as source:
            if not os.path.samestat(measured, os.fstat(source.fileno())):
                return False
            with open(destination, "xb") as target:
                made = os.path.realpath(destination)
                # Outside the tree when a folder was swapped for a link after the check.
                whole = _inside(real_tree, destination) and _stream(source, target)
    except FileExistsError:
        return False
    except OSError as exc:
        _LOGGER.warning("worktree ready: copy failed (%s)", type(exc).__name__)
    if not whole:
        if made is not None:
            _remove(made)
        return False
    if sys.platform != "win32":
        with contextlib.suppress(OSError):
            os.chmod(destination, stat.S_IMODE(measured.st_mode) & 0o777)
    return True


def _remove(path: str) -> None:
    """Remove a file this module just made, partial or landed outside the tree."""
    try:
        os.unlink(path)
    except OSError as exc:
        _LOGGER.warning("worktree ready: cleanup failed (%s)", type(exc).__name__)


def copy_included(git: CodeGit, root: Path, tree: Path) -> Included:
    """Copy `include_list`'s files from the main checkout `root` into the worktree `tree`.

    Regular files only: a name reached through a link, junction or other reparse point, or that
    is not a plain file, is skipped. Create-only, so a name that exists is skipped, never
    replaced, and nothing is written outside `tree` (a name that could leave it is skipped; a
    `tree` that is itself a link is `unsafe_tree`). More than `MAX_FILES` names, or a file over
    `MAX_FILE_BYTES` or a total over `MAX_TOTAL_BYTES`, is refused before any copy
    (`too_many_files`, `too_large`)."""
    try:
        info = tree.lstat()
    except OSError:
        return Included(0, 0, "unsafe_tree")
    if _reparse(info) or not stat.S_ISDIR(info.st_mode):
        return Included(0, 0, "unsafe_tree")
    try:
        names = include_list(git, root)
    except CodeError as exc:
        return Included(0, 0, exc.code)
    if len(names) > MAX_FILES:
        return Included(0, 0, "too_many_files")
    skipped = 0
    wanted: list[tuple[list[str], os.stat_result]] = []
    for name in names:
        split = parts(name)
        measured = None if split is None else _regular_source(root, split)
        if split is None or measured is None:
            skipped += 1
        else:
            wanted.append((split, measured))
    sizes = [measured.st_size for _parts_, measured in wanted]
    if any(size > MAX_FILE_BYTES for size in sizes) or sum(sizes) > MAX_TOTAL_BYTES:
        return Included(0, 0, "too_large")
    real_tree = os.path.realpath(tree)
    copied = 0
    for split, measured in wanted:
        if _copy_one(root, tree, real_tree, split, measured):
            copied += 1
        else:
            skipped += 1
    return Included(copied, skipped, None)


# --- the service ---------------------------------------------------------------------------------


class WorktreeReady:
    """What happens to a new worktree after it is added: the include copy and the folder's setup
    check (a saved check flagged `setup`)."""

    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        git: CodeGit,
        runner: CheckRunner,
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._git = git
        self._runner = runner

    def setup_check(self, workspace_id: str) -> tuple[str, str] | None:
        """The folder's setup check as `(id, name)`, the name `""` when its body will not open
        here; None when no check is flagged."""
        check_id = self._store.setup_check_id(workspace_id)
        if check_id is None:
            return None
        row = self._store.get_check(check_id)
        if row is None:
            return None
        try:
            return check_id, code_checks.unseal(row)[0]
        except CodeRunError:
            return check_id, ""

    async def include(self, workspace_id: str, worktree_id: str) -> Included:
        """Copy the include files into the ready worktree; a refusal of the root gate or of Git
        comes back as `Included(0, 0, code)`."""
        return await asyncio.to_thread(self._include, workspace_id, worktree_id)

    def _include(self, workspace_id: str, worktree_id: str) -> Included:
        try:
            tree = code_checks.trusted_root(
                self._store, self._workspaces, workspace_id, worktree_id
            )
            with self._git.scope():
                return copy_included(self._git, self._git.repository(workspace_id), tree)
        except (CodeRunError, CodeError) as exc:
            return Included(0, 0, exc.code)

    async def start(self, workspace_id: str, worktree_id: str, check_id: str) -> str:
        """Start the setup check in the worktree: `running`, or the code that refused it.
        `not_flagged` when `check_id` is no longer the folder's setup check."""
        if self._store.setup_check_id(workspace_id) != check_id:
            return "not_flagged"
        try:
            await self._runner.start(check_id, worktree_id)
        except (CodeRunError, CodeError) as exc:
            return exc.code
        return "running"

    def state(self, workspace_id: str, worktree_id: str) -> str:
        """The outcome of the setup check's newest run in the worktree, as the run record keeps
        it (`running`, `passed`, `failed`, `timed_out`, `cancelled`, `interrupted`); `none` with
        no setup check, no run there, or only runs that started before the tree last became
        ready: a restore keeps the worktree's id but not its git-ignored dependencies."""
        check_id = self._store.setup_check_id(workspace_id)
        if check_id is None:
            return "none"
        run = self._store.last_check_runs(workspace_id, worktree_id).get(check_id)
        row = self._store.get_worktree(worktree_id)
        if run is None or row is None or run["started_at"] < row["updated_at"]:
            return "none"
        return run["outcome"]
