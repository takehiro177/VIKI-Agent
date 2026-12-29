"""Whether a branch's work is proven merged, for every caller that may delete a branch.

A worktree's tree, scratch and local branch go only when its HEAD is proven merged into a base
commit: an ancestor of it (`merge-base --is-ancestor`), merged into it by content (`merge-tree
--write-tree` gives the base's own tree, as after a squash merge), or the head of a merged pull
request into a base (`PrIndex`, answered from a per-run cache) or an ancestor of one (a stacked
branch, merged inside another's pull request). The tree proof counts only for
a branch with no commit of its own (none that no other branch, tag or remote-tracking ref holds):
its net diff can be empty while its commits exist nowhere else. Nor for a branch that changes no
file since its merge base (an empty commit, a commit and its revert): every base holds that much.
Nor does it count, or run, where
the configuration Git reads there defines a merge driver of its own (`merge.<name>.driver`, named
from any attributes file or `merge.default`): merge-tree would start that program, and a driver
that keeps one side (`merge=ours`) can drop the branch's work and still give the base's tree;
built-in drivers start none and stay. But Git's built-in `union` keeps both sides' lines, so a
line the branch deleted beside one the base added stays and merge-tree gives the base's tree:
the tree proof does not count when a path either side changed since their merge base merges by
`union` (its `merge` attribute, or `merge.default` for a path without one), nor when more than
`MAX_TREE_PATHS` paths changed. The bases are the commits of the branches
`outside_rules.base_names` names, local and remote-tracking, never the branch's own refs.

Git runs only at the code root, through `CodeGit`, and every doubt answers `NOT_PROVEN`: a
conflict, a non-zero exit (Git before 2.38 has no `--write-tree`), a timeout, a missing or
unreadable ref, or an output shape other than the expected one. A `git_settings_changed` refusal
propagates, as in `worktree_probe.inspect`. This module imports neither `code_remote`, `issues`
nor `worktrees` (an import cycle); the PR index comes in through the `PrIndex` protocol.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from functools import partial
from pathlib import Path
from typing import Literal, Protocol

from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import _ASKED, _LOST, CodeGit, _asked, chunks, nul_fields
from viki_agent.code.outside_rules import base_names

MAX_BASES = 8
MERGE_TREE_TIMEOUT_S = 10.0
# The most changed paths the tree proof reads attributes for; more is not proven by tree.
MAX_TREE_PATHS = 2000

_LOGGER = logging.getLogger(__name__)
# The tree proof's question: the repository's own merge drivers and its default one, with the
# query's own setting.
_DEFAULT = "merge.default"
_DRIVERS = rf"^({re.escape(_ASKED)}|merge\..*\.driver|{re.escape(_DEFAULT)})$"
_UNION = "union"
_OID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_FORMAT = "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(tree)%00%(symref)"
_HEADS = "refs/heads/"
_REMOTES = "refs/remotes/"

# A reflog subject Git writes for a commit made on that branch. A fast-forward (`git cherry-pick
# --ff` makes one too), a reset and a branch's creation write others, and so does a rebase, which a
# branch without commits can have.
_COMMITTED = re.compile(
    r"(commit( \((amend|merge|cherry-pick)\))?|cherry-pick(?!: fast-forward$)|revert"
    r"|(merge|pull)\b.*(?=: Merge made by )): "
)

ProofKind = Literal["ancestor", "tree", "pr"]


@dataclass(frozen=True)
class Base:
    """One base branch's commit: its full ref, its commit id and that commit's tree id."""

    ref: str
    oid: str
    tree: str


@dataclass(frozen=True)
class Bases:
    """A code root's base names (case-folded, `outside_rules.base_names`), which the PR rule
    matches a PR's base against, and the base commits the git proofs compare with."""

    names: frozenset[str] = frozenset()
    refs: tuple[Base, ...] = ()


@dataclass(frozen=True)
class MergedHead:
    """A merged PR into a base name: its number, its head commit and that head's branch name."""

    number: int
    oid: str
    branch: str


