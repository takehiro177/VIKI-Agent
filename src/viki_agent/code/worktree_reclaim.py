"""Reclaim build output: delete the build output and cache folders of idle work-home worktrees,
previewed first and confirmed by an opaque single-use token.

Only folders are deleted (a git-ignored file such as `.env` stays), only those Git lists as
ignored and untracked that an ignore rule names (a pattern naming the folder, or the folder's own
`*` `.gitignore`), and of those only build output and caches by name: a folder whose last name is
in `BUILD_OUTPUT` or ends in `.egg-info`. Other ignored folders (local notes, editor settings,
a folder that only ignores itself) stay, and so does one that holds a file a `.worktreeinclude`
names. A folder that is, or sits under, a link, junction or other reparse point is refused. A
folder is moved out of the tree into the worktree service's `.trash-<worktree_id>` before it is
deleted, so on Windows a folder that cannot be moved because a program holds files in it is left
whole; on Windows `rmtree` walks by path, so a link made inside the moved folder while it is
being deleted can still be followed.
The server keeps the previewed plan; a confirm deletes
only what that plan pinned and a fresh listing, taken under the tree's guard
(`WorktreeService.reclaim_in`), still names. A log line names a code or an exception type, never
a path.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import secrets
import stat
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit, chunks
from viki_agent.code.worktree_probe import tree_bytes
from viki_agent.code.worktree_ready import LIST_TIMEOUT_S, parts, readable_include
from viki_agent.code.worktrees import WorktreeError, WorktreeService, _delete_trash
from viki_agent.workspaces import _reparse

PREVIEW_DEADLINE_S = 100.0
PLAN_TTL_S = 600.0
SHOWN_ENTRIES = 20
# The last name of a folder Reclaim may delete once an ignore rule names it: build output and
# dependency or tool caches, compared exactly (`Build` is not `build`). A name ending in
# `.egg-info` counts too; no other name does, however the folder ignores itself.
BUILD_OUTPUT = frozenset(
    {
        "node_modules", "__pycache__", "dist", "build", "out", "target", "coverage", "htmlcov",
        ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache", ".vite", ".angular",
        ".gradle", ".tox", ".nox", ".eggs", ".venv", ".pytest_cache", ".ruff_cache", ".mypy_cache",
    }
)  # fmt: skip

_LOGGER = logging.getLogger(__name__)
_LOST = chr(0xFFFD)
# `check-ignore -v`'s line for a folder's own `.gitignore` matched by its own `*` pattern.
_SELF_IGNORE = re.compile(r"(.+):\d+:\*\t(.+)")


def _listed(git: CodeGit, tree: Path, *options: str) -> list[str]:
    raw = git.output(
        tree, "ls-files", "-z", "--others", "--ignored", *options,
        timeout=LIST_TIMEOUT_S,
    )  # fmt: skip
    return [name for name in raw.split("\0") if name]


def _under(name: str, folders: set[str]) -> bool:
    """Whether a folder above `name` (`a/b/` for `a/b/c/`) is in `folders`."""
    inner = name.removesuffix("/")
    return any(inner[: at + 1] in folders for at, char in enumerate(inner) if char == "/")


def _answered(git: CodeGit, tree: Path, *options: str, paths: list[str]) -> list[str]:
    """`check-ignore`'s output lines for `paths`, asked in argv-sized batches. Git exits non-zero
    when it names none, or on a refusal: either way that batch names nothing. A path Git quotes
    in its answer (a `"` in it) matches no asked name, so it is never named. `check-ignore`
    refuses `HARDENING`'s `--literal-pathspecs`, so it is turned off again; it matches each
    path as written, with no glob, and `parts` has already refused a `:` that could start
    pathspec magic."""
    lines: list[str] = []
    for batch in chunks(paths):
        found = git.answer(tree, "--no-literal-pathspecs", "check-ignore", *options, "--", *batch)
        lines += (found or "").split("\n")
    return lines


def _named(git: CodeGit, tree: Path, listed: set[str]) -> set[str]:
    """Which of the `listed` folders (each ending in `/`) an ignore rule names: a pattern that
    matches the folder itself (or a folder above it), or the folder's own `.gitignore`, whose
    `*` ignores everything in it (as `.venv`, `.pytest_cache` and `.ruff_cache` write). A folder
    Git lists only because a file pattern ignores each file in it is not named."""
    asked = {name[:-1]: name for name in sorted(listed)}
    named = {asked[line] for line in _answered(git, tree, paths=list(asked)) if line in asked}
    probes = {f"{name}.gitignore": name for name in sorted(listed - named)}
    if probes:
        for line in _answered(git, tree, "-v", paths=list(probes)):
            own = _SELF_IGNORE.fullmatch(line)
            if own and own[1] == own[2] and own[1] in probes:
                named.add(probes[own[1]])
    return named


def _build_output(name: str) -> bool:
    """Whether the folder `name` (ending in `/`) is build output or a cache: its last name is in
    `BUILD_OUTPUT` or ends in `.egg-info`."""
    last = name[:-1].rpartition("/")[2]
    return last in BUILD_OUTPUT or last.endswith(".egg-info")


def ignored_folders(git: CodeGit, tree: Path, main_root: Path) -> list[str]:
    """The folders of `tree` Git lists as untracked and ignored (`--directory`, so a wholly
    ignored folder is one entry) that an ignore rule names (`_named`) and that are build output
    or a cache by name (`_build_output`), sorted, each ending in `/`. A file is never listed, nor a
    name with U+FFFD (Git's output was not UTF-8), one `parts` refuses (`..`, `.git`, `git~N`),
    one no rule names (a folder holding only `.env` under a `.env` pattern), another ignored
    folder (`docs/work/`, `.idea/`), or one under another listed folder. A folder that is, or
    holds, a file the main checkout's or the tree's `.worktreeinclude` names is left out whole;
    an unreadable include file is `include_unreadable` before any listing (`readable_include`).
    Git's refusals of the listing are `CodeError`s."""
    includes = [
        f"--exclude-from={os.fspath(path)}"
        for path in (readable_include(main_root), readable_include(tree))
        if path is not None
    ]
    with git.operation(tree):
        listed = {
            name
            for name in _listed(git, tree, "--exclude-standard", "--directory")
            if name.endswith("/") and _LOST not in name and parts(name[:-1]) is not None
        }
        named = {
            name for name in (_named(git, tree, listed) if listed else set()) if _build_output(name)
        }
        folders = sorted(name for name in named if not _under(name, named))
        if not includes or not folders:
            return folders
        named = _listed(git, tree, *includes)
    return [
        folder
        for folder in folders
        if not any(name == folder or name.startswith(folder) for name in named)
    ]


def _plain_chain(tree: Path, name: str) -> list[tuple[Path, os.stat_result]] | None:
    """`tree`, each folder below it on the way to `name` and `name`'s own folder, with their
    `lstat`s, when every one is a plain folder (no link, junction or other reparse point) and
    `name` is a folder name `parts` accepts; else None. Raises the `lstat`'s `OSError`."""
    split = parts(name[:-1]) if name.endswith("/") else None
    if split is None:
        return None
    chain: list[tuple[Path, os.stat_result]] = []
    here = tree
    for part in ("", *split):
        here = here / part if part else here
        info = here.lstat()
        if _reparse(info) or not stat.S_ISDIR(info.st_mode):
            return None
        chain.append((here, info))
    return chain


def folder_bytes(tree: Path, name: str) -> int | None:
    """Regular-file bytes under `tree/<name>` (`tree_bytes`), reached through plain folders only;
    None when it cannot be measured whole."""
    try:
        chain = _plain_chain(tree, name)
    except OSError:
        return None
    return None if chain is None else tree_bytes(chain[-1][0])


def _same_folder(path: Path, info: os.stat_result) -> bool:
    """Whether `path` is still the plain folder `info` was taken from."""
    try:
        moved = path.lstat()
    except OSError:
        return False
    return not _reparse(moved) and stat.S_ISDIR(moved.st_mode) and os.path.samestat(moved, info)


def _hold(trash: Path) -> None:
    """Rename a moved folder that could not be moved back, so it is not what it was swapped for
    and the purge, which looks up only `.trash-<worktree_id>`, never deletes it: to
    `.reclaim-held-<worktree_id>-<8 hex>` beside it. A refusal leaves it where it is."""
    held = trash.with_name(
        f".reclaim-held-{trash.name.removeprefix('.trash-')}-{secrets.token_hex(4)}"
    )
    try:
        os.rename(trash, held)
    except OSError as exc:
        _LOGGER.warning("reclaim: moved folder not held aside (%s)", type(exc).__name__)
        return
    _LOGGER.warning("reclaim: moved folder held aside")


def delete_folder(tree: Path, name: str, trash: Path) -> bool:
    """Move the folder `tree/<name>` out of the tree to `trash`, then delete it there with
    everything in it; True only when it is gone from the tree and deleted from `trash` too
    (through long paths, `_delete_trash`). `trash` is the `.trash-<worktree_id>` the worktree
    service names beside the tree, on the same volume, so what a failed delete leaves there is
    purged with the sweep's other trash (`WorktreeService._purge_trash`), and the answer is
    False; it must not exist yet. `tree`, each folder on the way and the folder itself must be plain
    folders, and the folder's real path must be `tree`'s real path joined with `name`, so
    nothing outside `tree` is reached. A refused move (on Windows, a program holds a file open
    inside) deletes nothing and is False. The moved folder must still be the plain folder
    checked, else it is moved back and the answer is False; when it cannot be moved back it
    is renamed `.reclaim-held-<worktree_id>-<8 hex>` beside the trash (`_hold`), which the purge
    never touches, and the answer is still False. A link inside is removed as a link,
    its target left alone; a read-only entry is made writable first (`_delete_trash`). The times
    of `tree` and the folders on the way are put back afterwards, so the tree's idle time
    holds."""
    try:
        chain = _plain_chain(tree, name)
        if chain is None:
            return False
        folder, info = chain[-1]
        wanted = os.path.join(os.path.realpath(tree), *name[:-1].split("/"))
        if os.path.normcase(os.path.realpath(folder)) != os.path.normcase(wanted):
            return False
    except OSError, ValueError:
        return False
    try:
        if os.path.lexists(trash):  # an earlier leftover the purge has not deleted yet
            _LOGGER.warning("reclaim: folder kept (trash in the way)")
            return False
        try:
            os.rename(folder, trash)
        except OSError as exc:
            _LOGGER.warning("reclaim: folder in use, kept (%s)", type(exc).__name__)
            return False
        if not _same_folder(trash, info):  # something else was swapped in before the move
            try:
                os.rename(trash, folder)
            except OSError as exc:
                _LOGGER.warning("reclaim: move not undone (%s)", type(exc).__name__)
                _hold(trash)
            return False
        _delete_trash(trash)
        return not os.path.lexists(folder) and not os.path.lexists(trash)
    finally:
        for path, info in chain[:-1]:
            try:
                os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
            except OSError as exc:
                _LOGGER.warning("reclaim: times not restored (%s)", type(exc).__name__)


def _reason(code: str) -> str:
    """A skip reason the window words: an include refusal as itself, any other Git one as
    `git_failed`."""
    return code if code == "include_unreadable" else "git_failed"


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@dataclass(frozen=True)
class _Pinned:
    """One previewed tree: its folders, biggest first, with their measured bytes."""

    worktree_id: str
    workspace_id: str
    entries: tuple[tuple[str, int], ...]


@dataclass(frozen=True)
class _Plan:
    token: str
    expires: float  # `monotonic()` moment
    trees: tuple[_Pinned, ...]


class Reclaimer:
    """Preview, then confirm, the deletion of idle work-home trees' ignored folders. One
    operation at a time (`reclaim_busy`); one held plan, the newest, for `PLAN_TTL_S`."""

    def __init__(
        self,
        worktrees: WorktreeService,
        git: CodeGit,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        monotonic: Callable[[], float] = time.monotonic,
        token: Callable[[], str] = lambda: secrets.token_urlsafe(32),
        reclaimed: Callable[[], object] = lambda: None,
    ) -> None:
        self._worktrees = worktrees
        self._git = git
        self._now = now
        self._monotonic = monotonic
        self._token = token
        self._reclaimed = reclaimed
        self._busy = False
        self._plan: _Plan | None = None

    def _claim(self) -> None:
        if self._busy:
            raise CodeError("reclaim_busy")
        self._busy = True

    async def preview(self) -> dict[str, Any]:
        """What a confirm would delete, held as the one plan (replacing any earlier one) under
        a fresh token. Every tree `idle_trees` offers is listed and each folder measured, until
        `PREVIEW_DEADLINE_S` from the start, which `idle_trees` also keeps to: trees not
        reached by then are `not_reached` skips. The deadline is a `monotonic()` moment, which
        `idle_trees` reads as a `time.monotonic` one (the default). A folder that cannot be
        measured is left out, and a tree with nothing else is a skip: `not_reached` when the time
        was up, else `unmeasured`. No token, and no plan held, when nothing is reclaimable."""
        self._claim()
        try:
            deadline = self._monotonic() + PREVIEW_DEADLINE_S
            trees, skips = await self._worktrees.idle_trees(deadline)
            skipped = [{"worktree_id": tree_id, "reason": reason} for tree_id, reason in skips]
            pinned: list[_Pinned] = []
            for idle in trees:
                worktree_id = idle.row["worktree_id"]
                if self._monotonic() >= deadline:
                    skipped.append({"worktree_id": worktree_id, "reason": "not_reached"})
                    continue
                try:
                    entries, left_out = await asyncio.to_thread(
                        self._measure, Path(idle.row["path"]), idle.code_root, deadline
                    )
                except CodeError as exc:
                    _LOGGER.warning("reclaim: tree not listed (%s)", exc.code)
                    skipped.append({"worktree_id": worktree_id, "reason": _reason(exc.code)})
                    continue
                if entries:
                    pinned.append(_Pinned(worktree_id, idle.row["workspace_id"], entries))
                elif left_out:
                    skipped.append({"worktree_id": worktree_id, "reason": left_out})
            return self._hold(pinned, skipped)
        finally:
            self._busy = False

    def _measure(
        self, tree: Path, code_root: Path, deadline: float
    ) -> tuple[tuple[tuple[str, int], ...], str]:
        """The measured folders, largest first, and why one was left out ("" when none was)."""
        sized: list[tuple[str, int]] = []
        left_out = ""
        for name in ignored_folders(self._git, tree, code_root):
            if self._monotonic() >= deadline:
                left_out = "not_reached"
                break
            size = folder_bytes(tree, name)
            if size is None:
                left_out = "unmeasured"
            else:
                sized.append((name, size))
        return tuple(sorted(sized, key=lambda entry: (-entry[1], entry[0]))), left_out

    def _hold(self, pinned: list[_Pinned], skipped: list[dict[str, str]]) -> dict[str, Any]:
        self._plan = None
        token = expires_at = None
        if pinned:
            token = self._token()
            self._plan = _Plan(token, self._monotonic() + PLAN_TTL_S, tuple(pinned))
            expires_at = _iso(self._now() + timedelta(seconds=PLAN_TTL_S))
        sizes = [sum(size for _name, size in tree.entries) for tree in pinned]
        worktrees = [
            {
                "worktree_id": tree.worktree_id,
                "workspace_id": tree.workspace_id,
                "bytes": total,
                "entries": [
                    {"name": name, "bytes": size} for name, size in tree.entries[:SHOWN_ENTRIES]
                ],
                "more": max(0, len(tree.entries) - SHOWN_ENTRIES),
            }
            for tree, total in zip(pinned, sizes, strict=True)
        ]
        return {
            "token": token,
            "expires_at": expires_at,
            "bytes": sum(sizes),
            "worktrees": worktrees,
            "skipped": skipped,
        }

    async def reclaim(self, token: str) -> dict[str, Any]:
        """Delete what the held plan pinned, tree by tree under `reclaim_in`'s guard, and only
        folders a fresh listing there still names. The plan is used once: it is dropped before
        anything is deleted. A token that is not the held plan's, or a plan past its time, is
        `reclaim_expired`. `bytes` counts the previewed sizes of the folders deleted; a folder
        moved out of the tree whose trash could not be deleted counts as `left`."""
        self._claim()
        try:
            plan = self._plan
            if (
                plan is None
                or not isinstance(token, str)
                or not secrets.compare_digest(token.encode(), plan.token.encode())
            ):
                raise CodeError("reclaim_expired")
            self._plan = None
            if self._monotonic() >= plan.expires:
                raise CodeError("reclaim_expired")
            try:
                results = [await self._reclaim_tree(tree) for tree in plan.trees]
            finally:
                self._reclaimed()
            return {"bytes": sum(result["bytes"] for result in results), "worktrees": results}
        finally:
            self._busy = False

    async def _reclaim_tree(self, pinned: _Pinned) -> dict[str, Any]:
        def act(tree: Path, code_root: Path) -> dict[str, Any]:
            try:
                fresh = set(ignored_folders(self._git, tree, code_root))
            except CodeError as exc:
                _LOGGER.warning("reclaim: tree not listed again (%s)", exc.code)
                return _skipped(_reason(exc.code))
            deleted = left = size = 0
            trash = tree.parent / f".trash-{pinned.worktree_id}"
            for name, measured in pinned.entries:
                if name in fresh and delete_folder(tree, name, trash):
                    deleted += 1
                    size += measured
                elif name in fresh or os.path.lexists(tree / name):
                    left += 1  # still in the tree, or moved out but still on disk in the trash
            outcome = "partial" if left else "reclaimed"
            return {"outcome": outcome, "bytes": size, "deleted": deleted, "left": left}

        try:
            answer = await self._worktrees.reclaim_in(pinned.worktree_id, act)
        except (WorktreeError, CodeError) as exc:
            _LOGGER.warning("reclaim: tree refused (%s)", exc.code)
            answer = _skipped(exc.code)
        if isinstance(answer, str):
            answer = _skipped(answer)
        return {"worktree_id": pinned.worktree_id, **answer}


def _skipped(reason: str) -> dict[str, Any]:
    return {"outcome": "skipped", "reason": reason, "bytes": 0, "deleted": 0, "left": 0}
