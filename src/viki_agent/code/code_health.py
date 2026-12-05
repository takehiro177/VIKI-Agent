"""Git health of a code folder's worktrees: changes, conflicts, an operation in progress, and
ahead and behind the base and the branch's own remote copy.

Reads only. No lease, no fetch, no write: every Git call is `status`, `rev-parse`, `rev-list`,
`config`, `remote get-url` or `symbolic-ref`, through `CodeGit`. A row costs at most
`MAX_ROW_PROCESSES` Git processes, at most `MAX_PARALLEL` rows run at once, and a row not
started `ROW_START_BUDGET_S` after the read began answers `skipped`; a row that fails answers its
own code and the others go on, and a main checkout that fails to read is `main: null`.

The base is the main checkout's branch: its remote-tracking copy when that branch's remote is
`ready` (`code_remote.select_remote`), else the local branch. Counts against it use the base's
commit id, so a base that has no id yet (a remote never fetched) gives null counts.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from viki_agent.code.code_checkout import _worktree
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import MAX_CHANGES, CodeGit, StatusRecord, status_records
from viki_agent.code.code_remote import (
    DEFAULT_REMOTE,
    REMOTE_NAME,
    compare_url,
    select_remote,
    tracking_oid,
)
from viki_agent.code.worktree_archive import LONG_PATHS
from viki_agent.code.worktrees import valid_branch
from viki_agent.storage import SessionStore

MAX_ROWS = 256  # `WorktreeService.views`' limit
MAX_PARALLEL = 4
MAX_ROW_PROCESSES = 14
ROW_START_BUDGET_S = 20.0
STATUS_TIMEOUT_S = 15.0

Operation = Literal["merge", "rebase", "cherry_pick", "revert"]

# The `--git-path` names `code_checkout._IN_PROGRESS` lists, each with what it means. A rebase
# outranks the others: a stopped cherry-pick can sit inside one.
_OPERATIONS: dict[str, Operation] = {
    "MERGE_HEAD": "merge",
    "CHERRY_PICK_HEAD": "cherry_pick",
    "REVERT_HEAD": "revert",
    "rebase-merge": "rebase",
    "rebase-apply": "rebase",
}
_PRECEDENCE: tuple[Operation, ...] = ("rebase", "merge", "cherry_pick", "revert")
_OID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_COUNTS = re.compile(r"(\d+)\t(\d+)\n?")


@dataclass(frozen=True)
class Base:
    """What a worktree's branch is compared with: the main checkout's branch `branch`, as its
    copy on `remote` when it has one that is ready, else the local branch. `oid` is None when
    that ref does not exist yet."""

    branch: str
    remote: str | None
    oid: str | None

    @property
    def name(self) -> str:
        return self.branch if self.remote is None else f"{self.remote}/{self.branch}"

    @property
    def ref(self) -> str:
        if self.remote is None:
            return f"refs/heads/{self.branch}"
        return f"refs/remotes/{self.remote}/{self.branch}"

    def as_json(self) -> dict[str, Any]:
        return {"name": self.name, "oid": self.oid, "remote": self.remote}


def sync_base(git: CodeGit, folder: Path) -> Base | None:
    """The base for `folder`'s worktrees, None on a detached head or a branch name VIKI cannot
    name. Inside the caller's `git.scope()` when it has one."""
    branch = git.branch(folder)
    if branch is None or not valid_branch(branch):
        return None
    remote, _ = select_remote(git, folder, branch)
    if remote is not None:
        return Base(branch, remote.name, tracking_oid(git, folder, remote.name, branch))
    return Base(branch, None, _local_oid(git, folder, f"refs/heads/{branch}"))


def _local_oid(git: CodeGit, root: Path, ref: str) -> str | None:
    answer = git.answer(root, "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}")
    if answer is None:
        return None
    lines = answer.splitlines()
    if len(lines) != 1 or _OID.fullmatch(lines[0]) is None:
        raise CodeError("git_failed")
    return lines[0]