@dataclass(frozen=True)
class PrAnswer:
    """A PR index's answer for one branch and head: the newest merged PR whose head is that
    head and whose base is a base name, and the newest open PR of the branch. `heads` are all the
    merged PRs into a base name, newest first, whatever their head. `partial` says a repository
    that may hold one of the branch's could not be listed, and `elsewhere` that none could be
    asked at all: no remote is a repository GitHub knows."""

    merged: int | None = None
    open: int | None = None
    partial: bool = False
    elsewhere: bool = False
    heads: tuple[MergedHead, ...] = field(default=(), compare=False)


@dataclass(frozen=True)
class Proof:
    """`kind` is how the work was proven merged, None when it was not. `pr_number` is the
    merged PR when one is known (even when git proved first), else the open PR; `pr_merged`
    tells which. `base` is the ref a git proof matched and `base_oid` the commit it named then,
    which a branch deletion verifies first. `pr_own` says a merged PR of this very branch has
    this very head, and `pr_checked` that every repository's pull requests were known, so an
    unproven `kind` means not merged rather than unknown. `pr_partial` says a listing failed, so an
    open PR may be missing. `own_work` is `own_work`'s answer and `since_made` whether the
    worktree came to this head only after Git made it, which one restored from an archive did
    not; both are filled in only by a caller that asked."""

    kind: ProofKind | None = None
    pr_number: int | None = None
    pr_open: bool = False
    pr_merged: bool = False
    base: str | None = None
    base_oid: str | None = None
    pr_own: bool = field(default=False, compare=False)
    pr_checked: bool = field(default=False, compare=False)
    pr_partial: bool = field(default=False, compare=False)
    own_work: bool | None = field(default=None, compare=False)
    since_made: bool = field(default=False, compare=False)

    @property
    def merge(self) -> Literal["pr", "git"] | None:
        """The wire's `merge`: `"pr"` when proven and `pr_number` is a merged PR."""
        if self.kind is None:
            return None
        return "pr" if self.pr_merged else "git"


NOT_PROVEN = Proof()


class PrIndex(Protocol):
    """Pull requests for one run. `fetch` may run gh and never raises; `answer` reads only
    what `fetch` cached, runs neither gh nor git, and is None when nothing is known."""

    def fetch(self, code_root: Path, branch: str) -> None: ...

    def answer(
        self, code_root: Path, branch: str, head: str, names: frozenset[str]
    ) -> PrAnswer | None: ...


class NoPrIndex:
    """No pull request answers: only the git proofs count."""

    def fetch(self, code_root: Path, branch: str) -> None:
        return None

    def answer(
        self, code_root: Path, branch: str, head: str, names: frozenset[str]
    ) -> PrAnswer | None:
        return None


def _own(ref: str, branch: str | None) -> bool:
    """Whether `ref` is `branch`'s own local ref, or a remote-tracking ref ending in its name,
    compared case-folded."""
    if branch is None:
        return False
    folded, own = ref.casefold(), branch.casefold()
    return folded == _HEADS + own or (folded.startswith(_REMOTES) and folded.endswith("/" + own))


def _short(ref: str) -> str:
    """`<n>` of `refs/heads/<n>` or `refs/remotes/<remote>/<n>` ("" for neither)."""
    if ref.startswith(_HEADS):
        return ref.removeprefix(_HEADS)
    if ref.startswith(_REMOTES):
        return ref.removeprefix(_REMOTES).partition("/")[2]
    return ""


