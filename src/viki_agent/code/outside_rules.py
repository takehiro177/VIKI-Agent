"""Pure rules for the worktrees `git worktree list` shows that the app did not make.

`classify` gives each listed tree one class (first match: the main checkout, a registered code
folder, a row the app manages, a Claude Code worktree, a gone folder, else `outside`). `guard`
names a reason an `outside` or `missing` tree takes no action, `verdict` is the dry answer the list
shows for it, and `actions` is what that answer lets the owner do. All of it reads text Git
printed, which is untrusted: an unknown class, code or missing fact allows nothing, and a lock
reason is only ever cleaned and shown (`clean_reason`), never read as an instruction. No Git, no
disk, no state: the caller passes in every fact, including whether a folder exists.
"""

from __future__ import annotations

from collections.abc import Callable, Collection, Iterable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, cast

from viki_agent.workspaces import _under

if TYPE_CHECKING:
    from viki_agent.code.worktrees import WorktreeEntry

MAX_REASON = 200  # the most characters of a lock reason kept
_DEFAULT_BASES = ("main", "master")
_CLAUDE_DIR = (".claude", "worktrees")

Kind = Literal["main", "registered", "managed", "claude", "missing", "outside"]
Code = Literal[
    "holds_base",
    "protected",
    "detached",
    "locked",
    "gone",
    "gone_unique",
    "has_changes",
    "only_here",
    "merged",
    "clean",
    "unreadable",
    "not_checked",
    "submodule",
    "none",
]
_GUARDS: frozenset[str] = frozenset({"protected", "holds_base", "detached"})
# The codes under which a tree may still be removed (present) or forgotten (gone). A whitelist,
# so a code this module does not know allows nothing.
_REMOVABLE: frozenset[str] = frozenset(
    {"clean", "merged", "has_changes", "only_here", "locked", "not_checked"}
)
_FORGETTABLE: frozenset[str] = frozenset({"gone", "locked"})


@dataclass(frozen=True)
class OutsideEntry:
    """One listed tree with its class. `key` is its `root_key` in the listing."""

    entry: WorktreeEntry
    key: str
    kind: Kind


@dataclass(frozen=True)
class OutsideProbe:
    """The light probe's facts for one tree; None is a fact that could not be read. `changes` is
    the count of changed paths in `git status`, `unpushed` the commits no branch, tag or remote
    has, `unique` (a gone tree with a detached HEAD only) whether its HEAD is reachable from no
    branch, tag or remote, and `submodule` (a present tree only) whether its index holds a
    gitlink, a submodule whose own changes a pinned `status` does not read."""

    changes: int | None
    unpushed: int | None
    unique: bool | None = None
    submodule: bool = False


@dataclass(frozen=True)
class OutsideActions:
    remove: bool
    adopt: bool
    forget: bool
    unlock_needed: bool


def clean_reason(text: str) -> str:
    """A lock reason as plain display text: every character that is not printable (control and
    format characters, line breaks, bidi marks, lone surrogates) becomes a space, runs of space
    collapse, and the result is cut to `MAX_REASON` characters."""
    spaced = "".join(character if character.isprintable() else " " for character in text)
    return " ".join(spaced.split())[:MAX_REASON].rstrip()


def classify(
    listing: Mapping[str, WorktreeEntry],
    *,
    registered: Collection[str],
    managed: Collection[str],
    exists: Callable[[str], bool],
) -> list[OutsideEntry]:
    """Every tree of `listing` (keyed by `root_key`, the main checkout first, as
    `parse_worktree_list` returns it) with its class. `registered` and `managed` are `root_key`s;
    `exists` is asked only for a tree no earlier class took, and an answer it cannot give reads
    as present."""
    rows: list[OutsideEntry] = []
    for index, (key, entry) in enumerate(listing.items()):
        kind: Kind
        if index == 0:
            kind = "main"
        elif key in registered:
            kind = "registered"
        elif key in managed:
            kind = "managed"
        elif _in_claude_dir(entry.path):
            kind = "claude"
        elif entry.prunable or not _present(exists, entry.path):
            kind = "missing"
        else:
            kind = "outside"
        rows.append(OutsideEntry(entry, key, kind))
    return rows


def base_names(main_branch: str | None, remote_heads: Iterable[str]) -> frozenset[str]:
    """The branch names a tree must not hold to be removed: the main checkout's branch, each
    `refs/remotes/<remote>/HEAD` target (as `refs/remotes/<remote>/<name>`) and `main` and
    `master`. Names are case-folded, as `guard` compares them."""
    names: set[str] = set(_DEFAULT_BASES)
    if main_branch:
        names.add(main_branch.removeprefix("refs/heads/"))
    for head in remote_heads:
        if head.startswith("refs/remotes/"):
            _remote, _, name = head.removeprefix("refs/remotes/").partition("/")
            if name:
                names.add(name)
        elif head:
            names.add(head.removeprefix("refs/heads/"))
    return frozenset(name.casefold() for name in names)