def operation(git: CodeGit, root: Path) -> Operation | None:
    """The merge, rebase, cherry-pick or revert underway in `root`, from the files Git leaves
    (`rev-parse --git-path`, then an existence test; nothing is opened)."""
    args = [arg for name in _OPERATIONS for arg in ("--git-path", name)]
    lines = git.output(root, "rev-parse", *args).splitlines()
    if len(lines) != len(_OPERATIONS) or not all(lines):
        raise CodeError("git_failed")
    # A worktree's answers are absolute, which the join keeps.
    live = {
        kind
        for kind, line in zip(_OPERATIONS.values(), lines, strict=True)
        if (root / line).exists()
    }
    return next((kind for kind in _PRECEDENCE if kind in live), None)


def _status(git: CodeGit, root: Path) -> tuple[dict[str, str], tuple[StatusRecord, ...]]:
    raw = git.output(
        root,
        *LONG_PATHS,
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
        timeout=STATUS_TIMEOUT_S,
    )
    try:
        return status_records(raw)
    except ValueError:
        raise CodeError("git_failed") from None


def _branch(headers: dict[str, str]) -> str | None:
    name = headers.get("branch.head")
    if name is None:
        raise CodeError("git_failed")
    if name == "(detached)":
        return None
    if not valid_branch(name):
        raise CodeError("unsupported_branch")
    return name


def _counts(git: CodeGit, root: Path, ref: str) -> tuple[int, int]:
    """`(ahead, behind)` of HEAD against `ref`, which is a commit id or a ref VIKI built."""
    raw = git.output(root, "rev-list", "--left-right", "--count", f"{ref}...HEAD", "--")
    found = _COUNTS.fullmatch(raw)
    if found is None:
        raise CodeError("git_failed")
    return int(found[2]), int(found[1])


def _remote_name(git: CodeGit, root: Path, branch: str) -> str | None:
    """The remote `select_remote` looked at (the branch's own, else `origin`) when it refused
    it; None when that name is not one VIKI can name."""
    answer = git.answer(root, "config", "--get", f"branch.{branch}.remote")
    lines = [] if answer is None else answer.splitlines()
    name = DEFAULT_REMOTE if answer is None else (lines[0] if len(lines) == 1 else None)
    return name if name is not None and REMOTE_NAME.fullmatch(name) else None


def _remote(git: CodeGit, root: Path, branch: str | None, base: Base | None) -> dict[str, Any]:
    """The branch's remote. `compare_url` is the host's page to open a pull request against the
    base, null without a ready remote, a base or a host VIKI can name."""
    none: dict[str, Any] = {
        "name": None,
        "state": "none",
        "ahead": None,
        "behind": None,
        "compare_url": None,
    }
    if branch is None:
        return none
    remote, state = select_remote(git, root, branch)
    if remote is None:
        if state == "unsupported":
            return {**none, "name": _remote_name(git, root, branch), "state": state}
        return {**none, "state": state}
    ahead = behind = None
    if tracking_oid(git, root, remote.name, branch) is not None:
        ahead, behind = _counts(git, root, f"refs/remotes/{remote.name}/{branch}")
    return {
        "name": remote.name,
        "state": "ready",
        "ahead": ahead,
        "behind": behind,
        "compare_url": None if base is None else compare_url(remote.url, branch, base.branch),
    }