def _bases(raw: str, main_branch: str | None, branch: str | None) -> Bases:
    """`Bases` from `for-each-ref` output in `_FORMAT`; `ValueError` for any malformed line."""
    if raw and not raw.endswith("\n"):
        raise ValueError("unterminated for-each-ref output")
    commits: list[Base] = []
    targets: list[str] = []
    for line in raw.split("\n")[:-1]:
        fields = line.split("\0")
        if len(fields) != 5:
            raise ValueError("malformed for-each-ref line")
        ref, kind, oid, tree, symref = fields
        if not ref.startswith((_HEADS, _REMOTES)) or not _OID.fullmatch(oid):
            raise ValueError("malformed for-each-ref line")
        if kind == "commit" and not _OID.fullmatch(tree):
            raise ValueError("malformed for-each-ref line")
        if symref:
            if ref.startswith(_REMOTES) and symref.startswith(_REMOTES):
                targets.append(symref)  # as `OutsideService._remote_heads` reads them
        elif kind == "commit":
            commits.append(Base(ref, oid, tree))
    names = base_names(main_branch, targets)
    kept = [
        base
        for base in commits
        if _short(base.ref) and _short(base.ref).casefold() in names and not _own(base.ref, branch)
    ]
    remote = sorted((base for base in kept if base.ref.startswith(_REMOTES)), key=_ref)
    local = sorted((base for base in kept if base.ref.startswith(_HEADS)), key=_ref)
    return Bases(names, tuple([*remote, *local][:MAX_BASES]))


def _ref(base: Base) -> str:
    return base.ref


def candidate_bases(
    git: CodeGit, code_root: Path, main_branch: str | None, branch: str | None
) -> Bases:
    """The base names and base commits of the repository at `code_root`, from one
    `for-each-ref` there: commit refs (never a symbolic ref) under `refs/heads/` and
    `refs/remotes/<remote>/` whose name is a base name, case-folded, but none of `branch`'s
    own; remote-tracking first, each group sorted, at most `MAX_BASES`. `main_branch` is the
    main checkout's branch. An unreadable answer is an empty `Bases`, which proves nothing."""
    try:
        with git.operation(code_root):
            raw = git.output(code_root, "for-each-ref", _FORMAT, _HEADS, _REMOTES)
        return _bases(raw, main_branch, branch)
    except CodeError as exc:
        if exc.code == "git_settings_changed":
            raise
        return Bases()
    except ValueError as exc:
        _LOGGER.warning("code: merge proof bases unreadable (%s)", type(exc).__name__)
        return Bases()


def _number(value: object) -> int | None:
    return value if type(value) is int and value > 0 else None


def pr_answer(
    pr: PrIndex, code_root: Path, branch: str, head: str, names: frozenset[str]
) -> PrAnswer:
    """The index's answer with only positive PR numbers kept; anything else is no answer, which
    is `partial`: nothing is known."""
    try:
        answer = pr.answer(code_root, branch, head, names)
    except Exception as exc:  # the protocol never raises; one that does proves nothing
        _LOGGER.warning("code: merge proof PR answer failed (%s)", type(exc).__name__)
        return PrAnswer(partial=True)
    if not isinstance(answer, PrAnswer):
        return PrAnswer(partial=True)
    return replace(answer, merged=_number(answer.merged), open=_number(answer.open))


def _inside_merged(
    git: CodeGit, code_root: Path, head: str, heads: tuple[MergedHead, ...]
) -> int | None:
    """The first of `heads` whose commit is here and has `head` as an ancestor: its merge took
    `head` along. `rev-list` lists, of the commits it is given, only those that descend from
    `head`, and skips one that is not here. None when none does or Git cannot say."""
    try:
        with git.operation(code_root):
            for group in chunks(dict.fromkeys(merged.oid for merged in heads)):
                raw = git.output(
                    code_root, "rev-list", "--ignore-missing", "--ancestry-path", *group, f"^{head}"
                )
                later = set(raw.split())
                for merged in heads:
                    if merged.oid in later:
                        return merged.number
    except CodeError as exc:
        if exc.code == "git_settings_changed":
            raise
    return None


def own_work(
    git: CodeGit,
    code_root: Path,
    *,
    branch: str,
    head: str,
    made_at: str | None,
    proof: Proof,
) -> bool | None:
    """Whether a branch whose `head` is proven merged has commits of its own, None when Git
    cannot say. A worktree just made, or only updated since, is at a commit others made: Git calls
    it merged too, and nobody has worked in it yet. So False at `made_at`, the commit the worktree
    was made at (None: not known), and True for the merged PR of this branch and head. Else True
    only when the branch's reflog says `head` itself was committed on it: a base may be
    fast-forwarded to it, but a branch updated or reset to others' work has another entry."""
    if head == made_at:
        return False
    if proof.pr_own:
        return True
    try:
        with git.operation(code_root):
            entries = git.output(
                code_root, "log", "-g", "--no-show-signature", "--format=%H %gs", _HEADS + branch,
                "--",
            )  # fmt: skip
            made = (line.partition(" ") for line in entries.splitlines())
            return any(oid == head and _COMMITTED.match(subject) for oid, _space, subject in made)
    except CodeError as exc:
        if exc.code == "git_settings_changed":
            raise
    return None


