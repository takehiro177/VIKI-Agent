"""The list of worktrees `git worktree list` shows that the app did not make.

`OutsideService.list` reads one `worktree list`, classifies every tree (`outside_rules.classify`),
and gives each present `outside` tree and each gone one a dry verdict from a light probe: `git
status` and the commits no other ref has, nothing like the full walk a removal makes. The same
`status` names the tree's ignored entries as Git collapses them (`--ignored=matching`: a folder an
ignore pattern matches is one entry, never walked), which a removal deletes with the tree and no
archive holds; a row carries their count and the first `IGNORED_SHOWN`, or a null count when they
were not read. `row` is the same answer for one tree, probing no other. The probe of
all trees shares one deadline (`LIST_DEADLINE_S`); a tree not reached reads `not_checked`. Each
probe is three Git commands under the Git timeout, so one tree costs at most about 15 seconds.

A tree whose probe found no changes is also asked whether its work is proven merged
(`merge_proof`): the base commits are read once per list, the pull request index (a fresh one per
list, from the `pr_index` factory) is fetched before any tree is probed and only while
`GH_TIMEOUT_S` of the deadline remains, and each tree is then proven through the index's cache. The
proof runs at the code folder, never inside a tree the app did not make. A tree proven merged reads
`merged`; a locked one keeps `locked` and carries the proof; a tree with an open pull request says
so. Any failure of the proof or the index leaves the row as it would read without them.

A tree the app did not make is not trusted: every Git command in it runs inside `CodeGit.pinned`,
with the repository's own admin folder, on the calling thread (a pin binds the thread that opened
it, so `list` is synchronous and a caller moves the whole call to a worker thread). A tree whose
admin folder cannot be found, or whose `.git` does not point back at it, has no probe and reads
`unreadable`. Nothing here writes, moves, locks or prunes: `status` runs with
`--no-optional-locks`, so it does not even refresh the index.
Git's text is untrusted; a path or a lock reason is only ever shown, never read as an instruction.
"""

from __future__ import annotations

import logging
import os
import re
import stat
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from viki_agent.code import git_guard
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit, admin_dir, status_records
from viki_agent.code.merge_proof import (
    NOT_PROVEN,
    Bases,
    NoPrIndex,
    PrIndex,
    Proof,
    candidate_bases,
    prove,
)
from viki_agent.code.outside_rules import (
    Code,
    OutsideEntry,
    OutsideProbe,
    actions,
    base_names,
    classify,
    guard,
    verdict,
)
from viki_agent.code.worktree_probe import _unpushed
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.storage import SessionStore
from viki_agent.workspaces import DenyEntry, WorkspaceService, root_key

_LOGGER = logging.getLogger(__name__)
LIST_DEADLINE_S = 40.0  # the whole probe's budget, so the list fits under the client's 120 s
IGNORED_SHOWN = 5  # the ignored entries a row names; its count covers them all
_OID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
# The folders an ignored entry is most likely only a rebuildable copy of; a row names the other
# ignored entries first.
_REBUILDABLE = frozenset(
    {"node_modules", "dist", "build", "__pycache__", "target", "venv", ".venv"}
)
_GITLINK = "160000"
# Rows of the app that are not yet `removed`: the trees it manages.
_LIVE_STATES = ("creating", "ready", "removing", "kept")
# The deny entries (`workspaces.denied_roots`) a tree may not be, lie under or lie around, and
# those it may not be or lie around, whose own contents are free.
_PROTECTED = frozenset(
    {"data_dir", "edge_profile", "scratch", "install", *(f"{row.id}_home" for row in PROVIDERS)}
)
_EXACT = frozenset({"profile", "drive_root"})