def guard(
    row: OutsideEntry,
    *,
    protected_keys: Collection[str],
    base_names: Collection[str],
    exact_keys: Collection[str] = (),
) -> str | None:
    """Why an `outside` or `missing` tree takes no action, else None; any other class has no
    guard (it never has an action). In order: `protected` (the tree is, lies under or lies around
    a `protected_keys` folder, or is or lies around an `exact_keys` folder, whose own contents are
    not protected), `holds_base` (its branch is in `base_names`, case-folded), `detached` (an
    `outside` tree with no branch; a gone one is judged by whether its HEAD is unique)."""
    if row.kind not in ("outside", "missing"):
        return None
    key = row.key
    if any(key == other or _under(key, other) or _under(other, key) for other in protected_keys):
        return "protected"
    if any(key == other or _under(other, key) for other in exact_keys):
        return "protected"
    branch = row.entry.branch
    if branch is not None and branch.removeprefix("refs/heads/").casefold() in base_names:
        return "holds_base"
    if row.kind == "outside" and _headless(row.entry):
        return "detached"
    return None


def verdict(
    row: OutsideEntry,
    probe: OutsideProbe | None,
    *,
    timed_out: bool,
    guard: str | None = None,
    merged: bool = False,
) -> tuple[Code, int]:
    """The dry answer for a tree and the count it carries (`has_changes`, `only_here`, else 0).
    A `guard` wins; a class other than `outside` and `missing` answers `none`. Any tree needs a
    probe (`unreadable` without one, `not_checked` when the list ran out of time); for a gone tree
    the probe is finding its admin folder, which a Forget needs. A present tree needs a whole probe
    before its lock or its changes count, and one whose index holds a gitlink answers `submodule`
    before either. `merged` (the caller's proof that the tree's work is merged into a base) turns
    `clean` and `only_here` into `merged`; a lock, changes, a submodule or a missing fact answer as
    before, and a gone tree never reads `merged`. A gone tree with no branch is `gone_unique` when
    its HEAD is reachable from nothing else, and `unreadable` or `not_checked` when that is not
    known."""
    if row.kind not in ("outside", "missing"):
        return "none", 0
    if guard in _GUARDS:
        return cast(Code, guard), 0
    if row.kind == "missing":
        if probe is None:
            return ("not_checked" if timed_out else "unreadable"), 0
        if _headless(row.entry):
            if probe.unique is None:
                return ("not_checked" if timed_out else "unreadable"), 0
            if probe.unique:
                return "gone_unique", 0
        return ("locked" if row.entry.locked else "gone"), 0
    if probe is None:
        return ("not_checked" if timed_out else "unreadable"), 0
    if probe.submodule:
        return "submodule", 0
    changes, unpushed = probe.changes, probe.unpushed
    if changes is None or unpushed is None or changes < 0 or unpushed < 0:
        return "unreadable", 0
    if row.entry.locked:
        return "locked", 0
    if changes:
        return "has_changes", changes
    if merged:
        return "merged", 0
    if unpushed:
        return "only_here", unpushed
    return "clean", 0


def actions(row: OutsideEntry, code: str, *, admit_adopt: bool) -> OutsideActions:
    """What `code` (a `verdict` answer) lets the owner do with the tree. `remove` and `adopt` are
    for a present `outside` tree, `forget` for a `missing` one, `unlock_needed` when the tree is
    locked and one of those is allowed; `admit_adopt` is the caller's path-admission answer."""
    remove = row.kind == "outside" and code in _REMOVABLE
    forget = row.kind == "missing" and code in _FORGETTABLE
    return OutsideActions(
        remove=remove,
        adopt=remove and admit_adopt,
        forget=forget,
        unlock_needed=(remove or forget) and row.entry.locked,
    )


def _headless(entry: WorktreeEntry) -> bool:
    return entry.detached or entry.branch is None


def _present(exists: Callable[[str], bool], path: str) -> bool:
    try:
        return exists(path)
    except OSError, ValueError:
        return True


def _in_claude_dir(path: str) -> bool:
    """True when `path` has a `.claude/worktrees/<name>` run of segments, any case, either
    separator."""
    segments = path.replace("\\", "/").casefold().split("/")
    return any(
        tuple(segments[start : start + 2]) == _CLAUDE_DIR and segments[start + 2] != ""
        for start in range(len(segments) - 2)
    )


__all__ = [
    "MAX_REASON",
    "Code",
    "Kind",
    "OutsideActions",
    "OutsideEntry",
    "OutsideProbe",
    "actions",
    "base_names",
    "classify",
    "clean_reason",
    "guard",
    "verdict",
]