def _holds(check: Callable[[Base], bool], base: Base) -> bool:
    """`check(base)`, with any failure but a settings refusal answering False."""
    try:
        return check(base)
    except CodeError as exc:
        if exc.code == "git_settings_changed":
            raise
        return False
    except RuntimeError, ValueError, OSError:
        return False


def _merge_values(group: list[str], raw: str) -> list[str]:
    """One group's `check-attr -z merge` values: each asked path once, nothing else, else
    `ValueError`."""
    fields = nul_fields(raw)
    asked = set(group)
    if (
        len(fields) != 3 * len(asked)
        or set(fields[0::3]) != asked
        or any(attribute != "merge" for attribute in fields[1::3])
        or not all(fields[2::3])
    ):
        raise ValueError("malformed check-attr answer")
    return fields[2::3]


def _git_proof(
    git: CodeGit, code_root: Path, head: str, bases: tuple[Base, ...], *, by_tree: bool
) -> tuple[ProofKind, Base] | None:
    """The first ancestor proof over `bases`, else, when `by_tree`, the first tree proof, with
    its base."""
    if not bases:
        return None

    def ancestor(base: Base) -> bool:
        found = git.answer(code_root, "merge-base", "--is-ancestor", head, base.oid)
        return found is not None

    def union_default() -> bool | None:
        """None unless the configuration Git reads at `code_root` defines no merge driver of
        its own (`merge.<name>.driver`); else whether `merge.default` names the built-in
        `union`, which then merges every path without a `merge` attribute. merge-tree would
        start a driver's program for a file both sides changed and keep its answer, which can
        drop the branch's side (the `merge=ours` recipe) and so give the base's tree. `config`
        starts no program."""
        try:
            raw = git.git(code_root, "-c", f"{_ASKED}=1", "config", "-z", "--get-regexp", _DRIVERS)
            settings = _asked(raw)
        except CodeError as exc:
            if exc.code == "git_settings_changed":
                raise
            return None
        except Exception:  # RuntimeError, ValueError or TimeoutExpired (TID251): unknown
            return None
        default = settings.pop(_DEFAULT, "")
        return None if settings else default == _UNION

    def changed_without_union(base: Base, by_default: bool) -> bool:
        """Whether the head changes a path since its merge base with `base`, and no path either
        side changed merges by `union` (merge-tree takes the driver from the path in its result,
        which a rename on either side names): its `merge` attribute as merge-tree reads it at
        `code_root` and, where Git has `check-attr --source` (2.40), as the base's and the
        head's own attributes give it; with `by_default`, an unspecified one too. More than
        `MAX_TREE_PATHS` paths are not asked about, and answer False. A failed or odd answer
        raises."""

        def since_base(ours: str, theirs: str) -> list[str]:
            return nul_fields(
                git.output(
                    code_root,
                    "diff-tree",
                    "-r",
                    "-z",
                    "--name-only",
                    "--no-renames",
                    "--merge-base",
                    ours,
                    theirs,
                )
            )

        own = since_base(base.oid, head)
        if not own:
            return False  # nothing was merged: any base has the tree of a branch without changes
        changed = list(dict.fromkeys([*own, *since_base(head, base.oid)]))
        if len(changed) > MAX_TREE_PATHS:
            return False  # each group is three check-attr runs: too slow for a sweep
        if any(_LOST in path for path in changed):
            return False  # a name that was not UTF-8: check-attr would be asked another one
        for group in chunks(changed):
            values = [
                _merge_values(
                    group, git.output(code_root, "check-attr", "-z", "merge", "--", *group)
                )
            ]
            for source in (base.oid, head):
                answered = git.answer(
                    code_root, "check-attr", f"--source={source}", "-z", "merge", "--", *group
                )
                if answered is not None:  # None: a Git without `--source`
                    values.append(_merge_values(group, answered))
            for found in values:
                if any(v == _UNION or (by_default and v == "unspecified") for v in found):
                    return False
        return True

    def tree(base: Base) -> bool:
        try:
            raw = git.git(
                code_root,
                "merge-tree",
                "--write-tree",
                base.oid,
                head,
                timeout=MERGE_TREE_TIMEOUT_S,
            )
        except RuntimeError:  # a conflict (or an old Git): an expected "not proven", not logged
            return False
        except CodeError:  # a settings refusal must reach the caller unchanged
            raise
        except Exception:  # TimeoutExpired, which TID251 bans naming: unknown, so not proven
            raise CodeError("git_unavailable") from None
        return raw.split("\n", 1)[0] == base.tree

    try:
        with git.operation(code_root):
            for base in bases:
                if _holds(ancestor, base):
                    return "ancestor", base
            by_default = union_default() if by_tree else None
            if by_default is None:
                return None
            for base in bases:
                if _holds(tree, base) and _holds(
                    partial(changed_without_union, by_default=by_default), base
                ):
                    return "tree", base
    except CodeError as exc:  # the operation itself: the code root was not verified
        if exc.code == "git_settings_changed":
            raise
    return None


