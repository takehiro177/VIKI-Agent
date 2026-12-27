"""Publish a Kanban card's work: push its Bot copy's branch and open a draft pull request, the
owner's click on the card after a confirm naming the branch, the base, the title and the commit.

Every value the confirm showed is pinned on the server before anything is pushed, each a fixed
code, in this order: the body (`invalid_body`; the title must be one `pr_actions.exact_title`
sends unchanged); the worktree is the card's bound Bot copy (the card's `card_copy` in that
vault, linked to that ref and key, its row `ready` in its folder and at its place in the private
worktree area: `not_card_worktree`); the card is in `review` and tagged with this folder's
project (`card_changed`); no run of the card is live and no session that reaches its copy has a
live process (`card_busy`); the branch is the row's, named `viki/bot-<yyyymmdd>-<6 hex>`, of
origin `bot`, and maps back to this row alone (`branch_not_ours`); the folder's admission
(`code_checkout.admit`); the base is the folder's base branch (`sync_base`) on a remote, any letter
case, and not the branch (`no_base`, else `pr_changed`); the commit is the tree's HEAD on that
branch (`stale_review`) and not already in the base (`nothing_to_publish`).

Then, with nothing pushed yet (`PullActions.refuse_open_pull`): the base must push to the
GitHub repository the branch pushes to, as creation checks it (`no_base`, so a fork whose base
tracks another repository is refused before its push); the branch's pull requests are read as
`PullActions.create` reads them, the same `gh pr list`, and one that may be open is `pr_exists`,
since a push would move it; a failed read refuses with its own code. Then
`CodeIntegration.push` sends exactly that commit to exactly that branch of the remote the
branch pushes to (never forced, hooks off for a Bot copy's branch) and `PullActions.create_card`
opens the draft with the title shown, after its own checks and a final check for a live card run
(`card_busy`). A push whose outcome is unknown opens
nothing (`push_unknown`). A retry pushes again, which changes nothing once the remote has the
commit, and creates. The push leaves the remote-tracking branch at the commit, whatever the
remote's fetch refspec names, so the not-pushed check needs no fetch.

The owner's Publish of a card with a proof record needs that proof, with or without a landing
policy or a proof command. Its newest check must be the server's completed PROVEN for this exact
card, copy, criteria and commit (`not_proven`; `proof_moved` for another commit), neither
published nor merged before (`auto_done`). The card itself must still agree: changed at or after
the check started, with the same Done when items (`predicate_changed`) and handoffs, and a Check
section that still ends in the full PROVEN report. This is read before the push, again right
before it and again right before the draft is made. A card from before the proof records needs
only the owner's confirm. The record is bound at claim and survives restart. A turn that ends
well, or a verdict typed on the card, grants nothing.

One publish or landing runs per card at a time: a second publish is `pr_busy`, and a card the
server is landing, or has begun to land, is `card_landing`.

The window cannot start an automatic landing. Where the server has a landing policy, the older
automatic draft route is off (`auto_off`). In a standalone publisher it needs the same proof, under
the codes `auto_unchecked` and `auto_moved`, which leave the card to the owner's Publish.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from viki_agent.automation.kanban import CodeCard, card_key, code_card
from viki_agent.automation.routines import stamp
from viki_agent.code.card_landing import LANDING, CardLanding, ProvenCheck
from viki_agent.code.code_checkout import admit, checkout
from viki_agent.code.code_files import CodeError, is_private
from viki_agent.code.code_git import CodeGit
from viki_agent.code.code_health import sync_base
from viki_agent.code.code_integration import CodeIntegration
from viki_agent.code.code_remote import remote_oid, select_remote
from viki_agent.code.pr_actions import PullActions, exact_title
from viki_agent.code.proof_command import LandingPolicy as LandingPolicy
from viki_agent.code.workflow_triggers import safe_triggers, starts_elsewhere
from viki_agent.code.worktrees import valid_branch
from viki_agent.storage import SessionStore, StateError, WorktreeRow
from viki_agent.vaults.vault import VaultError, VaultService
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver

_LOGGER = logging.getLogger(__name__)

BOT_BRANCH = re.compile(r"viki/bot-\d{8}-[0-9a-f]{6}")
_OID = re.compile(r"[0-9a-f]{40}")
MAX_AUTO_PUBLISHED = 64
_WORKFLOW_DIRS = (".github", "workflows")
_WORKFLOW_SUFFIXES = (".yml", ".yaml")


@dataclass(frozen=True)
class Published:
    pushed_oid: str
    number: int | None  # None, with `url`, when `gh` printed no link to the new draft
    url: str | None

    def as_json(self) -> dict[str, Any]:
        return {
            "outcome": "published",
            "pushed_oid": self.pushed_oid,
            "number": self.number,
            "url": self.url,
        }


class CardPublish:
    """A card's Publish. `reader` reads the card, `area` is `worktrees.worktree_area`, where each
    Bot copy is the child named by its id, and `live` says whether a session's process is live
    (asked on the event loop). `auto_gate(folder_id, bot_id)` raises an automatic publish's
    switch and hold refusals, `bot_id` being the Bot whose copy it is, in a worker thread
    (unwired: `auto_off`)."""

    def __init__(
        self,
        store: SessionStore,
        git: CodeGit,
        reader: VaultService,
        resolve_root: WorkspaceMutationResolver,
        integration: CodeIntegration,
        actions: PullActions,
        *,
        area: Path,
        live: Callable[[str], bool],
        auto_gate: Callable[[str, str], None] | None = None,
        landing_policy: Callable[[str, str], LandingPolicy] | None = None,
        now: Callable[[], str] = lambda: stamp(datetime.now(UTC)),
    ) -> None:
        self._store = store
        self._git = git
        self._reader = reader
        self._resolve_root = resolve_root
        self._integration = integration
        self._actions = actions
        self._area = area
        self._live = live
        self._auto_gate = auto_gate
        self._auto_published: dict[tuple[str, str], None] = {}
        self._lock = threading.Lock()
        self._publishing: set[tuple[str, str]] = set()  # on the loop only
        self.stopping = threading.Event()  # set once, when the app closes
        self._landing = CardLanding(self, landing_policy, now)

    def note_check(self, vault_id: str, ref: str, run_id: str, session_id: str) -> None:
        """Bind once, after the live claim and before the Verifier session can start."""
        card = (vault_id, card_key(vault_id, ref))
        try:
            worktree_id, head, base = self._check_start(*card)
            with self._store._connection(write=True) as connection:
                connection.execute(
                    "UPDATE card_runs SET check_worktree_id=?, head_oid=?, base_oid=?, "
                    "landing_project=(SELECT workspace_id FROM bot_code_copies "
                    "WHERE worktree_id=?) "
                    "WHERE workspace_id=? AND card_key=? AND run_id=? AND session_id=? "
                    "AND kind='check' AND state='live' AND head_oid IS NULL",
                    (worktree_id, head, base, worktree_id, *card, run_id, session_id),
                )
            with self._lock:
                self._auto_published.pop(card, None)
        except Exception as exc:
            _LOGGER.warning("card check head not noted: %s", type(exc).__name__)

    def check_head(self, vault_id: str, ref: str) -> str | None:
        """At capture, an unavailable or changed checkout cannot yield a passing verdict."""
        try:
            return self._check_start(vault_id, card_key(vault_id, ref))[1]
        except CodeError, StateError:
            return None

    def _check_start(self, vault_id: str, key: str) -> tuple[str, str, str | None]:
        copy = self._store.card_copy(vault_id, key)
        if copy is None or copy["state"] != "bound":
            raise CodeError("not_card_worktree")
        row = self._store.get_worktree(copy["worktree_id"])
        if (
            row is None
            or row["state"] != "ready"
            or row["workspace_id"] != copy["workspace_id"]
            or row["path"] != str(self._area / row["worktree_id"])
        ):
            raise CodeError("not_card_worktree")
        with self._git.original_objects(), self._git.scope():
            work = checkout(self._store, self._git, row["workspace_id"], row["worktree_id"])
            if work.branch != row["branch"] or not BOT_BRANCH.fullmatch(row["branch"]):
                raise CodeError("stale_review")
            # The Verifier reads this checkout, but GitHub receives only the commit.
            # Refuse staged, working-tree and new files both before and after review.
            if self._git.output(
                work.root, "status", "--porcelain=v1", "-z", "--untracked-files=normal"
            ):
                raise CodeError("dirty_worktree")
            # Sparse or assume-unchanged entries can hide edits. Status deliberately
            # avoids entering submodules, whose files the parent commit cannot prove.
            entries = self._git.output(work.root, "ls-files", "-v", "--stage", "-z")
            if any(
                entry and (not entry.startswith("H ") or entry.startswith("H 160000 "))
                for entry in entries.split("\0")
            ):
                raise CodeError("dirty_worktree")
            if self._git.head(work.root) != work.head_oid:
                raise CodeError("stale_review")
            base = sync_base(self._git, work.folder)
        return row["worktree_id"], work.head_oid, base.oid if base is not None else None

    def pending(self, vault_id: str) -> list[str]:
        return self._landing.pending(vault_id)

    async def land(self, run_id: str) -> str:
        with self._git.original_objects():
            return await self._landing.land(run_id)

    def stop(self) -> None:
        """The app is closing: end a running proof command and admit no further step."""
        self.stopping.set()

    def merged(self, vault_id: str) -> list[str]:
        return self._landing.merged(vault_id)

    def closing(self, run_id: str) -> tuple[str, tuple[str, str, int] | None]:
        return self._landing.closing(run_id)

    def end_closing(self, run_id: str) -> None:
        self._landing.end_closing(run_id)

    def merged_number(self, run_id: str) -> int | None:
        return self._landing.merged_number(run_id)

    def to_finish(self, vault_id: str) -> list[tuple[str, str, int]]:
        return self._landing.to_finish(vault_id)

    def can_finish(
        self, vault_id: str, run_id: str, ref: str, number: int, *, accepted: bool = False
    ) -> bool:
        return (run_id, ref, number) in self._landing.to_finish(
            vault_id, only=run_id, accepted=accepted
        )

    def release_hold(self, vault_id: str, run_id: str, head_oid: str, reason: str) -> None:
        self._landing.release_hold(vault_id, run_id, head_oid, reason)

    def published_cards(self) -> frozenset[tuple[str, str]]:
        """The (vault id, card key) of every card remembered as published by itself."""
        with self._lock:
            return frozenset(self._auto_published)

    async def publish(
        self,
        vault_id: str,
        ref: str,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        branch: str,
        base: str,
        head_oid: str,
        title: str,
        *,
        auto: bool = False,
    ) -> Published:
        """Push `head_oid` to `branch` and open a draft into `base` titled `title`, the values
        the confirm showed (`auto`: the window's automatic publish), once every pin holds."""
        _require_body(
            vault_id, ref, worktree_id, policy_revision, root_physical_id, branch, base, head_oid
        )
        exact_title(title)
        row, sessions, bot_id = await asyncio.to_thread(self._card, vault_id, ref, worktree_id)
        if any(self._live(session_id) for session_id in sessions):
            raise CodeError("card_busy")
        workspace_id = row["workspace_id"]
        card = (vault_id, card_key(vault_id, ref))
        if auto:
            gate = self._auto_gate
            if gate is None or self._landing.configured:
                raise CodeError("auto_off")
            await asyncio.to_thread(gate, workspace_id, bot_id)

        def proven() -> ProvenCheck | None:
            if not auto and not self._recorded(card):
                return None  # from before the proof records: the owner's confirm decides
            return self._checked(card, ref, worktree_id, head_oid, auto=auto)

        noted = await asyncio.to_thread(proven)
        remote = await asyncio.to_thread(
            self._tree, row, policy_revision, root_physical_id, branch, base, head_oid, auto=auto
        )
        if card in self._publishing:
            raise CodeError("card_landing" if card in self._landing.cards else "pr_busy")
        self._publishing.add(card)

        def still_proven() -> None:
            """Landing and publishing share the hold above, so what changed is the card."""
            self._require_idle(card)
            now = proven()
            if (now and now.run_id) != (noted and noted.run_id):
                raise CodeError("auto_unchecked" if auto else "not_proven")

        try:
            # A push onto a branch with an open pull request would move it unconfirmed; one
            # that ever had a pull request is the owner's to publish again.
            if auto:
                await self._actions.refuse_any_pull(workspace_id, worktree_id, head_oid)
            else:
                await self._actions.refuse_open_pull(workspace_id, worktree_id, head_oid)
            await asyncio.to_thread(still_proven)
            pushed = await self._integration.push(
                workspace_id, policy_revision, root_physical_id, remote, branch, head_oid
            )
            if pushed.outcome != "pushed" or pushed.remote_oid != head_oid:
                raise CodeError("push_unknown")
            created = await self._actions.create_card(
                worktree_id,
                policy_revision,
                root_physical_id,
                head_oid,
                title,
                base,
                before_create=still_proven,
            )
            await asyncio.to_thread(
                self._mark_published, card, noted, created.number, workspace_id, auto=auto
            )
        finally:
            self._publishing.discard(card)
        return Published(head_oid, created.number, created.url)

    def _recorded(self, card: tuple[str, str]) -> bool:
        """Whether any run of the card carries a proof record."""
        with self._store._connection() as connection:
            found = connection.execute(
                "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? "
                "AND (verdict IS NOT NULL OR proof_key IS NOT NULL) LIMIT 1",
                card,
            ).fetchone()
        return found is not None

    def _checked(
        self, card: tuple[str, str], ref: str, worktree_id: str, head_oid: str, *, auto: bool
    ) -> ProvenCheck:
        """The card's newest check, PROVEN for this copy and exactly this commit, with the card
        still reading as it proved. An automatic publish has codes that leave it to the owner."""
        unproven = "auto_unchecked" if auto else "not_proven"
        try:
            checked = self._landing.checked(*card)
        except CodeError:
            raise CodeError(unproven) from None
        if checked.ref != ref or checked.worktree_id != worktree_id:
            raise CodeError(unproven)
        if checked.landing in {"published", "merged", "merged_other"}:
            raise CodeError("auto_done")
        if checked.landing in LANDING:
            raise CodeError("card_landing")
        if checked.head != head_oid:
            raise CodeError("auto_moved" if auto else "proof_moved")
        try:
            _source, standing = self._landing.read(checked)
        except VaultError:
            raise CodeError(unproven if auto else "vault_unavailable") from None
        if standing != "proven":
            changed = standing == "predicate_changed" and not auto
            raise CodeError("predicate_changed" if changed else unproven)
        return checked

    def _mark_published(
        self,
        card: tuple[str, str],
        noted: ProvenCheck | None,
        number: int | None,
        project: str,
        *,
        auto: bool,
    ) -> None:
        if noted is not None:
            context = None  # which repository has the pull request, when that can be read
            with contextlib.suppress(Exception):  # the pull request exists either way
                context = self._landing.bound(project)
            with self._store._connection(write=True) as connection:
                connection.execute(
                    "UPDATE card_runs SET landing='published',landing_pr=?,landing_context=? "
                    "WHERE run_id=? AND verdict='PROVEN'",
                    (number, context, noted.run_id),
                )
        with self._lock:
            if auto:
                self._auto_published.pop(card, None)
                self._auto_published[card] = None
                while len(self._auto_published) > MAX_AUTO_PUBLISHED:
                    del self._auto_published[next(iter(self._auto_published))]

    def _card(
        self, vault_id: str, ref: str, worktree_id: str
    ) -> tuple[WorktreeRow, list[str], str]:
        """The card's bound copy's row, the card in review, no live run of the card, the sessions
        that reach its copy, and its Bot."""
        key = card_key(vault_id, ref)
        try:
            copy = self._store.card_copy(vault_id, key)
        except StateError:
            raise CodeError("not_card_worktree") from None
        if copy is None or copy["worktree_id"] != worktree_id or copy["state"] != "bound":
            raise CodeError("not_card_worktree")
        link = self._store.worktree_cards([worktree_id]).get(worktree_id)
        row = self._store.get_worktree(worktree_id)
        if (
            link != {"vault_id": vault_id, "card_ref": ref, "card_key": key}
            or row is None
            or row["state"] != "ready"
            or row["workspace_id"] != copy["workspace_id"]
            or row["path"] != str(self._area / worktree_id)
        ):
            raise CodeError("not_card_worktree")
        projects = {
            project["slug"]: project["workspace_id"] for project in self._store.list_projects()
        }
        found = code_card(self._reader, vault_id, ref, projects)
        if found == "vault_unavailable":
            raise CodeError("vault_unavailable")
        if (
            not isinstance(found, CodeCard)
            or found.status != "review"
            or projects[found.slug] != row["workspace_id"]
        ):
            raise CodeError("card_changed")
        self._require_idle((vault_id, key))
        return row, self._store.card_sessions(vault_id, key), copy["bot_id"]

    def _require_idle(self, card: tuple[str, str]) -> None:
        with self._store._connection() as connection:
            running = connection.execute(
                "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? AND state='live'",
                card,
            ).fetchone()
        if running is not None:
            raise CodeError("card_busy")

    def _tree(
        self,
        row: WorktreeRow,
        policy_revision: int,
        root_physical_id: str,
        branch: str,
        base: str,
        head_oid: str,
        *,
        auto: bool = False,
    ) -> str:
        """The branch, the admission, the base and the commit pinned, with `auto` the change
        too (`_auto_change`); the remote to push to."""
        worktree_id, workspace_id = row["worktree_id"], row["workspace_id"]
        details = self._store.worktree_details([worktree_id]).get(worktree_id)
        try:
            mapped = self._store.worktree_by_branch(workspace_id, branch)
        except StateError:
            mapped = None
        if (
            branch != row["branch"]
            or BOT_BRANCH.fullmatch(branch) is None
            or details is None
            or details["origin"] != "bot"
            or mapped is None
            or mapped["worktree_id"] != worktree_id
        ):
            raise CodeError("branch_not_ours")
        admit(self._resolve_root, workspace_id, policy_revision, root_physical_id)
        with self._git.scope():
            work = checkout(self._store, self._git, workspace_id, worktree_id)
            found = sync_base(self._git, work.folder)
            if (
                found is None
                or found.remote is None
                or found.oid is None
                or found.branch.casefold() == branch.casefold()
            ):
                raise CodeError("no_base")
            if found.branch.casefold() != base.casefold():
                raise CodeError("pr_changed")
            if work.branch != branch or work.head_oid != head_oid:
                raise CodeError("stale_review")
            if auto:
                self._auto_change(work.folder, branch, found.oid, head_oid)
                self._base_current(work.folder, found.remote, found.branch, found.oid)
            # Exit 0: the commit is already in the base, so a pull request would be empty.
            ancestor = self._git.answer(
                work.folder, "--no-replace-objects", "merge-base", "--is-ancestor", head_oid,
                found.oid,
            )  # fmt: skip
            if ancestor is not None:
                raise CodeError("nothing_to_publish")
            remote, state = select_remote(self._git, work.folder, branch)
        if remote is None:
            raise CodeError("no_remote" if state == "none" else "remote_unsupported")
        return remote.name

    def _auto_change(self, folder: Path, branch: str, base_oid: str, head_oid: str) -> None:
        """An automatic publish's change: no GitHub setting or private file in the diff
        (`auto_ci`), no workflow of either tree that can fire (`auto_ci`), no commit another
        local branch carries (`auto_foreign`)."""
        names = self._asked(
            folder, "auto_ci",
            "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv",
            f"{base_oid}...{head_oid}",
        )  # fmt: skip
        for name in filter(None, names.split("\0")):
            parts = name.split("/")
            if parts[0].casefold() == ".github" or is_private(parts):
                raise CodeError("auto_ci")
        if not all(self._workflows_safe(folder, oid) for oid in (head_oid, base_oid)):
            raise CodeError("auto_ci")
        self._require_own_commits(folder, branch, base_oid, head_oid)

    def _require_own_commits(self, folder: Path, branch: str, base_oid: str, head_oid: str) -> None:
        new = ("rev-list", "--count", head_oid, f"^{base_oid}")
        mine = self._asked(folder, "auto_foreign", *new, "--")
        alone = self._asked(folder, "auto_foreign", *new, "--not", f"--exclude={branch}",
                            "--branches", "--")  # fmt: skip
        if not mine.strip().isdigit() or mine.strip() != alone.strip():
            raise CodeError("auto_foreign")

    def _base_current(self, folder: Path, remote: str, branch: str, oid: str) -> None:
        """The base read above is the remote's base now: its `ls-remote` answer must be `oid`,
        the last fetched copy (`auto_ci` when the remote's base moved or is gone, since its
        workflows were not read; `unavailable` when the remote can't be asked)."""
        try:
            found = remote_oid(self._git, folder, remote, branch)
        except CodeError as exc:
            if exc.code != "push_failed":
                raise
            raise CodeError("unavailable") from None
        if found != oid:
            raise CodeError("auto_ci")

    def _workflows_safe(self, folder: Path, commit: str, branch: str | None = None) -> bool:
        """Whether every `.github/workflows/*.yml|*.yaml` entry of `commit`'s tree, any letter
        case, is a blob whose text can't fire on a branch push or a pull request. With `branch`,
        a push to other branches may (`starts_elsewhere`)."""
        trees = [commit]
        for name in _WORKFLOW_DIRS:
            found: list[str] = []
            for kind, oid, entry in self._entries(folder, trees):
                if entry.casefold() == name:
                    if kind != "tree":
                        return False
                    found.append(oid)
            trees = found
        for kind, oid, entry in self._entries(folder, trees):
            if entry.casefold().endswith(_WORKFLOW_SUFFIXES):
                if kind != "blob":
                    return False
                text = self._asked(folder, "auto_ci", "cat-file", "blob", oid)
                try:
                    safe = safe_triggers(text) if branch is None else starts_elsewhere(text, branch)
                except Exception as exc:
                    _LOGGER.warning("workflow triggers unread: %s", type(exc).__name__)
                    safe = False
                if safe is not True:
                    return False
        return True

    def _entries(self, folder: Path, trees: list[str]) -> list[tuple[str, str, str]]:
        """Each tree's `ls-tree -z` entries: (type, object id, name)."""
        entries: list[tuple[str, str, str]] = []
        for tree in trees:
            for record in filter(
                None, self._asked(folder, "auto_ci", "ls-tree", "-z", tree).split("\0")
            ):
                meta, tab, name = record.partition("\t")
                fields = meta.split(" ")
                if not tab or len(fields) != 3 or _OID.fullmatch(fields[2]) is None:
                    raise CodeError("auto_ci")
                entries.append((fields[1], fields[2], name))
        return entries

    def _asked(self, folder: Path, code: str, *args: str) -> str:
        """Git's answer, or `code` when it fails or does not answer. `--no-replace-objects`: the
        objects read are the ones `git push` sends, never a replace ref's stand-in."""
        try:
            found = self._git.answer(folder, "--no-replace-objects", *args)
        except CodeError:
            found = None
        if found is None:
            raise CodeError(code)
        return found


def _canonical_uuid(value: object) -> bool:
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except ValueError:
        return False


def _require_body(
    vault_id: object,
    ref: object,
    worktree_id: object,
    policy_revision: object,
    root_physical_id: object,
    branch: object,
    base: object,
    head_oid: object,
) -> None:
    if (
        not _canonical_uuid(vault_id)
        or not _canonical_uuid(worktree_id)
        or not isinstance(ref, str)
        or not isinstance(policy_revision, int)
        or isinstance(policy_revision, bool)
        or not isinstance(root_physical_id, str)
        or not isinstance(branch, str)
        or not valid_branch(branch)
        or not isinstance(base, str)
        or not valid_branch(base)
        or not isinstance(head_oid, str)
        or _OID.fullmatch(head_oid) is None
    ):
        raise CodeError("invalid_body")
