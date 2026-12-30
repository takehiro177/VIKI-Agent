"""App-created Git worktrees of a trusted code folder: create, adopt, remove, clean up, restore.

A worktree is one folder and one store row. A private one is `<area>/<worktree_id>`, in an area
beside the data folder; a work-home one (`create_named`) is `<project folder>/<name>` with an empty
private scratch folder `<scratch root>/<name>`; an adopted one stays where its owner made it. Each
method's docstring has its own checks and refusals. What holds for all of them:

- Every write runs under the code folder's whole-root lease, so no code save or other worktree
  operation runs meanwhile, and a removal first blocks new chats in the tree and looks for live
  ones.
- Work that exists nowhere else is never deleted. A tree goes only when Git shows no change in it
  and holds nothing `git status` does not show (`worktree_probe.git_keep`); the cleanup deletes only
  a tree proven merged (`merge_proof.prove`) and archives any other first (`worktree_archive`), its
  branch kept. A fact that cannot be read keeps the tree.
- A tree that may hold a protected workspace's folder, such as a vault moved into it, is kept
  (`_holds_protected`), and so is one Git's own `worktree remove` would refuse
  (`_git_would_refuse`).
- A tree is renamed to `.trash-<worktree_id>` beside it, unregistered with a plain `git worktree
  remove` (never `--force`, never a prune) and deleted after the lease; what could not be deleted
  is tried again at the start of every sweep.
- A Bot copy still bound to its chat or Bot thread, a pinned row and a row the app does not manage
  are never swept.
- Every Git command in an adopted tree runs pinned to the repository's own admin folder for it, and
  none runs when that folder cannot be found.
- A row a crash left in `creating` or `removing` is settled at the next launch from `git worktree
  list` (`_reconcile`), with nothing deleted on disk but an empty scratch folder, Git's record
  of a missing path and a tree Git had not finished making.

Git runs only in trusted folders and only through `CodeGit.git`, so `HARDENING` applies. Each
phase opens one `CodeGit.operation` before its own catches (`_guarded`), so a folder whose Git
settings no longer match its Bot-copy baseline refuses `git_settings_changed` rather than read as
a Git failure; the background recovery and dry run skip such a folder or row instead. Logs carry
the Git subcommand, the exception type or the refusal code, never a path, branch name or id.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import stat
import sys
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Iterator
from contextlib import ExitStack, asynccontextmanager, contextmanager, suppress
from dataclasses import dataclass, replace
from dataclasses import field as dataclass_field
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Literal

from viki_agent import osfs
from viki_agent.automation.kanban import card_key
from viki_agent.code import git_guard, worktree_archive
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import (
    CodeGit,
    admin_dir,
    hooks_off,
    parse_status_v2,
    status_records,
)
from viki_agent.code.merge_proof import (
    NOT_PROVEN,
    Bases,
    NoPrIndex,
    PrIndex,
    Proof,
    candidate_bases,
    own_work,
    pr_answer,
    prove,
)
from viki_agent.code.outside_rules import OutsideEntry, base_names, classify, clean_reason, guard
from viki_agent.code.outside_worktrees import (
    OutsideService,
    _count,
    _exists,
    _heads,
    _split_ignored,
    points_at,
    read_status,
)
from viki_agent.code.projects import SCRATCH_DIR, ProjectError, _nearest_existing
from viki_agent.code.session_roots import SessionRoots
from viki_agent.code.worktree_probe import (
    _long,
    _unpushed,
    git_keep,
    has_process_inside,
    inspect,
    repository_in,
)
from viki_agent.code.worktree_rules import (
    ARCHIVE_DAYS,
    FULL_SWEEP_S,
    PROOF_REASONS,
    Decision,
    Facts,
    decide,
    merged_now,
)
from viki_agent.code.worktree_rules import SWEEP_INTERVAL_S as SWEEP_INTERVAL_S
from viki_agent.daemon_thread import in_daemon_thread
from viki_agent.one_line import is_one_line
from viki_agent.protection import (
    ProtectionError,
    create_private_directory,
    require_private_directory,
)
from viki_agent.session import now_iso
from viki_agent.storage import (
    SessionStore,
    StateError,
    WorktreeCardRow,
    WorktreeDetailRow,
    WorktreeRow,
)
from viki_agent.vaults.vault_mutation import (
    MutationCoordinator,
    MutationError,
    OrdinaryMutationRoot,
    refuse_protected_folders,
)
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver
from viki_agent.workspaces import (
    RESERVED_NAMES,
    DenyEntry,
    WorkspaceError,
    WorkspaceService,
    _under,
    canonical_root,
    chain_has_reparse,
    root_key,
)

MAX_WORKTREES = 32
_UNCAPPED = 1 << 31  # `insert_worktree`'s limit for an adopted row: no cap counts it
MAX_CHAT_WORKTREES = 16  # the most live `cli` rows, inside MAX_WORKTREES, so chats leave room
MAX_ARCHIVES = 256  # the most `archives` answers, newest first
# Days an archive whose row this store lacks is kept: another copy of the app (its own data
# folder) on the same repository made it, or a data folder since reset did. Longer than the
# `ARCHIVE_DAYS` of a `removed` row's archive, so no copy drops another's archive sooner than
# that copy would itself.
ARCHIVE_DAYS_UNKNOWN = 90
ADD_TIMEOUT_S = 120.0
REMOVE_TIMEOUT_S = 60.0
LOOK_TIMEOUT_S = 15.0  # a Remove's `status` and `ls-files`, as long as the health read's `status`
LEASE_WAIT_S = 10.0
PLAN_DEADLINE_S = 50  # a dry run's total budget, so one more row still fits under the client's 120s
# A Remove whose rename Windows refuses looks again and retries, so a short Git read in the tree
# does not fail it: the Projects list's per-row reads run there without the lease, each 100 to
# 250 ms on a loaded machine. Five looks 200 ms apart wait about 1 s in all, still a quick answer
# when a chat or terminal really holds the folder.
REMOVE_ATTEMPTS = 5
REMOVE_RETRY_S = 0.2
_pause: Callable[[float], None] = time.sleep  # tests replace it: no test waits for real
# Every row state: the sweep's archive retention needs the folders of `removed` rows too.
_EVERY_STATE = ("creating", "ready", "removing", "kept", "removed")

_LOGGER = logging.getLogger(__name__)
_BRANCH = re.compile(r"[A-Za-z0-9._/-]{1,100}")
_OID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_NAME = re.compile(r"[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9_-])?")
MAX_PURPOSE = 200
_TRASH = re.compile(r"\.trash-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_NOT_NAME = re.compile(r"[^a-z0-9]+")
_HEADS = "refs/heads/"
# Git keeps a local branch as a file named for it, so on a file system that ignores case two
# names that differ only in case clash too.
_FOLD_CASE = sys.platform in ("win32", "darwin")
OutsideReason = Literal[
    "dirty",
    "git_refused",
    "unknown_state",
    "locked",
    "changed",
    "in_use",
    "unknown",
    "pr_open",
    "protected_inside",
]
# The class `classify` gave a tree that cannot be adopted, under the code `adopt` refuses with.
_ADOPT_KIND_REFUSED = {
    "main": "main_worktree",
    "registered": "denied_location",
    "managed": "already_managed",
    "claude": "denied_location",
    "missing": "not_listed",
}
_ADOPT_GUARD_REFUSED = {
    "protected": "denied_location",
    "holds_base": "holds_base",
    "detached": "detached_head",
}
# A refused `move_worktree` under the names the routes map; any other code is `unavailable`.
_MOVE_REFUSED = {
    "name_taken": "name_taken",
    "conflict": "worktree_busy",
    "not_found": "unknown_worktree",
}
_RENAMED = {
    "ordinary_workspace_required": "trust_required",
    "stale_root": "root_unavailable",
    "git_common_unsafe": "git_common_unavailable",
}
# A refused `revive_worktree` under the names the routes map; any other code is `unavailable`.
_REVIVE_REFUSED = {
    "capacity": "worktree_limit",
    "conflict": "worktree_busy",
    "not_found": "unknown_worktree",
}
# A refused `set_worktree_detail` under the names the routes map; any other code is `unavailable`.
_DETAIL_REFUSED = {
    "conflict": "worktree_not_ready",
    "busy": "worktree_busy",
    "not_found": "unknown_worktree",
    "invalid_input": "invalid_purpose",
}
# A keep reason of an outside removal's verdict under the reason the window names; any other,
# such as `submodule` or `embedded_repo` (work an archive cannot hold), is `unknown`.
_OUTSIDE_KEPT: dict[str, OutsideReason] = {
    "unknown": "unknown_state",
    "branch_changed": "changed",
    "changed": "changed",
    "in_use": "in_use",
    "git_refused": "git_refused",
    "large_untracked": "dirty",
    "pr_open": "pr_open",
    "protected_inside": "protected_inside",
}
# A keep reason of `done`'s verdict under the name it is raised as; any other is raised as is.
_DONE_REFUSED = {
    "live": "worktree_in_use",
    "busy": "worktree_busy",
    "untrusted": "trust_required",
}


class WorktreeError(Exception):
    """A refused worktree operation: only `.code`, never a path."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Worktree:
    worktree_id: str
    workspace_id: str
    path: str
    branch: str
    base_oid: str
    state: str
    created_at: str
    updated_at: str

    @classmethod
    def from_row(cls, row: WorktreeRow) -> Worktree:
        return cls(**row)


@dataclass(frozen=True)
class ArchivedWorktree(worktree_archive.Archive):
    """A restorable archive with the branch recorded for its removed worktree."""

    branch: str


@dataclass(frozen=True)
class CardLink:
    """The Kanban card a worktree serves: the vault's workspace id and the card's ref in it."""

    vault_id: str
    ref: str


@dataclass(frozen=True)
class WorktreeView:
    """One worktree row with its detail. `project` is the folder's slug, None while it
    has none; `scratch` is None for a tree in the private area and for an adopted one; `card` is
    the card it was made for (`create_named(card=...)`), None without one."""

    worktree_id: str
    workspace_id: str
    project: str | None
    name: str
    path: str
    scratch: str | None
    branch: str
    base_oid: str
    state: str
    origin: str
    owner_session: str | None
    purpose: str
    pinned: bool
    created_at: str
    updated_at: str
    card: CardLink | None = None


# Why a Remove kept a tree: `dirty` (a change `git status` shows, counted in `changes`),
# `git_refused`, `unknown_state` (Git's answer could not be read), work status does not show
# (`worktree_probe.git_keep`: `hidden_changes`, `worktree_refs`, `in_progress`, `unpushed`),
# `has_archive` (`dirty`, but a restore or a cleanup of the tree was cut short and its work is in
# its archive, so the tree is not to be committed),
# `trash_left` (the `.trash-<id>` name beside the tree is still taken, so nothing was renamed),
# `protected_inside` (a protected folder, such as a vault, may be inside the tree) or
# `embedded_repo` (a repository in a git-ignored folder, whose commits may exist nowhere else).
RemovalReason = Literal[
    "dirty",
    "has_archive",
    "git_refused",
    "unknown_state",
    "hidden_changes",
    "worktree_refs",
    "in_progress",
    "unpushed",
    "trash_left",
    "protected_inside",
    "embedded_repo",
]


@dataclass(frozen=True)
class Removal:
    worktree: Worktree  # with its state after the removal
    outcome: Literal["removed", "kept"]
    reason: RemovalReason | None
    changes: int | None
    repository: str | None = None  # `embedded_repo` only: that folder, relative to the tree


@dataclass(frozen=True)
class OutsideRemoval:
    """What `remove_outside` did with a tree the app did not make: `removed` (its folder
    deleted), `archived` (its work saved first under `refs/viki/archive/<worktree_id>`, its
    branch kept, then its folder deleted), `forgotten` (Git's record of its gone folder dropped,
    its branch kept), or `kept` for `reason`. `ignored_count` is, for a removed or archived tree,
    how many ignored entries went with its folder (`outside_worktrees.read_status`, read by the
    removal's look before it acted; no archive holds them), None when not read or nothing went."""

    outcome: Literal["removed", "archived", "forgotten", "kept"]
    reason: OutsideReason | None = None
    ignored_count: int | None = None

    def as_json(self) -> dict[str, object]:
        return {"outcome": self.outcome, "reason": self.reason, "ignored_count": self.ignored_count}


@dataclass(frozen=True)
class WorktreeEntry:
    path: str
    locked: bool
    prunable: bool
    branch: str | None  # the full ref of a `branch <ref>` field, None without one
    detached: bool
    # The text after `locked `, cleaned by `clean_reason`; "" for a bare `locked`. Display only,
    # so two entries that differ only in it still compare equal.
    lock_reason: str = dataclass_field(default="", compare=False)


@dataclass(frozen=True)
class _Folder:
    """One registered code folder's admission and Git bookkeeping, loaded once and shared by
    every row `plan` or the acting sweep decides for it. `listing` is None when `worktree
    list` itself could not be read, so every row of that folder reads as `unknown` rather
    than guess at its state. `root` is the admitted folder the sweep leases, None when the
    folder is not trusted or its Git settings no longer match its baseline
    (`settings_changed`)."""

    trusted: bool
    listing: dict[str, WorktreeEntry] | None
    root: OrdinaryMutationRoot | None = None
    settings_changed: bool = False


@dataclass(frozen=True)
class IdleTree:
    """A work-home tree Reclaim may touch (`WorktreeService.idle_trees`): its `ready` row and
    the root of the code folder it belongs to."""

    row: WorktreeRow
    code_root: Path


@dataclass
class _ProofRun:
    """One sweep's, dry run's, `done`'s or release round's merge proof state: its pull request
    index (`prs`, made once per run) and each folder's base commits and branch heads, read once
    per folder (`bases` and `heads`, by workspace id). `deadline`, a dry run's `time.monotonic`
    moment, skips a fetch once a wait for `gh` no longer fits before it."""

    prs: PrIndex
    deadline: float | None = None
    bases: dict[str, Bases] = dataclass_field(default_factory=dict[str, Bases])
    heads: dict[str, dict[str, str]] = dataclass_field(default_factory=dict[str, dict[str, str]])


def parse_worktree_list(raw: str) -> dict[str, WorktreeEntry]:
    """`git worktree list --porcelain -z`, keyed by `root_key(path)`. A strict reader: any field
    or shape not listed here raises `ValueError`, so the caller treats the whole listing as
    unknown rather than act on part of it."""
    if not raw.endswith("\0"):
        raise ValueError("unterminated output")
    entries: dict[str, WorktreeEntry] = {}
    record: list[str] = []
    for field in raw.split("\0")[:-1]:
        if field:
            record.append(field)
            continue
        entry = _worktree_entry(record)
        entries[root_key(entry.path)] = entry
        record = []
    if record or not entries:
        raise ValueError("unterminated record")
    return entries


def _listing_key(path: str) -> str:
    """A row's key in `parse_worktree_list`: Git lists a worktree by its real path (8.3 short
    names expanded, junctions resolved), and `realpath` resolves the part of the path that still
    exists even when the worktree's folder is gone."""
    return root_key(os.path.realpath(path))


def _worktree_entry(record: list[str]) -> WorktreeEntry:
    if not record or not record[0].startswith("worktree ") or record[0] == "worktree ":
        raise ValueError("record without worktree")
    locked = prunable = detached = False
    lock_reason = ""
    branch: str | None = None
    for field in record[1:]:
        name, _, value = field.partition(" ")
        if (name == "HEAD" and _OID.fullmatch(value)) or field == "bare":
            continue
        if name == "branch" and value:
            branch = value
        elif field == "detached":
            detached = True
        elif name == "locked":
            locked = True
            lock_reason = clean_reason(value)
        elif name == "prunable":
            prunable = True
        else:
            raise ValueError("unknown field")
    path = record[0][len("worktree ") :]
    return WorktreeEntry(path, locked, prunable, branch, detached, lock_reason)


def _told(decision: Decision, proof: Proof | None) -> Decision:
    """`decision` with what `proof` says about the work (`Decision.merged`)."""
    if proof is None or (proof.kind is None and not proof.pr_checked):
        return decision
    merged = False if proof.kind is None else proof.own_work
    number = proof.pr_number if merged and proof.pr_merged else None
    return replace(decision, merged=merged, merged_pr=number)


def _drop_empty_scratch(scratch: Path | None) -> None:
    """Remove a tree's scratch folder while it is a plain, empty one: one holding anything stays."""
    if scratch is not None and _plain_path(scratch.parent) and _plain_path(scratch):
        with suppress(OSError):
            scratch.rmdir()


def _half_made(entry: WorktreeEntry | None) -> bool:
    """Whether Git itself locked the tree because it had not finished making it (`worktree add`
    holds that lock until its checkout is complete), so nobody has worked there. A lock with any
    other reason, or none, is its owner's."""
    return entry is not None and entry.locked and entry.lock_reason == "initializing"


def worktree_area(data_dir: Path) -> Path:
    return data_dir.parent / f"{data_dir.name}-worktrees"


def valid_branch(name: str) -> bool:
    """A narrow subset of Git's ref-name rules, so a name is never an option, a range or a
    reflog expression."""
    return (
        _BRANCH.fullmatch(name) is not None
        and not name.startswith(("-", "/"))
        and not name.endswith(("/", ".", ".lock"))
        and not any(part in name for part in ("//", "..", "@{"))
        and not any(part.startswith(".") or part.endswith(".lock") for part in name.split("/"))
        and name != "HEAD"
    )


def valid_name(name: str) -> bool:
    """A worktree's name: 1 to 64 of `a-z0-9._-`, starting with a letter or digit and not ending
    in a dot, with no `..`, no `.lock` end and no Windows device name (`con`, `com1.x`), so it is
    one plain folder name on every platform and a valid part of a branch name."""
    return (
        _NAME.fullmatch(name) is not None
        and ".." not in name
        and not name.endswith(".lock")
        and name.split(".", 1)[0].upper() not in RESERVED_NAMES
    )


def valid_purpose(purpose: str) -> bool:
    """A purpose: one line of at most `MAX_PURPOSE` characters; empty is none."""
    return len(purpose) <= MAX_PURPOSE and is_one_line(purpose)


def named_branch(name: str, branch: str | None, base: str | None, purpose: str) -> str:
    """The branch a named worktree gets, `branch` or by default `viki/<name>`, once its own
    fields pass. Refuses, in this order: `invalid_name`, `invalid_branch`, `invalid_purpose`,
    `invalid_base` (a base that is not a plain ref or full object id)."""
    if not valid_name(name):
        raise WorktreeError("invalid_name")
    branch = f"viki/{name}" if branch is None else branch
    if not valid_branch(branch):
        raise WorktreeError("invalid_branch")
    if not valid_purpose(purpose):
        raise WorktreeError("invalid_purpose")
    if base is not None and not (valid_branch(base) or _OID.fullmatch(base)):
        raise WorktreeError("invalid_base")
    return branch


def _adopt_names(branch: str) -> list[str]:
    """The names an adopted tree of `branch` may take, best first: the branch's last segment
    lower-cased with runs of other characters as one `-`, then `-2` to `-99`."""
    base = _NOT_NAME.sub("-", branch.rsplit("/", 1)[-1].lower()).strip("-")[:56].strip("-")
    base = base or "tree"
    return [name for name in [base, *(f"{base}-{n}" for n in range(2, 100))] if valid_name(name)]


def _clashing(refs: str, branch: str) -> list[str]:
    """The refs in `refs` (`for-each-ref --format=%(refname)` lines) that keep Git from making
    the local branch `branch`: the branch itself, one that is a folder of its name (`viki/a` for
    `viki/a/b`) or one in its folder (`viki/a/b/c`), compared case-folded where the file system
    ignores case (`_FOLD_CASE`)."""
    want = _HEADS + branch
    fold: Callable[[str], str] = str.casefold if _FOLD_CASE else str
    taken = fold(want)
    return [
        ref
        for ref in refs.splitlines()
        if (each := fold(ref)) == taken
        or taken.startswith(each + "/")
        or each.startswith(taken + "/")
    ]


def _removal_name(worktree_id: str) -> str:
    """The name of the row `remove_outside` records for a tree: `outside-` and the first 8
    characters of its id."""
    return f"outside-{worktree_id[:8]}"


def _no_admission(raw: str, present: bool) -> Path:
    """The default `admit_adopt`: no path is admitted."""
    raise ProjectError("denied_location")


async def _nobody_leaves(worktree_id: str) -> None:
    """The default `leave`: a worktree's chats stay."""


def _git_failed(subcommand: str, exc: Exception) -> WorktreeError:
    # Only the subcommand and exception type: a message may hold a path or git stderr.
    _LOGGER.warning("worktree: git %s failed (%s)", subcommand, type(exc).__name__)
    return WorktreeError("git_failed")


