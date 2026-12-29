"""The folder each session runs in: recorded once, checked again at every spawn.

A row in `session_roots` ties a session to a trusted project, or to a worktree of one, by
the exact path its spawn uses as its cwd. `prepare` records a chosen root (advisory: it only
records), `resolve` is the spawn check that decides, and the catalog reads the same rows to find
each session's transcripts. `folders` names the ticked projects a spawn without a row adds,
each with its project's work-home folder when that is admitted (ADR-050). A task across folders
(`code/task_roots.py`) records a worktree as the root and, as each additional entry, a worktree
of another folder: each turn's folder text names those worktrees' paths, and a spawn or turn
refuses once one of them is no longer ready. A chat that reads a frozen copy has a row only when
the asking chat named the folder that is copied: the catalog finds its transcripts through `copies`
either way, also when that folder is gone.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from viki_agent.conversations.chat_parts import sessions_of
from viki_agent.domain import Workspace
from viki_agent.drivers.base import StartError
from viki_agent.session import now_iso
from viki_agent.storage import SessionRootRow, SessionStore, StateError, WorktreeRow
from viki_agent.workspaces import (
    WorkspaceError,
    WorkspaceService,
    _under,
    chain_has_reparse,
    root_key,
)

logger = logging.getLogger(__name__)

MAX_ROOT_ROWS = 4096
MAX_ROOT_CONTEXT_BYTES = 64 * 1024
MSG_ROOT_UNTRUSTED = (
    "This session's folder is not trusted, or was removed from VIKI Agent, so it can't start. "
    "Trust it on its page in Projects, then send again. If it was removed, start a new chat."
)
MSG_ROOT_MISSING = (
    "This session's folder can't be found, so it can't start. "
    "Put the folder back where it was, then send again."
)
MSG_LAUNCH_FOLDER = (
    "This vault's folder was moved or replaced after VIKI Agent started, so no chat can start "
    "in it. Put the folder back, or restart VIKI Agent."
)
MSG_WORKTREE_UNAVAILABLE = (
    "This session's worktree was removed or isn't available right now, so it can't start. "
    "If cleanup archived it, restore it from its project's Worktrees tab in Projects, "
    "then send again."
)


class RootError(Exception):
    """A refused `prepare`; `code` is one the routes map to a status."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class FolderError(RootError):
    """A refused folder of a task across folders: `workspace_id` names which one."""

    def __init__(self, code: str, workspace_id: str) -> None:
        super().__init__(code)
        self.workspace_id = workspace_id


@dataclass(frozen=True)
class SessionRoot:
    session_id: str
    workspace_id: str
    worktree_id: str | None
    additional_workspace_ids: tuple[str, ...] = ()
    # A task across folders: each additional folder's worktree, in the same order; else ().
    additional_worktree_ids: tuple[str, ...] = ()


class LiveActor(Protocol):
    @property
    def live(self) -> bool: ...


def _root(row: SessionRootRow) -> SessionRoot:
    additional = row.get("additional_roots", [])
    return SessionRoot(
        row["session_id"],
        row["workspace_id"],
        row["worktree_id"],
        tuple(root["workspace_id"] for root in additional),
        tuple(root["worktree_id"] for root in additional if "worktree_id" in root),
    )


def _ready_path(worktree: WorktreeRow) -> bool:
    path = Path(worktree["path"])
    try:
        return (
            worktree["state"] == "ready"
            and path.is_dir()
            and not chain_has_reparse(path, strict=True)
        )
    except OSError:
        return False


def _has_own_git(path: Path, root: str) -> bool:
    """Whether `path` lies in a Git folder below the one with the key `root`: a worktree the app
    does not track, or a submodule."""
    for folder in (path, *path.parents):
        if root_key(folder) == root:
            return False
        if os.path.lexists(folder / ".git"):
            return True
    return False


def _trusted(workspace: Workspace) -> bool:
    return workspace.policy == "ordinary" and workspace.persistent