@dataclass(frozen=True)
class OutsideRow:
    """One tree the app did not make, as the window shows it. `kind` is the wire `class`;
    `branch` is the short name, None without one; `head` is the commit `worktree list` printed;
    `count` is the changed files of `has_changes` or the unpushed commits of `only_here`.
    `ignored_count` is how many ignored entries the probe found (None when it did not read them)
    and `ignored` the first `IGNORED_SHOWN` of them, relative paths as Git printed them: untrusted
    text, only ever shown. `merge` is how a `merged` or `locked` tree's work was proven merged,
    `"pr"` when `pr_number` is a merged pull request and `"git"` for a git proof, else None;
    `pr_number` is that merged pull request or, for a tree not proven by one, its open one;
    `pr_open` is whether the tree's branch has an open pull request."""

    path: str
    branch: str | None
    head: str
    kind: Literal["outside", "missing"]
    verdict: Code
    count: int | None
    lock_reason: str
    remove: bool
    adopt: bool
    forget: bool
    unlock_needed: bool
    ignored_count: int | None = None
    ignored: tuple[str, ...] = ()
    merge: Literal["pr", "git"] | None = None
    pr_number: int | None = None
    pr_open: bool = False

    def as_json(self) -> dict[str, object]:
        """The wire row, snake_case, with `kind` as `class`."""
        return {
            "path": self.path,
            "branch": self.branch,
            "head": self.head,
            "class": self.kind,
            "verdict": self.verdict,
            "count": self.count,
            "lock_reason": self.lock_reason,
            "remove": self.remove,
            "adopt": self.adopt,
            "forget": self.forget,
            "unlock_needed": self.unlock_needed,
            "ignored_count": self.ignored_count,
            "ignored": list(self.ignored),
            "merge": self.merge,
            "pr_number": self.pr_number,
            "pr_open": self.pr_open,
        }


@dataclass(frozen=True)
class OutsideListing:
    """`rows` in the order Git lists them (the main checkout, a registered folder, a managed tree
    and a `.claude/worktrees` one are not rows), `claude_count` those `.claude/worktrees` trees,
    and `base` the sorted branch names that count as the base."""

    rows: tuple[OutsideRow, ...]
    claude_count: int
    base: tuple[str, ...]

    def as_json(self) -> dict[str, object]:
        return {
            "rows": [row.as_json() for row in self.rows],
            "claude_count": self.claude_count,
            "base": list(self.base),
        }


def _exists(path: str) -> bool:
    """Whether something is at `path`; an error other than "not there" propagates, and
    `classify` reads it as present."""
    try:
        os.lstat(path)
    except FileNotFoundError, NotADirectoryError:
        return False
    return True


def points_at(tree: Path, admin: Path) -> bool:
    """Whether `<tree>/.git` is a plain file reading `gitdir: <admin>`, compared by real path;
    False when it is not there or cannot be read. Reads that file only, never Git."""
    pointer = tree / ".git"
    try:
        if not stat.S_ISREG(pointer.lstat().st_mode):
            return False
        text = git_guard._pointer(pointer)
        if not text.startswith("gitdir: "):
            return False
        named = Path(tree, text.removeprefix("gitdir: "))
        return os.path.normcase(os.path.realpath(named)) == os.path.normcase(
            os.path.realpath(admin)
        )
    except OSError, ValueError, CodeError:  # unreadable, too long, not text
        return False


def _heads(raw: str) -> dict[str, str]:
    """Each tree's `HEAD` commit in `worktree list --porcelain -z` output, by `root_key`; the
    parsed listing does not keep it. The output was already read strictly."""
    heads: dict[str, str] = {}
    key: str | None = None
    for field in raw.split("\0"):
        if field.startswith("worktree "):
            key = root_key(field[len("worktree ") :])
        elif field.startswith("HEAD ") and key is not None:
            heads[key] = field[len("HEAD ") :]
    return heads


def _short(branch: str) -> str:
    return branch.removeprefix("refs/heads/")


def _provable(row: OutsideEntry, reason: str | None) -> bool:
    """Whether the list asks about a pull request and a merge for `row`: a present tree on a
    branch that no guard holds back."""
    return row.kind == "outside" and reason is None and row.entry.branch is not None


def _readable(probe: OutsideProbe) -> bool:
    """Whether `probe` is a whole one: counts that are not negative and no gitlink."""
    return (
        probe.changes is not None
        and probe.changes >= 0
        and probe.unpushed is not None
        and probe.unpushed >= 0
        and not probe.submodule
    )


def _count(raw: str) -> int:
    lines = raw.splitlines()
    if len(lines) != 1 or not lines[0].isdigit():
        raise ValueError("malformed rev-list count")
    return int(lines[0])


def _split_ignored(raw: str) -> tuple[str, tuple[str, ...]]:
    """`status --porcelain=v2 -z --ignored=matching` output without its `!` records, for
    `status_records`, and the paths of those records. A rename's second field, its origPath, is
    never read as a record. `ValueError` for unterminated output or an empty path."""
    if raw and not raw.endswith("\0"):
        raise ValueError("unterminated output")
    kept: list[str] = []
    ignored: list[str] = []
    tokens = iter(raw.split("\0")[:-1])
    for token in tokens:
        if token.startswith("! "):
            if len(token) == 2:
                raise ValueError("malformed record")
            ignored.append(token[2:])
            continue
        kept.append(token)
        if token.startswith("2 "):
            kept.append(next(tokens, ""))
    return "".join(f"{token}\0" for token in kept), tuple(ignored)


