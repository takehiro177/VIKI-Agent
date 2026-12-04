"""A task across folders (New worktree › Also in): a named tree `<folder>/<name>` on
`viki/<name>` in the work home of each of 2 to 8 trusted projects, the window's own (`ui`, no
owner), recorded as one session's root.

Nothing spans repositories, so the trees are made one at a time, in the order given, each through
`WorktreeService.create_named` under its own folder's lease. Every refusal that can be checked
without making a tree comes first, for every folder. When a create still fails, the trees already
made are removed again through `WorktreeService.remove`, newest first, and no root is recorded;
their branches stay, as every removal leaves a branch, and their rows keep the name, so a retry
needs another one. The first folder's tree is the session's root (its cwd); each other one is an
additional entry, which every turn names to Claude in its folder text (`SessionRoots.context`),
not as an `--add-dir` element.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from viki_agent.code.projects import ProjectError
from viki_agent.code.session_roots import FolderError, RootError, SessionRoot, SessionRoots
from viki_agent.code.worktrees import Worktree, WorktreeError, WorktreeService, named_branch

MIN_TASK_FOLDERS = 2
MAX_TASK_FOLDERS = 8  # the primary and the 7 additional folders a session root holds

_LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class TaskFolder:
    """One folder of the task, with the admission its tree is made under."""

    workspace_id: str
    policy_revision: int
    root_physical_id: str


@dataclass(frozen=True)
class _Placed:
    folder: TaskFolder
    project_folder: Path
    scratch_root: Path


async def start_task(
    roots: SessionRoots,
    worktrees: WorktreeService,
    session_id: str,
    name: str,
    folders: Sequence[TaskFolder],
    *,
    purpose: str,
    can_start: Callable[[], bool],
    place: Callable[[str], tuple[Path, Path] | None],
    require_space: Callable[[Path], None] | None = None,
) -> tuple[SessionRoot, list[Worktree]]:
    """Make the trees and record the root, or leave nothing recorded. Before the first tree, in
    this order: the name and purpose (`named_branch`), the session and each folder's trust and
    root (`admit_task`), the live-session limit (`can_start`), the worktree limit, then per
    folder its repository and admission (`WorktreeService.admit`), its project folder (`place`,
    None is `work_home_unusable`), free space (`require_space`'s `ProjectError` code), the name
    free there (`WorktreeService.name_free`, else `name_taken`) and the branch `viki/<name>` not
    yet in its repository (`WorktreeService.branch_free`, else `branch_exists`). A refused folder
    raises `FolderError` naming it, as does a create that fails."""
    ids = tuple(folder.workspace_id for folder in folders)
    if not MIN_TASK_FOLDERS <= len(ids) <= MAX_TASK_FOLDERS or len(set(ids)) != len(ids):
        raise RootError("invalid_body")
    branch = named_branch(name, None, None, purpose)
    await roots.admit_task(session_id, ids)
    if not can_start():
        raise RootError("too_many_sessions")
    if await asyncio.to_thread(worktrees.slots_left) < len(folders):
        raise WorktreeError("worktree_limit")
    placed = await asyncio.to_thread(
        _placed, worktrees, folders, name, branch, place, require_space
    )
    made: list[tuple[TaskFolder, Worktree]] = []
    try:
        for found in placed:
            folder = found.folder
            try:
                worktree = await worktrees.create_named(
                    folder.workspace_id,
                    folder.policy_revision,
                    folder.root_physical_id,
                    found.project_folder,
                    found.scratch_root,
                    name,
                    base=None,
                    branch=None,
                    purpose=purpose,
                    origin="ui",
                    owner_session=None,
                )
            except WorktreeError as exc:
                raise FolderError(exc.code, folder.workspace_id) from None
            made.append((folder, worktree))
        root, _created = await roots.prepare(
            session_id,
            ids[0],
            made[0][1].worktree_id,
            ids[1:],
            additional_worktree_ids=tuple(worktree.worktree_id for _, worktree in made[1:]),
        )
    except Exception:
        await _remove(worktrees, made)
        raise
    return root, [worktree for _, worktree in made]


def _placed(
    worktrees: WorktreeService,
    folders: Sequence[TaskFolder],
    name: str,
    branch: str,
    place: Callable[[str], tuple[Path, Path] | None],
    require_space: Callable[[Path], None] | None,
) -> list[_Placed]:
    """Each folder's per-folder checks, in order, with nothing but its project folder made.
    Blocking."""
    placed: list[_Placed] = []
    for folder in folders:
        workspace_id = folder.workspace_id
        try:
            root = worktrees.admit(workspace_id, folder.policy_revision, folder.root_physical_id)
            found = place(workspace_id)
            if found is None:
                raise WorktreeError("work_home_unusable")
            project_folder, scratch_root = found
            if require_space is not None:
                try:
                    require_space(project_folder)
                except ProjectError as refused:
                    raise WorktreeError(refused.code) from None
            if not worktrees.name_free(workspace_id, project_folder, scratch_root, name):
                raise WorktreeError("name_taken")
            if not worktrees.branch_free(root.path, branch):
                raise WorktreeError("branch_exists")
        except WorktreeError as exc:
            raise FolderError(exc.code, workspace_id) from None
        placed.append(_Placed(folder, project_folder, scratch_root))
    return placed


async def _remove(worktrees: WorktreeService, made: list[tuple[TaskFolder, Worktree]]) -> None:
    """Remove what this task made, newest first. One that cannot go stays listed in the
    Worktrees tab for the user to remove; only its refusal code is logged."""
    for folder, worktree in reversed(made):
        try:
            removal = await worktrees.remove(
                worktree.worktree_id, folder.policy_revision, folder.root_physical_id
            )
        except Exception as exc:
            _LOGGER.warning(
                "task roots: worktree not removed (%s)", getattr(exc, "code", type(exc).__name__)
            )
            continue
        if removal.outcome != "removed":
            _LOGGER.warning("task roots: worktree kept (%s)", removal.reason)
