"""Projects and the work home: one slug per code registration, one private folder per slug.

A chat that asks for a worktree gets a folder under the work home, so this module decides
which path the app may ever create there. The home is admitted the way a registration is
(`WorkspaceService.planned_key`: deny set, mount point, drive type), then refused when it is,
lies inside or around any registration, when any link is in its chain, when Git would open it
or a parent as a repository, or when an existing folder is not private to this user. Every
doubt is `work_home_unusable`; no path, native error or storage message leaves this module.
"""

from __future__ import annotations

import os
import re
import shutil
import stat
import sys
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from viki_agent.protection import (
    ProtectionError,
    create_private_directory,
    require_private_directory,
)
from viki_agent.session import now_iso
from viki_agent.storage import SessionStore, StateError
from viki_agent.workspaces import (
    RESERVED_NAMES,
    WorkspaceError,
    WorkspaceService,
    _has_git_metadata,
    _syntax_ok,
    _syntax_ok_posix,
    _under,
    chain_has_reparse,
    root_key,
)

MIN_FREE_BYTES = 5 * 1024**3
SCRATCH_DIR = ".scratch"  # `<home>/<slug>/.scratch`: the folder of each worktree's scratch
DEFAULT_HOME_NAME = "viki-work"  # under `WorkspaceService.home` when `code.work_home` is empty
MAX_HOME_CHARS = 1024  # the setting's own bound
MAX_SLUG = 32
_NOT_SLUG = re.compile(r"[^a-z0-9]+")
_SLUG = re.compile(r"[a-z0-9-]{1,32}")
# What Claude Code loads from the top of an `--add-dir` folder: skills, commands, agents and the
# plugin keys of `.claude/settings.json`, and the CLAUDE.md files under
# CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD. The app never makes them in a project folder, so
# one there was written by someone else and would reach every chat the project is shared with.
_LOADED_BY_CLAUDE = (".claude", "CLAUDE.md", "CLAUDE.local.md")
_SEPARATORS = re.compile(r"[\\/]")
_MAX_SUFFIX = 99


class ProjectError(Exception):
    """A refused project operation: only `.code`, never a path.

    Codes: `unknown_workspace`, `work_home_unusable`, `low_disk`, `project_unavailable` (the
    store could not record a slug), `denied_location` (`admit_adopt`).
    """

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Project:
    workspace_id: str
    slug: str
    name: str
    root: str
    trusted: bool


def slug_candidates(name: str) -> list[str]:
    """The slugs a folder named `name` may take, best first: the name lower-cased with runs of
    other characters as one `-`, then `-2` to `-99`. Reserved device names are left out."""
    base = _NOT_SLUG.sub("-", name.lower()).strip("-")[:MAX_SLUG].strip("-") or "project"
    stem = base[: MAX_SLUG - 3].rstrip("-") or "project"
    found = [base, *(f"{stem}-{number}" for number in range(2, _MAX_SUFFIX + 1))]
    return [slug for slug in found if slug.upper() not in RESERVED_NAMES]


def _unusable() -> ProjectError:
    return ProjectError("work_home_unusable")


def _nearest_existing(path: Path) -> Path:
    anchor = path
    while not os.path.lexists(anchor) and anchor.parent != anchor:
        anchor = anchor.parent
    return anchor