def _lists_gitlink(raw: str) -> bool:
    """Whether `ls-files -z --stage` output holds a gitlink (mode 160000). `ValueError` for
    unterminated output or a record that is not `<mode> <object> <stage>`, a tab and a path."""
    if raw and not raw.endswith("\0"):
        raise ValueError("unterminated output")
    found = False
    for record in raw.split("\0")[:-1]:
        fields, tab, path = record.partition("\t")
        parts = fields.split(" ")
        if not tab or not path or len(parts) != 3:
            raise ValueError("malformed record")
        found = found or parts[0] == _GITLINK
    return found


def _by_weight(ignored: tuple[str, ...]) -> tuple[str, ...]:
    """`ignored` with the entries that are neither dot-prefixed at a path segment's start nor a
    well-known dependency, build or cache folder first, then the rest, each group in Git's
    order."""

    def minor(path: str) -> bool:
        segments = path.rstrip("/").split("/")
        return any(segment.startswith(".") or segment in _REBUILDABLE for segment in segments)

    return (
        *(path for path in ignored if not minor(path)),
        *(path for path in ignored if minor(path)),
    )


def read_status(git: CodeGit, tree: Path) -> tuple[int, tuple[str, ...]]:
    """One read-only `status` of `tree`: the count of its changed paths and its ignored entries,
    collapsed (`--ignored=matching`: an ignored folder is one entry, not walked into). Run it
    inside `CodeGit.pinned` for a tree the app did not make. `CodeError` or `ValueError` when Git
    or the reader fails."""
    raw = git.output(
        tree,
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=normal",
        "--ignored=matching",
    )
    rest, ignored = _split_ignored(raw)
    _, records = status_records(rest)
    return len(records), ignored


