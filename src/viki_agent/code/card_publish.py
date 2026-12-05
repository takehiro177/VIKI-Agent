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
opens the draft with the title shown, after B3's own checks. A push whose outcome is unknown opens
nothing (`push_unknown`). A retry pushes again, which changes nothing once the remote has the
commit, and creates. The push moves the remote-tracking branch through the remote's fetch
refspec, so B3's not-pushed check needs no fetch; a refspec that leaves the branch out makes
creation refuse `not_pushed`.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from viki_agent.automation.kanban import CodeCard, card_key, code_card
from viki_agent.code.code_checkout import admit, checkout
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit
from viki_agent.code.code_health import sync_base
from viki_agent.code.code_integration import CodeIntegration
from viki_agent.code.code_remote import select_remote
from viki_agent.code.pr_actions import PullActions, exact_title
from viki_agent.code.worktrees import valid_branch
from viki_agent.storage import SessionStore, StateError, WorktreeRow
from viki_agent.vaults.vault import VaultService
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver

BOT_BRANCH = re.compile(r"viki/bot-\d{8}-[0-9a-f]{6}")
_OID = re.compile(r"[0-9a-f]{40}")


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
    (asked on the event loop)."""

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
    ) -> None:
        self._store = store
        self._git = git
        self._reader = reader
        self._resolve_root = resolve_root
        self._integration = integration
        self._actions = actions
        self._area = area
        self._live = live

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
    ) -> Published:
        """Push `head_oid` to `branch` and open a draft into `base` titled `title`, the values
        the confirm showed, once every pin holds."""
        _require_body(
            vault_id, ref, worktree_id, policy_revision, root_physical_id, branch, base, head_oid
        )
        exact_title(title)
        row, sessions = await asyncio.to_thread(self._card, vault_id, ref, worktree_id)
        if any(self._live(session_id) for session_id in sessions):
            raise CodeError("card_busy")
        workspace_id = row["workspace_id"]
        remote = await asyncio.to_thread(
            self._tree, row, policy_revision, root_physical_id, branch, base, head_oid
        )
        # A push onto a branch with an open pull request would move it unconfirmed.
        await self._actions.refuse_open_pull(workspace_id, worktree_id, head_oid)
        pushed = await self._integration.push(
            workspace_id, policy_revision, root_physical_id, remote, branch, head_oid
        )
        if pushed.outcome != "pushed" or pushed.remote_oid != head_oid:
            raise CodeError("push_unknown")
        created = await self._actions.create_card(
            worktree_id, policy_revision, root_physical_id, head_oid, title, base
        )
        return Published(head_oid, created.number, created.url)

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
        with self._store._connection() as connection:
            running = connection.execute(
                "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? AND state='live'",
                (vault_id, key),
            ).fetchone()
        if running is not None:
            raise CodeError("card_busy")
        return row, self._store.card_sessions(vault_id, key)

    def _tree(
        self,
        row: WorktreeRow,
        policy_revision: int,
        root_physical_id: str,
        branch: str,
        base: str,
        head_oid: str,
    ) -> str:
        """The branch, the admission, the base and the commit pinned; the remote to push to."""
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
            # Exit 0: the commit is already in the base, so a pull request would be empty.
            ancestor = self._git.answer(
                work.folder, "merge-base", "--is-ancestor", head_oid, found.oid
            )
            if ancestor is not None:
                raise CodeError("nothing_to_publish")
            remote, state = select_remote(self._git, work.folder, branch)
        if remote is None:
            raise CodeError("no_remote" if state == "none" else "remote_unsupported")
        return remote.name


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
