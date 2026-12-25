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
commit, and creates. The push moves the remote-tracking branch through the remote's fetch
refspec, so the not-pushed check needs no fetch; a refspec that leaves the branch out makes
creation refuse `not_pushed`.

Both kinds run one at a time per card: a second publish of a card while one is past the pins is
`pr_busy`. A success marks the card's noted check `published`.

An automatic publish (`auto`, the window's own after a passed check, with no confirm) is pinned
further, each a fixed code. After the live-session check: the injected `auto_gate` with the card's
folder (`auto_off` when unwired, else its own `auto_off` or `auto_held`). Then the check noted
for the card (`note_check`, in memory: an app restart remembers none) must be of this worktree
and branch and have run a turn whose `turn.done` status is `success` (`observe`), and the card's
newest run by row order, a clock-free
order, must be that check, ended, with no live run of the card. The card must have changed at or
after the check started and its Check section must end in a PASS (`auto_unchecked`). A check whose
work was published before, by either kind, is `auto_done`; a commit other than the one noted at
the check's claim is `auto_moved`. After `stale_review`: the paths `git diff --name-only -z
--no-renames --no-ext-diff --no-textconv <base>...<head>` names, so a file renamed out of
`.github/` names both sides, must hold none under `.github/` in any letter case and none
`code_files.is_private` matches, and the diff must answer (`auto_ci`); every
`.github/workflows/*.yml|*.yaml` entry (names in any letter case) of the head's tree and of the
base's tree must be a blob, read from Git's objects and never from disk, that
`workflow_triggers.safe_triggers` says can't fire on a branch push or a pull request (`auto_ci`
for any other answer, entry or failed read); and no commit new to the base may be on another
local branch (`git rev-list --count <head> ^<base>` equal with `--not --exclude=<branch>
--branches` added, else `auto_foreign`). Every one of those reads, and the `merge-base` after
them, runs with `--no-replace-objects`, so a replace ref can't show the decision other objects
than the ones `git push` sends. Then the remote's base (`ls-remote`) must still be the base read,
the last fetched copy (`auto_ci` when it moved or is gone; `unavailable` when it can't be asked).
Before the push, a branch with any pull request, open, closed or merged, is `auto_done`
(`PullActions.refuse_any_pull`). An automatic success joins `published_cards`.
"""

from __future__ import annotations

import asyncio
import logging
import re
import threading
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from viki_agent.automation.card_body import parse_card_body
from viki_agent.automation.kanban import CodeCard, card_key, code_card
from viki_agent.automation.routines import parse_stamp
from viki_agent.code.code_checkout import admit, checkout
from viki_agent.code.code_files import CodeError, is_private
from viki_agent.code.code_git import CodeGit
from viki_agent.code.code_health import sync_base
from viki_agent.code.code_integration import CodeIntegration
from viki_agent.code.code_remote import remote_oid, select_remote
from viki_agent.code.pr_actions import PullActions, exact_title
from viki_agent.code.workflow_triggers import safe_triggers
from viki_agent.code.worktrees import valid_branch
from viki_agent.storage import SessionStore, StateError, WorktreeRow
from viki_agent.vaults.vault import VaultError, VaultService
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver

_LOGGER = logging.getLogger(__name__)

BOT_BRANCH = re.compile(r"viki/bot-\d{8}-[0-9a-f]{6}")
_OID = re.compile(r"[0-9a-f]{40}")
MAX_CHECKS_REMEMBERED = 64
MAX_AUTO_PUBLISHED = 64
_WORKFLOW_DIRS = (".github", "workflows")
_WORKFLOW_SUFFIXES = (".yml", ".yaml")
# The card's newest run by row order, and whether any run of the card is live: one statement,
# so one snapshot.
_NEWEST_RUN = (
    "SELECT run_id, kind, state, EXISTS(SELECT 1 FROM card_runs WHERE workspace_id=?1 AND "
    "card_key=?2 AND state='live'), ref, started_at FROM card_runs "
    "WHERE workspace_id=?1 AND card_key=?2 "
    "ORDER BY rowid DESC LIMIT 1"
)


@dataclass(frozen=True)
class CheckStart:
    """A card's check as noted at its claim: the copy's HEAD and branch then."""

    run_id: str
    session_id: str
    worktree_id: str
    branch: str
    head_oid: str
    published: bool = False  # a publish of either kind succeeded since
    turned: bool = False  # its session finished a turn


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
    (asked on the event loop). `auto_gate(folder_id)` raises an automatic publish's switch and
    hold refusals, in a worker thread (unwired: `auto_off`)."""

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
        auto_gate: Callable[[str], None] | None = None,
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
        # By (vault id, card key), oldest first. Written by `note_check` in the claim's worker
        # thread, read and marked on the loop: under `_lock`.
        self._checks: dict[tuple[str, str], CheckStart] = {}
        self._auto_published: dict[tuple[str, str], None] = {}  # oldest first, under `_lock`
        self._lock = threading.Lock()
        self._publishing: set[tuple[str, str]] = set()  # on the loop only

    def note_check(self, vault_id: str, ref: str, run_id: str, session_id: str) -> None:
        """Note the card's check `run_id` just claimed for `session_id`: its bound copy's HEAD
        and branch now. It replaces the card's earlier record and drops its published-by-itself
        mark; any failure drops the record instead. Logs instead of raising."""
        card: tuple[str, str] | None = None
        try:
            card = (vault_id, card_key(vault_id, ref))
            record = self._check_start(card, run_id, session_id)
        except Exception as exc:
            _LOGGER.warning("card check head not noted: %s", type(exc).__name__)
            if card is not None:
                with self._lock:
                    self._checks.pop(card, None)
            return
        with self._lock:
            self._checks.pop(card, None)
            self._checks[card] = record
            while len(self._checks) > MAX_CHECKS_REMEMBERED:
                del self._checks[next(iter(self._checks))]
            self._auto_published.pop(card, None)

    def _check_start(self, card: tuple[str, str], run_id: str, session_id: str) -> CheckStart:
        copy = self._store.card_copy(*card)
        if copy is None or copy["state"] != "bound":
            raise CodeError("not_card_worktree")
        row = self._store.get_worktree(copy["worktree_id"])
        if row is None or row["state"] != "ready" or row["workspace_id"] != copy["workspace_id"]:
            raise CodeError("not_card_worktree")
        work = checkout(self._store, self._git, row["workspace_id"], row["worktree_id"])
        if work.branch is None:
            raise CodeError("stale_review")
        return CheckStart(run_id, session_id, row["worktree_id"], work.branch, work.head_oid)

    def observe(self, session_id: str, envelope: Mapping[str, Any]) -> None:
        """The session observer's envelope, on the loop: a noted check's first `turn.done` whose
        status is `success` marks it `turned` (an `error` or `cancelled` one ran no check)."""
        if envelope.get("type") != "turn.done":
            return
        data = envelope.get("data")
        if not isinstance(data, Mapping) or data.get("status") != "success":
            return
        with self._lock:
            for card, record in self._checks.items():
                if record.session_id == session_id and not record.turned:
                    self._checks[card] = replace(record, turned=True)
                    return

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
        row, sessions = await asyncio.to_thread(self._card, vault_id, ref, worktree_id)
        if any(self._live(session_id) for session_id in sessions):
            raise CodeError("card_busy")
        workspace_id = row["workspace_id"]
        card = (vault_id, card_key(vault_id, ref))
        noted: CheckStart | None = None
        if auto:
            gate = self._auto_gate
            if gate is None:
                raise CodeError("auto_off")
            await asyncio.to_thread(gate, workspace_id)
            noted = await asyncio.to_thread(self._checked, card, worktree_id, branch, head_oid)
        remote = await asyncio.to_thread(
            self._tree, row, policy_revision, root_physical_id, branch, base, head_oid, auto=auto
        )
        if card in self._publishing:
            raise CodeError("pr_busy")
        if noted is not None:
            self._still_noted(card, noted)  # a publish that ended meanwhile marked it
        self._publishing.add(card)
        try:
            # A push onto a branch with an open pull request would move it unconfirmed; one
            # that ever had a pull request is the owner's to publish again.
            if auto:
                await self._actions.refuse_any_pull(workspace_id, worktree_id, head_oid)
            else:
                await self._actions.refuse_open_pull(workspace_id, worktree_id, head_oid)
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
                before_create=lambda: self._require_idle(card),
            )
            self._mark_published(card, auto=auto)
        finally:
            self._publishing.discard(card)
        return Published(head_oid, created.number, created.url)

    def _checked(
        self, card: tuple[str, str], worktree_id: str, branch: str, head_oid: str
    ) -> CheckStart:
        """The card's noted check, of this worktree and branch, that ran a turn and is the
        card's newest run, ended, with none of the card's runs live; not published; at
        `head_oid`."""
        with self._lock:
            noted = self._checks.get(card)
        if (
            noted is None
            or noted.worktree_id != worktree_id
            or noted.branch != branch
            or not noted.turned
        ):
            raise CodeError("auto_unchecked")
        with self._store._connection() as connection:
            newest = connection.execute(_NEWEST_RUN, card).fetchone()
        if newest is None or newest[:4] != (noted.run_id, "check", "ended", 0):
            raise CodeError("auto_unchecked")
        if noted.published:
            raise CodeError("auto_done")
        if noted.head_oid != head_oid:
            raise CodeError("auto_moved")
        vault_id, key = card
        ref, started_at = newest[4:]
        if card_key(vault_id, ref) != key:
            raise CodeError("auto_unchecked")
        try:
            started_ms = round(parse_stamp(started_at).timestamp() * 1000)
            # Read both values from the same file handle, even if the card is being replaced.
            note, modified = self._reader._read_stamped(self._reader._root(vault_id), ref)
        except ValueError, VaultError:
            raise CodeError("auto_unchecked") from None
        # Match countedVerdict in cardChecks.ts, including its allowance for whole seconds.
        if modified * 1000 < started_ms - 999 or parse_card_body(note.source).verdict != "PASS":
            raise CodeError("auto_unchecked")
        return noted

    def _still_noted(self, card: tuple[str, str], noted: CheckStart) -> None:
        with self._lock:
            now = self._checks.get(card)
        if now is None or now.run_id != noted.run_id:
            raise CodeError("auto_unchecked")
        if now.published:
            raise CodeError("auto_done")

    def _mark_published(self, card: tuple[str, str], *, auto: bool) -> None:
        with self._lock:
            noted = self._checks.get(card)
            if noted is not None:
                self._checks[card] = replace(noted, published=True)
            if auto:
                self._auto_published.pop(card, None)
                self._auto_published[card] = None
                while len(self._auto_published) > MAX_AUTO_PUBLISHED:
                    del self._auto_published[next(iter(self._auto_published))]

    def _card(self, vault_id: str, ref: str, worktree_id: str) -> tuple[WorktreeRow, list[str]]:
        """The card's bound copy's row, the card in review, no live run of the card, and the
        sessions that reach its copy."""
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
        return row, self._store.card_sessions(vault_id, key)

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

    def _workflows_safe(self, folder: Path, commit: str) -> bool:
        """Whether every `.github/workflows/*.yml|*.yaml` entry of `commit`'s tree, any letter
        case, is a blob whose text can't fire on a branch push or a pull request."""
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
                    safe = safe_triggers(text)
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