class OutsideService:
    """Read-only; takes no lease. `admit_adopt(path)` is the caller's path-admission answer for
    Adopt (True only for a path that may be adopted, False for any refusal, never raising); the
    default admits none. `pr_index` makes one pull request index (`PrIndex`) per list or row call,
    so no call reads another's cache; the default answers nothing, and only git proofs count."""

    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        git: CodeGit,
        *,
        clock: Callable[[], float] = time.monotonic,
        admit_adopt: Callable[[Path], bool] = lambda _path: False,
        pr_index: Callable[[], PrIndex] = NoPrIndex,
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._git = git
        self._clock = clock
        self._admit_adopt = admit_adopt
        self._pr_index = pr_index

    def list(self, workspace_id: str) -> OutsideListing:
        """Every outside tree of the trusted code folder `workspace_id`, with verdicts. Runs on
        the calling thread, Git included: call it through `asyncio.to_thread` as one unit.
        `CodeError` for a folder that is unknown, untrusted or not a repository, and
        `git_failed` for a listing Git or the strict parser could not read."""
        rows, claude, base = self._read(workspace_id, None)
        return OutsideListing(tuple(rows), claude, tuple(sorted(base)))

    def row(self, workspace_id: str, path: str) -> OutsideRow | None:
        """`list`'s row for the tree at `path` alone: the same listing, classes and guards, and a
        probe of that one tree only. None when Git lists no such row (a managed, registered or
        main tree, or one it does not list) or `path` cannot be resolved. Synchronous, with
        `list`'s refusals."""
        from viki_agent.code.worktrees import _listing_key  # worktrees may import this module

        try:
            key = _listing_key(path)
        except OSError, ValueError:
            return None
        rows, _, _ = self._read(workspace_id, key)
        return rows[0] if rows else None

    def _read(
        self, workspace_id: str, only: str | None
    ) -> tuple[list[OutsideRow], int, frozenset[str]]:
        """The rows (of the tree whose key is `only`, else all), the `.claude/worktrees` count and
        the base names."""
        from viki_agent.code.worktrees import (  # worktrees may import this module
            _listing_key,
            parse_worktree_list,
        )

        started = self._clock()
        with self._git.workspace_operation(workspace_id):
            root = self._git.repository(workspace_id)
            raw = self._git.output(root, "worktree", "list", "--porcelain", "-z")
            try:
                listing = parse_worktree_list(raw)
            except ValueError:
                raise CodeError("git_failed") from None
            heads = _heads(raw)
            registered = {w.root.key for w in self._workspaces.list(kind=None)}
            managed = {
                _listing_key(row["path"]) for row in self._store.worktrees_in_states(_LIVE_STATES)
            }
            # A path is recorded once in all, so a tree made again where the app removed one can
            # be neither removed nor adopted (`WorktreeService._recorded`).
            removed = {
                _listing_key(row["path"]) for row in self._store.worktrees_in_states(("removed",))
            }
            entries = classify(listing, registered=registered, managed=managed, exists=_exists)
            main_branch = entries[0].entry.branch
            base = base_names(main_branch, self._remote_heads(root))
            protected, exact = self._protected(registered)
            common = self.common_dir(root)
            todo: list[tuple[OutsideEntry, str, str | None]] = []
            for row in entries:
                if row.kind not in ("outside", "missing") or only not in (None, row.key):
                    continue
                head = heads.get(row.key, "")
                if not _OID.fullmatch(head):
                    continue  # Git prints a HEAD for every tree but a bare one
                reason = guard(row, protected_keys=protected, base_names=base, exact_keys=exact)
                todo.append((row, head, reason))
            index = self._pr_index()
            self._fetch(
                root, index, [row for row, _head, reason in todo if _provable(row, reason)], started
            )
            bases: Bases | None = None
            rows: list[OutsideRow] = []
            for row, head, reason in todo:
                probe, ignored, timed_out = None, None, False
                if reason is None:
                    if self._clock() - started >= LIST_DEADLINE_S:
                        timed_out = True
                    else:
                        probe, ignored = self._probe(root, common, row, head)
                proof = NOT_PROVEN
                if probe is not None and _provable(row, reason) and _readable(probe):
                    if probe.changes == 0:
                        if bases is None:  # the base commits are read once per list
                            bases = candidate_bases(self._git, root, main_branch, None)
                        known = bases
                    else:
                        known = Bases(base)  # only its pull request is asked: no git proof runs
                    branch = None if row.entry.branch is None else _short(row.entry.branch)
                    proof = self._prove(root, branch, head, known, index, probe.unpushed)
                answer = verdict(
                    row, probe, timed_out=timed_out, guard=reason, merged=proof.kind is not None
                )
                shown = self._row(row, head, answer, ignored, proof)
                if row.kind == "outside" and row.key in removed:
                    shown = replace(shown, remove=False, adopt=False, unlock_needed=False)
                rows.append(shown)
            claude = sum(1 for row in entries if row.kind == "claude")
        return rows, claude, base

    def common_dir(self, root: Path) -> Path | None:
        """The repository's common Git folder (`admin_dir`'s first argument), None when Git
        does not give an absolute one."""
        try:
            text = self._git.output(
                root, "rev-parse", "--path-format=absolute", "--git-common-dir"
            ).strip()
        except CodeError as exc:
            if exc.code == "git_settings_changed":
                raise
            return None
        common = Path(text) if text else None
        return common if common is not None and common.is_absolute() else None

    def _row(
        self,
        row: OutsideEntry,
        head: str,
        answer: tuple[Code, int],
        ignored: tuple[str, ...] | None,
        proof: Proof = NOT_PROVEN,
    ) -> OutsideRow:
        code, count = answer
        shown = code in ("merged", "locked")
        entry = row.entry
        allowed = actions(row, code, admit_adopt=False)
        if allowed.remove:
            allowed = actions(row, code, admit_adopt=self._admit_adopt(Path(entry.path)))
        return OutsideRow(
            path=entry.path,
            branch=None if entry.branch is None else entry.branch.removeprefix("refs/heads/"),
            head=head,
            kind="missing" if row.kind == "missing" else "outside",
            verdict=code,
            count=count if code in ("has_changes", "only_here") else None,
            lock_reason=entry.lock_reason,
            remove=allowed.remove,
            adopt=allowed.adopt,
            forget=allowed.forget,
            unlock_needed=allowed.unlock_needed,
            ignored_count=None if ignored is None else len(ignored),
            ignored=() if ignored is None else _by_weight(ignored)[:IGNORED_SHOWN],
            merge=proof.merge if shown else None,
            pr_number=proof.pr_number if shown or not proof.pr_merged else None,
            pr_open=proof.pr_open,
        )

    def _fetch(self, root: Path, index: PrIndex, rows: list[OutsideEntry], started: float) -> None:
        """Make `index` ready for each tree's branch, before any tree is probed, each fetch only
        while a wait for a `gh` slot and its listing (`GH_TIMEOUT_S`) still fits the deadline;
        once one does not, the rest are skipped. The waits are part of the list's own clock. A
        failure or a skipped fetch leaves that tree without an answer."""
        # issues imports code_remote, which imports worktrees, which may import this module
        from viki_agent.code.issues import GH_TIMEOUT_S

        for row in rows:
            if self._clock() - started > LIST_DEADLINE_S - GH_TIMEOUT_S:
                return
            branch = None if row.entry.branch is None else _short(row.entry.branch)
            if branch is None:
                continue
            try:
                index.fetch(root, branch)
            except Exception as exc:  # the protocol never raises; one that does answers nothing
                _LOGGER.warning("code: outside list PR index failed (%s)", type(exc).__name__)

    def _prove(
        self,
        root: Path,
        branch: str | None,
        head: str,
        bases: Bases,
        index: PrIndex,
        unpushed: int | None,
    ) -> Proof:
        """`merge_proof.prove` at the code folder, never in the tree, with the probe's unpushed
        count, as a Remove proves it; NOT_PROVEN when it cannot say. A `git_settings_changed`
        refusal propagates, as it does from `_probe`."""
        try:
            return prove(
                self._git, root, branch=branch, head=head, bases=bases, pr=index, unpushed=unpushed
            )
        except CodeError as exc:
            if exc.code == "git_settings_changed":
                raise
        except ValueError, OSError, RuntimeError:
            pass
        return NOT_PROVEN

    def _remote_heads(self, root: Path) -> list[str]:
        """The targets of every `refs/remotes/<remote>/HEAD`, as full refs."""
        raw = self._git.output(root, "for-each-ref", "--format=%(symref)", "refs/remotes")
        return [line for line in raw.splitlines() if line.startswith("refs/remotes/")]

    def _protected(self, registered: set[str]) -> tuple[set[str], set[str]]:
        """The folders a tree may not be, lie under or lie around (registrations and the app's
        own), and those it may only not be or lie around (home, the profile root, drive roots)."""
        protected, exact = set(registered), set[str]()
        for entry in self._workspaces.deny():
            if isinstance(entry, DenyEntry):
                if entry.category in _PROTECTED:
                    protected.add(entry.key)
                elif entry.category in _EXACT:
                    exact.add(entry.key)
        return protected, exact

    def _probe(
        self, root: Path, common: Path | None, row: OutsideEntry, head: str
    ) -> tuple[OutsideProbe | None, tuple[str, ...] | None]:
        """The light probe of one tree, None when it could not be read, and its ignored entries
        (`read_status`), None when not read. A gone tree has no folder: only whether its HEAD is
        reachable from nothing else (at the project root). A present one whose `.git` does not
        point back at that admin folder (`points_at`: another repository made at a path Git still
        lists) is not read; any other is read inside `CodeGit.pinned`, on this thread."""
        entry = row.entry
        try:
            tree = Path(entry.path)
            admin = None if common is None else admin_dir(common, tree)
            if admin is None:
                return None, None
            if row.kind == "missing":
                if not (entry.detached or entry.branch is None):
                    return OutsideProbe(None, None), None
                raw = self._git.output(
                    root, "rev-list", "--count", head, "--not", "--branches", "--tags", "--remotes"
                )
                return OutsideProbe(None, None, _count(raw) > 0), None
            if not points_at(tree, admin):
                return None, None
            branch = None if entry.branch is None else entry.branch.removeprefix("refs/heads/")
            with self._git.pinned(tree, admin):
                changes, ignored = read_status(self._git, tree)
                staged = self._git.output(tree, "--no-optional-locks", "ls-files", "-z", "--stage")
                probe = OutsideProbe(
                    changes, _unpushed(self._git, tree, branch), submodule=_lists_gitlink(staged)
                )
                return probe, ignored
        except CodeError as exc:
            if exc.code == "git_settings_changed":
                raise
            return None, None
        except ValueError, OSError:
            return None, None


__all__ = [
    "IGNORED_SHOWN",
    "LIST_DEADLINE_S",
    "OutsideListing",
    "OutsideRow",
    "OutsideService",
    "points_at",
    "read_status",
]
