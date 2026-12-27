"""The server's landing pass. No client provides a commit, command, base or PR to land."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING

from viki_agent.automation.card_body import (
    check_context,
    parse_card_body,
    project_tags,
    proof_key,
    proof_reasons,
)
from viki_agent.automation.routines import parse_stamp
from viki_agent.code.card_revert import revert_squash
from viki_agent.code.code_checkout import admit
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_health import sync_base
from viki_agent.code.code_remote import github_repo, remote_oid, select_remote
from viki_agent.code.pr_actions import (
    KnownMerge,
    LandingGate,
    MergedElsewhere,
    MergeNotSubmitted,
    exact_title,
)
from viki_agent.code.proof_command import (
    LandingPolicy,
    fetch_base,
    holds,
    merged_tree,
    prove,
    pull_holds,
)
from viki_agent.code.pulls import FAILED_CONCLUSIONS, Pull
from viki_agent.messaging.card_runs import (
    BASE_UNPROVEN,
    BRANCH_MERGED,
    CLOSING_ENDED,
    LANDING_HOLDS_SQL,
    LANDING_REASONS,
    LANDING_STATES,
    LATEST_WORK_SQL,
    REMOVED_PROOF,
    REPLACED,
    SHALLOW_CLONE,
)
from viki_agent.vaults.note_metadata import extract_display
from viki_agent.vaults.vault import VaultError

if TYPE_CHECKING:
    from viki_agent.code.card_publish import CardPublish

_LOGGER = logging.getLogger(__name__)
_RELEASABLE = ("github", "dependency", "private_text")
# Every held landing the owner may release with Let it land.
OWNER_RELEASES = (*_RELEASABLE, "merge_refused", "no_checks")
# More words of `landing_releases`, one per event. Each merge GitHub did not run counts a try, and
# the owner's release of `merge_refused` starts the count again.
_MERGE_TRY = "merge_try"
_UNDO_TRY = "undo_try"
_OWNER_MERGED = "owner_merged"  # somebody merged the pull request on GitHub: never undone here
MAX_MERGE_TRIES = 3
# `gh` ends within its own time limit, so a merge it started has run or never will by now.
SETTLE_S = 120
# How long GitHub must show a pull request clean without a check before that means anything. Then
# the change goes on when no workflow can start on it, and else the owner decides (`no_checks`): a
# `[skip ci]` commit or a stuck GitHub Actions looks the same.
NO_CHECKS_S = 600
_CLEAN_SINCE = "clean:"  # with that time, a word of `landing_releases`: it outlives a restart
# While the server lands nothing here, how often it reads what became of a card's pull request.
LOOK_S = 120
_LOOK_ONLY = ("auto_off", "no_proof_command", "workflows", "unguarded")
_SWITCHED_OFF = ("auto_off", "no_proof_command")
_ENDED = "('closing_ended','base_unproven')"
_FIELDS = (
    "run_id,workspace_id,card_key,ref,check_worktree_id,head_oid,proof_key,"
    "landing,coalesce(landing_releases,''),landing_pr,landing_project,base_oid,landing_context,check_context,"
    "started_at,landing_at"
)
# Landing has begun to publish this check, or its merge is being settled. A crash leaves the
# state behind, and the next landing pass resolves it.
LANDING = frozenset(
    ("checking", "creating", "waiting", "merging", "queued", "postcheck", "trunk_red", "reverting")
)
_SEND_BACK = {"head_changed", "predicate_changed", "base_changed", "check_failed"}
# The newest assignment wins, even after a clock change. A removed Verifier or a
# live run invalidates the decision without first having to rewrite the older record.
_ELIGIBLE = f"""
    r.kind='check' AND r.state='ended' AND r.verdict='PROVEN'
    AND r.proof_key IS NOT NULL AND r.head_oid IS NOT NULL AND r.base_oid IS NOT NULL
    AND r.check_worktree_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM card_runs a WHERE a.workspace_id=r.workspace_id
                    AND a.card_key=r.card_key AND a.bot_id=r.bot_id AND (a.kind IN ('task','fix') OR
                    (a.kind IN ('routine','thread') AND a.proof_key IS NOT NULL)))
    AND EXISTS (SELECT 1 FROM bots b WHERE b.bot_id=r.bot_id AND b.workspace_id=r.workspace_id)
    AND r.interrupted IS NULL AND {LATEST_WORK_SQL}
