"""The worktree cleanup policy: a deterministic `decide` for one row, no Git or disk I/O.

Pure: no I/O, no clock reads. `worktree_probe` gathers `Facts` from Git and disk; `decide` only
reads what it is given.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from viki_agent.code.merge_proof import Proof

AUTO_BRANCH = re.compile(r"viki/\d{8}-[0-9a-f]{4}")
SWEEP_INTERVAL_S = 600
# Between rounds that look at every tree on disk; the rounds between look only at merged work.
FULL_SWEEP_S = 21600
ARCHIVE_DAYS = 30
MAX_UNTRACKED_FILE = 50 * 1024 * 1024
MAX_UNTRACKED_TOTAL = 200 * 1024 * 1024
MAX_WALK_ENTRIES = 1_000_000
WALK_TIMEOUT_S = 30

# The outcomes `decide` can return, then those the act phase (sweep) alone can report.
# `merged` means proven merged (a `merge_proof.Proof`); `not_merged` archives a clean tree
# with nothing only on its branch that is not proven merged; `pr_open` keeps one whose pull
# request is open. `adopted` is for a tree the app did not make, which no cleanup touches.
REASONS = (
    "unknown",
    "adopted",
    "pinned",
    "untrusted",
    "live",
    "bot_chat",
    "locked",
    "missing",
    "recent",
    "submodule",
    "embedded_repo",
    "worktree_refs",
    "hidden_changes",
    "in_progress",
    "branch_changed",
    "merged",
    "pr_open",
    "not_merged",
    "filtered",
    "large_untracked",
    "dirty",
    "unpushed",
    "busy",
    "changed",
    "in_use",
    "git_refused",
    "protected_inside",
)

# The outcomes of a `decide` without a proof that a proof can change (to `merged` or
# `pr_open`): a caller computes the proof, and decides again, only for these.
PROOF_REASONS = frozenset({"filtered", "large_untracked", "dirty", "unpushed", "not_merged"})


def tier(branch: str) -> timedelta:
    """The idle window before a worktree on *branch* stops being `recent`: a day for an
    auto-named branch (`viki/yyyymmdd-hex4`), three days for anything named by hand."""
    return timedelta(hours=24) if AUTO_BRANCH.fullmatch(branch) else timedelta(hours=72)


@dataclass(frozen=True)
class Facts:
    """What `worktree_probe` read from one worktree's Git state and disk, or the all-false/zero
    defaults when nothing could be read (`readable=False`).

    `activity` is the newest mtime of every file and folder (links and junctions not followed)
    and of the per-worktree `HEAD`, `index` and `logs/HEAD`. `bytes` is the tree's total disk
    usage; None means the disk walk did not finish (a budget tripped, a folder could not be
    listed, or an entry could not be stat'ed), so `decide` keeps the row `unknown` rather than
    trust a partial scan. `filtered` means an archive could not hold the tree as it is: Git ran
    there without a filter driver (`CodeGit.unfiltered`, a Bot copy) that a changed file is
    under, or that would rewrite files when the archive is checked out again.
    """

    readable: bool = False
    head: str | None = None
    branch: str | None = None
    index_digest: str | None = None
    changes: int = 0
    unmerged: bool = False
    submodule: bool = False
    embedded: bool = False
    worktree_refs: bool = False
    hidden: bool = False
    filtered: bool = False
    unpushed: int = 0
    untracked_max: int = 0
    untracked_total: int = 0
    activity: datetime | None = None
    bytes: int | None = None


@dataclass(frozen=True)
class Decision:
    """One row's cleanup verdict: `action` is `remove`, `archive` or `keep`; `reason` is one of
    `REASONS`. `idle_since` and `eligible_at` are `session.now_iso`-style stamps of the
    worktree's last activity and of when its tier makes it eligible, or None before activity is
    known. `merged` tells the owner about the work, whatever `action` and `reason` say: True when
    it is proven merged and the worktree has commits of its own, False when it was checked and is
    not (or has none yet), None when it could not be checked. `merged_pr` is the merged pull
    request that proved or accompanies a True."""

    worktree_id: str
    action: Literal["remove", "archive", "keep"]
    reason: str
    idle_since: str | None
    eligible_at: str | None
    bytes: int | None
    merged: bool | None = None
    merged_pr: int | None = None


def merged_now(proof: Proof | None) -> bool:
    """Whether the work is proven merged and the worktree's own, with no pull request open: only
    then does a tree skip its idle window. One that never made a commit is always "merged" to Git,
    so it waits, and so does one restored from an archive that has no commit since, or one whose
    open pull requests are not all known."""
    return (
        proof is not None
        and proof.kind is not None
        and proof.own_work is True
        and proof.since_made
        and not proof.pr_open
        and not proof.pr_partial
    )


def decide(
    worktree_id: str,
    row_branch: str,
    *,
    in_area: bool,
    trusted: bool,
    live: bool,
    locked: bool,
    present: bool,
    facts: Facts | None,
    now: datetime,
    copy: Literal["bound", "released"] | None = None,
    pinned: bool = False,
    finishing: bool = False,
    proof: Proof | None = None,
    changed: datetime | None = None,
) -> Decision:
    """The cleanup verdict for one row: the first matching check wins. `in_area` says the row is one
    the app manages (its own area, or a work-home tree it made); any other row is `unknown`. A
    `pinned` row is kept right after that. `copy` is the row's Bot-copy binding: a `bound` copy is
    kept for its chat even when nothing runs in it; a `released` one skips only the idle window
    (`recent`), and so do a `finishing` row, one its owner is done with, and one without changes
    whose own work is merged (`merged_now`).

    A row whose folder is gone (`not present`) is idle since `changed`, its row's last change
    (None keeps it `unknown`): kept `recent` within its tier, as a present tree, and removed as
    `missing` after it, its branch kept. A merged branch does not shorten that: a folder moved by
    hand needs Git's record of it to be reconnected.

    Past every keep check, `proof` (None reads as not proven) decides: a tree with no changes
    whose work is proven merged is removed (`merged`), else one whose pull request is open is
    kept (`pr_open`); what is left is kept as `filtered` or `large_untracked`, or archived as
    `dirty`, `unpushed` or `not_merged` (no changes, nothing only on its branch, not proven)."""
    if not in_area:
        return _keep(worktree_id, "unknown")
    if pinned:
        return _keep(worktree_id, "pinned")
    if not trusted:
        return _keep(worktree_id, "untrusted")
    if live:
        return _keep(worktree_id, "live")
    if copy == "bound":
        return _keep(worktree_id, "bot_chat")
    if locked:
        return _keep(worktree_id, "locked")
    waits = copy != "released" and not finishing
    if not present:
        if changed is None:
            return _keep(worktree_id, "unknown")
        idle_since, eligible_at = _stamp(changed), _stamp(changed + tier(row_branch))
        if changed + tier(row_branch) > now and waits:
            return _keep(worktree_id, "recent", idle_since, eligible_at)
        return Decision(worktree_id, "remove", "missing", idle_since, eligible_at, None)
    if facts is None or not facts.readable or facts.activity is None or facts.bytes is None:
        return _keep(worktree_id, "unknown")

    activity = facts.activity
    idle_since = _stamp(activity)
    eligible = activity + tier(row_branch)
    eligible_at = _stamp(eligible)
    size = facts.bytes

    if eligible > now and waits and not (facts.changes == 0 and merged_now(proof)):
        return _keep(worktree_id, "recent", idle_since, eligible_at, size)
    if facts.submodule:
        return _keep(worktree_id, "submodule", idle_since, eligible_at, size)
    if facts.embedded:
        return _keep(worktree_id, "embedded_repo", idle_since, eligible_at, size)
    if facts.worktree_refs:
        return _keep(worktree_id, "worktree_refs", idle_since, eligible_at, size)
    if facts.hidden:
        return _keep(worktree_id, "hidden_changes", idle_since, eligible_at, size)
    if facts.unmerged:
        return _keep(worktree_id, "in_progress", idle_since, eligible_at, size)
    if facts.branch is None or facts.branch != row_branch:
        return _keep(worktree_id, "branch_changed", idle_since, eligible_at, size)
    if facts.changes == 0 and proof is not None and proof.kind is not None:
        return Decision(worktree_id, "remove", "merged", idle_since, eligible_at, size)
    if proof is not None and proof.pr_open:
        return _keep(worktree_id, "pr_open", idle_since, eligible_at, size)
    if facts.filtered:
        # Past `merged`: a removal stores nothing, so only an archive needs the filter.
        return _keep(worktree_id, "filtered", idle_since, eligible_at, size)
    if facts.untracked_max > MAX_UNTRACKED_FILE or facts.untracked_total > MAX_UNTRACKED_TOTAL:
        return _keep(worktree_id, "large_untracked", idle_since, eligible_at, size)
    if facts.changes > 0:
        return Decision(worktree_id, "archive", "dirty", idle_since, eligible_at, size)
    reason = "unpushed" if facts.unpushed > 0 else "not_merged"
    return Decision(worktree_id, "archive", reason, idle_since, eligible_at, size)


def _keep(
    worktree_id: str,
    reason: str,
    idle_since: str | None = None,
    eligible_at: str | None = None,
    size: int | None = None,
) -> Decision:
    return Decision(worktree_id, "keep", reason, idle_since, eligible_at, size)


def _stamp(moment: datetime) -> str:
    """*moment* in `session.now_iso`'s format."""
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