@dataclass(frozen=True)
class NamedFolder:
    """A project, or one of its worktrees, that a chat starts handed-over work in."""

    workspace_id: str
    worktree_id: str | None
    path: Path


class SessionRoots:
    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        *,
        exists: Callable[[str], bool],
        actor: Callable[[str], LiveActor | None],
        ticked: Callable[[], tuple[str, ...]] = tuple,
        shared_folder: Callable[[str], Path | None] = lambda _workspace_id: None,
        copies: Callable[[str], Path] | None = None,
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._exists = exists
        self._actor = actor
        self._ticked = ticked  # the user's `chat.workspace_ids`, read in a worker at each spawn
        # A ticked project's work-home folder (`ProjectService.shared_folder`), asked in the same
        # worker after its root was admitted; it reads and creates nothing.
        self._shared_folder = shared_folder
        # Where a chat that only reads runs (`ReviewFolders.folder`); None: there is none.
        self._copies = copies
        self._blocked: set[str] = set()  # worktree ids a removal holds; touched only on the loop

    async def prepare(
        self,
        session_id: str,
        workspace_id: str,
        worktree_id: str | None,
        additional_workspace_ids: tuple[str, ...] = (),
        *,
        additional_worktree_ids: tuple[str, ...] = (),
    ) -> tuple[SessionRoot, bool]:
        """Record a new session's root; the bool says this call created the row. Additional
        folders go only with `additional_worktree_ids`, one worktree of each, beside a worktree
        root: a task across folders. A plain extra folder is `invalid_body`; a row an earlier
        version stored with some still resumes (`_check_row`)."""
        if self._actor(session_id) is not None:
            raise RootError("session_exists")
        return await asyncio.to_thread(
            self._prepare,
            session_id,
            workspace_id,
            worktree_id,
            additional_workspace_ids,
            additional_worktree_ids,
        )

    def _prepare(
        self,
        session_id: str,
        workspace_id: str,
        worktree_id: str | None,
        additional_workspace_ids: tuple[str, ...] = (),
        additional_worktree_ids: tuple[str, ...] = (),
    ) -> tuple[SessionRoot, bool]:
        if self._exists(session_id):
            raise RootError("session_exists")
        task = bool(additional_worktree_ids)
        if (
            not isinstance(additional_workspace_ids, tuple)
            or not isinstance(additional_worktree_ids, tuple)
            or len(additional_workspace_ids) > 7
            or (additional_workspace_ids and (worktree_id is None or not task))
            or (task and len(additional_worktree_ids) != len(additional_workspace_ids))
        ):
            raise RootError("invalid_body")
        try:
            valid = all(
                isinstance(wid, str) and str(uuid.UUID(wid)) == wid
                for wid in additional_workspace_ids
            )
        except ValueError:
            raise RootError("invalid_body") from None
        if (
            not valid
            or len(set(additional_workspace_ids)) != len(additional_workspace_ids)
            or workspace_id in additional_workspace_ids
        ):
            raise RootError("invalid_body")
        selected = [self._admitted(wid) for wid in (workspace_id, *additional_workspace_ids)]
        workspace = selected[0]
        display = workspace.root.display
        if worktree_id is not None:
            display = self._root_worktree(worktree_id, workspace_id)["path"]
        if task:
            for extra_worktree, extra_id in zip(
                additional_worktree_ids, additional_workspace_ids, strict=True
            ):
                self._root_worktree(extra_worktree, extra_id)
        row = {
            "session_id": session_id,
            "workspace_id": workspace_id,
            "worktree_id": worktree_id,
            "display_root": display,
            "created_at": now_iso(),
        }
        if additional_workspace_ids:
            # An entry pins its folder's identity; its worktree's path is read from the
            # worktree's own row at each check.
            row["additional_roots"] = [
                {
                    "workspace_id": extra.workspace_id,
                    "display_root": extra.root.display,
                    "physical_id": extra.root.physical_id,
                    "worktree_id": additional_worktree_ids[index],
                }
                for index, extra in enumerate(selected[1:])
            ]
        try:
            created = self._store.put_session_root(row)
        except StateError as exc:
            if exc.code == "conflict":
                raise RootError("session_exists") from None
            raise
        return _root(row), created

    def _admitted(self, workspace_id: str) -> Workspace:
        """A trusted, persistent project still at its registered root, else `RootError`."""
        try:
            workspace = self._workspaces.get(workspace_id, kind="code")
        except WorkspaceError:
            raise RootError("unknown_workspace") from None
        if not _trusted(workspace):
            raise RootError("trust_required")
        if self._workspaces.current_root(workspace) != workspace.root:
            raise RootError("root_unavailable")
        return workspace

    def _root_worktree(self, worktree_id: str, workspace_id: str) -> WorktreeRow:
        """A ready worktree of this folder that is no Bot's copy, else `RootError`."""
        worktree = self._store.get_worktree(worktree_id)
        if worktree is None or worktree["workspace_id"] != workspace_id:
            raise RootError("unknown_worktree")
        copy = self._store.copy_states((worktree_id,)).get(worktree_id)
        if copy is not None and copy["state"] != "former":  # a former copy is no Bot's
            raise RootError("bot_copy_root")
        if not _ready_path(worktree):
            raise RootError("worktree_not_ready")
        return worktree

    async def admit_task(self, session_id: str, workspace_ids: tuple[str, ...]) -> None:
        """Before a task across folders makes any worktree: the session has no root yet, and
        each folder is admitted as `prepare` will admit it (`FolderError` names a refused one)."""
        if self._actor(session_id) is not None:
            raise RootError("session_exists")
        await asyncio.to_thread(self._admit_task, session_id, workspace_ids)

    def _admit_task(self, session_id: str, workspace_ids: tuple[str, ...]) -> None:
        if self._exists(session_id) or self._store.get_session_root(session_id) is not None:
            raise RootError("session_exists")
        for workspace_id in workspace_ids:
            try:
                self._admitted(workspace_id)
            except RootError as exc:
                raise FolderError(exc.code, workspace_id) from None

    async def continue_in(self, source_id: str, target_id: str) -> tuple[SessionRoot, bool]:
        """Reuse the pinned folders, including worktrees, without accepting paths from a client."""
        if source_id == target_id or self._actor(target_id) is not None:
            raise RootError("session_exists")
        try:
            if await self.resolve(source_id) is None:
                raise RootError("root_unavailable")
            return await asyncio.to_thread(self._continue_in, source_id, target_id)
        except StartError:
            raise RootError("root_unavailable") from None

    def _continue_in(self, source_id: str, target_id: str) -> tuple[SessionRoot, bool]:
        if self._exists(target_id):
            raise RootError("session_exists")
        source = self._check(source_id)
        if source is None:
            raise RootError("root_unavailable")
        for pinned in (source, *source.get("additional_roots", [])):
            self._admitted(pinned["workspace_id"])
            if (tree := pinned.get("worktree_id")) is not None:
                self._root_worktree(tree, pinned["workspace_id"])
        row: SessionRootRow = {**source, "session_id": target_id, "created_at": now_iso()}
        try:
            created = self._store.put_session_root(row)
        except StateError as exc:
            if exc.code == "conflict":
                raise RootError("session_exists") from None
            raise
        return _root(row), created

    def copy_for_fork(self, source_id: str, fork_id: str) -> None:
        """Give a fork its source's root before its first spawn; a source without one has none."""
        source = self._store.get_session_root(source_id)
        if source is None:
            return
        self._store.put_session_root({**source, "session_id": fork_id, "created_at": now_iso()})

    def list(self, limit: int = MAX_ROOT_ROWS) -> tuple[list[SessionRoot], bool]:
        rows, truncated = self._store.list_session_roots(limit)
        return [_root(row) for row in rows], truncated

    def sessions_in(self, worktree_id: str) -> list[str]:
        return self._store.session_roots_in_worktree(worktree_id)

    def root_of(self, session_id: str) -> Path | None:
        """The recorded cwd of a session's spawns, so its transcripts' project folder follows. A
        chat that only reads runs in its copy, whatever folder its root names."""
        try:
            if self._copies is not None and self._store.review_sessions([session_id]):
                return self._copies(session_id)
            row = self._store.get_session_root(session_id)
            if row is not None:
                return Path(row["display_root"])
        except StateError as exc:
            logger.warning("session root unreadable: %s", exc.code)
        return None

    def roots_for(self, session_ids: list[str]) -> dict[str, Path]:
        """Those of `session_ids` with a recorded root, to its cwd, read in chunked bulk
        statements rather than one read per id. Raises StateError on an unreadable store, as
        `transcript_roots_page` does."""
        rows = self._store.session_root_paths(session_ids)
        found = {session_id: Path(root) for session_id, root in rows.items()}
        if self._copies is not None:
            readers = self._store.review_sessions(session_ids)
            found |= {chat: self._copies(chat) for chat in readers}
        return found

    def transcript_roots_page(self) -> tuple[dict[str, Path], bool]:
        """Every recorded session's id to its cwd, for the catalog's listing and search, and
        whether the cap left some out. Raises StateError on an unreadable store: the catalog is
        what decides what that means for a listing, and logs about it; this layer does not."""
        rows, truncated = self._store.list_session_roots(MAX_ROOT_ROWS)
        found = {row["session_id"]: Path(row["display_root"]) for row in rows}
        if self._copies is not None:
            chats, more = self._store.list_review_sessions(MAX_ROOT_ROWS)
            found |= {chat: self._copies(chat) for chat in chats}
            truncated = truncated or more
        return found, truncated

    def block(self, worktree_id: str) -> None:
        self._blocked.add(worktree_id)

    def unblock(self, worktree_id: str) -> None:
        self._blocked.discard(worktree_id)

    def blocked(self, worktree_id: str) -> bool:
        """On the loop: whether a removal holds this worktree, so a check or terminal start
        refuses it."""
        return worktree_id in self._blocked

    async def live_in(self, worktree_id: str) -> bool:
        ids = await asyncio.to_thread(self._store.sessions_using_worktree, worktree_id)
        return any((actor := self._actor(sid)) is not None and actor.live for sid in ids)

    async def resolve(self, session_id: str) -> Path | None:
        """The cwd of this spawn, or None for the launch's own folder; refuses a root that is no
        longer trusted, present or ready."""
        row = await asyncio.to_thread(self._check, session_id)
        if row is None:
            if not await asyncio.to_thread(self._launch_folder_stands):
                raise StartError("bad_request", MSG_LAUNCH_FOLDER)
            return None
        # Last, on the loop, with no await before the return: the actor goes live synchronously
        # after this returns, so a removal that blocks and then asks live_in either refuses this
        # spawn here or sees it live.
        entries = row.get("additional_roots", [])
        held = (row["worktree_id"], *(entry.get("worktree_id") for entry in entries))
        if any(worktree_id is not None and worktree_id in self._blocked for worktree_id in held):
            raise StartError("bad_request", MSG_WORKTREE_UNAVAILABLE)
        return Path(row["display_root"])

    def _launch_folder_stands(self) -> bool:
        """Whether the launch's vault is still the folder this launch opened. One put in its
        place would load hooks and settings that nobody confirmed."""
        active = self._workspaces.resolve_active()
        return active.chat_only or self._workspaces.current_root(active.workspace) is not None

    async def context(self, session_id: str) -> str | None:
        """Revalidate a multi-folder selection for this turn and render its paths as JSON data."""
        return await asyncio.to_thread(self._context, session_id)

    def _context(self, session_id: str) -> str | None:
        row = self._store.get_session_root(session_id)
        if row is None or not row.get("additional_roots"):
            return None  # Single-folder live sessions retain their existing launch checks.
        paths = json.dumps(
            {"primary_cwd": row["display_root"], "additional_folders": self._check_row(row)},
            ensure_ascii=True,
            separators=(",", ":"),
        )
        context = (
            f"Selected projects for this conversation:\n{paths}\n"
            "Native permissions govern access to these folders."
        )
        if len(context.encode("utf-8")) > MAX_ROOT_CONTEXT_BYTES:
            raise StartError("bad_request", MSG_ROOT_MISSING)
        return context

    async def folders(self, session_id: str) -> tuple[Path, ...]:
        """The folders this spawn adds (`--add-dir`): each ticked trusted project and, right
        after it, its project's folder in the work home when that exists and is admitted. () for
        a session with a root; a ticked id that is not a trusted project still at its root
        is skipped, with its work-home folder."""
        return await asyncio.to_thread(self._folders, session_id)

    async def pinned_folders(self, session_id: str) -> tuple[Path, ...]:
        """Only the additional roots validated for this chat or the launch's shared folders."""
        paths = await asyncio.to_thread(self.beside, session_id)
        if await asyncio.to_thread(self._store.get_session_root, session_id) is not None:
            await self.resolve(session_id)
        return paths

    def beside(self, session_id: str) -> tuple[Path, ...]:
        """Blocks. The folders this chat's next process may change besides its own."""
        row = self._store.get_session_root(session_id)
        if row is None:
            return self._folders(session_id)
        return tuple(Path(path) for path in self._check_row(row))

    def named(self, session_id: str, folder: str) -> NamedFolder | None:
        """Blocks. The project or worktree that `folder` lies in, when this chat can change it: one
        of its own folders, a worktree inside those, or one it made. None for the vault it runs in;
        `RootError` for any other folder, and for a Git folder of its own inside one of them that
        the app does not track: work meant for it must not start in the folder around it."""
        try:
            # An agent on Windows writes either slash.
            place = self._workspaces.canonicalise(str(Path(folder)))
        except WorkspaceError:
            raise RootError("unknown_folder") from None
        wanted = place.key
        vault, found = self._changeable(session_id)
        holding = [key for key in found if wanted == key or _under(wanted, key)]
        if holding:
            nearest = max(holding, key=len)
            if _has_own_git(Path(place.display), nearest):
                raise RootError("unknown_folder")
            named = found[nearest]
            self._admitted(named.workspace_id)
            if named.worktree_id is not None:
                self._root_worktree(named.worktree_id, named.workspace_id)
            return named
        if (
            vault is not None
            and (wanted == vault or _under(wanted, vault))
            and not _has_own_git(Path(place.display), vault)
        ):
            return None
        raise RootError("unknown_folder")

    def reaches(self, session_id: str, root: SessionRootRow) -> bool:
        """Blocks. Whether this chat can change the project or worktree that another chat's `root`
        names. By its ids: a root of an earlier version can lie where no new one may."""
        wanted = (root["workspace_id"], root["worktree_id"])
        _, found = self._changeable(session_id)
        return any((had.workspace_id, had.worktree_id) == wanted for had in found.values())

    def _changeable(self, session_id: str) -> tuple[str | None, dict[str, NamedFolder]]:
        """The projects and worktrees this chat can change, each by the key of its path, and the
        key of the vault when it runs there. A worktree that any part of the chat made is its
        own."""
        beside = [root_key(path) for path in self.beside(session_id)]
        row = self._store.get_session_root(session_id)
        found: dict[str, NamedFolder] = {}

        def add(workspace_id: str, worktree_id: str | None, path: str) -> None:
            found[root_key(path)] = NamedFolder(workspace_id, worktree_id, Path(path))

        if row is None:
            own = root_key(self._workspaces.resolve_active().cwd)
            for workspace_id in self._ticked():
                if (project := self.share(workspace_id)) is not None:
                    add(workspace_id, None, project.root.display)
        else:
            own = root_key(row["display_root"])
            pinned = (row, *row.get("additional_roots", []))
            paths = (row["display_root"], *self._check_row(row))
            for entry, path in zip(pinned, paths, strict=True):
                add(entry["workspace_id"], entry.get("worktree_id"), path)
        parts = sessions_of(self._store, session_id)
        trees = self._store.worktrees_in_states(("ready",))
        details = self._store.worktree_details([tree["worktree_id"] for tree in trees])
        for tree in trees:
            key = root_key(tree["path"])
            made_here = details[tree["worktree_id"]]["owner_session"] in parts
            if made_here or any(_under(key, held) for held in (own, *beside)):
                add(tree["workspace_id"], tree["worktree_id"], tree["path"])
        return own if row is None else None, found

    def _folders(self, session_id: str) -> tuple[Path, ...]:
        if self._store.get_session_root(session_id) is not None:
            return ()
        folders = []
        for workspace_id in self._ticked():
            workspace = self.share(workspace_id)
            if workspace is not None:
                folders.append(Path(workspace.root.display))
                shared = self._shared_folder(workspace_id)
                if shared is not None:
                    folders.append(shared)
        return tuple(folders)

    def share(self, workspace_id: str) -> Workspace | None:
        """Blocks. The ticked project a vault chat may use: trusted and still at its root."""
        try:
            workspace = self._workspaces.get(workspace_id, kind="code")
        except WorkspaceError:
            return None  # unknown, removed, or a vault
        if _trusted(workspace) and self._workspaces.current_root(workspace) == workspace.root:
            return workspace
        return None

    def _check(self, session_id: str) -> SessionRootRow | None:
        row = self._store.get_session_root(session_id)
        if row is None:
            return None
        self._check_row(row)
        return row

    def _check_row(self, row: SessionRootRow) -> list[str]:
        """Refuse a root no longer trusted, present or ready; answer the folder each additional
        entry reaches: its worktree's path for a task across folders, else the folder's root."""
        additional = row.get("additional_roots", [])
        # Entries name worktrees exactly when the primary root is one: a task across folders.
        if any(("worktree_id" in root) != (row["worktree_id"] is not None) for root in additional):
            raise StartError("bad_request", MSG_WORKTREE_UNAVAILABLE)
        for pinned in (row, *additional):
            try:
                workspace = self._workspaces.get(pinned["workspace_id"], kind="code")
            except WorkspaceError:
                raise StartError("bad_request", MSG_ROOT_UNTRUSTED) from None
            if not _trusted(workspace):
                raise StartError("bad_request", MSG_ROOT_UNTRUSTED)
            current = self._workspaces.current_root(workspace)
            if current is None or current != workspace.root:
                raise StartError("bad_request", MSG_ROOT_MISSING)
            if (pinned is not row or row["worktree_id"] is None) and pinned[
                "display_root"
            ] != workspace.root.display:
                raise StartError("bad_request", MSG_ROOT_MISSING)
            if pinned is not row and pinned["physical_id"] != workspace.root.physical_id:
                raise StartError("bad_request", MSG_ROOT_MISSING)
        if row["worktree_id"] is None:
            return [root["display_root"] for root in additional]
        primary = self._ready_worktree(row["worktree_id"], row["workspace_id"])
        if primary["path"] != row["display_root"]:
            raise StartError("bad_request", MSG_WORKTREE_UNAVAILABLE)
        return [
            self._ready_worktree(root["worktree_id"], root["workspace_id"])["path"]
            for root in additional
        ]

    def _ready_worktree(self, worktree_id: str, workspace_id: str) -> WorktreeRow:
        worktree = self._store.get_worktree(worktree_id)
        if (
            worktree is None
            or worktree["workspace_id"] != workspace_id
            or not _ready_path(worktree)
        ):
            raise StartError("bad_request", MSG_WORKTREE_UNAVAILABLE)
        return worktree