def prove(
    git: CodeGit,
    code_root: Path,
    *,
    branch: str | None,
    head: str,
    bases: Bases,
    pr: PrIndex,
    unpushed: int | None,
) -> Proof:
    """Whether `head` (a full commit id, `branch`'s HEAD; None for a detached one) is proven
    merged into one of `bases`, in order: ancestor, tree, then the merged PR `pr` answers from
    its cache (the caller fetches first; this never does), then a merged PR whose head has `head`
    as an ancestor. The tree proof counts only when
    `unpushed`, `branch`'s commits no other branch, tag or remote-tracking ref holds
    (`worktree_probe._unpushed`), is 0: None (unread) or more never proves by tree, nor does a
    repository with a merge driver of its own, or one whose drivers cannot be read, nor a base
    since whose merge base `head` changes no file, or either side changed a path merged by `union`
    or more than `MAX_TREE_PATHS` paths. Every base is checked once per commit, and `branch`'s own
    refs are skipped whatever `bases` holds. A branch that is itself a base name is never proven,
    nor is a `head` that is no commit id."""
    if not _OID.fullmatch(head):
        return NOT_PROVEN
    if branch is not None and branch.casefold() in bases.names:
        return NOT_PROVEN  # a base is never merged into itself
    answer = PrAnswer(partial=True)
    if branch is not None:
        answer = pr_answer(pr, code_root, branch, head, bases.names)
    usable: list[Base] = []
    for base in bases.refs:
        if (
            _short(base.ref)
            and not _own(base.ref, branch)
            and _OID.fullmatch(base.oid)
            and _OID.fullmatch(base.tree)
            and all(base.oid != seen.oid for seen in usable)
        ):
            usable.append(base)
    by_tree = type(unpushed) is int and unpushed == 0
    found = _git_proof(git, code_root, head, tuple(usable[:MAX_BASES]), by_tree=by_tree)
    kind, base = found if found is not None else (None, None)
    merged = answer.merged
    if kind is None and merged is None:
        merged = _inside_merged(git, code_root, head, answer.heads)
    if kind is None and merged is not None:
        kind = "pr"
    return Proof(
        kind=kind,
        pr_number=merged if merged is not None else answer.open,
        pr_open=answer.open is not None,
        pr_merged=merged is not None,
        base=None if base is None else base.ref,
        base_oid=None if base is None else base.oid,
        pr_own=any(found.oid == head and found.branch == branch for found in answer.heads),
        pr_checked=not (answer.partial or answer.elsewhere),
        pr_partial=answer.partial,
    )
