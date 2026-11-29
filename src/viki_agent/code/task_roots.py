"""A task across folders: a fresh worktree in each of 2 to 8 trusted code folders, all on one
branch name, recorded as one session's root.

Nothing spans repositories, so the worktrees are made one at a time, in the order given, each
through `WorktreeService.create` under its own folder's lease. When one fails, the ones already
made are removed again through `WorktreeService.remove`, newest first, and no root is recorded;
their branches stay, as every removal leaves a branch. The first folder's worktree is the
session's root (its cwd); each other one is an additional entry, which every turn names to Claude
in its folder text (`SessionRoots.context`), not as an `--add-dir` element.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from viki_agent.code.session_roots import FolderError, RootError, SessionRoot, SessionRoots
from viki_agent.code.worktrees import Worktree, WorktreeError, WorktreeService, valid_branch

MIN_TASK_FOLDERS = 2
MAX_TASK_FOLDERS = 8  # the primary and the 7 additional folders a session root holds

_LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class TaskFolder:
    """One folder of the task, with the admission its worktree is made under."""

    workspace_id: str
    policy_revision: int
    root_physical_id: str


async def start_task(
    roots: SessionRoots,
    worktrees: WorktreeService,
    session_id: str,
    branch: str,
    folders: Sequence[TaskFolder],
    *,
    can_start: Callable[[], bool],
) -> tuple[SessionRoot, list[Worktree]]:
    """Make the worktrees and record the root, or leave nothing recorded. Every refusal that
    needs no Git comes before the first worktree: the branch name, the session, each folder's
    trust and root, the live-session limit (`can_start`) and the worktree limit. A refused
    folder raises `FolderError` naming it."""
    ids = tuple(folder.workspace_id for folder in folders)
    if not MIN_TASK_FOLDERS <= len(ids) <= MAX_TASK_FOLDERS or len(set(ids)) != len(ids):
        raise RootError("invalid_body")
    if not valid_branch(branch):
        raise WorktreeError("invalid_branch")
    await roots.admit_task(session_id, ids)
    if not can_start():
        raise RootError("too_many_sessions")
    if await asyncio.to_thread(worktrees.slots_left) < len(folders):
        raise WorktreeError("worktree_limit")
    made: list[tuple[TaskFolder, Worktree]] = []
    try:
        for folder in folders:
            try:
                worktree = await worktrees.create(
                    folder.workspace_id, folder.policy_revision, folder.root_physical_id, branch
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