def _plain_folder(entry: os.DirEntry[str]) -> bool:
    """A real folder: not a link, a junction or any other reparse point."""
    info = entry.stat(follow_symlinks=False)
    return stat.S_ISDIR(info.st_mode) and not (
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def _plain_path(path: Path) -> bool:
    """A real folder at *path*: not a link, a junction or any other reparse point; False when
    nothing is there."""
    try:
        info = path.lstat()
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) and not (
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def _private_folder(folder: Path) -> bool:
    """Whether *folder* is a real folder only this user can use (`require_private_directory`)."""
    try:
        require_private_directory(folder)
    except OSError, ProtectionError:
        return False
    return True


def _open_folders(trash: Path) -> None:
    """On POSIX, before `rmtree`: give each folder in `trash` that this user owns user read,
    write and search permission, top-down and without following a link, since deleting an
    entry needs write permission on its folder, and emptying a folder needs read and search
    permission on it. A folder another user owns stays as it is, so `rmtree` fails there."""
    if sys.platform == "win32":
        return
    uid = os.getuid()
    folders = [str(trash)]
    while folders:
        folder = folders.pop()
        info = os.lstat(folder)
        if not stat.S_ISDIR(info.st_mode):
            continue  # `trash` itself a link: `rmtree` refuses it
        mode = stat.S_IMODE(info.st_mode)
        if info.st_uid == uid and (mode & stat.S_IRWXU) != stat.S_IRWXU:
            os.chmod(folder, mode | stat.S_IRWXU, follow_symlinks=False)
        with os.scandir(folder) as entries:
            folders.extend(entry.path for entry in entries if entry.is_dir(follow_symlinks=False))


def _delete_trash(trash: Path) -> bool:
    """Delete a tree the sweep renamed aside, through its long form (`worktree_probe._long`),
    so an entry past Windows' MAX_PATH goes too with long paths off; a failure leaves it for the
    next sweep's purge. Answers whether `trash` is gone."""
    try:
        whole = _long(trash)
        _open_folders(Path(whole))
        osfs.remove_tree(whole)
    except Exception as exc:  # OSError, or whatever the retry raised
        _LOGGER.warning("worktree: trash not deleted (%s)", type(exc).__name__)
    return not os.path.lexists(trash)


def _holds_renamed_tree(trash: Path) -> bool:
    """Whether a `.git` is at the top level of `trash`: a tree renamed aside keeps the `.git`
    file of a linked worktree, which a reclaim's leftover never has. One that cannot be read
    counts as there."""
    try:
        (trash / ".git").lstat()
    except FileNotFoundError:
        return False
    except OSError:
        pass
    return True


def _holds_tree_pointer(trash: Path) -> bool:
    """Whether the `.git` at the top level of `trash` is a file, as a linked worktree renamed
    aside keeps it; a repository's `.git` folder (a vendored checkout a reclaim moved out) is
    not one. One that cannot be read counts as one."""
    try:
        info = (trash / ".git").lstat()
    except FileNotFoundError:
        return False
    except OSError:
        return True
    return not stat.S_ISDIR(info.st_mode)


def _staged_paths(staged: str) -> list[str]:
    """The paths of `ls-files -z --stage` output, each entry `<mode> <object> <stage>`, a tab and
    the path."""
    return [entry.partition("\t")[2] for entry in staged.split("\0") if "\t" in entry]


def _paths_without_links(tree: Path, paths: Iterable[str]) -> list[str]:
    """The `paths` (relative to `tree`, `/`-separated, as Git names them) that pass through no
    link, junction or other reparse point: a delete of the tree never follows one, so nothing
    behind it is in the tree. Each distinct folder on the way is looked at once, without
    following it; a folder that is not there ends a path's look (the folder walk skips it too).
    Raises the `OSError` of a look that fails otherwise, so the caller keeps the tree."""
    linked: dict[str, bool] = {}
    kept: list[str] = []
    for path in paths:
        prefix = ""
        for part in path.split("/")[:-1]:
            prefix = f"{prefix}/{part}" if prefix else part
            if prefix not in linked:
                try:
                    info = os.lstat(_long(tree / prefix))
                except FileNotFoundError, NotADirectoryError:
                    linked[prefix] = False
                else:
                    linked[prefix] = stat.S_ISLNK(info.st_mode) or bool(
                        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                    )
            if linked[prefix]:
                break
        else:
            kept.append(path)
    return kept


def _same_path(one: Path, other: Path) -> bool:
    return os.path.normcase(os.path.realpath(one)) == os.path.normcase(os.path.realpath(other))


def _admin_back(code_root: Path, tree: Path) -> Path | None:
    """The admin folder `<tree>/.git` names when it is a file naming a folder in `code_root`'s
    repository's `worktrees` folder whose `gitdir` names it back, else None (a folder there is
    a repository of its own). Reads only those small files, never runs Git. Raises what
    reading them raises."""
    pointer = tree / ".git"
    text = git_guard._pointer(pointer)
    if not text.startswith("gitdir: "):
        return None
    admin = Path(tree, text.removeprefix("gitdir: "))
    common = git_guard._discovered_common(code_root)
    if common is None or not _same_path(admin.parent, common / "worktrees"):
        return None
    if not _same_path(Path(admin, git_guard._pointer(admin / "gitdir")), pointer):
        return None
    return admin


def _points_back(code_root: Path, tree: Path) -> bool:
    """Whether `<tree>/.git` points back at this repository's admin folder for it
    (`_admin_back`), so a Git command run in `tree` reads that repository and nothing planted
    at the path; any doubt is False. No Git runs."""
    try:
        return _admin_back(code_root, tree) is not None
    except OSError, ValueError, CodeError:  # missing, a folder, unreadable, too long, not text
        return False


def _started_at(code_root: Path, tree: Path) -> str | None:
    """The commit `tree` was at when Git made it: the first entry of its own HEAD reflog, which
    Git deletes with the tree, so one restored from an archive starts at the archived commit. None
    when that cannot be read. No Git runs."""
    try:
        admin = _admin_back(code_root, tree)
        if admin is None:
            return None
        with (admin / "logs" / "HEAD").open(encoding="ascii", errors="replace") as log:
            old, new = log.readline().split(" ", 2)[:2]
    except OSError, ValueError, CodeError:  # no reflog, unreadable, or not one
        return None
    first = old if old.strip("0") else new  # made from nothing: the commit it went to
    return first if _OID.fullmatch(first) else None


def _git_would_refuse(code_root: Path, tree: Path, staged: str) -> bool:
    """Whether Git's own `worktree remove`, run from `code_root`, would refuse `tree` in place,
    by the checks it skips for a tree renamed aside, or refuses it before it renames anything
    (a lock): `<tree>/.git` does not point back (`_admin_back`), that admin folder holds a
    `locked` file or submodules (`modules`), or a submodule in `staged` (`ls-files --stage`)
    is checked out."""
    try:
        admin = _admin_back(code_root, tree)
        if admin is None:
            return True
        if os.path.lexists(admin / "locked") or os.path.lexists(admin / "modules"):
            return True
    except OSError, ValueError, CodeError:  # missing, a folder, unreadable, too long, not text
        return True
    links = [
        entry.partition("\t")[2] for entry in staged.split("\0") if entry.startswith("160000 ")
    ]
    return any(os.path.lexists(_long(tree / link / ".git")) for link in links)


class WorktreeService:
    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        git: CodeGit,
        coordinator: MutationCoordinator,
        resolve_root: WorkspaceMutationResolver,
        roots: SessionRoots,
        *,
        area: Path,
        in_use: Callable[[str], bool] = lambda _worktree_id: False,
        leave: Callable[[str], Awaitable[None]] = _nobody_leaves,
        enabled: Callable[[], bool] = lambda: False,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        project_folder: Callable[[str], tuple[Path, Path] | None] = lambda _workspace_id: None,
        admit_adopt: Callable[[str, bool], Path] = _no_admission,
        has_transcripts: Callable[[Path], bool] = lambda _path: False,
        pr_index: Callable[[], PrIndex] = NoPrIndex,
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._git = git
        self._coordinator = coordinator
        self._resolve_root = resolve_root
        self._roots = roots
        self._area = area
        self._in_use = in_use  # a live check or terminal in the worktree, asked on the loop
        self._leave = leave  # closes the chats in the worktree that are done with it
        self._enabled = enabled  # the cleanup setting, asked fresh each sweep
        self._now = now
        # A folder's project folder and scratch root in the work home, None while it has none.
        self._project_folder = project_folder
        # `ProjectService.admit_adopt`: the path of a tree to adopt (a second argument False: one
        # that is gone, for a restore), else `ProjectError`. The default admits nothing.
        self._admit_adopt = admit_adopt
        # Whether a chat transcript is keyed to this folder (`catalog.project_dir`), so moving the
        # folder would orphan it; asked off the loop. The default knows of none.
        self._has_transcripts = has_transcripts
        # What each worktree was found unmerged against (`_newly_merged`).
        self._unmerged: dict[str, object] = {}
        # A new pull request index for one run (`merge_proof.PrIndex`; `pulls.PullIndex.run`
        # once the app wires it): one per sweep, dry run, `done` or release round. The default
        # answers nothing, so only the git proofs count.
        self._pr_index = pr_index
        # Ids a removal of this service holds, touched only on the loop: a second removal of
        # one id must not lift the first one's spawn block, since `unblock` is not counted.
        self._removing: set[str] = set()
        # The deletions still running after their removal answered (`_delete_aside`).
        self._deleting: set[asyncio.Future[bool]] = set()

    def list(self, limit: int = 256) -> tuple[list[Worktree], bool]:
        rows, more = self._store.list_worktrees(limit)
        return [Worktree.from_row(row) for row in rows], more

    def slots_left(self) -> int:
        """How many more worktrees `create` admits now: rows not yet `removed` count, as
        `insert_worktree` counts them, an adopted one not."""
        held = self._store.worktrees_in_states(("creating", "ready", "removing", "kept"))
        details = self._store.worktree_details([row["worktree_id"] for row in held])
        counted = [
            row
            for row in held
            if (detail := details.get(row["worktree_id"])) is None or detail["origin"] != "adopted"
        ]
        return max(0, MAX_WORKTREES - len(counted))

    @contextmanager
    def _guarded(self, root: Path, *, fresh: bool = False) -> Iterator[tuple[str, ...]]:
        """One Git operation on `root`: its settings are checked against the folder's Bot-copy
        baseline here, before the phase's own catches, so a mismatch is `git_settings_changed`
        and never `git_failed` or `no_commits`. `fresh` checks again after a lease wait. Yields
        the options `root`'s own commands run with (`CodeGit.operation`), for a command that
        another folder runs on it."""
        try:
            with self._git.operation(root, fresh=fresh) as options:
                yield options
        except CodeError as exc:
            raise WorktreeError(exc.code) from None

    async def create(
        self,
        workspace_id: str,
        policy_revision: int,
        root_physical_id: str,
        branch: str,
        *,
        hooks: bool = True,
    ) -> Worktree:
        """`hooks=False`, for a Bot's copy, runs no repository hook during the add."""
        if not valid_branch(branch):
            raise WorktreeError("invalid_branch")
        root, row = await asyncio.to_thread(
            self._prepare, workspace_id, policy_revision, root_physical_id, branch
        )
        adding = False
        try:
            async with self._lease(root):
                await self._require_new_branch(root.path, branch)
                adding = True  # from here a failure may leave a folder behind
                return await self._add(root.path, row, hooks=hooks)
        except BaseException:
            if not adding:
                await asyncio.to_thread(self._discard, row["worktree_id"])
            raise

    def _prepare(
        self, workspace_id: str, policy_revision: int, root_physical_id: str, branch: str
    ) -> tuple[OrdinaryMutationRoot, WorktreeRow]:
        """The checks before the lease, then the `creating` row that reserves a slot."""
        try:
            self._git.repository(workspace_id)
        except CodeError as exc:
            raise WorktreeError(exc.code) from None
        try:
            root = self._resolve_root(workspace_id, policy_revision, root_physical_id, kind="code")
        except MutationError as exc:
            raise WorktreeError(_RENAMED.get(exc.code, exc.code)) from None
        with self._guarded(root.path):
            try:
                base_oid = self._git.git(
                    root.path, "rev-parse", "--verify", "HEAD^{commit}"
                ).strip()
            except Exception:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
                raise WorktreeError("no_commits") from None
        if not _OID.fullmatch(base_oid):
            raise WorktreeError("git_failed")
        try:
            create_private_directory(self._area)
            require_private_directory(self._area)
        except OSError, ProtectionError:
            raise WorktreeError("unavailable") from None
        worktree_id = str(uuid.uuid4())
        stamp = now_iso()
        row: WorktreeRow = {
            "worktree_id": worktree_id,
            "workspace_id": workspace_id,
            "path": str(self._area / worktree_id),
            "branch": branch,
            "base_oid": base_oid,
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        }
        try:
            self._store.insert_worktree(row, limit=MAX_WORKTREES)
        except StateError as exc:
            raise WorktreeError(
                "worktree_limit" if exc.code == "capacity" else "unavailable"
            ) from None
        return root, row

    @asynccontextmanager
    async def _lease(self, root: OrdinaryMutationRoot) -> AsyncIterator[None]:
        """The whole root and its Git common dir, with admission checked after the wait."""
        try:
            async with self._coordinator.lease(
                root, (), include_git_common=True, wait_s=LEASE_WAIT_S
            ):
                current = await asyncio.to_thread(
                    self._resolve_root,
                    root.workspace_id,
                    root.policy_revision,
                    root.physical_id,
                    kind="code",
                )
                if current != root:
                    raise MutationError("workspace_changed")
                yield
        except MutationError as exc:
            raise WorktreeError(_RENAMED.get(exc.code, exc.code)) from None

    async def _require_new_branch(self, root: Path, branch: str) -> None:
        if (await asyncio.to_thread(self._branch_refs, root, branch)).strip():
            raise WorktreeError("branch_exists")

    def _branch_refs(self, root: Path, branch: str) -> str:
        """The local branches that keep Git from making `branch` (`_clashing`), one per line;
        empty when it is free."""
        with self._guarded(root, fresh=True):  # the first Git call after the lease wait
            try:
                raw = self._git.git(root, "for-each-ref", "--format=%(refname)", "refs/heads")
            except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
                raise _git_failed("for-each-ref", exc) from None
        return "".join(f"{ref}\n" for ref in _clashing(raw, branch))

    async def _add(self, root: Path, row: WorktreeRow, *, hooks: bool) -> Worktree:
        try:
            await asyncio.to_thread(self._git_add, root, row, hooks)
        except WorktreeError:  # changed settings or no hooks folder: refused before the add
            await asyncio.to_thread(self._settle_failed_add, root, row)
            raise
        except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
            await asyncio.to_thread(self._settle_failed_add, root, row)
            raise _git_failed("worktree add", exc) from None
        stamp = now_iso()
        try:
            await asyncio.to_thread(
                self._store.update_worktree_state, row["worktree_id"], "creating", "ready", stamp
            )
        except StateError:
            raise WorktreeError("unavailable") from None
        return Worktree.from_row({**row, "state": "ready", "updated_at": stamp})

    def _git_add(self, root: Path, row: WorktreeRow, hooks: bool) -> None:
        """`git worktree add` and, unless `hooks`, the checkout hooks off. `--no-replace-objects`,
        so a replace ref in the repository cannot swap the start commit's content: the tree holds
        the commit's own files."""
        args = (
            "--no-replace-objects", "worktree", "add", "-b", row["branch"], row["path"],
            row["base_oid"],
        )  # fmt: skip
        with self._guarded(root):
            if hooks:
                self._git.git(root, *args, timeout=ADD_TIMEOUT_S)
                return
            with hooks_off(WorktreeError("unavailable")) as off:
                self._git.git(root, *off, *args, timeout=ADD_TIMEOUT_S)

    def _settle_failed_add(self, code_root: Path, row: WorktreeRow) -> None:
        """Undo what the failed add left: the tree it was still writing (`_drop_half_made`), then
        its branch, only while that names the commit it was made from, so the same create can
        be tried again, and the row. A branch the user makes by that name at that commit after
        `_require_new_branch` looked goes with it: it holds no work. Any other folder at the path
        stays, recorded as `kept`."""
        try:
            if os.path.lexists(row["path"]) and not self._drop_half_made(code_root, row):
                self._store.update_worktree_state(row["worktree_id"], "creating", "kept", now_iso())
                return
            # Refused settings, or no branch made: nothing to delete.
            with suppress(CodeError, worktree_archive.ArchiveError):
                worktree_archive.delete_branch(
                    self._git, code_root, row["branch"], row["base_oid"], remote_ok=True
                )
            self._store.delete_worktree(row["worktree_id"], expected_state="creating")
        except StateError as exc:
            _LOGGER.warning("worktree: failed add not recorded (%s)", exc.code)

    def _drop_half_made(
        self, code_root: Path, row: WorktreeRow, *, restoring: bool = False
    ) -> bool:
        """Remove the tree an add stopped part way left; False when it is not one, or cannot be
        removed. Git locks a tree until its checkout is complete, so nobody has worked in a locked
        one that points back at this repository, and Git refuses to unregister it while the lock
        is there. `restoring`, for the restore that made the tree under its lease and still holds
        it, takes an unlocked one too."""
        tree = Path(row["path"])
        try:
            admin = _admin_back(code_root, tree)
        except OSError, ValueError, CodeError:  # missing, unreadable, too long, not text
            return False
        locked = admin is not None and os.path.lexists(admin / "locked")
        if admin is None or not (locked or restoring):
            return False
        if locked and not self._set_lock(code_root, row["path"], None):
            return False
        for attempt in range(REMOVE_ATTEMPTS):  # a virus scan of the files just written, say
            if attempt:
                _pause(REMOVE_RETRY_S)
            moved, trash = self._remove_aside(code_root, row, ())
            if moved == "removed":
                _delete_trash(trash)
                return True
            if moved != "in_use":
                break
        return False

    def _discard(self, worktree_id: str) -> None:
        try:
            self._store.delete_worktree(worktree_id, expected_state="creating")
        except StateError as exc:
            _LOGGER.warning("worktree: refused create not discarded (%s)", exc.code)

    async def adopt(
        self,
        workspace_id: str,
        policy_revision: int,
        root_physical_id: str,
        path: str,
        name: str | None = None,
        *,
        expect_branch: str | None = None,
        expect_head: str | None = None,
    ) -> Worktree:
        """Record the worktree at `path` as a `ready` row of origin `adopted`, named `name` or
        for its branch (`_adopt_names`). Nothing on disk or in Git changes, and the row takes no
        place under the caps and is never swept. `expect_branch` (a branch name without
        `refs/heads/`) and `expect_head` (a full object id) are what the caller showed for the
        tree; under the lease, a tree on another branch or commit is refused. Refuses, before any
        row: `invalid_name`, the repository's own codes, `denied_location`
        (`ProjectService.admit_adopt`, then under the lease the tree being a registered folder,
        one under `.claude/worktrees`, one in or around a registration or a deny entry),
        `main_worktree`, `already_managed` (a row of any state, a removed one too, holds the
        path), `not_listed` (Git does not list it for this repository, it is gone, or its `.git`
        is not the pointer to the admin folder Git made for it), `holds_base`, `detached_head`,
        `invalid_branch`, `adopt_changed` (its branch or HEAD is not the expected one),
        `name_taken`."""
        if name is not None and not valid_name(name):
            raise WorktreeError("invalid_name")
        root = await asyncio.to_thread(self.admit, workspace_id, policy_revision, root_physical_id)
        tree = await asyncio.to_thread(self._admit_tree, path, True)
        async with self._lease(root):
            return await asyncio.to_thread(
                self._adopt_locked, root, tree, name, expect_branch, expect_head
            )

    def _admit_tree(self, raw: str, present: bool) -> Path:
        """`admit_adopt`'s answer; any refusal is `denied_location`."""
        try:
            return self._admit_adopt(raw, present)
        except ProjectError, WorkspaceError, OSError, ValueError:
            raise WorktreeError("denied_location") from None

    def _admit_restore(self, row: WorktreeRow) -> None:
        """Refuse `denied_location` for an adopted row whose path no longer passes: the
        admission of an adopted tree, or for one `remove_outside` took what that removal asked,
        since a tree can be removable where none may be adopted (another drive, a temp folder)
        and its archive is the only copy of its uncommitted work."""
        if not self._outside_removal(row["worktree_id"]):
            self._admit_tree(row["path"], False)
            return
        path = Path(row["path"])
        try:
            registered = {each.root.key for each in self._workspaces.list(kind=None)}
            protected, exact = OutsideService(self._store, self._workspaces, self._git)._protected(
                registered
            )
            key = root_key(path)
            refused = (
                any(key == other or _under(key, other) for other in protected)
                or any(_under(other, key) for other in protected | exact)
                or key in exact
                or chain_has_reparse(_nearest_existing(path), strict=True)
            )
        except WorkspaceError, OSError, ValueError:
            refused = True
        if refused:
            raise WorktreeError("denied_location")

    def _adopt_locked(
        self,
        root: OrdinaryMutationRoot,
        tree: Path,
        name: str | None,
        expect_branch: str | None = None,
        expect_head: str | None = None,
    ) -> Worktree:
        """Under the lease: every check that reads Git or the store, then the row. The tree is on
        its branch (`_adopt_branch`), so its HEAD is that branch's tip."""
        try:
            with self._guarded(root.path, fresh=True):
                found = self._adopt_listed(root.path, tree)
                branch, oid = self._adopt_branch(root.path, tree, found)
        except OSError, StateError:
            raise WorktreeError("unavailable") from None
        if (expect_branch is not None and branch != expect_branch) or (
            expect_head is not None and oid != expect_head
        ):
            raise WorktreeError("adopt_changed")
        stamp = now_iso()
        row: WorktreeRow = {
            "worktree_id": str(uuid.uuid4()),
            "workspace_id": root.workspace_id,
            "path": str(tree),
            "branch": branch,
            "base_oid": oid,
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        }
        self._adopt_insert(row, name)
        try:
            self._store.update_worktree_state(row["worktree_id"], "creating", "ready", stamp)
        except StateError:
            raise WorktreeError("unavailable") from None  # recovery settles the row as `ready`
        return Worktree.from_row({**row, "state": "ready"})

    def _adopt_listed(self, code_root: Path, tree: Path) -> OutsideEntry:
        """The listing entry of `tree` when it may be adopted, else the refusal saying why not."""
        try:
            listing = parse_worktree_list(
                self._git.output(code_root, "worktree", "list", "--porcelain", "-z")
            )
            heads = self._git.output(
                code_root, "for-each-ref", "--format=%(refname)%00%(symref)", "refs/remotes"
            )
        except (CodeError, ValueError) as exc:
            raise _git_failed("worktree list", exc) from None
        rows = classify(
            listing,
            registered=[each.root.key for each in self._workspaces.list(kind=None)],
            managed=[
                _listing_key(row["path"])
                for row in self._store.worktrees_in_states(
                    ("creating", "ready", "removing", "kept")
                )
            ],
            exists=lambda each: Path(each).exists(follow_symlinks=False),
        )
        key = _listing_key(str(tree))
        found = next((each for each in rows if each.key == key), None)
        if found is None:
            raise WorktreeError("not_listed")
        if found.kind in _ADOPT_KIND_REFUSED:
            raise WorktreeError(_ADOPT_KIND_REFUSED[found.kind])
        if self._recorded(key, tree):
            raise WorktreeError("already_managed")
        remote_heads = [
            symref
            for ref, _, symref in (line.partition("\0") for line in heads.split("\n"))
            if ref.endswith("/HEAD") and symref
        ]
        bases = base_names(rows[0].entry.branch, remote_heads)
        protected, exact = self._adopt_protected(found.key)
        refused = guard(found, protected_keys=protected, base_names=bases, exact_keys=exact)
        if refused is not None:
            raise WorktreeError(_ADOPT_GUARD_REFUSED.get(refused, "denied_location"))
        return found

    def _recorded(self, key: str, tree: Path) -> bool:
        """Whether a row of any state holds the tree `key` names (`path` is UNIQUE in all)."""
        recorded: set[str] = set()
        for row in self._store.worktrees_in_states(_EVERY_STATE):
            recorded |= {root_key(row["path"]), _listing_key(row["path"])}
        return bool(recorded & {key, root_key(tree)})

    def _adopt_protected(self, key: str) -> tuple[list[str], list[str]]:
        """The `protected_keys` and `exact_keys` of `outside_rules.guard` for the tree `key`:
        every registration and each deny entry that denies what lies beneath it go in the first,
        a deny entry that denies only itself (the home, a drive root) in the second."""
        protected = [each.root.key for each in self._workspaces.list(kind=None)]
        exact: list[str] = []
        for entry in self._workspaces.deny():
            if not isinstance(entry, DenyEntry):
                protected.append(entry.key)
            elif not entry.prefix:
                exact.append(entry.key)
            elif not any(_under(key, carved) for carved in entry.carve_outs):
                protected.append(entry.key)
        return protected, exact

    def _adopt_branch(self, code_root: Path, tree: Path, found: OutsideEntry) -> tuple[str, str]:
        """The tree's branch and its tip, or `invalid_branch`, or `not_listed` when the tree's
        `.git` is not the pointer to Git's own admin folder for it (a tree whose pointer names
        another folder would run Git there with that folder's configuration)."""
        ref = found.entry.branch or ""
        branch = ref.removeprefix(_HEADS)
        if not ref.startswith(_HEADS) or not valid_branch(branch):
            raise WorktreeError("invalid_branch")
        try:
            common = self._git.output(
                code_root, "rev-parse", "--path-format=absolute", "--git-common-dir"
            ).strip()
        except CodeError as exc:
            raise _git_failed("rev-parse", exc) from None
        admin = admin_dir(Path(common), tree)
        if admin is None or not points_at(tree, admin):
            raise WorktreeError("not_listed")
        tip = self._git.answer(
            code_root, "rev-parse", "--verify", "--quiet", f"{_HEADS}{branch}^{{commit}}"
        )
        oid = "" if tip is None else tip.strip()
        if not _OID.fullmatch(oid):
            raise WorktreeError("not_listed")
        return branch, oid

    def _adopt_insert(self, row: WorktreeRow, name: str | None) -> None:
        """The `creating` row of origin `adopted`, under `name` or the first free
        `_adopt_names`; `already_managed` when the store's own UNIQUE test refuses the path."""
        for candidate in [name] if name is not None else _adopt_names(row["branch"]):
            detail: WorktreeDetailRow = {
                "name": candidate,
                "origin": "adopted",
                "owner_session": None,
                "purpose": "",
                "pinned": False,
            }
            try:
                self._store.insert_worktree(row, limit=_UNCAPPED, detail=detail)
            except StateError as exc:
                if exc.code == "name_taken":
                    if name is not None:
                        raise WorktreeError("name_taken") from None
                    continue
                raise WorktreeError(
                    "already_managed" if exc.code == "invalid_input" else "unavailable"
                ) from None
            return
        raise WorktreeError("name_taken")

    def _adopted(self, worktree_id: str) -> bool:
        """Whether the row is an adopted tree; a store failure reads as not."""
        try:
            detail = self._store.worktree_details([worktree_id]).get(worktree_id)
        except StateError:
            return False
        return detail is not None and detail["origin"] == "adopted"

    def _outside_removal(self, worktree_id: str) -> bool:
        """Whether the row is one `remove_outside` recorded (origin `adopted`, named
        `_removal_name`), not a tree the owner adopted; a store failure reads as not."""
        try:
            detail = self._store.worktree_details([worktree_id]).get(worktree_id)
        except StateError:
            return False
        return (
            detail is not None
            and detail["origin"] == "adopted"
            and detail["name"] == _removal_name(worktree_id)
        )

    async def move(
        self, worktree_id: str, name: str, policy_revision: int, root_physical_id: str
    ) -> Worktree:
        """Move the adopted tree of a `ready` row to `<project folder>/<name>` in the work home
        with `git worktree move`, and give its row that path and name. The row stays origin
        `adopted`, so no sweep manages it, and the tree gets no scratch folder. Git alone moves
        the files, on the same volume, under the whole-root lease, with the removal's `_removing`
        claim and spawn block; if Git refuses, nothing changed and the row is as it was. A crash
        between Git's move and the row's last write is settled by the launch's recovery
        (`_reconcile`: `ready` at the new path, or, when Git never moved it, the row deleted and
        the tree outside again).

        Refuses, before any move: `invalid_name`, `unknown_worktree`, `worktree_not_ready`,
        `bot_copy_root`, `not_adopted` (a `cli` or `ui` row), the repository's and the lease's
        own codes, `worktree_busy`, `work_home_unusable`, `name_taken` (a worktree of the project
        holds the name, or the destination exists), `other_volume`, `worktree_in_use` (a live
        chat, check, preview or terminal, or on POSIX a process inside), `has_chats` (a chat or
        transcript keyed to the old path), then on a fresh listing under the lease `not_listed`,
        `locked`, `submodule` (a submodule), `embedded_repo`, `in_progress` (a merge, rebase,
        cherry-pick or revert under way), `name_taken` again (the destination exists right
        before Git) and `git_failed` (Git refused the move)."""
        if not valid_name(name):
            raise WorktreeError("invalid_name")
        row, root, tree = await asyncio.to_thread(
            self._move_target, worktree_id, name, policy_revision, root_physical_id
        )
        if worktree_id in self._removing:
            raise WorktreeError("worktree_busy")
        # As in `remove`: blocked on the loop before `live_in`, so a spawn is refused or live.
        self._removing.add(worktree_id)
        self._roots.block(worktree_id)
        try:
            if await self._roots.live_in(worktree_id) or self._in_use(worktree_id):
                raise WorktreeError("worktree_in_use")
            await asyncio.to_thread(self._move_idle, row)
            async with self._lease(root):
                return await asyncio.to_thread(self._move_locked, root, row, name, tree)
        finally:
            self._roots.unblock(worktree_id)
            self._removing.discard(worktree_id)

    def _move_target(
        self, worktree_id: str, name: str, policy_revision: int, root_physical_id: str
    ) -> tuple[WorktreeRow, OrdinaryMutationRoot, Path]:
        """The checks before the lease: the adopted `ready` row, its folder admitted, the
        destination `<project folder>/<name>` on the row's volume and free."""
        self._target(worktree_id, ready=True)
        if not self._adopted(worktree_id):
            raise WorktreeError("not_adopted")
        row, root = self._removal_target(worktree_id, policy_revision, root_physical_id, ("ready",))
        placed = self._project_folder(row["workspace_id"])
        if placed is None:
            raise WorktreeError("work_home_unusable")
        folder = placed[0]
        tree = folder / name
        try:
            # The row's own name is not taken from it: `move_worktree` tests every other row.
            own = self._store.worktree_details([worktree_id]).get(worktree_id)
            used = (own is None or own["name"] != name) and self._store.worktree_name_used(
                row["workspace_id"], name, str(tree)
            )
        except StateError:
            raise WorktreeError("unavailable") from None
        if used or os.path.lexists(tree):
            raise WorktreeError("name_taken")
        try:
            source = os.stat(row["path"]).st_dev
        except OSError:
            raise WorktreeError("not_listed") from None
        try:
            target = os.stat(folder).st_dev
        except OSError:
            raise WorktreeError("work_home_unusable") from None
        if source != target:
            raise WorktreeError("other_volume")
        return row, root, tree

    def _move_idle(self, row: WorktreeRow) -> None:
        """`worktree_in_use` for a process inside the tree (POSIX; on Windows Git's rename
        refuses instead), `has_chats` for a chat or transcript keyed to its path: moving the
        folder would orphan either."""
        if sys.platform != "win32" and has_process_inside(Path(row["path"])):
            raise WorktreeError("worktree_in_use")
        try:
            keyed = bool(self._store.sessions_using_worktree(row["worktree_id"]))
            transcripts = self._has_transcripts(Path(row["path"]))
        except StateError, OSError:
            raise WorktreeError("unavailable") from None
        if keyed or transcripts:
            raise WorktreeError("has_chats")

    def _move_locked(
        self, root: OrdinaryMutationRoot, row: WorktreeRow, name: str, tree: Path
    ) -> Worktree:
        """Under the lease, on one thread: the checks on a fresh listing, the row's change to
        `creating` at the new path and name, Git's move, then `ready`. A refused move puts the
        row back."""
        code_root = root.path
        try:
            with self._guarded(code_root, fresh=True):
                self._move_idle(row)
                self._move_checked(code_root, row)
                before = self._store.worktree_details([row["worktree_id"]]).get(row["worktree_id"])
                if before is None:
                    raise WorktreeError("unknown_worktree")
                stamp = now_iso()
                try:
                    self._store.move_worktree(
                        row["worktree_id"], "ready", "creating", path=str(tree), name=name,
                        stamp=stamp,
                    )  # fmt: skip
                except StateError as exc:
                    raise WorktreeError(_MOVE_REFUSED.get(exc.code, "unavailable")) from None
                # Git moves a tree into a folder that already exists, so the destination is
                # checked free again right before it, under the lease.
                if os.path.lexists(tree):
                    self._move_put_back(row, before["name"])
                    raise WorktreeError("name_taken")
                try:
                    self._git.git(
                        code_root, "worktree", "move", row["path"], str(tree),
                        timeout=REMOVE_TIMEOUT_S,
                    )  # fmt: skip
                except Exception as exc:  # RuntimeError, CodeError or TimeoutExpired (TID251)
                    failed = _git_failed("worktree move", exc)
                    # A timeout after Git's rename leaves the tree at the new path: the row's.
                    if os.path.lexists(row["path"]) or not os.path.lexists(tree):
                        self._move_put_back(row, before["name"])
                        raise failed from None
                stamp = now_iso()
                try:
                    self._store.move_worktree(
                        row["worktree_id"], "creating", "ready", path=str(tree), name=name,
                        stamp=stamp,
                    )  # fmt: skip
                except StateError:
                    raise WorktreeError("unavailable") from None  # recovery settles the row
                return Worktree.from_row(
                    {**row, "path": str(tree), "state": "ready", "updated_at": stamp}
                )
        except OSError:
            raise WorktreeError("unavailable") from None

    def _move_checked(self, code_root: Path, row: WorktreeRow) -> None:
        """Git still lists the tree, unlocked, and its full look, pinned to its own admin folder,
        shows no submodule, embedded repository or operation in progress."""
        tree = Path(row["path"])
        try:
            listing = parse_worktree_list(
                self._git.output(code_root, "worktree", "list", "--porcelain", "-z")
            )
        except (CodeError, ValueError) as exc:
            raise _git_failed("worktree list", exc) from None
        entry = listing.get(_listing_key(row["path"]))
        if entry is None or entry.prunable or not _plain_path(tree):
            raise WorktreeError("not_listed")
        if entry.locked:
            raise WorktreeError("locked")
        common = OutsideService(self._store, self._workspaces, self._git).common_dir(code_root)
        admin = None if common is None else admin_dir(common, tree)
        if admin is None or not points_at(tree, admin):
            raise WorktreeError("not_listed")
        try:
            with self._git.pinned(tree, admin):
                facts = inspect(self._git, tree)
        except CodeError as exc:
            raise WorktreeError(exc.code) from None
        if not facts.readable:
            raise WorktreeError("git_failed")
        if facts.submodule:
            raise WorktreeError("submodule")
        if facts.embedded:
            raise WorktreeError("embedded_repo")
        if facts.unmerged:
            raise WorktreeError("in_progress")

    def _move_put_back(self, row: WorktreeRow, name: str) -> None:
        """Git refused the move: the row takes its old path and name again, `ready`. One that
        cannot is left `creating`; recovery deletes it, the tree being outside again."""
        try:
            self._store.move_worktree(
                row["worktree_id"], "creating", "ready", path=row["path"], name=name,
                stamp=now_iso(),
            )  # fmt: skip
        except StateError as exc:
            _LOGGER.warning("worktree: refused move not put back (%s)", exc.code)

    async def create_named(
        self,
        workspace_id: str,
        policy_revision: int,
        root_physical_id: str,
        folder: Path,
        scratch_root: Path,
        name: str,
        *,
        base: str | None,
        branch: str | None,
        purpose: str,
        origin: Literal["ui", "cli"] = "cli",
        owner_session: str | None,
        card: CardLink | None = None,
    ) -> Worktree:
        """A named worktree: the tree `folder/name` on `branch` (default `viki/<name>`) from
        `base` (a branch, tag or full object id; default HEAD), an empty private
        `scratch_root/name`, and a row of `origin`: a chat's `cli` row owned by `owner_session`,
        or the window's `ui` row with none, linked to `card` in the row's own write when given
        (the caller has checked the card). Hooks stay off during the add. An origin and owner
        that do not match (`cli` without an owner, `ui` with one) is a `ValueError` before
        anything else. Refuses, in this order and before any row, folder or branch is made:
        `named_branch`'s codes, the repository's own codes, `no_commits` or, for a base that
        names no commit, `ref_not_found`, `name_taken` (any row of the folder holds the name,
        or the tree or scratch path exists), then with the row made and discarded again:
        `worktree_limit` (`MAX_WORKTREES` live rows, or `MAX_CHAT_WORKTREES` live `cli` rows),
        `branch_exists`."""
        if (origin == "cli") != (owner_session is not None):
            raise ValueError("a cli worktree has an owner session and a ui worktree none")
        branch = named_branch(name, branch, base, purpose)
        detail: WorktreeDetailRow = {
            "name": name,
            "origin": origin,
            "owner_session": owner_session,
            "purpose": purpose,
            "pinned": False,
        }
        root, row, scratch = await asyncio.to_thread(
            self._prepare_named,
            workspace_id,
            policy_revision,
            root_physical_id,
            folder,
            scratch_root,
            branch,
            base,
            detail,
            None
            if card is None
            else {
                "vault_id": card.vault_id,
                "card_ref": card.ref,
                "card_key": card_key(card.vault_id, card.ref),
            },
        )
        made: list[Path] = []  # the scratch folder, once this call made it
        adding = False
        try:
            async with self._lease(root):
                await self._require_new_branch(root.path, branch)
                await asyncio.to_thread(self._make_scratch, row, scratch, made)
                adding = True  # from here a failure may leave a folder behind
                return await self._add(root.path, row, hooks=False)
        except BaseException:
            if not adding:
                await asyncio.to_thread(self._discard, row["worktree_id"])
            if made and not os.path.lexists(row["path"]):  # a tree left behind keeps its scratch
                with suppress(OSError):
                    made[0].rmdir()  # empty, so only ever the folder this call made
            raise

    def admit(
        self, workspace_id: str, policy_revision: int, root_physical_id: str
    ) -> OrdinaryMutationRoot:
        """The folder a named create works in, with nothing written: the repository's own codes,
        then its admission (`trust_required`, `root_unavailable` and the rest). Blocking."""
        try:
            self._git.repository(workspace_id)
        except CodeError as exc:
            raise WorktreeError(exc.code) from None
        try:
            return self._resolve_root(workspace_id, policy_revision, root_physical_id, kind="code")
        except MutationError as exc:
            raise WorktreeError(_RENAMED.get(exc.code, exc.code)) from None

    def name_free(self, workspace_id: str, folder: Path, scratch_root: Path, name: str) -> bool:
        """Whether `create_named` of `name` in `folder` passes its name check now: no row of the
        folder holds the name, in any state, and nothing sits at the tree or scratch path. A
        store failure is `unavailable`. Blocking; it writes nothing."""
        try:
            used = self._store.worktree_name_used(workspace_id, name, str(folder / name))
        except StateError:
            raise WorktreeError("unavailable") from None
        return not (used or os.path.lexists(folder / name) or os.path.lexists(scratch_root / name))

    def branch_free(self, root: Path, branch: str) -> bool:
        """Whether `create_named` of `branch` in the repository at `root` passes its branch check
        now: no local branch of that name, or one that is a folder of it or in its folder
        (`_clashing`). A read under no lease, so a branch made after it is still `branch_exists`
        at the create. Blocking; it writes nothing."""
        return not self._branch_refs(root, branch).strip()

    def _prepare_named(
        self,
        workspace_id: str,
        policy_revision: int,
        root_physical_id: str,
        folder: Path,
        scratch_root: Path,
        branch: str,
        base: str | None,
        detail: WorktreeDetailRow,
        card: WorktreeCardRow | None,
    ) -> tuple[OrdinaryMutationRoot, WorktreeRow, Path]:
        """The checks before the lease, then the `creating` row that reserves a slot and the
        name, with its card link in the same write."""
        root = self.admit(workspace_id, policy_revision, root_physical_id)
        base_oid = self._base_oid(root.path, base)
        name = detail["name"]
        tree, scratch = folder / name, scratch_root / name
        try:
            if (
                not folder.is_absolute()
                or scratch_root != folder / ".scratch"
                or tree.parent != folder
            ):
                raise ProtectionError
            require_private_directory(folder)
            require_private_directory(scratch_root)
        except OSError, ProtectionError:
            raise WorktreeError("unavailable") from None
        try:
            used = self._store.worktree_name_used(workspace_id, name, str(tree))
        except StateError:
            raise WorktreeError("unavailable") from None
        if used or os.path.lexists(tree) or os.path.lexists(scratch):
            raise WorktreeError("name_taken")
        worktree_id = str(uuid.uuid4())
        stamp = now_iso()
        row: WorktreeRow = {
            "worktree_id": worktree_id,
            "workspace_id": workspace_id,
            "path": str(tree),
            "branch": branch,
            "base_oid": base_oid,
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        }
        try:
            self._store.insert_worktree(
                row, limit=MAX_WORKTREES, chat_limit=MAX_CHAT_WORKTREES, detail=detail, card=card
            )
        except StateError as exc:
            raise WorktreeError(
                {"capacity": "worktree_limit", "name_taken": "name_taken"}.get(
                    exc.code, "unavailable"
                )
            ) from None
        return root, row, scratch

    def _base_oid(self, root: Path, base: str | None) -> str:
        """The commit `base` names, or HEAD's without one, as a full object id."""
        with self._guarded(root):
            found = self._git.answer(
                root,
                "rev-parse",
                "--verify",
                "--quiet",
                f"{'HEAD' if base is None else base}^{{commit}}",
            )
        if found is None:
            raise WorktreeError("no_commits" if base is None else "ref_not_found")
        oid = found.strip()
        if not _OID.fullmatch(oid):
            raise WorktreeError("git_failed")
        return oid

    def _make_scratch(self, row: WorktreeRow, scratch: Path, made: list[Path]) -> None:
        """Under the lease: make the empty private scratch folder, recorded in `made`. Whatever
        sits at the scratch or tree path by now is `name_taken`."""
        if os.path.lexists(row["path"]):
            raise WorktreeError("name_taken")
        try:
            created = create_private_directory(scratch)
        except ProtectionError:
            with suppress(OSError):
                scratch.rmdir()  # made but not private; `mkdir` on an existing path never raises
            raise WorktreeError("unavailable") from None
        except OSError:
            raise WorktreeError("unavailable") from None
        if not created:
            raise WorktreeError("name_taken")
        made.append(scratch)

    def view(self, worktree_id: str) -> WorktreeView | None:
        """One row of any state, Bot copies included, with its detail; None for an unknown id."""
        row = self._store.get_worktree(worktree_id)
        if row is None:
            return None
        detail = self._store.worktree_details([worktree_id]).get(worktree_id)
        if detail is None:
            return None
        return self._view(row, detail, self._slugs(), self._store.worktree_cards([worktree_id]))

    def views(
        self, *, limit: int = 256, workspace_id: str | None = None
    ) -> tuple[list[WorktreeView], bool]:
        """The rows not yet `removed`, newest first, Bot copies left out, of one folder when
        given its id; the bool says rows past `limit` exist."""
        rows = [
            row
            for row in self._store.worktrees_in_states(("creating", "ready", "removing", "kept"))
            if workspace_id is None or row["workspace_id"] == workspace_id
        ]
        ids = [row["worktree_id"] for row in rows]
        details = self._store.worktree_details(ids)
        cards = self._store.worktree_cards(ids)
        slugs = self._slugs()
        rows.sort(key=lambda row: row["worktree_id"])
        rows.sort(key=lambda row: row["created_at"], reverse=True)  # stable: ties by id
        found = [
            self._view(row, details[row["worktree_id"]], slugs, cards)
            for row in rows
            if row["worktree_id"] in details and details[row["worktree_id"]]["origin"] != "bot"
        ]
        return found[:limit], len(found) > limit

    async def set_detail(
        self, worktree_id: str, *, purpose: str | None = None, pinned: bool | None = None
    ) -> WorktreeView:
        """Set a worktree's purpose, its pin or both (None leaves one as it is) and answer its
        view. Refuses `unknown_worktree`, `worktree_not_ready` (a `removed` row, also one removed
        between the check and the write), `bot_copy_root` (a Bot copy, by origin or by any
        binding) and `invalid_purpose` (`valid_purpose`), each before anything is written."""
        await asyncio.to_thread(self._target, worktree_id, ready=False)
        if purpose is not None and not valid_purpose(purpose):
            raise WorktreeError("invalid_purpose")
        try:
            await asyncio.to_thread(
                self._store.set_worktree_detail, worktree_id, purpose=purpose, pinned=pinned
            )
        except StateError as exc:
            raise WorktreeError(_DETAIL_REFUSED.get(exc.code, "unavailable")) from None
        found = await asyncio.to_thread(self.view, worktree_id)
        if found is None:
            raise WorktreeError("unknown_worktree")
        return found

    async def done(self, worktree_id: str) -> Decision:
        """Finish a worktree whose owner is done with it, whatever the cleanup setting says and
        without the idle window: removed when its work is proven merged (a gone folder is
        unregistered), else archived with its branch kept (`_sweep_row(..., finishing=True)`,
        with its own pull request index run, its guards and the whole-root lease). Answers the
        verdict it acted on. Refuses `unknown_worktree`, `worktree_not_ready` (any state but
        `ready`), `bot_copy_root`, and, leaving the tree, its scratch and its row as they are,
        every keep reason: `pinned`, `worktree_in_use` (`live`), `worktree_busy`,
        `trust_required` (`untrusted`), `git_settings_changed` (a folder whose Git settings no
        longer match its baseline reads as `unknown`, which no new try would change) and `unknown`
        (a row the app does not manage, or a state Git or the disk could not show), else the
        reason itself, `adopted`, `in_use` and `pr_open` among them."""
        row = await asyncio.to_thread(self._target, worktree_id, ready=True)
        folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
        decision = await self._sweep_row(row, folder, finishing=True, run=self._proof_run())
        if decision.action == "keep":
            if decision.reason == "unknown":  # read again: they may have changed since `folder`
                folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
                if folder.settings_changed:
                    raise WorktreeError("git_settings_changed")
            raise WorktreeError(_DONE_REFUSED.get(decision.reason, decision.reason))
        return decision

    async def finish_merged(self, worktree_id: str, prs: PrIndex) -> Decision:
        """Clean up after a merge the window just saw: `done`'s removal, asked of `prs` (an
        index that knows that merge) and Git's own proofs, but remove-only
        (`_sweep_row(..., remove_only=True)`). Work neither proves merged is kept with the
        reason `done` would archive it for (`dirty`, `unpushed`, `not_merged`), so nothing is
        archived and the branch stays. Every keep is answered, not raised; refuses only as
        `_target` does (`unknown_worktree`, `worktree_not_ready`, `bot_copy_root`,
        `unavailable`).

        A Kanban card's Bot copy (`SessionStore.is_card_copy`) is released first
        (`release_card_copy`), under a spawn block, and only while no run of its card is live
        and no process runs in it, else `card_busy` with nothing changed; then it is settled
        as a released copy, remove-only. Removed, its release finishes (`former`); kept, it
        stays released for the release round. A `former` card copy refuses `bot_copy_root`."""
        try:
            card = await asyncio.to_thread(self._store.is_card_copy, worktree_id)
        except StateError:
            raise WorktreeError("unavailable") from None
        if not card:
            row = await asyncio.to_thread(self._target, worktree_id, ready=True)
            folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
            return await self._sweep_row(
                row, folder, finishing=True, remove_only=True, run=_ProofRun(prs)
            )

        def release():  # -> (the row, the copy's binding once released; None when not ready)
            found = self._store.get_worktree(worktree_id)
            if found is None or found["state"] != "ready":
                return found, None
            # No card session can be live: the spawn block holds every start of this copy off
            # (`BotCode.resolve`) and no process ran in it when asked on the loop below.
            self._store.release_card_copy(worktree_id, live=lambda _session_id: False)
            return found, self._store.copy_states([worktree_id]).get(worktree_id)

        if worktree_id in self._removing:
            return Decision(worktree_id, "keep", "busy", None, None, None)
        self._removing.add(worktree_id)
        self._roots.block(worktree_id)
        try:
            if await self._roots.live_in(worktree_id) or self._in_use(worktree_id):
                raise WorktreeError("card_busy")
            try:
                row, copy = await asyncio.to_thread(release)
            except StateError as exc:
                raise WorktreeError(
                    "card_busy" if exc.code == "card_busy" else "unavailable"
                ) from None
        finally:
            self._roots.unblock(worktree_id)
            self._removing.discard(worktree_id)
        if row is None:
            raise WorktreeError("unknown_worktree")
        if row["state"] != "ready":
            raise WorktreeError("worktree_not_ready")
        if copy is None or copy["state"] != "released":
            raise WorktreeError("bot_copy_root")
        folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
        decision = await self._sweep_row(
            row, folder, "released", finishing=True, remove_only=True, run=_ProofRun(prs)
        )
        after = await asyncio.to_thread(self._store.get_worktree, worktree_id)
        if after is None or after["state"] == "removed":
            await asyncio.to_thread(self._finish_release, worktree_id)
        return decision

    def _target(self, worktree_id: str, *, ready: bool) -> WorktreeRow:
        """The row `set_detail` (any state but `removed`) or `done` (`ready` only) works on:
        `unknown_worktree`, `worktree_not_ready`, `bot_copy_root`, or `unavailable` when the
        store cannot be read. A row without its detail reads as unknown (fail closed)."""
        try:
            row = self._store.get_worktree(worktree_id)
            detail = self._store.worktree_details([worktree_id]).get(worktree_id)
            bound = worktree_id in self._store.copy_states([worktree_id])
        except StateError:
            raise WorktreeError("unavailable") from None
        if row is None or detail is None:
            raise WorktreeError("unknown_worktree")
        if (row["state"] != "ready") if ready else (row["state"] == "removed"):
            raise WorktreeError("worktree_not_ready")
        if detail["origin"] == "bot" or bound:
            raise WorktreeError("bot_copy_root")
        return row

    def _slugs(self) -> dict[str, str]:
        return {project["workspace_id"]: project["slug"] for project in self._store.list_projects()}

    def _view(
        self,
        row: WorktreeRow,
        detail: WorktreeDetailRow,
        slugs: dict[str, str],
        cards: dict[str, WorktreeCardRow],
    ) -> WorktreeView:
        path = Path(row["path"])
        link = cards.get(row["worktree_id"])
        homed = (
            path.parent != self._area
            and detail["origin"] != "adopted"
            and path.name == detail["name"]
        )
        return WorktreeView(
            worktree_id=row["worktree_id"],
            workspace_id=row["workspace_id"],
            project=slugs.get(row["workspace_id"]),
            name=detail["name"],
            path=row["path"],
            scratch=str(path.parent / ".scratch" / detail["name"]) if homed else None,
            branch=row["branch"],
            base_oid=row["base_oid"],
            state=row["state"],
            origin=detail["origin"],
            owner_session=detail["owner_session"],
            purpose=detail["purpose"],
            pinned=detail["pinned"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            card=None if link is None else CardLink(link["vault_id"], link["card_ref"]),
        )

    async def remove(
        self, worktree_id: str, policy_revision: int, root_physical_id: str
    ) -> Removal:
        row, root = await asyncio.to_thread(
            self._removal_target, worktree_id, policy_revision, root_physical_id
        )
        read = row["state"]
        if worktree_id in self._removing:
            raise WorktreeError("worktree_busy")
        # Blocked on the loop before `live_in`: a spawn that passed its blocked check earlier is
        # already live, as no await separates that check from the driver.
        self._removing.add(worktree_id)
        self._roots.block(worktree_id)
        try:
            if await self._roots.live_in(worktree_id) or self._in_use(worktree_id):
                raise WorktreeError("worktree_in_use")
            if sys.platform != "win32" and await asyncio.to_thread(
                has_process_inside, Path(row["path"])
            ):
                raise WorktreeError("worktree_in_use")
            try:
                await asyncio.to_thread(
                    self._store.update_worktree_state, worktree_id, read, "removing", now_iso()
                )
            except StateError as exc:
                code = "unknown_worktree" if exc.code == "not_found" else "worktree_busy"
                raise WorktreeError(code) from None
            entered = False
            try:
                async with self._lease(root):
                    entered = True
                    removal, trash = await asyncio.to_thread(self._settle_removal, root, row, read)
            except BaseException:
                if not entered:
                    await asyncio.to_thread(self._put_back, row, read)
                raise
        finally:
            self._roots.unblock(worktree_id)
            self._removing.discard(worktree_id)
        if trash is not None:
            self._delete_aside(trash, worktree_id)
        return removal

    def _delete_aside(self, trash: Path, worktree_id: str) -> asyncio.Future[bool]:
        """Start deleting the folder a settled removal renamed aside, and answer its end: a large
        tree takes minutes, so an answer does not wait for it, nor does a stop, which leaves the
        rest to the next launch (`_purge_trash`). The id stays in `_removing` until the end: no
        purge deletes the same folder meanwhile, and no removal of the row, restored by then,
        renames its tree to the name being deleted."""
        self._removing.add(worktree_id)
        deleting = in_daemon_thread(partial(_delete_trash, trash))
        self._deleting.add(deleting)

        def ended(_: asyncio.Future[bool]) -> None:
            self._deleting.discard(deleting)
            self._removing.discard(worktree_id)

        deleting.add_done_callback(ended)
        return deleting

    def _removal_target(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        states: tuple[str, ...] = ("ready", "kept"),
    ) -> tuple[WorktreeRow, OrdinaryMutationRoot]:
        """The row, in one of `states`, and its folder admitted at the caller's pinned
        revision."""
        row = self._store.get_worktree(worktree_id)
        if row is None:
            raise WorktreeError("unknown_worktree")
        if row["state"] not in states:
            raise WorktreeError("worktree_not_ready")
        try:
            self._git.repository(row["workspace_id"])
        except CodeError as exc:
            raise WorktreeError(exc.code) from None
        try:
            root = self._resolve_root(
                row["workspace_id"], policy_revision, root_physical_id, kind="code"
            )
        except MutationError as exc:
            raise WorktreeError(_RENAMED.get(exc.code, exc.code)) from None
        return row, root

    def _settle_removal(
        self, root: OrdinaryMutationRoot, row: WorktreeRow, read: str
    ) -> tuple[Removal, Path | None]:
        """Under the lease: keep a worktree with any change in the state `read` it had before
        this removal (a `kept` one, such as a half-restored tree, stays `kept`, so no sweep
        archives it over its archive), else let Git remove it. A refusal puts the row back the
        same way. Answers the removal and the folder to delete once the lease is released."""
        # POSIX can remove an open cwd. Recheck after the lease wait, before reading or
        # changing Git state, and keep the row's original state when a process entered meanwhile.
        if sys.platform != "win32" and has_process_inside(Path(row["path"])):
            self._put_back(row, read)
            raise WorktreeError("worktree_in_use")
        present = os.path.lexists(row["path"])
        try:
            with self._guarded(root.path, fresh=True):
                return self._settle_guarded_removal(root, row, read)
        except WorktreeError:
            # Once the tree is renamed aside only the write of `removed` can fail: the row stays
            # `removing`, so no purge takes the folder, and the launch settles it.
            if os.path.lexists(row["path"]) == present:
                self._put_back(row, read)
            raise

    def _settle_guarded_removal(
        self, root: OrdinaryMutationRoot, row: WorktreeRow, read: str
    ) -> tuple[Removal, Path | None]:
        """An adopted tree, which the app did not make, has its `status` pinned to the repository's
        own admin folder for it (`_adopted_pin`); one whose admin folder cannot be found is kept as
        it was (`unknown_state`), no Git run in it. Any other tree whose `.git` does not point back
        at this repository's admin folder for it (`_points_back`) is kept `git_refused` before any
        Git runs there. A present tree is renamed aside before Git unregisters it (`_remove_aside`),
        so Git deletes nothing in place, and a tree still whole at its path goes back to `read`:
        only one whose rename could not be undone, or whose `.git` does not point back, becomes
        `kept`. What Git's own clean check would see is read first, from
        Git's answers alone: `status` (`dirty`), then the work status does not show
        (`worktree_probe.git_keep`); a fact that cannot be read keeps the tree (`unknown_state`). A
        tree that may hold a protected workspace's folder, judged on its ignored and tracked paths
        (`_holds_protected`; an untracked one is already `dirty`), is kept `protected_inside`, so
        the owner can be told to move it out, and one with a repository in an ignored folder
        (`repository_in`, the only walk here) is kept `embedded_repo`. Then the checks Git skips for
        a renamed tree (`_git_would_refuse`), and a `.trash-<id>` that is still there keeps it
        (`trash_left`), nothing renamed. A gone tree is only unregistered, and kept `unpushed` while
        Git's record of it is all that names its commit (`_names_lone_commit`). Answers the removal
        and the folder to delete once the lease is released."""
        code_root = root.path
        tree = Path(row["path"])
        if tree.exists(follow_symlinks=False):
            # First: the status read stays last before the rename.
            self._drop_leftover_trash(row, code_root)
            for attempt in range(REMOVE_ATTEMPTS):  # a refused rename looks again from the start
                if attempt:
                    _pause(REMOVE_RETRY_S)
                options: tuple[str, ...] = ()
                with self._adopted_pin(code_root, row) as pin:
                    if pin == "no_admin":
                        return self._finish(row, read, "kept", "unknown_state", None), None
                    if pin == "unpinned" and not _points_back(code_root, tree):
                        _LOGGER.warning("worktree: git not run: the tree is not this repository's")
                        return self._finish(row, "kept", "kept", "git_refused", None), None
                    with self._guarded(tree) as found:
                        try:
                            staged = self._git.git(
                                tree, "ls-files", "-z", "--stage", timeout=LOOK_TIMEOUT_S
                            )
                            # Last before the rename: Git does not check a renamed tree is clean.
                            # Its ignored entries are read for the two checks of what lies inside.
                            raw, ignored = _split_ignored(
                                self._git.git(
                                    tree, "status", "--porcelain=v2", "-z", "--branch",
                                    "--untracked-files=normal", "--ignored=matching",
                                    timeout=LOOK_TIMEOUT_S,
                                )
                            )  # fmt: skip
                            changes = parse_status_v2(raw)
                            hidden = None
                            if not changes.entries:
                                hidden = git_keep(
                                    self._git, tree, code_root, detached=changes.detached
                                )
                        except Exception as exc:  # ValueError, RuntimeError, CodeError or
                            _git_failed("ls-files or status", exc)  # TimeoutExpired (TID251)
                            return self._finish(row, read, "kept", "unknown_state", None), None
                    if pin == "unpinned":  # a pin's options name the tree's admin folder
                        options = found  # a Bot copy's keep its programs off in Git's run too
                if changes.entries:
                    # Of a `kept` tree with an archive, the files not written yet read as deleted.
                    reason = "dirty"
                    if read == "kept" and self._archived(code_root, row):
                        reason = "has_archive"
                    return self._finish(row, read, "kept", reason, len(changes.entries)), None
                if hidden is not None:
                    return self._finish(row, read, "kept", hidden, None), None
                if self._holds_protected(root, tree, [*ignored, *_staged_paths(staged)]):
                    return self._finish(row, read, "kept", "protected_inside", None), None
                try:  # once: a retry follows within a second, and this can be a long walk
                    inside = [] if attempt else _paths_without_links(tree, ignored)
                    inner = repository_in(tree, inside)
                except OSError as exc:  # a folder not listed, or too many entries to look at
                    _LOGGER.warning("worktree: ignored folders not read (%s)", type(exc).__name__)
                    return self._finish(row, read, "kept", "unknown_state", None), None
                if inner is not None:
                    kept = self._finish(row, read, "kept", "embedded_repo", None)
                    return replace(kept, repository=inner), None
                if _git_would_refuse(code_root, tree, staged):
                    _LOGGER.warning(
                        "worktree: git worktree remove not run: Git would refuse the tree"
                    )
                    state = read if _points_back(code_root, tree) else "kept"
                    return self._finish(row, state, "kept", "git_refused", None), None
                moved, trash = self._remove_aside(code_root, row, options)
                if moved != "in_use":
                    break
            else:
                self._put_back(row, read)
                raise WorktreeError("worktree_in_use")
            if moved == "trash_left":  # nothing renamed: the row goes back as it was
                return self._finish(row, read, "kept", "trash_left", None), None
            if moved != "removed":  # `stuck`: its work is in the folder beside its path
                state = "kept" if moved == "stuck" else read
                return self._finish(row, state, "kept", "git_refused", None), None
            removal = self._finish(row, "removed", "removed", None, None)
            self._trash_scratch(row, trash)
            return removal, trash
        try:
            raw = self._git.output(code_root, "worktree", "list", "--porcelain", "-z")
            key = _listing_key(row["path"])
            entry = parse_worktree_list(raw).get(key)
            lone = entry is not None and self._names_lone_commit(
                code_root, entry, _heads(raw).get(key, "")
            )
        except (CodeError, ValueError, OSError) as exc:  # what Git's record names is not known
            _git_failed("worktree list or rev-list", exc)
            return self._finish(row, read, "kept", "unknown_state", None), None
        if lone:
            return self._finish(row, read, "kept", "unpushed", None), None
        if entry is not None:
            try:
                self._git.git(
                    code_root, "worktree", "remove", row["path"], timeout=REMOVE_TIMEOUT_S
                )
            except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
                _git_failed("worktree remove", exc)
                return self._finish(row, read, "kept", "git_refused", None), None
        # Else the folder is gone and its registration pruned: `worktree remove` would refuse.
        return self._finish(row, "removed", "removed", None, None), self._trash_scratch(row, None)

    def _archived(self, code_root: Path, row: WorktreeRow) -> bool:
        """Whether the row has an archive; one that cannot be read counts as there."""
        try:
            found = worktree_archive.list_archives(self._git, code_root)
        except worktree_archive.ArchiveError:
            return True  # logged there
        return any(archive.worktree_id == row["worktree_id"] for archive in found)

    def archived_ids(self, workspace_ids: set[str]) -> set[str]:
        """The ids of the worktrees with an archive in these folders, whatever their row's state;
        a folder that cannot be read answers none. Blocking."""
        found: set[str] = set()
        for workspace_id in workspace_ids:
            try:
                code_root = self._git.repository(workspace_id)
                with self._guarded(code_root):
                    listed = worktree_archive.list_archives(self._git, code_root)
            except CodeError, WorktreeError, worktree_archive.ArchiveError:
                continue
            found.update(archive.worktree_id for archive in listed)
        return found

    def _drop_leftover_trash(self, row: WorktreeRow, code_root: Path | None = None) -> None:
        """Before the tree's look, delete the `.trash-<id>` an earlier act left beside the present
        tree when its delete failed (a reclaim's, say), only where the next sweep's purge would
        delete it in any row state: a plain folder beside a tree in the private area or in a
        managed work-home folder (`_area_trash`, `_home_trash`). A removal that then keeps the
        tree (`dirty`, `git_refused`) has only done the purge's work early. Any other stays, and
        the rename refuses as before (`trash_left`). So does one that holds a renamed tree
        (`_holds_renamed_tree`), and, when `code_root` is given, the trash of a row with an
        archive ref there: the work may be only in that folder. With `code_root`, while the
        tree points back (`_points_back`), only a `.git` file holds it (`_holds_tree_pointer`),
        as the purge decides (`_holds_work`). This removal holds the id in `_removing`, so no
        purge races it."""
        tree = Path(row["path"])
        trash = tree.parent / f".trash-{row['worktree_id']}"
        if not (_plain_path(trash) and (tree.parent == self._area or self._standing(row)[0])):
            return
        if code_root is not None and _points_back(code_root, tree):
            if not _holds_tree_pointer(trash):
                _delete_trash(trash)
            return
        if _holds_renamed_tree(trash):
            return
        if code_root is not None and self._archived(code_root, row):
            return
        _delete_trash(trash)

    def _holds_protected(
        self, root: OrdinaryMutationRoot, tree: Path, paths: Iterable[str]
    ) -> bool:
        """Under the lease, before a tree is archived or renamed aside to be deleted: whether a
        protected workspace's folder (a vault moved inside it, say) may be in `tree`. The code
        folder is admitted again, for the protected folders' ids as they are now, and the folder
        walk (`refuse_protected_folders`) starts at the tree's own folder and judges every
        folder on the way to `paths` (relative, as Git lists the tree's untracked, ignored and
        tracked paths), except those that pass through a link or junction (`_paths_without_links`):
        deleting a tree never follows one, so what lies behind it is not in the tree. Git lists
        an ignored folder as one path, which the walk does not open, so a protected folder is
        also looked for by where the system now finds it (`protected_places`), under the tree.
        Where the system cannot say where a folder moved (it can only by file id, on Windows),
        that second look finds nothing, and a protected folder below an ignored folder is not
        seen. Any doubt is True: a protected folder, one the walk cannot judge, a changed
        admission or a tree that is no longer a plain local folder."""
        try:
            current = self._resolve_root(
                root.workspace_id, root.policy_revision, root.physical_id, kind="code"
            )
            if current != root:
                raise MutationError("workspace_changed")
            found = canonical_root(str(tree), deny=())
            refuse_protected_folders(
                replace(
                    current,
                    path=Path(found.display),
                    canonical_key=found.key,
                    physical_id=found.physical_id,
                ),
                _paths_without_links(tree, paths),
            )
            for place in self._workspaces.protected_places():
                key = place.current_key
                if key is not None and (key == found.key or _under(key, found.key)):
                    raise MutationError("ordinary_workspace_required")
        except MutationError as exc:
            _LOGGER.warning("worktree: kept a tree that may hold a protected folder (%s)", exc.code)
            return True
        except WorkspaceError, OSError:
            _LOGGER.warning("worktree: kept a tree that may hold a protected folder (unreadable)")
            return True
        return False

    @contextmanager
    def _adopted_pin(
        self, code_root: Path, row: WorktreeRow
    ) -> Iterator[Literal["unpinned", "pinned", "no_admin"]]:
        """For an adopted row, whose tree the app did not make: `pinned` while every Git
        command in the tree, on this thread inside this block, runs with the repository's own
        admin folder for it (`CodeGit.pinned`), or `no_admin` when that folder cannot be found
        (or the row's origin cannot be read), and then no Git may run there. Any other row is
        `unpinned`: the app made its tree."""
        worktree_id = row["worktree_id"]
        try:
            detail = self._store.worktree_details([worktree_id]).get(worktree_id)
        except StateError:
            yield "no_admin"
            return
        if detail is None or detail["origin"] != "adopted":  # an adopted row has its detail
            yield "unpinned"
            return
        tree = Path(row["path"])
        common = OutsideService(self._store, self._workspaces, self._git).common_dir(code_root)
        admin = None if common is None else admin_dir(common, tree)
        with ExitStack() as stack:
            if admin is not None:
                try:
                    stack.enter_context(self._git.pinned(tree, admin))
                except CodeError:  # not a linked worktree's folder naming the tree, or a Bot copy
                    admin = None
            yield "no_admin" if admin is None else "pinned"

    def _still_listed(self, code_root: Path, row: WorktreeRow) -> bool:
        """Whether Git lists the worktree; an unreadable listing or a path that cannot be
        resolved counts as listed."""
        try:
            listed = parse_worktree_list(
                self._git.git(code_root, "worktree", "list", "--porcelain", "-z")
            )
        except Exception as exc:  # ValueError, RuntimeError or TimeoutExpired (TID251)
            _git_failed("worktree list", exc)
            return True
        try:
            key = _listing_key(row["path"])
        except OSError as exc:
            _LOGGER.warning("worktree: path not resolved (%s)", type(exc).__name__)
            return True
        return key in listed

    def _finish(
        self,
        row: WorktreeRow,
        state: str,
        outcome: Literal["removed", "kept"],
        reason: RemovalReason | None,
        changes: int | None,
    ) -> Removal:
        """Settle a row this removal moved to `removing`. A kept tree changed in nothing this
        removal did, so its row keeps the `updated_at` it had before (`row`, read before the
        claim): its setup and its idle clock stand. Only a removed one is stamped now."""
        stamp = now_iso() if outcome == "removed" else row["updated_at"]
        try:
            self._store.update_worktree_state(row["worktree_id"], "removing", state, stamp)
        except StateError as exc:
            # The launch's recovery settles a row left in `removing`.
            _LOGGER.warning("worktree: removal not recorded (%s)", exc.code)
            raise WorktreeError("unavailable") from None
        worktree = Worktree.from_row({**row, "state": state, "updated_at": stamp})
        return Removal(worktree, outcome, reason, changes)

    def _put_back(self, row: WorktreeRow, state: str) -> None:
        """Put a row a removal or an act moved to `removing`, and then did not remove, back to
        `state` with the `updated_at` it had before the claim (`row`, read before it), so a
        refused or kept removal neither restarts its setup (`worktree_ready`) nor its idle
        clock."""
        try:
            self._store.update_worktree_state(
                row["worktree_id"], "removing", state, row["updated_at"]
            )
        except StateError as exc:
            _LOGGER.warning("worktree: refused removal not put back (%s)", exc.code)

    async def remove_outside(
        self,
        workspace_id: str,
        policy_revision: int,
        root_physical_id: str,
        path: str,
        *,
        head: str,
        ignored_count: int | None,
        unlock: bool = False,
    ) -> OutsideRemoval:
        """Remove the worktree Git lists at `path` that the app did not make, or forget it when
        its folder is gone, under the whole-root lease and on a fresh listing. `head` is the
        commit the caller's listing showed: any other HEAD now keeps the tree `changed`.
        `ignored_count` is the count of ignored entries that listing showed, None when it did not
        read them: a tree that now has more is kept `changed` before anything is archived or
        renamed, as is one whose ignored entries cannot be read again (`unknown_state`). A
        locked tree is kept `locked` unless `unlock`, which runs `worktree unlock` first and
        locks it again, with its reason, when the tree is kept after all.

        A present tree is recorded as a `removing` row of origin `adopted`
        (`SessionStore.insert_removal`), looked at in full (`worktree_probe.inspect`) and decided
        as a tree its owner is done with (`worktree_rules.decide`), every Git command in it
        pinned to its own admin folder (`CodeGit.pinned`); then the sweep's act
        (`_act_checked`): removed, with its local branch (a pushed one too), only when it is
        clean and proven merged (`merge_proof.prove`; the pull request index is fetched before
        the lease is taken and only read under it), kept `pr_open` while its pull request is
        open, else archived first with its branch kept, else kept; a tree Git would refuse in
        place (`_git_would_refuse`) is kept `unknown_state`, never renamed. The row is named
        `outside-<first 8 of its id>`, so it takes no name an adopt would derive. A removed or
        archived answer counts the ignored entries that went with the
        folder. A kept removal whose tree is still in place drops any archive it saved and its
        row (`_outside_settle`); otherwise its row goes, or stays `kept` once an archive was
        saved, never `ready`. A gone folder is forgotten (`_forget`) only while Git calls its
        record prunable and no row's folder holds that tree. Nothing is forced or pruned.

        Refuses, before anything is written: the repository's and the lease's own codes,
        `worktree_busy` (a removal of the path is under way), `not_listed`, `main_worktree`,
        `denied_location` (a registered folder, a tree under `.claude/worktrees`, one in or
        around a registration or the app's own folders), `already_managed` (a row of the app's,
        or a path any row ever held), `holds_base`, `detached_head` (a present tree with no
        branch, or a gone one whose HEAD no branch, tag or remote has), `invalid_branch`,
        `git_failed`, `unavailable`."""
        root, claim = await asyncio.to_thread(
            self._outside_claim, workspace_id, policy_revision, root_physical_id, path
        )
        if claim in self._removing:
            raise WorktreeError("worktree_busy")
        worktree_id = str(uuid.uuid4())  # the row a present tree's removal records
        # As in `remove`, on the loop: a second removal of the path is refused, the purge leaves
        # this row's trash, and no spawn starts in the row.
        self._removing.update((claim, worktree_id))
        self._roots.block(worktree_id)
        try:
            # The one pull request index run of this removal, fetched before the lease is taken
            # (it may wait for `gh`); under the lease the decision only reads its cache.
            prs = self._pr_index()
            await asyncio.to_thread(self._outside_fetch, root.path, path, prs)
            async with self._lease(root):
                removal, trash = await asyncio.to_thread(
                    self._outside_remove,
                    root,
                    path,
                    head,
                    ignored_count,
                    unlock,
                    worktree_id,
                    prs,
                )
        finally:
            self._roots.unblock(worktree_id)
            self._removing.difference_update((claim, worktree_id))
        if trash is not None:
            self._delete_aside(trash, worktree_id)
        return removal

    def _outside_claim(
        self, workspace_id: str, policy_revision: int, root_physical_id: str, path: str
    ) -> tuple[OrdinaryMutationRoot, str]:
        """The admitted folder, and the key a removal of `path` holds in `_removing`; a path
        that cannot be resolved is `not_listed`."""
        root = self.admit(workspace_id, policy_revision, root_physical_id)
        try:
            return root, f"outside:{_listing_key(path)}"
        except OSError, ValueError:
            raise WorktreeError("not_listed") from None

    def _outside_fetch(self, code_root: Path, path: str, prs: PrIndex) -> None:
        """Before the lease, on one thread: the index's fetch for the branch a fresh `worktree
        list` shows at `path`. Any failure, or a tree with no branch to ask about, fetches
        nothing, so the decision under the lease finds no answer and proves by Git alone."""
        try:
            with self._git.operation(code_root):
                raw = self._git.output(code_root, "worktree", "list", "--porcelain", "-z")
            entry = parse_worktree_list(raw).get(_listing_key(path))
        except CodeError, ValueError, OSError:
            return
        ref = entry.branch if entry is not None and not entry.prunable else None
        if ref is None or not ref.startswith(_HEADS) or not valid_branch(ref.removeprefix(_HEADS)):
            return
        try:
            prs.fetch(code_root, ref.removeprefix(_HEADS))
        except Exception as exc:  # the protocol never raises; one that does answers nothing
            _LOGGER.warning("worktree: pull requests not read (%s)", type(exc).__name__)

    def _outside_remove(
        self,
        root: OrdinaryMutationRoot,
        path: str,
        head: str,
        ignored_count: int | None,
        unlock: bool,
        worktree_id: str,
        prs: PrIndex,
    ) -> tuple[OutsideRemoval, Path | None]:
        """Under the lease, on one thread: the checks on a fresh listing, then the forget or
        the removal. Answers the outcome and the renamed-aside folder to delete after the
        lease. `prs` is only asked for what `_outside_fetch` cached."""
        code_root = root.path
        try:
            with self._guarded(code_root, fresh=True):
                found, listed, main = self._outside_listed(code_root, path)
                if not _OID.fullmatch(head) or listed != head:
                    return OutsideRemoval("kept", "changed"), None
                if found.entry.locked and not unlock:
                    return OutsideRemoval("kept", "locked"), None
                if found.kind == "missing":
                    return self._forget(code_root, found.entry, head), None
                return self._outside_act(
                    code_root, root.workspace_id, found, head, ignored_count, worktree_id, main,
                    prs, admitted=root,
                )  # fmt: skip
        except OSError, StateError:
            raise WorktreeError("unavailable") from None

    def _outside_listed(self, code_root: Path, path: str) -> tuple[OutsideEntry, str, str | None]:
        """The fresh listing's entry of `path`, an `outside` tree or a gone one that no guard
        holds, as `OutsideService.list` classifies and guards it, with the HEAD Git lists for
        it and the main checkout's branch ref; else the refusal saying why not."""
        outside = OutsideService(self._store, self._workspaces, self._git)
        try:
            raw = self._git.output(code_root, "worktree", "list", "--porcelain", "-z")
            listing = parse_worktree_list(raw)
            remote_heads = outside._remote_heads(code_root)
        except (CodeError, ValueError) as exc:
            raise _git_failed("worktree list", exc) from None
        registered = {each.root.key for each in self._workspaces.list(kind=None)}
        rows = classify(
            listing,
            registered=registered,
            managed=[
                _listing_key(row["path"])
                for row in self._store.worktrees_in_states(
                    ("creating", "ready", "removing", "kept")
                )
            ],
            exists=_exists,
        )
        key = _listing_key(path)
        found = next((each for each in rows if each.key == key), None)
        if found is None:
            raise WorktreeError("not_listed")
        if found.kind not in ("outside", "missing"):
            raise WorktreeError(_ADOPT_KIND_REFUSED[found.kind])
        bases = base_names(rows[0].entry.branch, remote_heads)
        protected, exact = outside._protected(registered)
        refused = guard(found, protected_keys=protected, base_names=bases, exact_keys=exact)
        if refused is not None:
            raise WorktreeError(_ADOPT_GUARD_REFUSED.get(refused, "denied_location"))
        return found, _heads(raw).get(found.key, ""), rows[0].entry.branch

    def _outside_act(
        self,
        code_root: Path,
        workspace_id: str,
        found: OutsideEntry,
        head: str,
        ignored_count: int | None,
        worktree_id: str,
        main: str | None,
        prs: PrIndex,
        *,
        admitted: OrdinaryMutationRoot,
    ) -> tuple[OutsideRemoval, Path | None]:
        """A present tree: the checks that need no row, then its `removing` row, the unlock,
        the full look and the act, all pinned to its admin folder on this thread. `admitted` is
        the code folder's admission, for the act's protected-folder check."""
        entry = found.entry
        tree = Path(entry.path)
        ref = entry.branch or ""
        branch = ref.removeprefix(_HEADS)
        if not ref.startswith(_HEADS) or not valid_branch(branch):
            raise WorktreeError("invalid_branch")
        if self._recorded(found.key, tree):
            raise WorktreeError("already_managed")
        common = OutsideService(self._store, self._workspaces, self._git).common_dir(code_root)
        admin = None if common is None else admin_dir(common, tree)
        if admin is None:  # no folder of Git's own to run in: no action
            return OutsideRemoval("kept", "unknown_state"), None
        if has_process_inside(tree):  # POSIX; on Windows the rename refuses instead
            return OutsideRemoval("kept", "in_use"), None
        stamp = now_iso()
        row: WorktreeRow = {
            "worktree_id": worktree_id,
            "workspace_id": workspace_id,
            "path": str(tree),
            "branch": branch,
            "base_oid": head,
            "state": "removing",
            "created_at": stamp,
            "updated_at": stamp,
        }
        self._outside_insert(row)
        relock = entry.lock_reason if entry.locked else None
        trash: Path | None = None
        ignored: int | None = None
        try:
            if relock is not None and not self._set_lock(code_root, row["path"], None):
                relock = None  # still locked
                decision = Decision(worktree_id, "keep", "git_refused", None, None, None)
            else:
                decision, trash, ignored = self._outside_decide(
                    code_root, row, tree, admin, ignored_count, main, prs, admitted=admitted
                )
        except BaseException:
            self._outside_settle(code_root, row, relock)
            raise
        if decision.action == "keep":
            self._outside_settle(code_root, row, relock)
            return OutsideRemoval("kept", _OUTSIDE_KEPT.get(decision.reason, "unknown")), None
        outcome = "archived" if decision.action == "archive" else "removed"
        return OutsideRemoval(outcome, None, ignored), trash

    def _outside_decide(
        self,
        code_root: Path,
        row: WorktreeRow,
        tree: Path,
        admin: Path,
        listed: int | None,
        main: str | None,
        prs: PrIndex,
        *,
        admitted: OrdinaryMutationRoot,
    ) -> tuple[Decision, Path | None, int | None]:
        """Inside the pin: the full look, the verdict of a tree its owner is done with, the
        count of ignored entries that would go with the folder (None when unreadable), and the
        sweep's act on it, leaving a kept row `removing`. A pin or settings refusal is
        `unknown`. With a `listed` count, the act waits on that count: more ignored entries now
        keep the tree `changed`, an unreadable count `unknown`.

        Only a verdict a proof can change (`PROOF_REASONS`) is decided again with the tree's
        merge proof (`merge_proof.prove`, at the code folder, answering from `prs`'s cache
        alone): a tree with changes is asked only about its pull request, so with no proof a
        clean tree is archived, its branch kept."""
        try:
            with self._git.pinned(tree, admin):
                facts = inspect(self._git, tree)

                def verdict(proof: Proof | None = None) -> Decision:
                    return decide(
                        row["worktree_id"],
                        row["branch"],
                        in_area=True,
                        trusted=True,
                        live=False,
                        locked=False,
                        present=True,
                        facts=facts,
                        now=self._now(),
                        finishing=True,
                        proof=proof,
                    )

                decision = verdict()
                proof: Proof | None = None
                if decision.reason in PROOF_REASONS and facts.head is not None:
                    bases = candidate_bases(self._git, code_root, main, None)
                    if facts.changes > 0:
                        bases = Bases(bases.names)
                    proof = prove(
                        self._git,
                        code_root,
                        branch=row["branch"],
                        head=facts.head,
                        bases=bases,
                        pr=prs,
                        unpushed=facts.unpushed,
                    )
                    decision = verdict(proof)
                if decision.action == "keep":
                    return decision, None, None
                try:
                    ignored: int | None = len(read_status(self._git, tree)[1])
                except ValueError:
                    ignored = None
                except CodeError as exc:
                    if exc.code == "git_settings_changed":
                        raise
                    ignored = None
                if listed is not None and (ignored is None or ignored > listed):
                    why = "unknown" if ignored is None else "changed"
                    keep = Decision(row["worktree_id"], "keep", why, None, None, None)
                    return keep, None, ignored
                archive = decision.action == "archive"
                decision, trash = self._act_checked(
                    code_root, row, decision, facts, archive, back=None, proof=proof,
                    admitted=admitted,
                )  # fmt: skip
                return decision, trash, ignored
        except CodeError as exc:
            _LOGGER.warning("worktree: outside removal kept a tree (%s)", exc.code)
            return Decision(row["worktree_id"], "keep", "unknown", None, None, None), None, None

    def _outside_insert(self, row: WorktreeRow) -> None:
        """The `removing` row of origin `adopted`, named `outside-<first 8 of its id>` (a name no
        adopt derives from a branch, so a removal never takes one); `already_managed` when the
        store refuses the path, `name_taken` when it refuses that name."""
        detail: WorktreeDetailRow = {
            "name": _removal_name(row["worktree_id"]),
            "origin": "adopted",
            "owner_session": None,
            "purpose": "",
            "pinned": False,
        }
        try:
            self._store.insert_removal(row, detail)
        except StateError as exc:
            if exc.code == "name_taken":
                raise WorktreeError("name_taken") from None
            raise WorktreeError(
                "already_managed" if exc.code == "invalid_input" else "unavailable"
            ) from None

    def _outside_settle(self, code_root: Path, row: WorktreeRow, relock: str | None) -> None:
        """A kept removal. While nothing was renamed and Git lists the tree at its path, the
        archive this removal saved, if any, is dropped (only while its ref names the commit read
        here) and the `removing` row goes, so the tree is an outside tree again. Otherwise the row
        goes when no archive was saved, else becomes `kept` (an archive that cannot be read or
        dropped counts as saved), so an archive that may be the only copy of the work stays
        restorable and the tree is never a chat root; a row a step already moved on stays. A
        tree this removal unlocked is locked again with `relock`, its reason."""
        worktree_id = row["worktree_id"]
        ref = f"{worktree_archive.PREFIX}{worktree_id}"
        try:
            found = self._git.answer(code_root, "rev-parse", "--verify", "--quiet", ref)
            saved = None if found is None else found.strip()
            if saved is not None and self._in_place(code_root, row):
                worktree_archive.drop(self._git, code_root, ref, saved)
                saved = None
        except CodeError, ValueError, worktree_archive.ArchiveError:
            saved = ""
        try:
            if saved is not None:
                self._store.update_worktree_state(worktree_id, "removing", "kept", now_iso())
            else:
                self._store.delete_worktree(worktree_id, expected_state="removing")
        except StateError as exc:  # the launch's recovery settles a row left `removing`
            _LOGGER.warning("worktree: kept removal not recorded (%s)", exc.code)
        if relock is not None:
            self._set_lock(code_root, row["path"], relock)

    def _drop_archive(self, code_root: Path, row: WorktreeRow, oid: str) -> bool:
        """Delete the archive ref of the row's removal only while it names `oid`; False when it
        could not be deleted."""
        try:
            worktree_archive.drop(
                self._git, code_root, f"{worktree_archive.PREFIX}{row['worktree_id']}", oid
            )
        except CodeError, ValueError, worktree_archive.ArchiveError:
            return False
        return True

    def _in_place(self, code_root: Path, row: WorktreeRow) -> bool:
        """Whether a removal of the row renamed nothing: its tree a plain folder at its path,
        no `.trash-<worktree_id>` beside it, and Git still listing it there."""
        tree = Path(row["path"])
        if not _plain_path(tree) or os.path.lexists(tree.parent / f".trash-{row['worktree_id']}"):
            return False
        try:
            listed = parse_worktree_list(
                self._git.output(code_root, "worktree", "list", "--porcelain", "-z")
            )
            entry = listed.get(_listing_key(row["path"]))
        except CodeError, ValueError, OSError:  # unread: as if renamed, so nothing is dropped
            return False
        return entry is not None and not entry.prunable

    def _set_lock(self, code_root: Path, path: str, reason: str | None) -> bool:
        """`git worktree unlock` (`reason` None) or `lock`, with `reason` unless it is empty;
        False when Git refused."""
        args: tuple[str, ...] = ("unlock",)
        if reason is not None:
            args = ("lock", f"--reason={reason}") if reason else ("lock",)
        try:
            with hooks_off(WorktreeError("unavailable")) as hooks:
                self._git.git(code_root, *hooks, "worktree", *args, path)
        except Exception as exc:  # RuntimeError, TimeoutExpired (TID251) or `hooks_off`'s
            _git_failed(f"worktree {args[0]}", exc)
            return False
        return True

    def _forget(self, code_root: Path, entry: WorktreeEntry, head: str) -> OutsideRemoval:
        """A tree whose folder is gone: drop Git's record of that one worktree with a plain
        `worktree remove` (no prune), its branch kept. A detached HEAD that no branch, tag or
        remote has is refused `detached_head`: that record is all that keeps it. The record
        stays (`_forget_held`) unless Git itself calls it prunable and no folder the app knows
        holds the tree. A tree this unlocked is locked again when the record stays."""
        if os.path.lexists(entry.path):
            return OutsideRemoval("kept", "changed")
        try:
            lone = self._names_lone_commit(code_root, entry, head)
        except CodeError, ValueError:
            return OutsideRemoval("kept", "unknown_state")
        if lone:
            raise WorktreeError("detached_head")
        if entry.locked and not self._set_lock(code_root, entry.path, None):
            return OutsideRemoval("kept", "git_refused")
        held = self._forget_held(code_root, entry)
        if held is not None:
            if entry.locked:
                self._set_lock(code_root, entry.path, entry.lock_reason)
            return OutsideRemoval("kept", held)
        try:
            with hooks_off(WorktreeError("unavailable")) as hooks:
                self._git.git(
                    code_root, *hooks, "worktree", "remove", entry.path, timeout=REMOVE_TIMEOUT_S
                )
        except Exception as exc:  # RuntimeError, TimeoutExpired (TID251) or `hooks_off`'s
            _git_failed("worktree remove", exc)
            if entry.locked:
                self._set_lock(code_root, entry.path, entry.lock_reason)
            return OutsideRemoval("kept", "git_refused")
        return OutsideRemoval("forgotten")

    def _names_lone_commit(self, code_root: Path, entry: WorktreeEntry, head: str) -> bool:
        """Whether Git's record of a worktree is all that names its HEAD: detached at a commit no
        branch, tag or remote has. `CodeError` or `ValueError` when Git does not say."""
        if not entry.detached and entry.branch is not None:
            return False
        raw = self._git.output(
            code_root, "rev-list", "--count", head, "--not", "--branches", "--tags", "--remotes"
        )
        return _count(raw) > 0

    def _forget_held(self, code_root: Path, entry: WorktreeEntry) -> OutsideReason | None:
        """Why Git's record of the gone tree `entry` stays, None when it may go: `changed` unless
        a fresh listing (read after any unlock: Git calls no locked tree prunable) marks it
        prunable, and `changed` when a row's recorded path holds a `.git` file naming its admin
        folder: a move Git renamed but was stopped before rewriting that folder's `gitdir`, so
        the record is the live tree's. `unknown_state` when the listing or the admin folder
        cannot be read."""
        try:
            listed = parse_worktree_list(
                self._git.output(code_root, "worktree", "list", "--porcelain", "-z")
            )
        except CodeError as exc:
            if exc.code == "git_settings_changed":
                raise
            return "unknown_state"
        except ValueError:
            return "unknown_state"
        fresh = listed.get(root_key(entry.path))
        if fresh is None or not fresh.prunable:
            return "changed"
        common = OutsideService(self._store, self._workspaces, self._git).common_dir(code_root)
        admin = None if common is None else admin_dir(common, Path(entry.path))
        if admin is None:
            return "unknown_state"
        rows = self._store.worktrees_in_states(("creating", "ready", "removing", "kept"))
        if any(points_at(Path(row["path"]), admin) for row in rows):
            return "changed"
        return None

    async def recover(self) -> None:
        """Settle rows a crash left in `creating` or `removing`, deleting or moving nothing on
        disk but the empty scratch folder of a work-home `creating` row it deletes, Git's
        admin folder for a missing path that `git worktree remove` unregisters, and a tree Git
        had not finished making (`_reconcile`).
        The launch awaits this, so it releases no Bot copy: a release may wait on `gh` for a
        pull request, and the first sweep, started right after it, releases copies first. Logs,
        never raises."""
        try:
            await asyncio.to_thread(self._recover)
        except Exception as exc:
            _LOGGER.warning("worktree: recovery failed (%s)", type(exc).__name__)

    def _recover(self) -> None:
        groups: dict[str, list[WorktreeRow]] = {}
        for row in self._store.worktrees_in_states(("creating", "removing")):
            groups.setdefault(row["workspace_id"], []).append(row)
        for workspace_id, group in groups.items():
            try:
                code_root = self._git.repository(workspace_id)
                with self._git.operation(code_root):
                    self._recover_folder(code_root, group)
            except CodeError as exc:  # untrusted, not a repository, or its settings changed
                _LOGGER.warning("worktree: recovery skipped a folder (%s)", exc.code)

    def _recover_folder(self, code_root: Path, group: list[WorktreeRow]) -> None:
        try:
            listed = parse_worktree_list(
                self._git.git(code_root, "worktree", "list", "--porcelain", "-z")
            )
        except Exception as exc:  # ValueError, RuntimeError or TimeoutExpired (TID251)
            _git_failed("worktree list", exc)
            return
        try:
            archived = {
                archive.worktree_id: archive.oid
                for archive in worktree_archive.list_archives(self._git, code_root)
            }
        except worktree_archive.ArchiveError:
            return
        for row in group:
            try:
                key = _listing_key(row["path"])
            except OSError as exc:
                _LOGGER.warning("worktree: recovery skipped a row (%s)", type(exc).__name__)
                continue
            self._reconcile(code_root, row, listed.get(key), archived.get(row["worktree_id"]))

    def _reconcile(
        self, code_root: Path, row: WorktreeRow, entry: WorktreeEntry | None, archive: str | None
    ) -> None:
        """Settle one row a crash left `creating` or `removing`. `archive` is the commit its
        archive ref names, None without one. A row whose tree is gone from its path but that has
        an archive was cut short after its tree was renamed aside, or before its restore made
        one, so its work is in the archive: a path Git still lists is unregistered
        (`_unregister_missing`) and the row settles `removed`, its archive listed for restore; one
        Git keeps listing stays `kept`, and the purge leaves its renamed tree (`_purge_trash`).

        A `removing` row whose tree is whole at its path was cut short before the rename: the row
        is `ready` again, or, of an outside removal, goes. An archive is dropped first, only while
        the tree still holds all of it (`worktree_archive.matches`): a Remove of a half-restored
        tree leaves the same signs, and there the archive is the only copy of the work.

        A `creating` row whose tree Git had not finished making (`_half_made`) is undone as a
        create that ran out of time. An adopted tree is its owner's, so never that one."""
        path = Path(row["path"])
        present = path.exists(follow_symlinks=False)
        try:
            if (
                row["state"] == "creating"
                and present
                and _half_made(entry)
                and not self._adopted(row["worktree_id"])
            ):
                if archive is None:
                    scratch = self._home_scratch(row)  # read while the row's detail still exists
                    self._settle_failed_add(code_root, row)
                    if self._store.get_worktree(row["worktree_id"]) is None:
                        _drop_empty_scratch(scratch)  # else the name reads as used before
                    return
                state = "removed" if self._drop_half_made(code_root, row) else "kept"
            elif row["state"] == "creating" and present and archive is not None:
                # A restore cut short: never `ready`, so no sweep archives a half-restored tree
                # over the archive. The archive is not listed for restore until a Remove settles
                # the row, which names it (`has_archive`).
                state = "kept"
            elif not present and archive is not None:
                unregistered = entry is None or self._unregister_missing(code_root, row)
                state = "removed" if unregistered else "kept"
            elif row["state"] == "creating" and entry is None and not present:
                scratch = self._home_scratch(row)  # read while the row's detail still exists
                self._store.delete_worktree(row["worktree_id"], expected_state="creating")
                _drop_empty_scratch(scratch)
                return
            elif row["state"] == "creating" and present and entry is not None and not entry.locked:
                state = "ready"
            elif (
                row["state"] == "removing"
                and present
                and entry is not None
                and not entry.prunable
                and not _half_made(entry)
                and not os.path.lexists(path.parent / f".trash-{row['worktree_id']}")
                and (
                    (outside := self._outside_removal(row["worktree_id"]))
                    or _points_back(code_root, path)
                )
            ):
                # An archive goes only while its ref still names the commit listed
                # (`_outside_settle`'s rule); one that stays keeps the row `kept`.
                if archive is not None and not (
                    self._in_place(code_root, row)
                    and self._matches(code_root, row, archive)
                    and self._drop_archive(code_root, row, archive)
                ):
                    state = "kept"
                elif outside:
                    self._store.delete_worktree(row["worktree_id"], expected_state="removing")
                    return
                else:
                    state = "ready"
            elif entry is not None or present:
                state = "kept"
            else:
                state = "removed"
            self._store.update_worktree_state(row["worktree_id"], row["state"], state, now_iso())
        except StateError as exc:
            _LOGGER.warning("worktree: recovery skipped a row (%s)", exc.code)

    def _matches(self, code_root: Path, row: WorktreeRow, archive: str) -> bool:
        """Whether the row's tree still holds all the work of its `archive`; any doubt is
        False."""
        tree = Path(row["path"])
        with self._adopted_pin(code_root, row) as pin:
            if pin == "no_admin" or (pin == "unpinned" and not _points_back(code_root, tree)):
                return False
            try:
                return worktree_archive.matches(self._git, tree, archive)
            except CodeError, worktree_archive.ArchiveError:
                return False

    def cleanup_enabled(self) -> bool:
        return self._enabled()

    async def plan(
        self,
        workspace_id: str | None = None,
        *,
        abandoned: Callable[[], Awaitable[bool]] | None = None,
    ) -> list[Decision]:
        """Every `ready` row's cleanup verdict, scoped to one folder's rows when given its id.
        Read-only: no lease, rename, ref or row write (the tree proof's `merge-tree` may add Git
        objects), or Git call outside an admitted folder. Past `PLAN_DEADLINE_S` seconds, every
        row not yet reached answers `keep unknown` without being inspected, so one more row
        still fits under the caller's own timeout; one pull request index run serves every row,
        and a row's fetch starts only while a wait for `gh` still fits before that deadline.
        Each verdict tells whether the work is merged, a kept row's too.
        `abandoned`, asked before each row, ends the read of a caller that has left."""
        if workspace_id is not None:
            try:
                await asyncio.to_thread(self._git.repository, workspace_id)
            except CodeError as exc:
                raise WorktreeError(exc.code) from None
        rows = await asyncio.to_thread(self._store.worktrees_in_states, ("ready",))
        ready = [  # newest first
            row
            for row in reversed(rows)
            if workspace_id is None or row["workspace_id"] == workspace_id
        ]
        copies = await self._copy_states(ready)
        folders: dict[str, _Folder] = {}
        decisions: list[Decision] = []
        start = time.monotonic()
        run = self._proof_run(start + PLAN_DEADLINE_S)
        for row in ready:
            if abandoned is not None and await abandoned():
                break
            if time.monotonic() - start > PLAN_DEADLINE_S:
                decisions.append(Decision(row["worktree_id"], "keep", "unknown", None, None, None))
                continue
            folder = folders.get(row["workspace_id"])
            if folder is None:
                folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
                folders[row["workspace_id"]] = folder
            copy = copies.get(row["worktree_id"])
            decision, _facts, _proof = await self._decide_row(row, folder, copy, run=run, tell=True)
            decisions.append(decision)
        return decisions

    def _proof_run(self, deadline: float | None = None) -> _ProofRun:
        return _ProofRun(self._pr_index(), deadline)

    async def _copy_states(
        self, rows: list[WorktreeRow]
    ) -> dict[str, Literal["bound", "released"]]:
        """The Bot-copy binding state of each of `rows` bound or pending release; a `former`
        copy's tree, released before and restored since, is the user's to keep or sweep."""
        found = await asyncio.to_thread(
            self._store.copy_states, [row["worktree_id"] for row in rows]
        )
        return {
            worktree_id: state
            for worktree_id, copy in found.items()
            if (state := copy["state"]) != "former"
        }

    def _load_folder(self, workspace_id: str) -> _Folder:
        """This row's folder, admitted fresh from its current registration (a dry run has no
        caller-pinned revision to check against), then one `worktree list` for the whole
        folder. Either failure is reported through the returned `_Folder`, never raised."""
        try:
            workspace = self._workspaces.get(workspace_id, kind="code")
            root = self._resolve_root(
                workspace_id,
                workspace.policy_revision,
                workspace.root.physical_id,
                kind="code",
            )
        except WorkspaceError, MutationError:
            return _Folder(trusted=False, listing=None)
        try:
            with self._git.operation(root.path):
                try:
                    listing = parse_worktree_list(
                        self._git.git(root.path, "worktree", "list", "--porcelain", "-z")
                    )
                except Exception as exc:  # ValueError, RuntimeError or TimeoutExpired (TID251)
                    _git_failed("worktree list", exc)
                    listing = None
        except CodeError as exc:  # its settings changed: every row unknown, nothing acted on
            _LOGGER.warning("worktree: skipped a folder (%s)", exc.code)
            return _Folder(
                trusted=True, listing=None, settings_changed=exc.code == "git_settings_changed"
            )
        return _Folder(trusted=True, listing=listing, root=root)

    def _kind(
        self, row: WorktreeRow, detail: WorktreeDetailRow | None, slugs: dict[str, str]
    ) -> Literal["area", "home"] | None:
        """How the app manages a row, from the store alone: `area` for a tree in the private
        area, `home` for one in its project's work-home folder (the tree is named as its row and
        its folder as the project's slug), None for any other row, an adopted one included and
        one without its detail."""
        if detail is None or detail["origin"] == "adopted":
            return None
        path = Path(row["path"])
        if path.parent == self._area:
            return "area"
        if path.name == detail["name"] and path.parent.name == slugs.get(row["workspace_id"]):
            return "home"
        return None

    def _classify(self, row: WorktreeRow) -> tuple[Literal["area", "home"] | None, bool]:
        """`_kind` of one row, and whether its owner pinned it; a store failure is None."""
        worktree_id = row["worktree_id"]
        try:
            detail = self._store.worktree_details([worktree_id]).get(worktree_id)
            slugs = self._slugs()
        except StateError:
            return None, False
        return self._kind(row, detail, slugs), detail is not None and detail["pinned"]

    def _standing(self, row: WorktreeRow) -> tuple[bool, bool]:
        """Whether the sweep manages the row, and whether it is pinned. A work-home tree counts
        only while its project folder is a private folder, so a folder swapped for a link keeps
        its trees as they are."""
        kind, pinned = self._classify(row)
        if kind == "home" and not _private_folder(Path(row["path"]).parent):
            return False, pinned
        return kind is not None, pinned

    def _home_scratch(self, row: WorktreeRow) -> Path | None:
        """The scratch folder of a work-home tree the sweep manages, None for any other row."""
        path = Path(row["path"])
        if path.parent == self._area or not self._standing(row)[0]:
            return None
        return path.parent / SCRATCH_DIR / path.name

    async def _decide_row(
        self,
        row: WorktreeRow,
        folder: _Folder,
        copy: Literal["bound", "released"] | None = None,
        *,
        finishing: bool = False,
        run: _ProofRun,
        prove: bool = True,
        tell: bool = False,
    ) -> tuple[Decision, Facts | None, Proof | None]:
        """One row's cleanup verdict: the cheap checks first, `worktree_probe.inspect` in a
        thread only when the decision order still needs it, and not at all for an `adopted` row,
        one the app does not manage or one its owner pinned, nor for a present tree whose `.git`
        does not point back at this repository's admin folder for it (`_points_back`): no Git runs
        there, so
        nothing another repository planted at the path runs, and it reads `unknown`. A gone
        folder that Git still lists
        on a detached HEAD or on another branch than the row's keeps `branch_changed`: that
        HEAD and its reflog live only in the registration `missing` would remove, and it keeps
        that reason inside its idle window too. A gone folder's idle clock is the row's
        `updated_at` (unparsable: `unknown`). `copy` is the row's Bot-copy binding state and
        `finishing` says its owner is done with it (`worktree_rules.decide`). Only a verdict a
        proof can change (`PROOF_REASONS`, and `recent` for a tree without changes at another
        commit than it was made at) is decided again with the row's merge proof (`_proof`), so
        another kept row costs no `gh` call; that proof is answered too (None when none was
        asked), for the act's branch deletion. With `tell` (the dry run) every row is asked for
        its proof, so its verdict can say whether it is merged: a row whose tree was not looked at
        by its branch's commit, read at the code folder. Without `prove` (Reclaim) the first verdict
        is answered as it is: no proof, so `run`'s pull request index is never fetched. Shared
        by `plan`, the acting sweep and Reclaim, so it never leases, renames or writes refs."""
        worktree_id = row["worktree_id"]
        if await asyncio.to_thread(self._adopted, worktree_id):
            decision = Decision(worktree_id, "keep", "adopted", None, None, None)
            head = await self._branch_head(row, folder, run) if tell else None
            if head is None:
                return decision, None, None
            # Adopted at `base_oid`, maybe long after its work was done: not where it was made.
            proof = await self._proof(row, folder, head, None, run, made_at=None)
            return _told(decision, proof), None, None
        path = Path(row["path"])
        managed, pinned = await asyncio.to_thread(self._standing, row)
        probe = managed and not pinned
        live = locked = present = False
        entry: WorktreeEntry | None = None
        facts: Facts | None = None
        if probe and folder.trusted and folder.listing is not None:
            live = await self._roots.live_in(worktree_id) or self._in_use(worktree_id)
            if not live and copy != "bound":
                resolved, entry = self._listed(folder.listing, path)
                locked = entry is not None and entry.locked
                if not resolved:
                    present = True  # the path did not resolve: stop here, so `decide` reads unknown
                elif not locked:
                    present = path.exists(follow_symlinks=False)
                    root = folder.root
                    if present and (
                        root is None or not await asyncio.to_thread(_points_back, root.path, path)
                    ):  # no Git in a tree that is not this repository's: `decide` reads unknown
                        _LOGGER.warning("worktree: skipped a row (not_this_repository)")
                    elif present:
                        try:
                            facts = await asyncio.to_thread(inspect, self._git, path)
                        except CodeError as exc:  # its settings changed: `decide` reads unknown
                            _LOGGER.warning("worktree: skipped a row (%s)", exc.code)
        elif probe and folder.trusted:
            present = True  # the listing failed: stop here, so `decide` reads it as unknown
        now = self._now()
        try:  # a gone folder's idle clock: the row's last change
            changed: datetime | None = datetime.fromisoformat(row["updated_at"])
        except ValueError:
            changed = None

        def verdict(proof: Proof | None = None) -> Decision:
            return decide(
                worktree_id,
                row["branch"],
                in_area=managed,
                trusted=folder.trusted,
                live=live,
                locked=locked,
                present=present,
                facts=facts,
                now=now,
                copy=copy,
                pinned=pinned,
                finishing=finishing,
                proof=proof,
                changed=changed,
            )

        decision = verdict()
        if (
            not present
            and decision.reason in ("missing", "recent")
            and entry is not None
            and (entry.detached or entry.branch != f"refs/heads/{row['branch']}")
        ):
            decision = Decision(worktree_id, "keep", "branch_changed", None, None, None)
        # Only a proof makes these a verdict; `recent` it can only end early.
        needed = decision.reason in PROOF_REASONS
        head: str | None = None
        unpushed: int | None = None
        if not prove:
            pass
        elif facts is None:
            if tell:
                head = await self._branch_head(row, folder, run)
        elif facts.branch == row["branch"]:
            head, unpushed = facts.head, facts.unpushed
        if head is None:
            return decision, facts, None
        made_at = row["base_oid"]
        if head == made_at and not needed:
            return replace(decision, merged=False), facts, None
        wanted = decision.reason == "recent" and facts is not None and facts.changes == 0
        if not (needed or wanted or tell):
            return decision, facts, None
        proof = await self._proof(row, folder, head, unpushed, run, made_at=made_at)
        if needed and proof is None:
            return replace(decision, action="keep", reason="unknown"), facts, None
        if proof is not None and (needed or wanted):
            decision = verdict(proof)
        return _told(decision, proof), facts, proof

    async def _branch_head(self, row: WorktreeRow, folder: _Folder, run: _ProofRun) -> str | None:
        """The commit of the row's branch, read at the code folder and never in the tree; None
        when Git lists the tree on another branch or a detached HEAD, or cannot say."""
        root, listing = folder.root, folder.listing
        if root is None or not listing:
            return None
        ref = _HEADS + row["branch"]
        resolved, entry = self._listed(listing, Path(row["path"]))
        if not resolved or (entry is not None and entry.branch != ref):
            return None
        heads = run.heads.get(row["workspace_id"])
        if heads is None:
            heads = await asyncio.to_thread(self._read_heads, root.path)
            run.heads[row["workspace_id"]] = heads
        return heads.get(ref)

    def _read_heads(self, code_root: Path) -> dict[str, str]:
        """Each local branch's full ref and commit; {} when Git cannot say."""
        try:
            with self._git.operation(code_root):
                raw = self._git.output(
                    code_root, "for-each-ref", "--format=%(refname)%00%(objectname)", _HEADS
                )
        except CodeError as exc:
            _LOGGER.warning("worktree: branches not read (%s)", exc.code)
            return {}
        found = (line.partition("\0") for line in raw.splitlines())
        return {ref: oid for ref, _nul, oid in found if _OID.fullmatch(oid)}

    async def _known(self, row: WorktreeRow, folder: _Folder, run: _ProofRun) -> Bases:
        """What a proof of the row's work is asked against: the run's index fetched for the row's
        branch first (it may wait for a `gh` slot; skipped when that wait would pass a dry run's
        deadline), then the folder's base commits, read once per run, the main checkout's branch
        the first entry of its listing. Raises `CodeError` when the folder's Git settings
        changed."""
        root, listing = folder.root, folder.listing
        if root is None or not listing:
            return Bases()
        fetch = True
        if run.deadline is not None:
            # issues imports code_remote, which imports this module
            from viki_agent.code.issues import GH_TIMEOUT_S

            fetch = run.deadline - time.monotonic() >= GH_TIMEOUT_S
        if fetch:
            try:
                await asyncio.to_thread(run.prs.fetch, root.path, row["branch"])
            except Exception as exc:  # the protocol never raises; one that does answers nothing
                _LOGGER.warning("worktree: pull requests not read (%s)", type(exc).__name__)
        bases = run.bases.get(row["workspace_id"])
        if bases is None:
            main = next(iter(listing.values())).branch
            bases = await asyncio.to_thread(candidate_bases, self._git, root.path, main, None)
            run.bases[row["workspace_id"]] = bases
        return bases

    async def _proof(
        self,
        row: WorktreeRow,
        folder: _Folder,
        head: str,
        unpushed: int | None,
        run: _ProofRun,
        *,
        made_at: str | None,
    ) -> Proof | None:
        """Whether the row's `head` is proven merged (`merge_proof.prove`, against `_known`) and
        its own work (`merge_proof.own_work`, and `since_made` from `_started_at`), asked at the
        code folder, outside any lease. `unpushed` None is read there. None when the folder's Git
        settings changed (the row is kept `unknown`)."""
        root = folder.root
        if root is None or not folder.listing:
            return NOT_PROVEN
        code_root, branch = root.path, row["branch"]

        def ask(bases: Bases) -> Proof:
            count = unpushed
            if count is None:
                with suppress(ValueError), self._git.operation(code_root):
                    count = _unpushed(self._git, code_root, branch, head)
            proof = prove(
                self._git, code_root, branch=branch, head=head, bases=bases, pr=run.prs,
                unpushed=count,
            )  # fmt: skip
            if proof.kind is None:
                return proof
            own = own_work(
                self._git, code_root, branch=branch, head=head, made_at=made_at, proof=proof
            )
            started = _started_at(code_root, Path(row["path"]))
            return replace(proof, own_work=own, since_made=started not in (None, head))

        try:
            return await asyncio.to_thread(ask, await self._known(row, folder, run))
        except CodeError as exc:  # its settings changed: `decide` reads unknown
            _LOGGER.warning("worktree: skipped a row (%s)", exc.code)
            return None

    async def _newly_merged(
        self,
        row: WorktreeRow,
        folder: _Folder,
        copy: Literal["bound", "released"] | None,
        run: _ProofRun,
    ) -> bool:
        """Whether a round between two full ones looks at the row: its folder is there and its
        branch has its own, merged work. Asked at the code folder alone, so a tree is walked only
        when it may go now. What a branch was found unmerged against is remembered, and it is
        asked again only once its commit, a base or the pull requests changed; a full round asks
        whatever is remembered."""
        if copy == "bound" or folder.root is None:
            return False
        managed, pinned = await asyncio.to_thread(self._standing, row)
        worktree_id = row["worktree_id"]
        if not managed or pinned:
            return False
        if await self._roots.live_in(worktree_id) or self._in_use(worktree_id):
            return False
        head = await self._branch_head(row, folder, run)
        if head is None or head == row["base_oid"] or not os.path.lexists(row["path"]):
            return False
        try:
            bases = await self._known(row, folder, run)
        except CodeError:
            return False
        answer = pr_answer(run.prs, folder.root.path, row["branch"], head, bases.names)
        against = (head, bases, answer, answer.heads)
        if self._unmerged.get(worktree_id) == against:
            return False
        proof = await self._proof(row, folder, head, None, run, made_at=row["base_oid"])
        if proof is not None and merged_now(proof):
            return True
        if proof is not None:
            self._unmerged[worktree_id] = against
        return False

    def _listed(
        self, listing: dict[str, WorktreeEntry], path: Path
    ) -> tuple[bool, WorktreeEntry | None]:
        """Whether `path` resolved, and Git's own listing entry for it (None while unlisted). A
        path that cannot be resolved, `_decide_row` keeps as unknown (fail closed)."""
        try:
            key = _listing_key(str(path))
        except OSError as exc:
            _LOGGER.warning("worktree: path not resolved (%s)", type(exc).__name__)
            return False, None
        return True, listing.get(key)

    async def idle_trees(
        self, deadline: float | None = None
    ) -> tuple[list[IdleTree], list[tuple[str, str]]]:
        """The `ready` work-home trees Reclaim may touch, newest first, and every other `ready`
        row as `(worktree_id, reason)`. A tree is offered only when it is in its project's
        private work-home folder, managed and not pinned, and its first verdict
        (`_decide_row(prove=False)`) is one a proof could change (`PROOF_REASONS`): it passed
        every keep check, so it is not live, bound, locked, recent or switched. A skip carries
        that verdict's reason; a row outside the work home (in the private area, such as a Bot
        copy, or adopted) is skipped without a look, as `bot_chat` while a Bot chat holds it,
        else `outside_home`, and one whose store record cannot be read, or has no detail, as
        `unknown`. Read-only, as `plan` is, and the pull request index is never fetched. Once
        `deadline` (a `time.monotonic` moment) has passed, every row not yet reached is skipped
        as `not_reached` without being looked at."""
        rows = await asyncio.to_thread(self._store.worktrees_in_states, ("ready",))
        ready = list(reversed(rows))  # newest first
        copies = await self._copy_states(ready)
        try:
            details = await asyncio.to_thread(
                self._store.worktree_details, [row["worktree_id"] for row in ready]
            )
            slugs = await asyncio.to_thread(self._slugs)
        except StateError:
            details, slugs = {}, {}
        run = _ProofRun(NoPrIndex())  # unused: no proof is asked
        folders: dict[str, _Folder] = {}
        trees: list[IdleTree] = []
        skips: list[tuple[str, str]] = []
        for row in ready:
            worktree_id = row["worktree_id"]
            if deadline is not None and time.monotonic() >= deadline:
                skips.append((worktree_id, "not_reached"))
                continue
            copy = copies.get(worktree_id)
            detail = details.get(worktree_id)
            kind = self._kind(row, detail, slugs)
            if kind != "home":
                reason = "unknown" if detail is None else "outside_home"
                skips.append((worktree_id, "bot_chat" if copy == "bound" else reason))
                continue
            folder = folders.get(row["workspace_id"])
            if folder is None:
                folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
                folders[row["workspace_id"]] = folder
            decision, _facts, _proof = await self._decide_row(
                row, folder, copy, run=run, prove=False
            )
            if decision.reason in PROOF_REASONS and folder.root is not None:
                trees.append(IdleTree(row, folder.root.path))
            else:
                skips.append((worktree_id, decision.reason))
        return trees, skips

    async def reclaim_in[T](self, worktree_id: str, act: Callable[[Path, Path], T]) -> T | str:
        """Run `act(tree, code_root)` in a thread on a tree `idle_trees` offered, under
        `remove`'s guards: this service's claim (`_removing`), the spawn block, a live re-check
        and the whole-root lease. Under the lease the tree is decided again from a fresh
        listing and look (`_decide_row(prove=False)`); only a verdict still in `PROOF_REASONS`
        lets `act` run. Then the row's `updated_at` moves on, `ready` to `ready`, so its setup
        runs again (`worktree_ready`). The row never leaves `ready`.

        Answers what `act` answered, or, without calling it: `busy` (a removal, move or
        reclaim of this service holds it), `live` (a session, check, preview or terminal uses
        it, or on macOS and Linux `has_process_inside` finds a process in it), `untrusted` or
        `unknown` when its folder cannot be admitted or listed, `unknown` for a tree outside
        the work home, `protected_inside` (`_holds_protected`: a vault moved into a build
        folder would go with it), or the fresh verdict's reason. Raises `_target`'s
        refusals (`unknown_worktree`, `worktree_not_ready`, `bot_copy_root`, `unavailable`)
        and the lease's codes; an exception from `act` propagates, `updated_at` left as it
        was."""
        row = await asyncio.to_thread(self._target, worktree_id, ready=True)
        if worktree_id in self._removing:
            return "busy"
        # As in `remove`: blocked on the loop before `live_in`, so a spawn is refused or live.
        self._removing.add(worktree_id)
        self._roots.block(worktree_id)
        try:
            if await self._roots.live_in(worktree_id) or self._in_use(worktree_id):
                return "live"
            if sys.platform != "win32" and await asyncio.to_thread(
                has_process_inside, Path(row["path"])
            ):  # as `remove` refuses: a process outside VIKI works in the tree
                return "live"
            folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
            if folder.root is None:
                return "unknown" if folder.trusted else "untrusted"
            async with self._lease(folder.root):
                folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
                kind, _pinned = await asyncio.to_thread(self._classify, row)
                if kind != "home":
                    return "unknown"
                decision, _facts, _proof = await self._decide_row(
                    row, folder, run=_ProofRun(NoPrIndex()), prove=False
                )
                if decision.reason not in PROOF_REASONS or folder.root is None:
                    return decision.reason
                tree = Path(row["path"])
                if await asyncio.to_thread(self._holds_protected, folder.root, tree, ()):
                    return "protected_inside"
                answer = await in_daemon_thread(partial(act, tree, folder.root.path))
                try:
                    await asyncio.to_thread(
                        self._store.update_worktree_state, worktree_id, "ready", "ready", now_iso()
                    )
                except StateError as exc:  # the act is done; only setup's rerun is missed
                    _LOGGER.warning("worktree: reclaimed row not stamped (%s)", exc.code)
                return answer
        finally:
            self._roots.unblock(worktree_id)
            self._removing.discard(worktree_id)

    async def run_sweeps(self, interval_s: float) -> None:
        """Sweep at once, then again every `interval_s` seconds, until cancelled. The first round
        and one every `FULL_SWEEP_S` look at every tree on disk; the others take only what was
        merged since (`sweep`). Each round reads the setting first; a failed round is logged by
        exception type only and the next one still runs."""
        full_at: datetime | None = None
        while True:
            now = self._now()
            full = full_at is None or now - full_at >= timedelta(seconds=FULL_SWEEP_S)
            try:
                await self.sweep(merged_only=not full)
                if full:
                    full_at = now
            except Exception as exc:  # any failure: the loop outlives one bad round
                _LOGGER.warning("worktree: sweep failed (%s)", type(exc).__name__)
            await asyncio.sleep(interval_s)

    async def sweep(self, *, merged_only: bool = False) -> list[Decision]:
        """Cleanup on or off, the folders an earlier round renamed aside and could not delete
        are tried again (a release makes them with cleanup off too), then `release_copies`, on
        the round's one pull request index run. With cleanup off it answers [] there, before any
        other Git or disk call. Else every other `ready` row's verdict follows, as `plan` gives
        it, acted on at once for a removal or an archive; then each folder a row of any state
        names drops its expired archives. `merged_only` acts on the rows with newly merged work
        alone (`_newly_merged`), looks at no other tree and leaves the archives.

        An act takes `remove`'s guards (the spawn block, a live re-check, the `ready` to
        `removing` compare-and-set, the whole-root lease) and goes on only while a fresh look
        still matches the inspection. An archive is saved and checked against a second
        snapshot before the tree is renamed aside, the last live check (Windows refuses the
        rename while a process has its cwd or an open file inside; POSIX asks
        `has_process_inside` first). The renamed folder is deleted after the lease."""
        await in_daemon_thread(self._purge_trash)
        run = self._proof_run()
        released = await self._release_logged(run, merged_only)
        if not await asyncio.to_thread(self._enabled):
            return []
        states = ("ready",) if merged_only else _EVERY_STATE
        rows = await asyncio.to_thread(self._store.worktrees_in_states, states)
        copies = await self._copy_states([row for row in rows if row["state"] == "ready"])
        folders: dict[str, _Folder] = {}
        decisions = released
        for row in rows:
            folder = folders.get(row["workspace_id"])
            if folder is None:
                folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
                folders[row["workspace_id"]] = folder
            copy = copies.get(row["worktree_id"])
            # A released copy is `release_copies`' alone, so it is never acted on twice.
            if row["state"] != "ready" or copy == "released":
                continue
            if merged_only and not await self._newly_merged(row, folder, copy, run):
                continue
            decisions.append(await self._sweep_row(row, folder, copy, run=run))
        if merged_only:
            return decisions
        for folder in folders.values():
            await self._retain(folder)
        return decisions

    async def release_copies(self) -> list[Decision]:
        """Settle every released Bot copy, cleanup on or off: a `ready` one by the sweep's own
        checks and act (`_sweep_row`) without its idle window, so a copy proven merged is
        removed, one whose pull request is open kept, and any other change or commit archived
        with its branch kept; then finish the release of each copy whose row is `removed` (or
        gone): its binding stays as a `former` copy (`SessionStore.finish_release`), so a
        restore of its archive brings the tree back still a Bot copy to Git. Every other copy
        stays pending for the next round, its reason logged as a code. Logs, never raises."""
        return await self._release_logged(self._proof_run())

    async def _release_logged(self, run: _ProofRun, merged_only: bool = False) -> list[Decision]:
        try:
            return await self._release_copies(run, merged_only)
        except Exception as exc:
            _LOGGER.warning("worktree: release failed (%s)", type(exc).__name__)
            return []

    async def _release_copies(self, run: _ProofRun, merged_only: bool) -> list[Decision]:
        folders: dict[str, _Folder] = {}
        decisions: list[Decision] = []
        for copy in await asyncio.to_thread(self._store.released_copies):
            worktree_id = copy["worktree_id"]
            row = await asyncio.to_thread(self._store.get_worktree, worktree_id)
            if row is not None and row["state"] == "ready":
                folder = folders.get(row["workspace_id"])
                if folder is None:
                    folder = await asyncio.to_thread(self._load_folder, row["workspace_id"])
                    folders[row["workspace_id"]] = folder
                if merged_only and not await self._newly_merged(row, folder, "released", run):
                    continue
                decision = await self._sweep_row(row, folder, "released", run=run)
                decisions.append(decision)
                if decision.action == "keep":
                    _LOGGER.warning("worktree: release kept a copy (%s)", decision.reason)
                row = await asyncio.to_thread(self._store.get_worktree, worktree_id)
            if row is None or row["state"] == "removed":
                await asyncio.to_thread(self._finish_release, worktree_id)
            elif row["state"] != "ready":  # `creating`/`removing` settle at launch; `kept` waits
                _LOGGER.warning("worktree: release waits for a copy (%s)", row["state"])
        return decisions

    def _finish_release(self, worktree_id: str) -> None:
        try:
            self._store.finish_release(worktree_id)
        except StateError as exc:  # finished next round: its row stays `removed`
            _LOGGER.warning("worktree: release not finished (%s)", exc.code)

    def _purge_trash(self) -> None:
        """Delete the `.trash-<uuid>` folders an earlier sweep renamed aside, or a reclaim moved
        a folder to, but could not delete: every one in the private area, and beside each
        work-home tree the sweep manages the one named for that row (`_home_trash`). A link, a
        junction or any other name stays as it is, and so does the folder of a removal still
        under way. So does the folder of a `kept` or `removing` row that may hold the only copy
        of its work (`_holds_work`): its path is empty, or the folder holds a renamed tree, or
        the row has an archive ref (a rename back that failed, a crash), until the owner's
        Remove settles the row; what a reclaim left, with none of those, is deleted. When the
        rows cannot be read, nothing is deleted this round."""
        found = [*self._area_trash(), *self._home_trash(), *self._adopted_trash()]
        if not found:
            return
        try:
            rows = self._store.worktrees_in_states(("kept", "removing"))
        except StateError as exc:
            _LOGGER.warning("worktree: trash not purged (%s)", exc.code)
            return
        by_id = {row["worktree_id"]: row for row in rows}
        archived: dict[str, frozenset[str] | None] = {}
        for trash in found:
            worktree_id = trash.name.removeprefix(".trash-")
            row = by_id.get(worktree_id)
            # Another task's act renames its folder back when `git worktree remove` refuses.
            if worktree_id in self._removing or (
                row is not None and self._holds_work(row, trash, archived)
            ):
                continue
            _delete_trash(trash)

    def _holds_work(
        self, row: WorktreeRow, trash: Path, archived: dict[str, frozenset[str] | None]
    ) -> bool:
        """Whether the `.trash-<id>` of a `kept` or `removing` row may hold the only copy of its
        work: its path is empty, or the folder holds a renamed tree (`_holds_renamed_tree`), or
        the row has an archive ref. `archived` caches each folder's archive ids; one that cannot
        be read holds everything. While the row's own tree is at its path (`_points_back`), the
        folder cannot be that tree renamed aside: only a `.git` file at its top level holds it
        (`_holds_tree_pointer`), and what a reclaim left is freed."""
        if not os.path.lexists(row["path"]):
            return True
        workspace_id = row["workspace_id"]
        try:
            code_root: Path | None = self._git.repository(workspace_id)
        except CodeError:
            code_root = None
        if code_root is not None and _points_back(code_root, Path(row["path"])):
            return _holds_tree_pointer(trash)
        if _holds_renamed_tree(trash):
            return True
        if workspace_id not in archived:
            try:
                root = self._git.repository(workspace_id)
                with self._guarded(root):
                    found = worktree_archive.list_archives(self._git, root)
                archived[workspace_id] = frozenset(archive.worktree_id for archive in found)
            except CodeError, WorktreeError, worktree_archive.ArchiveError:
                archived[workspace_id] = None  # logged there; unreadable
        ids = archived[workspace_id]
        return ids is None or row["worktree_id"] in ids

    def _area_trash(self) -> list[Path]:
        try:
            with os.scandir(self._area) as entries:
                return [
                    Path(entry.path)
                    for entry in entries
                    if _TRASH.fullmatch(entry.name) and _plain_folder(entry)
                ]
        except FileNotFoundError:
            return []  # no worktree was ever made
        except OSError as exc:
            _LOGGER.warning("worktree: trash not listed (%s)", type(exc).__name__)
            return []

    def _home_trash(self) -> list[Path]:
        """`<project folder>/.trash-<worktree_id>`, where a plain folder, for each managed
        work-home row of any state whose project folder is private. Only the name this service
        gives a row's trash is looked up, never a listing of the folder."""
        try:
            rows = self._store.worktrees_in_states(_EVERY_STATE)
            details = self._store.worktree_details([row["worktree_id"] for row in rows])
            slugs = self._slugs()
        except StateError as exc:
            _LOGGER.warning("worktree: trash not listed (%s)", exc.code)
            return []
        found: list[Path] = []
        for row in rows:
            if self._kind(row, details.get(row["worktree_id"]), slugs) != "home":
                continue
            trash = Path(row["path"]).parent / f".trash-{row['worktree_id']}"
            if trash not in found and _plain_path(trash) and _private_folder(trash.parent):
                found.append(trash)
        return found

    def _adopted_trash(self) -> list[Path]:
        """`<tree's folder>/.trash-<worktree_id>`, where a plain folder with no link in its own
        chain, for each adopted row that is `removed`: its tree is gone and the folder is what a
        removal renamed aside. A row in any other state may still hold work there, and the
        folder beside the tree is the owner's. Only the name this service gives a row's trash is
        looked up, never a listing of the folder."""
        try:
            rows = self._store.worktrees_in_states(("removed",))
            details = self._store.worktree_details([row["worktree_id"] for row in rows])
        except StateError as exc:
            _LOGGER.warning("worktree: trash not listed (%s)", exc.code)
            return []
        found: list[Path] = []
        for row in rows:
            detail = details.get(row["worktree_id"])
            if detail is None or detail["origin"] != "adopted":
                continue
            trash = Path(row["path"]).parent / f".trash-{row['worktree_id']}"
            if trash not in found and _plain_path(trash) and not chain_has_reparse(trash.parent):
                found.append(trash)
        return found

    def _trash_scratch(self, row: WorktreeRow, trash: Path | None) -> Path | None:
        """For a work-home tree already unregistered: move its scratch folder, when a plain one
        in a plain `.scratch` folder, aside to be deleted with the trash. With the tree's
        `trash` the scratch goes inside it, as `.scratch` or, where the tree held a `.scratch`
        of its own, `.scratch-<id>`; without one it becomes `<project folder>/.trash-<id>`, or
        goes inside that when it already exists. Answers the folder to delete, None when
        nothing moved: the scratch stays as it is, never deleted where it could not be moved, nor
        when a protected workspace's folder (a vault moved into it) is inside, or may be."""
        scratch = self._home_scratch(row)
        if scratch is None or not (_plain_path(scratch.parent) and _plain_path(scratch)):
            return None
        try:
            # A vault whose place the system cannot tell is searched for inside the scratch.
            found = canonical_root(str(scratch), deny=())
            self._workspaces.refuse_protected_overlap(
                found.key, physical_id=found.physical_id, search=scratch
            )
        except WorkspaceError, OSError:
            _LOGGER.warning("worktree: scratch not moved (it may hold a protected folder)")
            return None
        worktree_id = row["worktree_id"]
        holder = trash if trash is not None else scratch.parent.parent / f".trash-{worktree_id}"
        inside = trash is not None or os.path.lexists(holder)
        if inside and not _plain_path(holder):
            return None
        targets = (
            [holder / SCRATCH_DIR, holder / f"{SCRATCH_DIR}-{worktree_id}"] if inside else [holder]
        )
        for target in targets:
            if os.path.lexists(target):
                continue
            try:
                os.rename(scratch, target)
            except OSError as exc:
                _LOGGER.warning("worktree: scratch not moved (%s)", type(exc).__name__)
                return None
            return holder
        _LOGGER.warning("worktree: scratch not moved (name taken)")
        return None

    async def _sweep_row(
        self,
        row: WorktreeRow,
        folder: _Folder,
        copy: Literal["bound", "released"] | None = None,
        *,
        finishing: bool = False,
        remove_only: bool = False,
        run: _ProofRun | None = None,
    ) -> Decision:
        """One `ready` row: its verdict, acted on at once when it removes or archives; an
        archive keeps the branch. `finishing` is for a row its owner is done with: no idle
        window, and a chat there that ended the work it was handed closes first. `remove_only`
        keeps an archive verdict, under its own reason, instead of acting
        on it. `run` is the round's merge proof state, a new one when None."""
        if run is None:
            run = self._proof_run()
        if finishing:
            await self._leave(row["worktree_id"])
        decision, facts, proof = await self._decide_row(
            row, folder, copy, finishing=finishing, run=run
        )
        if remove_only and decision.action == "archive":
            return replace(decision, action="keep")
        root = folder.root
        if decision.action == "keep" or root is None:
            return decision
        worktree_id = row["worktree_id"]
        if worktree_id in self._removing:
            return replace(decision, action="keep", reason="busy")
        # As in `remove`: blocked on the loop before `live_in`, so a spawn is refused or live.
        self._removing.add(worktree_id)
        self._roots.block(worktree_id)
        trash: Path | None = None
        try:
            if await self._roots.live_in(worktree_id) or self._in_use(worktree_id):
                return replace(decision, action="keep", reason="live")
            try:
                await asyncio.to_thread(
                    self._store.update_worktree_state, worktree_id, "ready", "removing", now_iso()
                )
            except StateError:
                return replace(decision, action="keep", reason="busy")
            entered = False
            try:
                async with self._lease(root):
                    entered = True
                    keep_branch = decision.action == "archive"
                    # The sweep keeps a gone tree's scratch; `done` (finishing) deletes it.
                    decision, trash = await asyncio.to_thread(
                        self._act, root, row, decision, facts, keep_branch, proof,
                        not finishing,
                    )  # fmt: skip
            except WorktreeError as exc:
                if entered:
                    raise
                await asyncio.to_thread(self._put_back, row, "ready")
                reason = "busy" if exc.code == "vault_locked" else "unknown"
                return replace(decision, action="keep", reason=reason)
            except BaseException:
                if not entered:
                    await asyncio.to_thread(self._put_back, row, "ready")
                raise
        finally:
            self._roots.unblock(worktree_id)
            self._removing.discard(worktree_id)
        if trash is not None:
            deleting = self._delete_aside(trash, worktree_id)
            if not finishing:  # the sweep has nobody waiting: one tree at a time
                await asyncio.shield(deleting)
        return decision

    def _act(
        self,
        root: OrdinaryMutationRoot,
        row: WorktreeRow,
        decision: Decision,
        facts: Facts | None,
        keep_branch: bool,
        proof: Proof | None = None,
        keep_scratch: bool = False,
    ) -> tuple[Decision, Path | None]:
        """Under the lease, on a row this sweep moved to `removing`: carry out `decision` only
        while every check still holds, and settle the row. Answers the final verdict and the
        renamed-aside folder to delete once the lease is released. Git settings that no longer
        match the folder's baseline, checked again after the lease wait, or met by the tree's
        own look before anything is renamed, put the row back and keep it `unknown`."""
        try:
            with self._guarded(root.path, fresh=True):
                return self._act_checked(
                    root.path, row, decision, facts, keep_branch, proof=proof,
                    keep_scratch=keep_scratch, admitted=root,
                )  # fmt: skip
        except WorktreeError as exc:  # a settings refusal, raised before any rename or removal
            _LOGGER.warning("worktree: sweep skipped a row (%s)", exc.code)
            return self._kept(row, decision, "unknown"), None

    def _act_checked(
        self,
        code_root: Path,
        row: WorktreeRow,
        decision: Decision,
        facts: Facts | None,
        keep_branch: bool,
        back: str | None = "ready",
        proof: Proof | None = None,
        keep_scratch: bool = False,
        *,
        admitted: OrdinaryMutationRoot,
    ) -> tuple[Decision, Path | None]:
        """`back` is the state a kept row returns to (`_kept`); a rename Git refused that could
        not be undone leaves it `kept` whatever `back` says, unless this act saved an archive
        and the empty path is then unregistered (`_unregister_missing`): the row is `removed`,
        as for any archive. Without `keep_branch` the branch
        goes only with a `proof` that proves it merged (`_delete_proven`). `keep_scratch` keeps
        a gone work-home tree's scratch folder (`_remove_missing`).

        Once renamed aside, the tree is missing to Git, which then checks nothing about it, so
        a tree Git would refuse in place (`_git_would_refuse`: its `.git` does not point back at
        this repository's admin folder for it, a lock, submodules) is kept `unknown` before the
        rename and before any archive is saved, so a kept tree leaves no archive ref; a `.git`
        that does not point back keeps it before any Git runs in the tree at all
        (`_points_back`). Its staged listing is read as every other command here runs in the
        tree: pinned to its admin folder on the outside path, whose caller holds the pin. A tree
        that may hold a protected workspace's folder (`_holds_protected`, on the untracked and
        ignored paths of the fresh look and the staged paths, `admitted` being the code folder's
        admission) is kept `protected_inside` before any archive is saved or anything renamed, and
        one whose ignored folders hold a repository put there since the inspection is kept
        `embedded_repo` (`repository_in`, as in `remove`: the fresh look names an ignored folder,
        not what is in it). Right before the rename, a reclaim's leftover `.trash-<id>` is deleted
        where the purge would delete it (`_drop_leftover_trash`); one still there keeps the tree
        `in_use` (logged as `trash_left`), and a rename refused by a short reader is tried
        `REMOVE_ATTEMPTS` times."""
        # The verdict read the pin before the row moved to `removing`; a pin set since lands
        # here, and `set_worktree_detail` refuses any later one.
        # Likewise a Bot copy bound since the verdict read it released (a reopened Kanban card's
        # Start binds a released copy whose row is `ready` again, `rebind_card_copy`): it is a
        # bound copy's tree now, kept as the verdict keeps one. Once the row is `removing`, no
        # such bind lands.
        try:
            detail = self._store.worktree_details([row["worktree_id"]]).get(row["worktree_id"])
            copy = self._store.copy_states([row["worktree_id"]]).get(row["worktree_id"])
        except StateError:
            return self._kept(row, decision, "unknown", back), None
        if detail is not None and detail["pinned"]:
            return self._kept(row, decision, "pinned", back), None
        if copy is not None and copy["state"] == "bound":
            return self._kept(row, decision, "bot_chat", back), None
        if decision.reason == "missing":
            return self._remove_missing(code_root, row, decision, keep_scratch=keep_scratch)
        tree = Path(row["path"])
        if not _points_back(code_root, tree):  # before any Git in the tree
            _LOGGER.warning("worktree: sweep kept a tree: it is not this repository's")
            return self._kept(row, decision, "unknown", back), None
        head = facts.head if facts is not None else None
        if facts is None or head is None:
            return self._kept(row, decision, "changed", back), None
        archived: worktree_archive.Snapshot | None = None
        for attempt in range(REMOVE_ATTEMPTS):
            if attempt:
                _pause(REMOVE_RETRY_S)
                if not _points_back(code_root, tree) or inspect(self._git, tree) != facts:
                    return self._kept(row, decision, "changed", back), None
            listed = self._fresh_look(tree, row, facts, clean=decision.action == "remove")
            if listed is None:
                return self._kept(row, decision, "changed", back), None
            try:
                staged = self._git.output(tree, "ls-files", "-z", "--stage")
            except CodeError as exc:
                if exc.code == "git_settings_changed":
                    raise  # `_act` keeps the row `unknown` and logs the code
                return self._kept(row, decision, "unknown", back), None
            if _git_would_refuse(code_root, tree, staged):
                _LOGGER.warning("worktree: sweep kept a tree: Git would refuse it")
                return self._kept(row, decision, "unknown", back), None
            if self._holds_protected(admitted, tree, [*listed, *_staged_paths(staged)]):
                return self._kept(row, decision, "protected_inside", back), None
            if attempt == 0:  # a retry's `inspect` walks the whole tree again
                try:
                    inner = repository_in(tree, _paths_without_links(tree, listed))
                except OSError:  # a folder not listed, or too many entries to look at
                    return self._kept(row, decision, "unknown", back), None
                if inner is not None:
                    return self._kept(row, decision, "embedded_repo", back), None
            try:
                if decision.action == "archive":
                    snap = worktree_archive.snapshot(self._git, tree)
                    if (snap.head, snap.index_digest) != (head, facts.index_digest):
                        return self._kept(row, decision, "changed", back), None
                    if archived is None:
                        worktree_archive.save(
                            self._git, code_root, row["worktree_id"], snap, branch=row["branch"]
                        )
                        archived = snap
                    elif snap != archived:
                        return self._kept(row, decision, "changed", back), None
                    if worktree_archive.snapshot(self._git, tree) != snap:
                        return self._kept(row, decision, "changed", back), None  # the archive stays
                elif worktree_archive.tracked_differences(self._git, tree, head, code_root):
                    return self._kept(row, decision, "changed", back), None
            except worktree_archive.ArchiveError as exc:
                reason = "changed" if exc.code == "changed" else "git_refused"
                return self._kept(row, decision, reason, back), None
            if has_process_inside(tree):
                return self._kept(row, decision, "in_use", back), None
            self._drop_leftover_trash(row)  # a reclaim's leftover would take the trash name
            try:
                with hooks_off(WorktreeError("unavailable")) as hooks:
                    moved, trash = self._remove_aside(code_root, row, hooks)
            except WorktreeError as exc:  # `hooks_off` made no folder
                _git_failed("worktree remove", exc)
                return self._kept(row, decision, "git_refused", back), None
            if moved != "in_use":
                break
        else:
            return self._kept(row, decision, "in_use", back), None
        if moved == "trash_left":
            _LOGGER.warning("worktree: sweep kept a tree (trash_left)")
            return self._kept(row, decision, "in_use", back), None
        # A tree renamed aside that could not be renamed back: an archive this act saved holds
        # its work, so the missing path is unregistered and the row settles as any archived one,
        # its archive listed for restore. Else it stays `kept`, the renamed tree beside it.
        if moved == "stuck" and (
            decision.action != "archive" or not self._unregister_missing(code_root, row)
        ):
            return self._kept(row, decision, "git_refused", "kept"), None
        if moved == "git_refused":
            return self._kept(row, decision, "git_refused", back), None
        if not keep_branch:
            self._delete_proven(code_root, row["branch"], head, decision, proof)
        self._removed(row["worktree_id"])
        self._trash_scratch(row, trash)
        return decision, trash

    def _remove_aside(
        self, code_root: Path, row: WorktreeRow, options: tuple[str, ...]
    ) -> tuple[Literal["removed", "in_use", "git_refused", "stuck", "trash_left"], Path]:
        """Under the lease, spawns blocked: rename the row's tree to `.trash-<id>` beside it,
        then `git worktree remove` its path, which Git unregisters without entering the folder.
        `trash_left`: that name is still taken (an earlier delete left it), so nothing is
        renamed. `in_use`: the rename failed, for example while a Windows process held a file
        open. A retry needs a fresh inspection. `git_refused`: Git refused and the tree
        is renamed back; `stuck` when that rename failed too (logged). Answers the renamed
        folder too, to delete after the lease only when `removed`."""
        tree = Path(row["path"])
        trash = tree.parent / f".trash-{row['worktree_id']}"
        if os.path.lexists(trash):
            return "trash_left", trash
        try:
            os.rename(tree, trash)
        except OSError:
            return "in_use", trash
        try:
            self._git.git(
                code_root, *options, "worktree", "remove", row["path"], timeout=REMOVE_TIMEOUT_S
            )
        except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
            _git_failed("worktree remove", exc)
            try:
                os.rename(trash, tree)
            except OSError as undo:
                _LOGGER.warning("worktree: rename back failed (%s)", type(undo).__name__)
                return "stuck", trash
            return "git_refused", trash
        return "removed", trash

    def _delete_proven(
        self, code_root: Path, branch: str, head: str, decision: Decision, proof: Proof | None
    ) -> None:
        """Delete `branch` at `head` only when `proof` proves it merged, even when a remote has
        it. A git proof's base must still name the commit it was proven against
        (`worktree_archive.delete_branch`'s `base`); a pull request proof needs no base. Any
        doubt or failure keeps the branch."""
        if proof is None or proof.kind is None:
            return
        base: tuple[str, str] | None = None
        if proof.kind != "pr":
            if proof.base is None or proof.base_oid is None:
                return
            base = (proof.base, proof.base_oid)
        with suppress(worktree_archive.ArchiveError, ValueError):  # logged there; branch stays
            worktree_archive.delete_branch(
                self._git, code_root, branch, head,
                remote_ok=decision.reason == "merged", base=base,
            )  # fmt: skip

    def _remove_missing(
        self, code_root: Path, row: WorktreeRow, decision: Decision, *, keep_scratch: bool
    ) -> tuple[Decision, Path | None]:
        """A row whose folder is gone: unregister it while Git still lists it; the branch stays.
        Answers the verdict and, for a work-home tree, its scratch moved aside to delete, unless
        `keep_scratch` (the sweep), which leaves the scratch folder where it is."""
        if Path(row["path"]).exists(follow_symlinks=False):
            return self._kept(row, decision, "changed"), None
        if not self._unregister_missing(code_root, row):
            return self._kept(row, decision, "git_refused"), None
        self._removed(row["worktree_id"])
        return decision, None if keep_scratch else self._trash_scratch(row, None)

    def _unregister_missing(self, code_root: Path, row: WorktreeRow) -> bool:
        """Drop Git's record of the row's tree, whose folder is gone from its path, with `git
        worktree remove` and the hooks off, while Git still lists it (`_still_listed`). True
        once Git no longer lists it; False while something is at the path or Git refused."""
        if Path(row["path"]).exists(follow_symlinks=False):
            return False
        if self._still_listed(code_root, row):
            try:
                with hooks_off(WorktreeError("unavailable")) as hooks:
                    self._git.git(
                        code_root, *hooks, "worktree", "remove", row["path"],
                        timeout=REMOVE_TIMEOUT_S,
                    )  # fmt: skip
            except Exception as exc:  # RuntimeError, TimeoutExpired (TID251) or `hooks_off`'s
                _git_failed("worktree remove", exc)
                return False
        return True

    def _fresh_look(
        self, tree: Path, row: WorktreeRow, facts: Facts, *, clean: bool
    ) -> list[str] | None:
        """None unless a fresh look still matches the inspection: the inspected HEAD on the
        row's branch, no status path (none at all when `clean`) and none of the per-worktree
        `HEAD`, `index` and `logs/HEAD` newer than the inspected activity. Else the paths that
        look listed, every status path and ignored entry (`--ignored=matching`: an ignored folder
        is one entry), for the protected-folder check."""
        if facts.activity is None:
            return None
        try:
            raw, ignored = _split_ignored(
                self._git.output(
                    tree, "status", "--porcelain=v2", "-z", "--branch",
                    "--untracked-files=all", "--ignored=matching",
                )
            )  # fmt: skip
            headers, records = status_records(raw)
            found = self._git.output(
                tree, "rev-parse", "--git-path", "HEAD", "--git-path", "index",
                "--git-path", "logs/HEAD",
            ).splitlines()  # fmt: skip
        except CodeError as exc:
            if exc.code == "git_settings_changed":
                raise  # `_act` keeps the row `unknown` and logs the code
            return None
        except ValueError:
            return None
        if (
            headers.get("branch.oid") != facts.head
            or headers.get("branch.head") != row["branch"]
            or (clean and records)
            or len(found) != 3
        ):
            return None
        for path in [*(tree / record.path for record in records), *(tree / name for name in found)]:
            try:
                changed = os.lstat(_long(path)).st_mtime
            except FileNotFoundError:
                continue  # a deleted file, or no reflog
            except OSError:
                return None
            # Older than any activity, and Windows cannot convert a time before 1970.
            if changed >= 0 and datetime.fromtimestamp(changed, tz=UTC) > facts.activity:
                return None
        return [*(record.path for record in records), *ignored]

    def _kept(
        self, row: WorktreeRow, decision: Decision, reason: str, state: str | None = "ready"
    ) -> Decision:
        """Put a row this sweep moved to `removing` back to `state` (None: leave it `removing`,
        for the caller to settle), with the `updated_at` it had (`_put_back`), and keep it for
        `reason`."""
        if state is not None:
            self._put_back(row, state)
        return replace(decision, action="keep", reason=reason)

    def _removed(self, worktree_id: str) -> None:
        try:
            self._store.update_worktree_state(worktree_id, "removing", "removed", now_iso())
        except StateError as exc:
            # The launch's recovery settles a row left in `removing`.
            _LOGGER.warning("worktree: sweep not recorded (%s)", exc.code)

    async def _retain(self, folder: _Folder) -> None:
        """Under the folder's lease, drop each archive older than `ARCHIVE_DAYS` whose row is
        `removed`, or older than `ARCHIVE_DAYS_UNKNOWN` whose row this store lacks (another copy
        of the app on the same repository made it, or a data folder since reset); an archive
        whose row is in any other state stays, and so does one whose row was settled `removed`
        within `ARCHIVE_DAYS`, by a restore taken back, say. A refused lease leaves them for the
        next sweep."""
        if folder.root is None:
            return
        try:
            async with self._lease(folder.root):
                await asyncio.to_thread(self._drop_expired, folder.root.path)
        except WorktreeError as exc:
            _LOGGER.warning("worktree: retention skipped a folder (%s)", exc.code)

    def _drop_expired(self, code_root: Path) -> None:
        # Checked again after the lease wait; a refusal is `_retain`'s to log.
        with self._guarded(code_root, fresh=True):
            self._drop_expired_checked(code_root)

    def _drop_expired_checked(self, code_root: Path) -> None:
        now = self._now()
        cutoff = now - timedelta(days=ARCHIVE_DAYS)
        unknown_cutoff = now - timedelta(days=ARCHIVE_DAYS_UNKNOWN)
        try:
            archives = worktree_archive.list_archives(self._git, code_root)
        except worktree_archive.ArchiveError:
            return
        for archive in archives:
            archived_at = datetime.fromisoformat(archive.archived_at)
            if archived_at >= cutoff:
                continue
            try:
                row = self._store.get_worktree(archive.worktree_id)
            except StateError:
                continue
            if row is None and archived_at >= unknown_cutoff:
                continue
            if row is not None and (
                row["state"] != "removed" or datetime.fromisoformat(row["updated_at"]) >= cutoff
            ):
                continue
            with suppress(worktree_archive.ArchiveError):  # logged there; tried again next sweep
                worktree_archive.drop(
                    self._git, code_root, worktree_archive.PREFIX + archive.worktree_id, archive.oid
                )

    def archives(self, workspace_id: str) -> list[ArchivedWorktree]:
        """The archives a restore can bring back in this trusted folder: those whose row is this
        folder's and `removed`, newest first, at most `MAX_ARCHIVES`."""
        try:
            code_root = self._git.repository(workspace_id)
        except CodeError as exc:
            raise WorktreeError(exc.code) from None
        with self._guarded(code_root):
            try:
                found = worktree_archive.list_archives(self._git, code_root)
            except worktree_archive.ArchiveError:
                raise WorktreeError("git_failed") from None
        listed: list[ArchivedWorktree] = []
        for archive in sorted(found, key=lambda each: each.archived_at, reverse=True):
            row = self._store.get_worktree(archive.worktree_id)
            if row is None or row["workspace_id"] != workspace_id or row["state"] != "removed":
                continue
            listed.append(
                ArchivedWorktree(
                    archive.worktree_id, archive.oid, archive.archived_at, row["branch"]
                )
            )
            if len(listed) == MAX_ARCHIVES:
                break
        return listed

    async def restore(
        self, worktree_id: str, policy_revision: int, root_physical_id: str
    ) -> Worktree:
        """Bring a `removed` row's archived tree back at its path, on its branch, with the
        staged, unstaged and untracked changes the archive holds, as a checkout writes them;
        then drop the archive ref. Refuses `no_archive` without an archive of
        `worktree_archive.save`'s shape and `worktree_limit` with no slot free (a chat's tree also
        needs a place in `MAX_CHAT_WORKTREES`); under the
        lease, `worktree_busy`, `branch_in_use` and `branch_moved` (`_restore_args`) put the
        row back to `removed`."""
        row, root, oid, head = await asyncio.to_thread(
            self._restore_target, worktree_id, policy_revision, root_physical_id
        )
        adopted = await asyncio.to_thread(self._adopted, worktree_id)
        try:
            await asyncio.to_thread(
                self._store.revive_worktree,
                worktree_id,
                now_iso(),
                limit=_UNCAPPED if adopted else MAX_WORKTREES,
                chat_limit=MAX_CHAT_WORKTREES,
            )
        except StateError as exc:
            raise WorktreeError(_REVIVE_REFUSED.get(exc.code, "unavailable")) from None
        entered = False
        try:
            async with self._lease(root):
                entered = True
                return await asyncio.to_thread(self._settle_restore, root.path, row, oid, head)
        except BaseException:
            if not entered:
                await asyncio.to_thread(self._settle_revived, worktree_id, "removed")
            raise

    def _restore_target(
        self, worktree_id: str, policy_revision: int, root_physical_id: str
    ) -> tuple[WorktreeRow, OrdinaryMutationRoot, str, str]:
        """The checks before the lease: `_removal_target`'s admission of a `removed` row; its
        archive, resolved once to a commit so the ref cannot move between the checks, with
        the HEAD it was taken from (its first parent); and the folder that holds the row's path:
        the private area, or for a work-home tree the project folder the current work home
        names (`project_folder`), else `home_changed`, or `work_home_unusable` with none. A row
        recorded before the data folder moved is `unavailable`."""
        row, root = self._removal_target(
            worktree_id, policy_revision, root_physical_id, states=("removed",)
        )
        with self._guarded(root.path):
            try:
                archive = next(
                    (
                        found
                        for found in worktree_archive.list_archives(self._git, root.path)
                        if found.worktree_id == worktree_id
                    ),
                    None,
                )
                shape = (
                    None
                    if archive is None
                    else worktree_archive.parents(self._git, root.path, archive.oid)
                )
            except worktree_archive.ArchiveError:
                raise WorktreeError("git_failed") from None
        if archive is None or shape is None:
            raise WorktreeError("no_archive")
        parent = Path(row["path"]).parent
        if self._adopted(worktree_id):
            self._admit_restore(row)
        elif parent == self._area:
            try:
                create_private_directory(self._area)
                require_private_directory(self._area)
            except OSError, ProtectionError:
                raise WorktreeError("unavailable") from None
        else:
            # The folder is asked for only once the store calls this a work-home row.
            if self._classify(row)[0] != "home":
                raise WorktreeError("unavailable")
            placed = self._project_folder(row["workspace_id"])
            if placed is None:
                raise WorktreeError("work_home_unusable")
            if placed[0] != parent:
                raise WorktreeError("home_changed")
        return row, root, archive.oid, shape[0]

    def _settle_restore(self, code_root: Path, row: WorktreeRow, oid: str, head: str) -> Worktree:
        """Under the lease, on a row this restore moved to `creating`: add the tree and check
        the archive `oid` out into it. A refusal, or an add that left no folder, puts the row
        back to `removed`, and so does any failure from then on: nobody has worked in the tree,
        so it is taken back (`_take_back`) and the archive is offered again. One that cannot be
        stays `kept`, never `ready`, so no sweep archives a half-restored tree over the
        archive."""
        entered = False
        try:
            with self._guarded(code_root, fresh=True):
                entered = True
                return self._restore_tree(code_root, row, oid, head)
        except WorktreeError:
            if not entered:  # changed settings: refused before any change
                self._settle_revived(row["worktree_id"], "removed")
            raise

    def _restore_tree(self, code_root: Path, row: WorktreeRow, oid: str, head: str) -> Worktree:
        worktree_id = row["worktree_id"]
        try:
            args = self._restore_args(code_root, row, head)
        except WorktreeError:
            self._settle_revived(worktree_id, "removed")
            raise
        made: list[Path] = []  # the scratch folder, once this call made it
        try:
            self._restore_scratch(row, made)
        except WorktreeError:
            self._settle_revived(worktree_id, "removed")
            raise
        if self._adopted(worktree_id):
            # Admitted again under the lease, right before the add (which checks the path's
            # folders for links strictly): a folder above it swapped for a junction or a
            # link during the lease wait refuses `denied_location`, as `_restore_target` does.
            try:
                self._admit_restore(row)
            except WorktreeError:
                self._settle_revived(worktree_id, "removed")
                self._unmake(made)
                raise
        try:
            with hooks_off(WorktreeError("unavailable")) as hooks:
                self._git.git(
                    code_root, *hooks, "worktree", "add", "--no-checkout", *args,
                    timeout=ADD_TIMEOUT_S,
                )  # fmt: skip
        except WorktreeError:  # `hooks_off` made no folder: refused before the add
            self._settle_revived(worktree_id, "removed")
            self._unmake(made)
            raise
        except Exception as exc:  # RuntimeError, TimeoutExpired (TID251) or OSError
            self._take_back(code_root, row, made)
            raise _git_failed("worktree add", exc) from None
        try:
            # An adopted tree's files go in pinned to its admin folder (`_adopted_pin`); with no
            # such folder, no Git runs there.
            with self._adopted_pin(code_root, row) as pin:
                if pin == "no_admin":
                    raise WorktreeError("git_failed")
                with self._guarded(Path(row["path"])):  # the tree's own check, before its catch
                    try:
                        worktree_archive.restore_files(self._git, Path(row["path"]), oid)
                    except Exception as exc:  # ArchiveError, or whatever else stopped it part way
                        _LOGGER.warning(
                            "worktree: restore stopped part way (%s)", type(exc).__name__
                        )
                        raise WorktreeError("git_failed") from None
        except CodeError as exc:  # the folder's settings changed, read for the pin
            self._take_back(code_root, row, made)
            raise WorktreeError(exc.code) from None
        except WorktreeError:
            self._take_back(code_root, row, made)
            raise
        stamp = now_iso()
        try:
            self._store.update_worktree_state(worktree_id, "creating", "ready", stamp)
        except StateError:
            # The archive stays, so the launch's recovery settles the row as `kept`.
            raise WorktreeError("unavailable") from None
        try:
            worktree_archive.drop(self._git, code_root, worktree_archive.PREFIX + worktree_id, oid)
        except Exception as exc:  # ArchiveError (logged there too) or OSError: the ref stays
            _LOGGER.warning("worktree: archive not dropped (%s)", type(exc).__name__)
        return Worktree.from_row({**row, "state": "ready", "updated_at": stamp})

    def _take_back(self, code_root: Path, row: WorktreeRow, made: list[Path]) -> None:
        """Undo a restore that failed once its tree may be there: the tree and the scratch folder
        this restore made go, and the row is `removed` again. A tree that cannot go keeps both,
        and its row `kept`."""
        gone = not os.path.lexists(row["path"]) or self._drop_half_made(
            code_root, row, restoring=True
        )
        if gone:
            self._unmake(made)
        self._settle_revived(row["worktree_id"], "removed" if gone else "kept")

    def _restore_scratch(self, row: WorktreeRow, made: list[Path]) -> None:
        """Under the lease, before the add: a work-home tree gets its scratch folder back, made
        private and empty and recorded in `made`, or an existing private one kept as it is. A
        work-home row the store no longer calls managed, or a scratch path that is not a private
        folder, is `unavailable`. A tree in the private area has none."""
        scratch = self._home_scratch(row)
        if scratch is None:
            if Path(row["path"]).parent == self._area or self._adopted(row["worktree_id"]):
                return
            raise WorktreeError("unavailable")
        try:
            created = create_private_directory(scratch)
        except ProtectionError:
            with suppress(OSError):
                scratch.rmdir()  # made but not private; `mkdir` on an existing path never raises
            raise WorktreeError("unavailable") from None
        except OSError:
            raise WorktreeError("unavailable") from None
        if created:
            made.append(scratch)
            return
        try:
            require_private_directory(scratch)
        except OSError, ProtectionError:
            raise WorktreeError("unavailable") from None

    @staticmethod
    def _unmake(made: list[Path]) -> None:
        """Remove the scratch folder a restore made, while it is still empty."""
        if made:
            with suppress(OSError):
                made[0].rmdir()

    def _restore_args(self, code_root: Path, row: WorktreeRow, head: str) -> tuple[str, ...]:
        """`worktree add --no-checkout`'s arguments for the row's tree: its branch made again at
        `head` when it is gone, else the branch itself while it names `head` and no worktree,
        the main folder included, has it checked out. Refuses `worktree_busy` while anything
        sits at the path, `branch_exists` while the branch is gone but another one keeps Git
        from making it again (`_clashing`: a folder of its name, one in its folder),
        `branch_in_use` while a worktree has the branch checked out, else `branch_moved` when it
        names another commit."""
        path, branch = row["path"], row["branch"]
        if os.path.lexists(path):
            raise WorktreeError("worktree_busy")
        try:
            taken = _clashing(
                self._git.output(code_root, "for-each-ref", "--format=%(refname)", "refs/heads"),
                branch,
            )
            if not taken:
                return ("-b", branch, path, head)
            if _HEADS + branch not in taken:
                raise WorktreeError("branch_exists")
            raw = self._git.output(
                code_root,
                "for-each-ref",
                "--format=%(objectname)%00%(worktreepath)",
                f"refs/heads/{branch}",
            )
        except CodeError as exc:
            raise WorktreeError(exc.code) from None
        if not raw:
            raise WorktreeError("git_failed")  # gone between the two reads, under the lease
        current, _, holder = raw.removesuffix("\n").partition("\0")
        if not _OID.fullmatch(current) or "\n" in holder:
            raise WorktreeError("git_failed")
        if current == head and not holder:
            return (path, branch)
        raise WorktreeError("branch_in_use" if holder else "branch_moved")

    def _settle_revived(self, worktree_id: str, state: str) -> None:
        """Move a row this restore set to `creating` on to `state`; a failure is logged and
        the launch's recovery settles the row."""
        try:
            self._store.update_worktree_state(worktree_id, "creating", state, now_iso())
        except StateError as exc:
            _LOGGER.warning("worktree: restore not recorded (%s)", exc.code)