class ProjectService:
    """Project slugs and the work home. Reads create nothing but a slug row."""

    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        *,
        configured: Callable[[], str | None],
        free_bytes: Callable[[Path], int] = lambda path: shutil.disk_usage(path).free,
        min_free: int = MIN_FREE_BYTES,
        fenced: tuple[Path, ...] = (),
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._configured = configured
        self._free_bytes = free_bytes
        self._min_free = min_free
        self._fenced = fenced

    # --- projects -------------------------------------------------------------------------

    def ensure(self, workspace_id: str) -> Project:
        """The project of a code registration, recording its slug on first sight."""
        try:
            workspace = self._workspaces.get(workspace_id, kind="code")
        except WorkspaceError:
            raise ProjectError("unknown_workspace") from None
        try:
            slug = self._store.ensure_project(
                workspace_id, slug_candidates(workspace.name), now_iso()
            )
        except StateError as refused:
            if refused.code == "not_found":
                raise ProjectError("unknown_workspace") from None
            if refused.code in {"conflict", "invalid_input"}:
                raise ProjectError("project_unavailable") from None
            raise
        return Project(
            workspace_id=workspace.workspace_id,
            slug=slug,
            name=workspace.name,
            root=workspace.root.display,
            trusted=workspace.policy == "ordinary",
        )

    def list(self) -> list[Project]:
        """Every code registration as a project, by slug."""
        found: list[Project] = []
        for workspace in self._workspaces.list(kind="code"):
            try:
                found.append(self.ensure(workspace.workspace_id))
            except ProjectError as refused:
                if refused.code != "unknown_workspace":  # removed between the two reads
                    raise
        return sorted(found, key=lambda project: project.slug)

    def resolve(self, ref: str) -> Project:
        """The project a slug or a canonical registration id names; anything else, a vault id
        included, is `unknown_workspace`."""
        if _SLUG.fullmatch(ref):
            for row in self._store.list_projects():
                if row["slug"] == ref:
                    return self.ensure(row["workspace_id"])
        else:
            try:
                canonical = str(uuid.UUID(ref)) == ref
            except ValueError:
                canonical = False
            if canonical:
                return self.ensure(ref)
        raise ProjectError("unknown_workspace")

    # --- the work home --------------------------------------------------------------------

    def work_home(self) -> Path:
        """The admitted work home; nothing is created. `code.work_home`, else
        `<home>/viki-work`; an unreadable setting is `work_home_unusable`."""
        configured = self._configured()
        if configured is None:
            raise _unusable()
        return self._admit(configured or str(self._workspaces.home / DEFAULT_HOME_NAME))

    def place(self, project: Project) -> tuple[Path, Path]:
        """Make `<home>`, `<home>/<slug>` and its `.scratch` private, or require them to be;
        returns the project folder and the scratch root."""
        if not _SLUG.fullmatch(project.slug) or not any(
            row["workspace_id"] == project.workspace_id and row["slug"] == project.slug
            for row in self._store.list_projects()
        ):
            raise ProjectError("unknown_workspace")
        home = self.work_home()
        folder = home / project.slug
        scratch = folder / SCRATCH_DIR
        for level in (home, folder, scratch):
            self._private(level)
        # The same admission again now the folders exist: a link or a registration that
        # appeared meanwhile refuses here, before the caller builds anything inside.
        self._admit(str(home))
        if chain_has_reparse(scratch):
            raise _unusable()
        return folder, scratch

    def place_for(self, workspace_id: str) -> tuple[Path, Path] | None:
        """`place` for a registration id; None on any refusal. Creates the folders."""
        try:
            return self.place(self.ensure(workspace_id))
        except ProjectError:
            return None

    def shared_folder(self, workspace_id: str) -> Path | None:
        """`<work home>/<slug>` of a registration's recorded project, for a vault chat's
        `--add-dir`; None on any doubt. Read-only: it records no slug and makes no folder. The
        folder must exist, be private, have no link in its chain and hold nothing Claude Code
        loads from an added folder's top (`_LOADED_BY_CLAUDE`). The `fenced` paths are kept out
        by the work home's own admission: a home that is, holds or lies inside one is unusable,
        and so is every folder in it."""
        try:
            slug = next(
                (
                    row["slug"]
                    for row in self._store.list_projects()
                    if row["workspace_id"] == workspace_id
                ),
                None,
            )
            if slug is None or not _SLUG.fullmatch(slug):
                return None
            folder = self.work_home() / slug
            if not os.path.lexists(folder) or chain_has_reparse(folder, strict=True):
                return None
            require_private_directory(folder)
            if any(os.path.lexists(folder / name) for name in _LOADED_BY_CLAUDE):
                return None
        except ProjectError, ProtectionError, WorkspaceError, StateError, OSError, ValueError:
            return None
        return folder

    def require_space(self, path: Path) -> None:
        """`low_disk` when the volume holding `path` has less than the floor free."""
        try:
            free = self._free_bytes(_nearest_existing(path))
        except OSError:
            raise _unusable() from None
        if free < self._min_free:
            raise ProjectError("low_disk")

    def admit_adopt(self, raw: str, present: bool = True) -> Path:
        """The path of a worktree the app did not make, admitted for adoption (or, with `present`
        False, for the restore of an adopted tree that is no longer there). It must lie strictly
        under the user's home and pass the registration deny set (`WorkspaceService.planned_key`:
        temp, local and roaming app data, OneDrive, the data and install folders, provider
        homes, the home and every drive root), with no link in its chain, not be, lie inside or
        around any registration (vaults included) or the admitted work home, and, when present,
        be a real folder. Every doubt, an unusable work home included, is `denied_location`; no
        path, native error or storage message leaves this method."""
        try:
            return self._adoptable(raw, present)
        except WorkspaceError, ProtectionError, ProjectError, OSError, ValueError:
            raise ProjectError("denied_location") from None

    def _adoptable(self, raw: str, present: bool) -> Path:
        path = self._shaped(raw)
        key = self._workspaces.planned_key(path)
        home = root_key(os.path.realpath(self._workspaces.home))
        if not _under(key, home):
            raise _unusable()
        # `list(kind=None)` holds every registration, vaults included.
        others = [workspace.root.key for workspace in self._workspaces.list(kind=None)]
        others.append(root_key(self.work_home()))
        if any(key == other or _under(key, other) or _under(other, key) for other in others):
            raise _unusable()
        if chain_has_reparse(_nearest_existing(path), strict=True) or root_key(path) != key:
            raise _unusable()
        if present and not stat.S_ISDIR(path.lstat().st_mode):
            raise _unusable()
        return path

    def _admit(self, raw: str) -> Path:
        try:
            return self._admitted(raw)
        except WorkspaceError, ProtectionError, OSError, ValueError:
            raise _unusable() from None

    @staticmethod
    def _shaped(raw: str) -> Path:
        """`raw` as an absolute path of the platform's plain grammar, else `work_home_unusable`."""
        if not isinstance(raw, str) or not raw.isprintable() or not 1 <= len(raw) <= MAX_HOME_CHARS:
            raise _unusable()
        if any(part in {".", ".."} for part in _SEPARATORS.split(raw)):
            raise _unusable()
        path = Path(raw)
        gate = _syntax_ok if sys.platform == "win32" else _syntax_ok_posix
        if not path.is_absolute() or not gate(str(path)):
            raise _unusable()
        return path

    def _admitted(self, raw: str) -> Path:
        path = self._shaped(raw)
        key = self._workspaces.planned_key(path)
        for workspace in self._workspaces.list(kind=None):
            other = workspace.root.key
            if key == other or _under(key, other) or _under(other, key):
                raise _unusable()
        # The data folder and the Bot copy area (`fenced`): no worktree is placed among Bot
        # copies, and no folder a vault chat is given reaches them. Either may not exist yet.
        for fenced in self._fenced:
            other = root_key(os.path.realpath(fenced))
            if key == other or _under(key, other) or _under(other, key):
                raise _unusable()
        # The existing part of the chain must hold no link: a Windows junction would pass
        # `planned_key` as an alias, and the app must not create folders through one.
        if chain_has_reparse(_nearest_existing(path), strict=True) or _has_git_metadata(path):
            raise _unusable()
        if os.path.lexists(path):
            require_private_directory(path)
        # `planned_key` judged the spelling it resolved; a home that is not that spelling is
        # reached through something this admission did not look at.
        if root_key(path) != key:
            raise _unusable()
        return path

    def _private(self, path: Path) -> None:
        try:
            create_private_directory(path)
            require_private_directory(path)
        except OSError, ProtectionError:
            raise _unusable() from None