"""


class FailedCheck(CodeError):
    def __init__(self, name: str) -> None:
        super().__init__("check_failed")
        self.name = " ".join(name.split())[:160] or "CI"


@dataclass(frozen=True)
class ProvenCheck:
    run_id: str
    vault_id: str
    card_key: str
    ref: str
    worktree_id: str
    head: str
    key: str
    landing: str | None
    releases: str
    number: int | None
    project: str | None
    base_oid: str
    context: str | None
    review: str | None
    started_at: str
    since: str | None

    def tries(self, word: str) -> int:
        words = self.releases.split(",")
        if "merge_refused" in words:
            words = words[len(words) - words[::-1].index("merge_refused") :]
        return words.count(word)


@dataclass(frozen=True)
class Target:
    check: ProvenCheck
    policy: LandingPolicy | None  # None: automatic work is off, so only the result is recorded
    project: str
    revision: int
    physical: str
    folder: Path
    branch: str
    base: str
    base_oid: str
    remote: str
    title: str
    items: int
    checks: bool


class CardLanding:
    def __init__(
        self,
        publish: CardPublish,
        policy: Callable[[str, str], LandingPolicy] | None,
        now: Callable[[], str],
    ) -> None:
        self._publish = publish
        self._store = publish._store
        self._git = publish._git
        self._policy = policy
        self._now = now
        self._projects: set[str] = set()
        self.cards: set[tuple[str, str]] = set()  # being landed now, on the loop only
        self._looked: dict[str, float] = {}  # when each run's pull request was last read by `_look`
        self._deepened: set[str] = set()  # the runs whose pull request was once fetched deeper

    @property
    def configured(self) -> bool:
        return self._policy is not None

    def pending(self, vault_id: str) -> list[str]:
        """The checks to land, and those the owner published whose pull request is due a look."""
        with self._store._connection() as db:
            rows = db.execute(
                "SELECT run_id,landing FROM card_runs r WHERE workspace_id=? AND "
                f"(landing IN {LANDING_HOLDS_SQL} OR ({_ELIGIBLE} AND "
                "coalesce(landing,'') NOT IN ('merged','merged_other'))) "
                "ORDER BY r.rowid",
                (vault_id,),
            ).fetchall()
        return [run_id for run_id, landing in rows if landing != "published" or self._due(run_id)]

    def _due(self, run_id: str) -> bool:
        looked = self._looked.get(run_id)
        return looked is None or time.monotonic() - looked >= LOOK_S

    def checked(self, vault_id: str, card_key: str) -> ProvenCheck:
        with self._store._connection() as db:
            row = db.execute(
                f"SELECT {_FIELDS} FROM card_runs r "
                f"WHERE workspace_id=? AND card_key=? AND {_ELIGIBLE}",
                (vault_id, card_key),
            ).fetchone()
        if row is None:
            raise CodeError("auto_unchecked")
        return ProvenCheck(*row)

    def _run(self, run_id: str) -> ProvenCheck:
        with self._store._connection() as db:
            row = db.execute(
                "SELECT workspace_id,card_key FROM card_runs WHERE run_id=?", (run_id,)
            ).fetchone()
        if row is None:
            raise CodeError("auto_unchecked")
        checked = self.checked(row[0], row[1])
        if checked.run_id != run_id:
            raise CodeError("auto_unchecked")
        return checked

    def release_hold(self, vault_id: str, run_id: str, head: str, reason: str) -> None:
        """Release only the displayed hold for this run. A timer rechecks every other pin."""
        if reason not in OWNER_RELEASES:
            raise CodeError("invalid_body")
        with self._store._connection(write=True) as db:
            updated = db.execute(
                "UPDATE card_runs AS r SET landing=NULL,landing_at=NULL,"
                "landing_releases=coalesce(landing_releases,'')||?||',' "
                "WHERE workspace_id=? AND run_id=? AND head_oid=? AND landing=? "
                f"AND {_ELIGIBLE}",
                (reason, vault_id, run_id, head, reason),
            )
            if updated.rowcount != 1:
                raise CodeError("card_changed")

    def merged_number(self, run_id: str) -> int | None:
        with self._store._connection() as db:
            row = db.execute(
                "SELECT landing_pr FROM card_runs WHERE run_id=? AND landing='merged'", (run_id,)
            ).fetchone()
        return row[0] if row is not None else None

    def to_finish(
        self, vault_id: str, *, only: str | None = None, accepted: bool = False
    ) -> list[tuple[str, str, int]]:
        """Revalidate one delivery under its send lock, even after charging its receipt."""

        with self._store._connection() as db:
            rows = db.execute(
                "SELECT run_id,ref,landing_pr,proof_key,check_context,landing_project,"
                "(SELECT slug FROM projects WHERE workspace_id=r.landing_project) "
                "FROM card_runs r WHERE workspace_id=? AND landing='merged' "
                "AND landing_pr IS NOT NULL AND (completion_at IS NULL OR ?) "
                f"AND coalesce(landing_detail,'') NOT IN {_ENDED} AND (? IS NULL OR run_id=?) "
                f"AND {_ELIGIBLE}",
                (vault_id, accepted and only is not None, only, only),
            ).fetchall()
        found = []
        for run_id, ref, number, key, context, project, slug in rows:
            try:
                # Queue discovery also finds accepted receipts awaiting a charge.
                # Only a new send needs the current project grant and command.
                if only is not None and (
                    not project or not self._policy or not self._policy(vault_id, project).command
                ):
                    continue
                note = self._publish._reader.read(vault_id, ref)
            except VaultError, CodeError:
                continue
            display = note.display_metadata
            if (
                display
                and display.frontmatter_state == "ready"
                and display.status == "review"
                and slug
                and project_tags(note.source) == ("project/" + slug,)
                and context
                and proof_key(note.source) == key
                and check_context(note.source) == context
            ):
                found.append((run_id, ref, number))
        return found

    def merged(self, vault_id: str) -> list[str]:
        """The merged checks whose card the server may still close."""
        with self._store._connection() as db:
            return [
                row[0]
                for row in db.execute(
                    "SELECT run_id FROM card_runs WHERE workspace_id=? AND landing='merged' "
                    f"AND coalesce(landing_detail,'') NOT IN {_ENDED} ORDER BY rowid",
                    (vault_id,),
                )
            ]

    def closing(self, run_id: str) -> tuple[str, tuple[str, str, int] | None]:
        """Whether the server may ask the author to close this merged card: `ready` with the
        run, its card and its pull request, `wait` for what can pass by itself (Stop all, a
        switched-off project, a live run, an unread note), or `end` for what will not: the card
        is closed or changed, its proof is gone, or its project has no proof command."""
        with self._store._connection() as db:
            row = db.execute(
                "SELECT workspace_id,ref,landing_pr,landing_project,"
                "EXISTS(SELECT 1 FROM card_runs l WHERE l.workspace_id=r.workspace_id "
                "AND l.card_key=r.card_key AND l.state='live') "
                "FROM card_runs r WHERE run_id=? AND landing='merged'",
                (run_id,),
            ).fetchone()
        if row is None or not row[2] or not row[3] or self._policy is None:
            return "end", None
        vault_id, ref, number, project, live = row
        if live:
            return "wait", None
        try:
            note = self._publish._reader.read(vault_id, ref)
        except VaultError:
            return "wait", None
        display = note.display_metadata
        if display is None or display.frontmatter_state != "ready":
            return "wait", None
        if display.status != "review":
            return "end", None
        try:
            if not self._policy(vault_id, project).command:
                return "end", None
        except CodeError:
            return "wait", None
        if (run_id, ref, number) in self.to_finish(vault_id, only=run_id, accepted=True):
            return "ready", (run_id, ref, number)
        return "end", None

    def end_closing(self, run_id: str) -> None:
        with self._store._connection(write=True) as db:
            db.execute(
                "UPDATE card_runs SET landing_detail=? WHERE run_id=? AND landing='merged'",
                (CLOSING_ENDED, run_id),
            )

    def _state(self, run_id: str, status: str, project: str, number: int | None = None) -> str:
        with self._store._connection(write=True) as db:
            db.execute(
                "UPDATE card_runs SET landing_at=CASE WHEN landing IS ? THEN landing_at ELSE ? END,"
                "landing=?,landing_project=?,"
                # What the last look found stays until the next one.
                "landing_detail=CASE WHEN ? AND landing_detail=? THEN landing_detail END,"
                "landing_pr=coalesce(?,landing_pr) "
                f"WHERE run_id=? AND (verdict='PROVEN' OR landing IN {LANDING_HOLDS_SQL})",
                (
                    status,
                    self._now(),
                    status,
                    project,
                    status in _LOOK_ONLY,
                    SHALLOW_CLONE,
                    number,
                    run_id,
                ),
            )
        return status

    def _too_shallow(self, run_id: str, found: bool) -> None:
        """Note on a check with no merge under way that the clone is too shallow to judge its pull
        request, or that this is over."""
        with self._store._connection(write=True) as db:
            db.execute(
                "UPDATE card_runs SET landing_detail=? WHERE run_id=? AND verdict='PROVEN' "
                f"AND coalesce(landing,'') NOT IN {LANDING_HOLDS_SQL} "
                "AND (? OR landing_detail=?)",
                (SHALLOW_CLONE if found else None, run_id, found, SHALLOW_CLONE),
            )

    def _let_go(self, run_id: str, status: str, word: str = "") -> str:
        """End the project's hold: nothing of this card merged and nothing still will. A check
        whose Verifier was removed meanwhile steps aside for a new one."""
        with self._store._connection(write=True) as db:
            db.execute(
                "UPDATE card_runs SET landing=?,landing_at=?,landing_detail=NULL,"
                "landing_releases=coalesce(landing_releases,'')||?,"
                "interrupted=CASE WHEN reasons=? THEN 1 ELSE interrupted END "
                f"WHERE run_id=? AND landing IN {LANDING_HOLDS_SQL}",
                (status, self._now(), f"{word}," if word else "", REMOVED_PROOF, run_id),
            )
        return status

    def _settling(self, check: ProvenCheck) -> bool:
        """Whether the last merge request may still be on its way to GitHub."""
        if not check.since:
            return False
        return (parse_stamp(self._now()) - parse_stamp(check.since)).total_seconds() < SETTLE_S

    def _failed(self, run_id: str, project: str, code: str, detail: str | None = None) -> str:
        active = self._in_flight(run_id)
        if active is not None:
            # A timeout or unreadable reply after gh started is not evidence of failure.
            with self._store._connection(write=True) as db:
                db.execute(
                    "UPDATE card_runs SET landing_detail=? "
                    f"WHERE run_id=? AND landing IN {LANDING_HOLDS_SQL}",
                    (code if code in LANDING_REASONS else "failed", run_id),
                )
            return active.landing or "merging"
        if code in _SEND_BACK:
            from viki_agent.messaging.card_proof import send_back

            with self._store._connection(write=True) as db:
                if send_back(db, run_id, code, self._now()):
                    db.execute(
                        "UPDATE card_runs SET landing='sent_back',landing_at=?,landing_detail=? "
                        "WHERE run_id=?",
                        (self._now(), detail, run_id),
                    )
            return "sent_back"
        if code == SHALLOW_CLONE:
            self._state(run_id, "forge", project)
            self._too_shallow(run_id, True)
            return "forge"
        self._state(run_id, code if code in LANDING_STATES else "failed", project)
        return code

    def _allowed(self, check: ProvenCheck, project: str) -> LandingPolicy:
        if self._policy is None:
            raise CodeError("auto_off")
        if self._publish.stopping.is_set():
            raise CodeError("auto_held")
        policy = self._policy(check.vault_id, project)
        if not policy.command:
            raise CodeError("no_proof_command")
        with self._store._connection() as db:
            if db.execute(
                "SELECT 1 FROM card_runs WHERE landing_project=? AND run_id<>? "
                f"AND landing IN {LANDING_HOLDS_SQL}",
                (project, check.run_id),
            ).fetchone():
                raise CodeError("project_held")
        return policy

    def source(self, check: ProvenCheck, *, report: bool = True) -> str:
        """The card as the check proved it. The stored verdict decides. With `report`, the card
        must also still end in the PROVEN report written after that check started, so an older
        or edited card never publishes. Both values come from the same file handle."""
        source, standing = self.read(check, report=report)
        if standing != "proven":
            raise CodeError("predicate_changed")
        return source

    def read(self, check: ProvenCheck, *, report: bool = True) -> tuple[str, str]:
        """The card's text, and whether it still reads as the check proved it: `proven`,
        `predicate_changed` (the Request or Done when items), else `changed`."""
        note, modified = self._publish._reader.read_stamped(check.vault_id, check.ref)
        source = note.source
        if proof_key(source) != check.key:
            return source, "predicate_changed"
        if not check.review or check_context(source) != check.review:
            return source, "changed"
        if report:
            facts = parse_card_body(source)
            started_ms = round(parse_stamp(check.started_at).timestamp() * 1000)
            # As countedVerdict in cardChecks.ts, with its allowance for whole seconds.
            if (
                modified * 1000 < started_ms - 999
                or facts.verdict != "PROVEN"
                or proof_reasons(source, facts.total or 0) != ()
            ):
                return source, "changed"
        return source, "proven"

    def _in_review(self, check: ProvenCheck) -> bool:
        try:
            note = self._publish._reader.read(check.vault_id, check.ref)
        except VaultError:
            return False
        shown = note.display_metadata
        return bool(shown and shown.frontmatter_state == "ready" and shown.status == "review")

    def _prepare(self, check: ProvenCheck, project: str) -> Target:
        p = self._publish
        policy = self._allowed(check, project)
        row, _, _ = p._card(check.vault_id, check.ref, check.worktree_id)
        workspace = self._store.get_workspace(project)
        if workspace is None or project != row["workspace_id"] or project != check.project:
            raise CodeError("card_changed")
        revision, physical = workspace["policy_revision"], workspace["physical_id"]
        admit(p._resolve_root, project, revision, physical)
        source = self.source(check)
        display = extract_display(source.encode(), complete=True)
        title = (display.display_title or "") if display.title_source == "h1" else ""
        items = parse_card_body(source).total or 0
        with self._git.scope():
            folder = self._git.repository(project)
            base = sync_base(self._git, folder)
            if base is None or not base.remote:
                raise CodeError("no_base")
            branch = row["branch"]
            remote = p._tree(row, revision, physical, branch, base.branch, check.head)
            if remote != base.remote:
                raise CodeError("no_base")
            base_oid = fetch_base(self._git, folder, remote, base.branch)
            if (
                self._git.answer(folder, "merge-base", "--is-ancestor", check.head, base_oid)
                is not None
            ):
                raise CodeError("nothing_to_publish")
            p._require_own_commits(folder, branch, base_oid, check.head)
            paths = [
                w["display_root"] for w in self._store.list_workspaces() if w["kind"] == "vault"
            ]
            held = holds(self._git, folder, base_oid, check.head, branch, title, paths)
            for reason in _RELEASABLE:
                if reason in held and reason not in check.releases.split(","):
                    raise CodeError(reason)
            checks = not all(p._workflows_safe(folder, oid) for oid in (base_oid, check.head))
            if checks and not policy.workflows:
                raise CodeError("workflows")
        try:
            title = exact_title(title) if "private_text" not in held else ""
        except CodeError:
            title = ""
        return Target(
            check,
            policy,
            project,
            revision,
            physical,
            folder,
            branch,
            base.branch,
            base_oid,
            remote,
            title or "Land a proven Bot change",
            items,
            checks,
        )

    def _guard(self, target: Target, *, pushed: bool = False) -> None:
        """Inside the push lease and each GitHub action, after waiting for its slot."""
        check, p = target.check, self._publish
        with self._git.scope():
            if (
                pushed
                and remote_oid(self._git, target.folder, target.remote, target.branch) != check.head
            ):
                raise CodeError("pr_changed")
            if remote_oid(self._git, target.folder, target.remote, target.base) != target.base_oid:
                raise CodeError("base_moved")
        # All network waits precede the last local admission and Stop all generation check.
        row, sessions, _ = p._card(check.vault_id, check.ref, check.worktree_id)
        if any(p._live(session) for session in sessions):
            raise CodeError("card_busy")
        if row["workspace_id"] != target.project:
            raise CodeError("card_changed")
        with self._git.scope():
            remote = p._tree(
                row, target.revision, target.physical, target.branch, target.base, check.head
            )
            if remote != target.remote:
                raise CodeError("pr_changed")
        self.source(check)
        current = self._run(check.run_id)
        if current.worktree_id != check.worktree_id or current.head != check.head:
            raise CodeError("head_changed")
        self._permitted(target)

    def _permitted(self, target: Target) -> None:
        """Re-read consent, the selected command and Stop all after blocking work."""
        if self._allowed(target.check, target.project) != target.policy:
            raise CodeError("auto_held")

    def _context(self, folder: Path, base: str) -> str:
        """What a landing stays bound to: the GitHub repository and the base branch. Settings and
        the spelling of the remote's address may change under it."""
        remote, state = select_remote(self._git, folder, base)
        repo = github_repo(remote.url) if remote is not None and state == "ready" else None
        if repo is None:
            raise CodeError("no_base")
        values = (repo[0].lower(), repo[1].lower(), base)
        return hashlib.sha256(json.dumps(values, separators=(",", ":")).encode()).hexdigest()

    def _creating(self, target: Target) -> None:
        """Only this intent permits recovery of a draft whose number was never recorded."""
        context = self._context(target.folder, target.base)
        with self._store._connection(write=True) as db:
            if not db.execute(
                "UPDATE card_runs AS r SET landing='creating',landing_at=?,"
                "landing_project=?,landing_context=? "
                "WHERE run_id=? AND head_oid=? AND landing_pr IS NULL AND "
                f"(landing_context IS NULL OR landing_context=?) AND {_ELIGIBLE}",
                (
                    self._now(),
                    target.project,
                    context,
                    target.check.run_id,
                    target.check.head,
                    context,
                ),
            ).rowcount:
                raise CodeError("forge")
        self._permitted(target)

    def _reserve(self, target: Target, number: int) -> None:
        """Take the project hold in the final checked write before gh can merge."""
        context = self._context(target.folder, target.base)
        with self._store._connection(write=True) as db:
            if not db.execute(
                "UPDATE card_runs AS r SET landing='merging',landing_at=?,landing_detail=NULL,"
                "landing_project=?,landing_pr=?,"
                "base_oid=?,landing_context=? WHERE run_id=? AND head_oid=? "
                f"AND {_ELIGIBLE} AND NOT EXISTS (SELECT 1 FROM card_runs "
                f"WHERE landing_project=? AND landing IN {LANDING_HOLDS_SQL})",
                (
                    self._now(),
                    target.project,
                    number,
                    target.base_oid,
                    context,
                    target.check.run_id,
                    target.check.head,
                    target.project,
                ),
            ).rowcount:
                raise CodeError("project_held")
        try:
            self._permitted(target)
        except Exception:
            # The request has definitely not left the process yet.
            self._state(target.check.run_id, "waiting", target.project)
            raise

    def _in_flight(self, run_id: str) -> ProvenCheck | None:
        with self._store._connection() as db:
            row = db.execute(
                f"SELECT {_FIELDS} FROM card_runs WHERE run_id=? "
                f"AND landing IN {LANDING_HOLDS_SQL}",
                (run_id,),
            ).fetchone()
        return None if row is None else ProvenCheck(*row)

    def _recover(self, check: ProvenCheck) -> tuple[str, Target, str | None]:
        """Re-admit the project without consulting a possibly cleaned-up Bot copy."""
        project, number = check.project, check.number
        if not project or not number or not check.context:
            raise CodeError("pr_changed")
        policy: LandingPolicy | None = None
        try:
            policy = self._allowed(check, project)
        except CodeError as exc:
            if exc.code not in _SWITCHED_OFF:
                raise
        workspace = self._store.get_workspace(project)
        if workspace is None:
            raise CodeError("unknown_workspace")
        revision, physical = workspace["policy_revision"], workspace["physical_id"]
        admit(self._publish._resolve_root, project, revision, physical)
        folder = self._git.repository(project)
        base = sync_base(self._git, folder)
        if base is None or base.remote is None:
            raise CodeError("no_base")
        if self._context(folder, base.branch) != check.context:
            raise CodeError("remote_changed")
        state, branch, merge = self._publish._actions.recover_landing(
            project, base.branch, number, check.head
        )
        target = Target(
            check,
            policy,
            project,
            revision,
            physical,
            folder,
            branch,
            base.branch,
            check.base_oid,
            base.remote,
            "",
            0,
            not all(
                self._publish._workflows_safe(folder, oid) for oid in (check.base_oid, check.head)
            ),
        )
        return state, target, merge

    async def _resume(self, active: ProvenCheck, project: str) -> str | None:
        """Settle what a submitted merge became. None: it never ran, so every check before a merge
        runs again."""
        run_id = active.run_id
        try:
            state, target, oid = await asyncio.to_thread(self._recover, active)
        except CodeError as exc:
            if exc.code == "pr_moved" and active.landing in ("merging", "queued"):
                return await asyncio.to_thread(self._let_go, run_id, "forge")
            raise
        assert active.number is not None
        if state == "MERGED":
            assert oid is not None
            if target.policy is None:
                return await self._unproven(target, active.number, oid)
            return await self._after_merge(target, active.number, merge_oid=oid)
        if active.landing not in ("merging", "queued"):
            raise CodeError("pr_changed")
        if state == "CLOSED":
            return await asyncio.to_thread(self._let_go, run_id, "forge")
        if await asyncio.to_thread(
            self._publish._actions.merge_queued, project, active.number, active.head
        ):
            return await asyncio.to_thread(self._state, run_id, "queued", project)
        if active.landing == "merging" and self._settling(active):
            return "merging"
        await asyncio.to_thread(self._let_go, run_id, "waiting", _MERGE_TRY)
        return None

    async def _unproven(self, target: Target, number: int, merge_oid: str) -> str:
        """Automatic work is off, so nobody proves the merged base. End the hold on what GitHub and
        the files say, and leave the card to the owner."""
        check, project = target.check, target.project
        if check.landing == "reverting" and not await self._undo_settled(target):
            return "reverting"
        if check.landing in ("merging", "queued"):
            await asyncio.to_thread(self._state, check.run_id, "postcheck", project)
        oid = await asyncio.to_thread(self._merged_tip, target, merge_oid)
        standing = await asyncio.to_thread(self._standing, target, oid)
        if standing != "kept":
            return await asyncio.to_thread(self._reverted, check.run_id, oid, standing)

        def record() -> str:
            self._state(check.run_id, "merged", project, number)
            with self._store._connection(write=True) as db:
                db.execute(
                    "UPDATE card_runs SET landing_detail=? WHERE run_id=? AND landing='merged'",
                    (BASE_UNPROVEN, check.run_id),
                )
            return "merged"

        return await asyncio.to_thread(record)

    def _merged_tip(self, target: Target, merge_oid: str) -> str:
        """The base's tip after the merge. It may lag behind GitHub's answer for a moment
        (`base_moved`). Later than that, somebody rewound it, and its present files decide."""
        oid = fetch_base(self._git, target.folder, target.remote, target.base)
        if (
            oid == target.base_oid
            or self._git.answer(target.folder, "merge-base", "--is-ancestor", merge_oid, oid)
            is None
        ):
            active = self._in_flight(target.check.run_id)
            if active is None or self._settling(active):
                raise CodeError("base_moved")
        return oid

    async def _undo_settled(self, target: Target) -> bool:
        """Whether the pull request that undoes the merge can no longer merge by itself or already
        has. The project then waits in `trunk_red` for its base to pass."""
        check, actions = target.check, self._publish._actions

        def saved() -> tuple[int | None, str | None]:
            with self._store._connection() as db:
                return db.execute(
                    "SELECT revert_pr,revert_head FROM card_runs WHERE run_id=?", (check.run_id,)
                ).fetchone()

        number, head = await asyncio.to_thread(saved)
        word = _UNDO_TRY
        if number is not None and head is not None:
            try:
                state, _, _ = await asyncio.to_thread(
                    actions.recover_landing, target.project, target.base, number, head
                )
            except CodeError as exc:
                if exc.code not in ("pr_moved", "merged_other"):
                    raise
                state = "CLOSED"
            if state == "OPEN":
                if self._settling(check) or await asyncio.to_thread(
                    actions.merge_queued, target.project, number, head
                ):
                    return False
            else:
                word = ""

        def settle() -> None:
            with self._store._connection(write=True) as db:
                db.execute(
                    "UPDATE card_runs SET landing='trunk_red',landing_at=?,landing_detail=NULL,"
                    "landing_releases=coalesce(landing_releases,'')||? "
                    "WHERE run_id=? AND landing='reverting'",
                    (self._now(), f"{word}," if word else "", check.run_id),
                )

        await asyncio.to_thread(settle)
        return True

    async def _merged_outside(self, run_id: str) -> str:
        """The proven commit reached the base through its pull request, but not by this server: the
        owner merged it on GitHub. The base gets the same proof, and no automatic undo."""
        check = await asyncio.to_thread(self._run, run_id)
        project = check.project
        if not check.number or not project:
            raise CodeError("nothing_to_publish")

        def adopt(target: Target, oid: str) -> None:
            before = self._git.output(target.folder, "rev-parse", f"{oid}^1").strip()
            with self._store._connection(write=True) as db:
                if not db.execute(
                    "UPDATE card_runs AS r SET landing='postcheck',landing_at=?,landing_context=?,"
                    "landing_detail=NULL,base_oid=?,"
                    "landing_releases=coalesce(landing_releases,'')||? "
                    f"WHERE run_id=? AND head_oid=? AND {_ELIGIBLE} AND NOT EXISTS "
                    "(SELECT 1 FROM card_runs WHERE landing_project=? "
                    f"AND landing IN {LANDING_HOLDS_SQL})",
                    (
                        self._now(),
                        self._context(target.folder, target.base),
                        before,
                        f"{_OWNER_MERGED},",
                        run_id,
                        check.head,
                        project,
                    ),
                ).rowcount:
                    raise CodeError("project_held")

        if not check.context:
            check = replace(check, context=await asyncio.to_thread(self.bound, project))
        state, target, oid = await asyncio.to_thread(self._recover, check)
        if state != "MERGED" or oid is None:
            raise CodeError("nothing_to_publish")
        await asyncio.to_thread(fetch_base, self._git, target.folder, target.remote, target.base)
        await asyncio.to_thread(adopt, target, oid)
        active = await asyncio.to_thread(self._in_flight, run_id)
        assert active is not None
        return await self._resume(active, project) or "postcheck"

    async def _look(self, check: ProvenCheck, project: str) -> str | None:
        """What the owner's merge made of a proven card the server does not land: `merged_other`,
        or `reverted` when the merge lacks the proven commit. None while its pull request is open,
        unread, or merged into the project's base at the proven commit itself, which the window
        shows as merged. Not during a Stop all, nor in another repository than the check's.

        On GitHub it only reads, at most once per `LOOK_S`. In the clone it can fetch the pull
        request, deepening a shallow clone once, and the base branch. It stores the answer on the
        check. `reverted` also makes the check NOT PROVEN, adds to the send-back ledger and
        retires the card's copy, whose files stay."""
        if not self._due(check.run_id) or not await asyncio.to_thread(
            self._may_look, check, project
        ):
            return None
        now = time.monotonic()
        self._looked = {k: at for k, at in self._looked.items() if now - at < LOOK_S}
        self._looked[check.run_id] = now
        try:
            row = await asyncio.to_thread(self._store.get_worktree, check.worktree_id)
            if row is None or not await asyncio.to_thread(self._in_review, check):
                return None
            if check.context and check.context != await asyncio.to_thread(self.bound, project):
                return None
            merged = await asyncio.to_thread(
                self._publish._actions.merged_pulls,
                project,
                check.worktree_id,
                row["branch"],
                check.head,
            )
            base = await asyncio.to_thread(self._base, project) if merged else ""
            if not merged or any(pull[1:] == (check.head, base) for pull in merged):
                await asyncio.to_thread(self._too_shallow, check.run_id, False)
                return None
            if not await asyncio.to_thread(self._may_look, check, project):
                return None  # stopped while GitHub answered
            heads = [(number, head) for number, head, _ in merged]
            return await asyncio.to_thread(self._merged_other, check, project, heads)
        except Exception as exc:
            if isinstance(exc, CodeError) and exc.code == SHALLOW_CLONE:
                await asyncio.to_thread(self._too_shallow, check.run_id, True)
                return None
            _LOGGER.warning("pull request of a card not read: %s", type(exc).__name__)
            return None

    def _may_look(self, check: ProvenCheck, project: str) -> bool:
        """False during a Stop all, while the app closes and while another vault is active."""
        if self._publish.stopping.is_set():
            return False
        try:
            self._allowed(check, project)
        except CodeError as exc:
            return exc.code in (*_LOOK_ONLY, "project_held")
        return True

    def _merged_other(self, check: ProvenCheck, project: str, merged: list[tuple[int, str]]) -> str:
        """Pull requests of the card's branch, as number and head, merged at other commits than the
        proven one. Only a head that has the proven commit in it leaves the card to the owner.
        Else that work is in no merge, and it goes back to land from a new copy and branch."""
        active = self._in_flight(check.run_id)
        if active is not None and active.landing not in ("merging", "queued"):
            raise CodeError("pr_changed")
        with self._git.scope():
            folder = self._git.repository(project)
            base = sync_base(self._git, folder)
            if base is None or base.remote is None:
                raise CodeError("no_base")
            deepen = check.run_id not in self._deepened
            for number, head in merged:
                try:
                    inside = pull_holds(
                        self._git, folder, base.remote, number, head, check.head, deepen=deepen
                    )
                except CodeError as exc:
                    if exc.code == SHALLOW_CLONE:
                        self._deepened.add(check.run_id)
                    raise
                if inside:
                    if active is not None:
                        return self._let_go(check.run_id, "merged_other")
                    return self._state(check.run_id, "merged_other", project, number)
            tip = fetch_base(self._git, folder, base.remote, base.branch)
        return self._reverted(check.run_id, tip, BRANCH_MERGED)

    def _base(self, project: str) -> str:
        base = sync_base(self._git, self._git.repository(project))
        if base is None:
            raise CodeError("no_base")
        return base.branch

    def bound(self, project: str) -> str:
        """What a landing of this project would stay bound to now (`_context`)."""
        return self._context(self._git.repository(project), self._base(project))

    async def land(self, run_id: str) -> str:
        try:
            active = await asyncio.to_thread(self._in_flight, run_id)
            if active is not None:
                check = active
                if not check.project:
                    return "project_held"
                project = check.project
            else:
                check = await asyncio.to_thread(self._run, run_id)
                if check.landing in {"merged", "merged_other"}:
                    return check.landing
                row = await asyncio.to_thread(self._store.get_worktree, check.worktree_id)
                if row is None:
                    if check.landing == "published":
                        return "published"
                    if await asyncio.to_thread(self._in_review, check):
                        return await asyncio.to_thread(
                            self._failed, run_id, check.project or "", "head_changed"
                        )
                    return "not_card_worktree"
                project = row["workspace_id"]
        except CodeError as exc:
            return exc.code
        card = (check.vault_id, check.card_key)
        if project in self._projects or card in self._publish._publishing:
            return "pr_busy"
        self._projects.add(project)
        self._publish._publishing.add(card)
        self.cards.add(card)
        try:
            if active is not None:
                settled = await self._resume(active, project)
                if settled is not None:
                    return settled
                row = await asyncio.to_thread(self._store.get_worktree, check.worktree_id)
                if row is None or row["workspace_id"] != project:
                    raise CodeError("head_changed")  # its copy is gone: the card needs a new check
            if check.landing == "published":
                return await self._look(check, project) or "published"
            generation = (await asyncio.to_thread(self._allowed, check, project)).generation
            for _ in range(3):
                try:
                    check = await asyncio.to_thread(self._run, run_id)
                    _, sessions, _ = await asyncio.to_thread(
                        self._publish._card, check.vault_id, check.ref, check.worktree_id
                    )
                    if any(self._publish._live(s) for s in sessions):
                        raise CodeError("card_busy")
                    target = await asyncio.to_thread(self._prepare, check, project)
                    assert target.policy is not None
                    if target.policy.generation != generation:
                        raise CodeError("auto_held")
                    return await self._advance(target)
                except CodeError as exc:
                    if exc.code == "nothing_to_publish":
                        return await self._merged_outside(run_id)
                    if exc.code != "base_moved":
                        raise
            raise CodeError("base_changed")
        except CodeError as failure:
            exc = failure
            if isinstance(exc, MergedElsewhere):
                try:
                    return await asyncio.to_thread(
                        self._merged_other, check, project, [(exc.number, exc.head)]
                    )
                except Exception as unread:
                    # Held as it was, and asked again: nobody knows yet what the merge holds.
                    exc = unread if isinstance(unread, CodeError) else CodeError("failed")
            code = "head_changed" if exc.code == "stale_review" else exc.code
            # A copy that is gone while its card waits in review never comes back.
            if code == "not_card_worktree" and await asyncio.to_thread(self._in_review, check):
                code = "head_changed"
            if (
                code in _LOOK_ONLY
                and await asyncio.to_thread(self._in_flight, run_id) is None
                and (seen := await self._look(check, project))
            ):
                return seen
            detail = exc.name if isinstance(exc, FailedCheck) else None
            return await asyncio.to_thread(self._failed, run_id, project, code, detail)
        except Exception as exc:
            _LOGGER.warning("card landing stopped: %s", type(exc).__name__)
            return await asyncio.to_thread(self._failed, run_id, project, "failed")
        finally:
            self._projects.discard(project)
            self._publish._publishing.discard(card)
            self.cards.discard(card)

    def _previous_pull(self, target: Target) -> tuple[int, str] | None:
        """Only the server's own earlier PR for this exact card and copy can move, never one the
        owner published."""
        check = target.check
        with self._store._connection() as db:
            row = db.execute(
                "SELECT landing_pr,head_oid FROM card_runs WHERE workspace_id=? AND card_key=? "
                "AND check_worktree_id=? AND landing_project=? AND landing_pr IS NOT NULL "
                "AND kind='check' AND run_id<>? AND landing<>'published' "
                "ORDER BY rowid DESC LIMIT 1",
                (check.vault_id, check.card_key, check.worktree_id, target.project, check.run_id),
            ).fetchone()
        return (row[0], row[1]) if row is not None else None

    def _push_guard(self, target: Target, old: str | None) -> None:
        oid = remote_oid(self._git, target.folder, target.remote, target.branch)
        if oid != target.check.head and (
            oid != old
            or (
                old is not None
                and self._git.answer(
                    target.folder, "merge-base", "--is-ancestor", old, target.check.head
                )
                is None
            )
        ):
            raise CodeError("forge")
        self._guard(target)

    async def _advance(self, target: Target) -> str:
        check, project = target.check, target.project
        assert target.policy is not None
        actions = self._publish._actions
        local = (check.worktree_id, target.revision, target.physical)
        head = check.head

        async def state(status: str, number: int | None = None) -> str:
            return await asyncio.to_thread(self._state, check.run_id, status, project, number)

        async def read() -> Pull | None:
            return await asyncio.to_thread(
                actions.landing_pull, project, check.worktree_id, target.branch, head, target.base
            )

        def guard() -> None:
            self._guard(target)

        gate = LandingGate(
            target.base,
            f"Bots built and verified this change. No person reviewed it.\n\n"
            f"Commit {head}\nProven items: {target.items}\nProject proof exit code: 0",
            lambda pull: self._settled(target, pull),
            lambda: self._guard(target, pushed=True),
            lambda number: self._reserve(target, number),
            lambda: self._creating(target),
        )
        if check.context and check.context != await asyncio.to_thread(
            self._context, target.folder, target.base
        ):
            raise CodeError("remote_changed")
        previous = await asyncio.to_thread(self._previous_pull, target)
        number = check.number or (previous[0] if previous else None)
        try:
            pull = await read()
        except CodeError as exc:
            if exc.code != "forge":
                raise
            # The branch lists no pull request of this commit alone. Merged ones decide.
            merged = await asyncio.to_thread(
                actions.merged_pulls, project, check.worktree_id, target.branch, head
            )
            if not merged:
                raise
            heads = [(number, head) for number, head, _ in merged]
            return await asyncio.to_thread(self._merged_other, check, project, heads)
        old = None
        if (
            pull is not None
            and pull.state == "MERGED"
            and pull.head_ref_oid == head
            and pull.base_ref_name == target.base
        ):
            await state("forge", pull.number)
            raise CodeError("nothing_to_publish")
        if pull is not None:
            if number is None and check.context:
                if (
                    not pull.is_draft
                    or pull.state != "OPEN"
                    or pull.base_ref_name != target.base
                    or pull.head_ref_oid != head
                    or check.project != project
                ):
                    raise CodeError("forge")
                await asyncio.to_thread(
                    actions.recover_draft, project, check.worktree_id, pull, target.title, gate.body
                )
                await asyncio.to_thread(self._guard, target, pushed=True)
                number = pull.number
                await state("waiting", number)
            if pull.state == "MERGED":
                raise MergedElsewhere(pull.number, pull.head_ref_oid)
            if pull.number != number:
                raise CodeError("forge")
            if pull.base_ref_name != target.base or pull.state != "OPEN":
                raise CodeError("forge")
            if pull.head_ref_oid != head:
                if previous != (number, pull.head_ref_oid) or check.number is not None:
                    raise CodeError("forge")
                old = pull.head_ref_oid
            elif not pull.is_draft:
                await asyncio.to_thread(self._ready, target, pull)
        elif number is not None:
            raise CodeError("forge")

        if check.tries(_MERGE_TRY) >= MAX_MERGE_TRIES:
            raise CodeError("merge_refused")
        await state("checking")
        await asyncio.to_thread(guard)
        check_name = f"project proof ({Path(target.policy.command[0]).name})"
        try:
            passed = await asyncio.to_thread(
                prove,
                self._git,
                target.folder,
                target.base_oid,
                head,
                target.policy,
                self._publish.stopping,
            )
        except CodeError as error:
            if error.code == "check_failed":
                raise FailedCheck(check_name) from None
            raise
        if not passed:
            raise FailedCheck(check_name)
        if pull is None or old is not None:
            if await read() != pull:
                raise CodeError("forge")
            pushed = await self._publish._integration.push(
                project,
                target.revision,
                target.physical,
                target.remote,
                target.branch,
                head,
                before_push=lambda: self._push_guard(target, old),
            )
            if pushed.outcome != "pushed" or pushed.remote_oid != head:
                raise CodeError("push_unknown")
            if pull is None:
                created = await actions.create_card(
                    *local, head, target.title, target.base, landing=gate
                )
                if created.number is None:
                    raise CodeError("forge")
                number = created.number
            await state("waiting", number)
            pull = await read()
        if pull is None or pull.number != number or number is None or pull.head_ref_oid != head:
            raise CodeError("forge")
        if pull.is_draft:
            await actions.ready(*local, number, head, landing=gate)
            pull = await read()
        if (
            pull is None
            or pull.number != number
            or pull.head_ref_oid != head
            or pull.base_ref_name != target.base
            or pull.state != "OPEN"
        ):
            raise CodeError("forge")
        await asyncio.to_thread(self._ready, target, pull)
        try:
            merged = await actions.merge(*local, number, head, target.base, landing=gate)
        except MergeNotSubmitted as refused:
            # A network failure or an unreadable reply after submission leaves
            # the durable reservation in place until the PR can be reconciled.
            if refused.code != "merge_refused":
                return await asyncio.to_thread(self._let_go, check.run_id, "forge")
            return await asyncio.to_thread(self._let_go, check.run_id, "merge_refused", _MERGE_TRY)
        if merged.outcome != "merged":
            return "merging"  # the next pass asks GitHub whether it is queued
        return await self._after_merge(target, pull.number)

    def _settled(self, target: Target, pull: Pull) -> bool:
        """Whether every check of the pull request passed. Where the project has workflows, none
        at all counts only once GitHub has shown the pull request clean without any for
        `NO_CHECKS_S`. The time of the first such answer is stored, and a check that appears or
        a pull request that is not clean ends it. Then no workflow may be able to start here, or
        the owner released this commit, else `no_checks`."""
        run_id = target.check.run_id
        if pull.checks:
            passed = all(
                c.conclusion in {"SUCCESS", "SKIPPED", "NEUTRAL"}
                and c.status in (None, "COMPLETED")
                for c in pull.checks
            )
        elif not target.checks:
            return True
        else:
            passed = False
        clean = not pull.checks and pull.mergeable == "MERGEABLE" and pull.merge_state == "CLEAN"
        # GitHub answers UNKNOWN while it computes. That neither counts nor starts again.
        unknown = not pull.checks and "UNKNOWN" in (pull.mergeable, pull.merge_state)
        now = self._now()
        with self._store._connection(write=True) as db:
            row = db.execute(
                "SELECT coalesce(landing_releases,'') FROM card_runs WHERE run_id=?", (run_id,)
            ).fetchone()
            words = [word for word in (row[0] if row else "").split(",") if word]
            since = next((w for w in words if w.startswith(_CLEAN_SINCE)), None)
            if clean and since is None:
                kept = [*words, _CLEAN_SINCE + now]
            elif not clean and not unknown:
                kept = [word for word in words if word != since]
            else:
                kept = words
            if kept != words:
                db.execute(
                    "UPDATE card_runs SET landing_releases=? WHERE run_id=?",
                    ("".join(f"{word}," for word in kept), run_id),
                )
        if passed or not clean or since is None:
            return passed
        waited = parse_stamp(now) - parse_stamp(since.removeprefix(_CLEAN_SINCE))
        if waited.total_seconds() < NO_CHECKS_S:
            return False
        if "no_checks" not in words and not self._none_can_start(target):
            raise CodeError("no_checks")
        return True

    def _none_can_start(self, target: Target) -> bool:
        """Whether every workflow of the base and of the proven commit provably starts neither on
        this pull request nor on a push to its branch."""
        try:
            with self._git.scope():
                return all(
                    self._publish._workflows_safe(target.folder, oid, target.branch)
                    for oid in (target.base_oid, target.check.head)
                )
        except CodeError:
            return False

    def _ready(self, target: Target, pull: Pull) -> None:
        # A failed required check commonly makes GitHub report BLOCKED as well.
        for check in pull.checks:
            if check.conclusion in FAILED_CONCLUSIONS:
                raise FailedCheck(check.name)
        if pull.mergeable == "CONFLICTING" or pull.merge_state in {"DIRTY", "BEHIND"}:
            raise CodeError("base_changed")
        if pull.review_decision in {"REVIEW_REQUIRED", "CHANGES_REQUESTED"}:
            raise CodeError("forge")
        # GitHub also reports BLOCKED while a required check has yet to end.
        pending = not self._settled(target, pull)
        if not pending and pull.merge_state in {"BLOCKED", "HAS_HOOKS"}:
            raise CodeError("forge")
        if pending or pull.is_draft or pull.mergeable != "MERGEABLE" or pull.merge_state != "CLEAN":
            raise CodeError("waiting")

    async def _after_merge(
        self, target: Target, number: int, *, merge_oid: str | None = None
    ) -> str:
        run_id, project = target.check.run_id, target.project
        if merge_oid is None:
            state, branch, merge_oid = await asyncio.to_thread(
                self._publish._actions.recover_landing,
                project,
                target.base,
                number,
                target.check.head,
            )
            if state != "MERGED" or branch != target.branch or merge_oid is None:
                raise CodeError("pr_changed")
        assert target.policy is not None
        # While reversing a proven regression, green may mean the change was removed.
        # Never finish the original card on the strength of that green result.
        reversing = target.check.landing == "reverting"
        if not reversing and target.check.landing != "trunk_red":
            await asyncio.to_thread(self._state, run_id, "postcheck", project)
        try:
            oid = await asyncio.to_thread(self._merged_tip, target, merge_oid)
            await asyncio.to_thread(self._permitted, target)
            green = await asyncio.to_thread(
                prove,
                self._git,
                target.folder,
                oid,
                oid,
                target.policy,
                self._publish.stopping,
            )
            standing = await asyncio.to_thread(self._standing, target, oid) if green else ""
            # A green result says nothing about a tip that moved while the
            # command ran. Reconcile the new tip on a later sweep.
            if (
                await asyncio.to_thread(
                    remote_oid, self._git, target.folder, target.remote, target.base
                )
                != oid
            ):
                return (
                    await asyncio.to_thread(self._in_flight, run_id) or target.check
                ).landing or "postcheck"
            await asyncio.to_thread(self._permitted, target)
            if green and standing == "restored":
                return await asyncio.to_thread(self._reverted, run_id, oid, standing)
            if reversing:
                return "trunk_red" if await self._undo_settled(target) else "reverting"
            if green:
                if standing != "kept":
                    return await asyncio.to_thread(self._reverted, run_id, oid, standing)
                await asyncio.to_thread(self._state, run_id, "merged", project)
                known = KnownMerge(target.branch, target.check.head, number, target.base)
                await self._publish._actions.finish_known(target.check.worktree_id, known)
                return "merged"
            await asyncio.to_thread(self._state, run_id, "trunk_red", project)
            if oid != merge_oid:
                return "trunk_red"

            def allowed() -> None:
                current = self._run(run_id)
                if (
                    current.landing != "trunk_red"
                    or current.number != number
                    or self._policy is None
                    or self._policy(current.vault_id, project) != target.policy
                ):
                    raise CodeError("auto_held")
                # A changed report must not stop a rollback of a broken trunk.
                self.source(current, report=False)

            def reserve() -> None:
                self._state(run_id, "reverting", project)
                try:
                    self._permitted(target)
                except Exception:
                    self._state(run_id, "trunk_red", project)
                    raise

            words = target.check.releases.split(",")
            if (
                _OWNER_MERGED in words
                or any(word in words for word in _RELEASABLE)
                or words.count(_UNDO_TRY) >= MAX_MERGE_TRIES
            ):
                return "trunk_red"

            restored = await revert_squash(
                self._publish,
                target,
                oid,
                number,
                allowed,
                reserve,
                lambda: self._permitted(target),
            )
            if restored:
                return await asyncio.to_thread(self._reverted, run_id, restored)
        except Exception as exc:
            _LOGGER.warning("post-merge proof stopped: %s", type(exc).__name__)
            code = exc.code if isinstance(exc, CodeError) else "failed"
            active = await asyncio.to_thread(self._in_flight, run_id)
            if active is None:
                return "postcheck"
            # Only the project's own command makes a base red. After any other trouble nobody knows
            # yet: the hold stays as it was, says why, and the next pass tries again.
            if code != "check_failed" or active.landing != "postcheck":
                return await asyncio.to_thread(self._failed, run_id, project, code)
            return await asyncio.to_thread(self._state, run_id, "trunk_red", project)
        # The undo did not finish. The base stays red, or its undo stays under way.
        active = await asyncio.to_thread(self._in_flight, run_id)
        return active.landing if active and active.landing else "trunk_red"

    def _standing(self, target: Target, oid: str) -> str:
        """What the base at `oid` holds of the merged change: all of it (`kept`), none of it
        (`restored`), or other work in its place (`replaced`)."""
        try:
            return "restored" if self._restored(target, oid) else "kept"
        except CodeError as exc:
            if exc.code != "base_changed":
                raise
            return REPLACED

    def _restored(self, target: Target, oid: str) -> bool:
        def tree(commit: str) -> str:
            return self._git.output(target.folder, "rev-parse", f"{commit}^{{tree}}").strip()

        def changed(left: str, right: str) -> set[str]:
            paths = self._git.output(
                target.folder,
                "diff-tree",
                "-r",
                "-z",
                "--no-commit-id",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--ignore-submodules=none",
                "--name-only",
                left,
                right,
            )
            return set(paths.split("\0")) - {""}

        base, tip = tree(target.base_oid), tree(oid)
        if tip == base:
            return True
        expected = merged_tree(self._git, target.folder, target.base_oid, target.check.head)
        if expected == base:
            raise CodeError("base_changed")
        if tip == expected:
            return False
        # Later commits on unrelated files neither undo the work nor rescue a rollback.
        # Include adds, deletes, mode changes and both sides of a rename. A partial
        # replacement cannot be signed or automatically reversed over someone else's work.
        paths = changed(base, expected)
        if not paths.intersection(changed(base, tip)):
            return True
        if paths.intersection(changed(expected, tip)):
            raise CodeError("base_changed")
        return False

    def _reverted(self, run_id: str, restored: str, standing: str = "restored") -> str:
        """The base no longer holds the card's change as it was proven, so the project goes on and
        the card goes back for repair on a new copy."""
        from viki_agent.messaging.card_proof import send_back

        with self._store._connection(write=True) as db:
            reason = "trunk_red" if standing == "restored" else "base_changed"
            # The server saw this itself, so it counts without the Verifier, removed or not.
            db.execute(
                "UPDATE card_runs SET verdict='PROVEN' "
                "WHERE run_id=? AND verdict IS NULL AND reasons=?",
                (run_id, REMOVED_PROOF),
            )
            sent_back = send_back(db, run_id, reason, self._now())
            if not sent_back:
                # Newer work can supersede the check while a rollback is queued.
                db.execute(
                    "UPDATE card_runs SET verdict=NULL,reasons=NULL WHERE run_id=?", (run_id,)
                )
            db.execute(
                "UPDATE card_runs SET landing='reverted',landing_at=?,restored_oid=?,"
                "landing_detail=? WHERE run_id=?",
                (self._now(), restored, None if standing == "restored" else standing, run_id),
            )
            if sent_back:
                self._store.retire_reverted_copy(db, run_id, live=self._publish._live)
        return "reverted"