def _row(
    git: CodeGit,
    store: SessionStore,
    base: Base | None,
    workspace_id: str,
    folder: Path,
    worktree_id: str,
) -> dict[str, Any]:
    """One worktree's health. Branch and head come from the one `status`, so the row costs the
    row check's 3 processes, `status`, `operation`, the base counts, `select_remote`'s 4, the
    tracking ref and the remote counts: 12, and one more inside a Bot copy."""
    with git.scope():
        root = _worktree(store, git, workspace_id, worktree_id, folder)
        headers, records = _status(git, root)
        branch = _branch(headers)
        head = headers.get("branch.oid")
        if head == "(initial)":
            raise CodeError("no_commits")
        if head is None or _OID.fullmatch(head) is None:
            raise CodeError("git_failed")
        found = operation(git, root)
        ahead = behind = None
        if base is not None and base.oid is not None:
            ahead, behind = _counts(git, root, base.oid)
        return {
            "worktree_id": worktree_id,
            "branch": branch,
            "head_oid": head,
            "changes": min(len(records), MAX_CHANGES),
            "truncated": len(records) > MAX_CHANGES,
            "conflicts": sum(record.type == "u" for record in records),
            "operation": found,
            "base_ahead": ahead,
            "base_behind": behind,
            "remote": _remote(git, root, branch, base),
        }


def _main(git: CodeGit, folder: Path) -> dict[str, Any]:
    headers, records = _status(git, folder)
    try:
        branch = _branch(headers)
    except CodeError as exc:
        if exc.code != "unsupported_branch":
            raise
        branch = None  # a name VIKI cannot name: the rows still read, with no base
    return {
        "branch": branch,
        "changes": min(len(records), MAX_CHANGES),
        "truncated": len(records) > MAX_CHANGES,
    }


class CodeHealth:
    def __init__(self, store: SessionStore, git: CodeGit) -> None:
        self._store = store
        self._git = git

    def read(
        self,
        workspace_id: str,
        worktree_id: str | None = None,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> dict[str, Any]:
        """The folder's health: its base, its main checkout (only without `worktree_id`) and
        its ready worktrees, or just `worktree_id`'s row. `unknown_workspace`, `trust_required`
        and a failing folder raise; `unknown_worktree` for a row that is not this folder's.
        A worktree's own failure is its row's `error`."""
        began = clock()
        with self._git.scope():
            folder = self._git.repository(workspace_id)
            main: dict[str, Any] | None = None
            if worktree_id is None:
                try:
                    main = _main(self._git, folder)
                except CodeError as exc:
                    if exc.code == "git_settings_changed":
                        raise
                    main = None  # the rows still read without the main checkout's block
                except ValueError, OSError:
                    main = None
                # The rows `WorktreeService.views` lists (its limit too), not the app's newest.
                rows = [
                    row
                    for row in self._store.worktrees_in_states(("ready",))
                    if row["workspace_id"] == workspace_id
                ]
                rows.sort(key=lambda row: row["worktree_id"])
                rows.sort(key=lambda row: row["created_at"], reverse=True)
                ids = [row["worktree_id"] for row in rows[:MAX_ROWS]]
            else:
                row = self._store.get_worktree(worktree_id)
                if row is None or row["workspace_id"] != workspace_id:
                    raise CodeError("unknown_worktree")
                ids = [worktree_id]
            base = sync_base(self._git, folder)
            worktrees = self._rows(workspace_id, folder, base, ids, began, clock)
        return {
            "workspace_id": workspace_id,
            "base": None if base is None else base.as_json(),
            "main": main,
            "worktrees": worktrees,
        }

    def _rows(
        self,
        workspace_id: str,
        folder: Path,
        base: Base | None,
        ids: list[str],
        began: float,
        clock: Callable[[], float],
    ) -> list[dict[str, Any]]:
        if not ids:
            return []

        def one(worktree_id: str) -> dict[str, Any]:
            if clock() - began >= ROW_START_BUDGET_S:
                return {"worktree_id": worktree_id, "error": "skipped"}
            try:
                return _row(self._git, self._store, base, workspace_id, folder, worktree_id)
            except CodeError as exc:
                return {"worktree_id": worktree_id, "error": exc.code}
            except ValueError, OSError:
                return {"worktree_id": worktree_id, "error": "git_failed"}

        with ThreadPoolExecutor(max_workers=MAX_PARALLEL) as pool:
            return [future.result() for future in [pool.submit(one, wid) for wid in ids]]
