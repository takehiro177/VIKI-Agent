"""A worktree's GitHub pull request writes, each the owner's click in the window: open a draft
(`create`), mark it ready for review (`ready`) and squash-merge it at the commit the window showed
(`merge`), then clean up after a merge.

Every write runs the user's own `gh` through `issues.GhCli` (`winproc.run` in the worktree, prompts
and the update notice off, 20 s, never retried, its error output never kept), with one fixed
argument list each, every value in equals form so none can become a flag:
`pr create --repo=<o>/<r> --draft --head=<branch> --base=<base> --title=<title> --body=`,
`pr ready <n> --repo=<o>/<r>` and `pr merge <n> --repo=<o>/<r> --squash --match-head-commit=<oid>`.
Nothing else is written to GitHub. The checks before a write, in order, each a fixed code: the
body (`invalid_body`), the worktree row `ready` (`unknown_worktree`, `worktree_not_ready`), not a
Bot code copy, though a Kanban card's Bot copy passes for `ready`, `merge` and `create_card`
(`bot_copy`), the folder's admission (`code_checkout.admit`), one action per worktree
at a time (`pr_busy`), a `gh` slot shared with the reads, waited for up to `GH_TIMEOUT_S`
(`overloaded`), the worktree on its row's branch at the commit the window showed (`stale_review`),
then the branch's pull request as `PullReader.status_of` reads it. A merge needs that pull request
open, not a draft, at that commit and into the base the window showed, and what the window's Merge
gate needs: no review required or changes requested, a merge state other than `BLOCKED`, and no
check failed or pending (`pr_changed`); GitHub pins
the same commit, and the pull request is read again after `gh` exits 0: merged at that commit into
that base, the worktree is cleaned up remove-only through `finish` with a `KnownMerge` (a cleanup
that fails answers `merged` with none); merged into another base, it is `merged` with no
cleanup; still open into that base (a merge queue), it is `queued`; a read after the merge that
fails is `merge_unconfirmed` (the merge was sent; the result is unknown); anything else is
`gh_failed`. Every `gh` run gets the worktree's Git directory as the target names it
(`GhCli.output`). Logs carry a code or `gh`'s exit code only, never its output or the title.
"""

from __future__ import annotations

import asyncio
import logging
import re
import threading
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal, TypeGuard

from viki_agent.code.code_checkout import admit, is_bot_copy
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit
from viki_agent.code.code_health import sync_base
from viki_agent.code.code_remote import github_repo, select_remote, tracking_oid
from viki_agent.code.issues import (
    GH_TIMEOUT_S,
    MAX_OUTPUT_CHARS,
    MAX_TITLE_CHARS,
    GhCli,
    GhRefused,
    GhTarget,
    _plain,
    valid_number,
)
from viki_agent.code.merge_proof import PrAnswer, PrIndex
from viki_agent.code.pulls import (
    _PULL_URL,
    FAILED_CONCLUSIONS,
    LIST_FIELDS,
    MAX_PULLS,
    PENDING_CONCLUSIONS,
    Check,
    Pull,
    PullReader,
    PullStatus,
)
from viki_agent.code.worktree_rules import Decision
from viki_agent.code.worktrees import WorktreeError, valid_branch
from viki_agent.storage import SessionStore
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver

Finish = Callable[[str, PrIndex], Awaitable[Decision]]

_LOGGER = logging.getLogger(__name__)
_OID = re.compile(r"[0-9a-f]{40}")
_BLOCKING_REVIEWS = frozenset({"CHANGES_REQUESTED", "REVIEW_REQUIRED"})


@dataclass(frozen=True)
class Created:
    """The new draft's number and link, both None when `gh` printed no link to it."""

    number: int | None
    url: str | None

    def as_json(self) -> dict[str, Any]:
        return {"outcome": "created", "number": self.number, "url": self.url}


@dataclass(frozen=True)
class Readied:
    number: int

    def as_json(self) -> dict[str, Any]:
        return {"outcome": "ready", "number": self.number}


@dataclass(frozen=True)
class Merged:
    """`merged` with the cleanup verdict (None when the cleanup itself was refused), or `queued`
    with none."""

    outcome: Literal["merged", "queued"]
    number: int
    cleanup: Decision | None

    def as_json(self) -> dict[str, Any]:
        cleanup = None if self.cleanup is None else asdict(self.cleanup)
        return {"outcome": self.outcome, "number": self.number, "cleanup": cleanup}


@dataclass(frozen=True)
class KnownMerge:
    """A `PrIndex` of one answer: the pull request `number` merged `head` of `branch` into
    `base_ref_name`. Asked about that branch and head with that base among the base names, it
    answers that merge; about anything else, nothing is known. It runs nothing."""

    branch: str
    head: str
    number: int
    base_ref_name: str | None

    def fetch(self, code_root: Path, branch: str) -> None:
        return None

    def answer(
        self, code_root: Path, branch: str, head: str, names: frozenset[str]
    ) -> PrAnswer | None:
        if (
            branch != self.branch
            or head != self.head
            or self.base_ref_name is None
            or self.base_ref_name.casefold() not in names
        ):
            return None
        return PrAnswer(merged=self.number)


class WriteRefused(CodeError):
    """GitHub answered a write with a refusal, so it changed nothing."""


class MergeNotSubmitted(CodeError):
    """No merge is under way: `gh` could not start or needs a sign-in, or GitHub refused the merge
    (`merge_refused`)."""


class MergedElsewhere(CodeError):
    """The pull request merged at another commit or into another base (`merged_other`)."""

    def __init__(self, number: int, head: str) -> None:
        super().__init__("merged_other")
        self.number = number
        self.head = head


@dataclass(frozen=True)
class LandingGate:
    """A server-owned PR and a local admission to repeat just before each write."""

    base: str
    body: str
    settled: Callable[[Pull], bool]
    guard: Callable[[], None]
    reserve: Callable[[int], None]
    creating: Callable[[], None]


class PullActions:
    """The three pull request writes for a trusted code folder's ready worktrees. `gh` is the
    `GhCli` the readers share (and its run limit), `reader` reads the branch's pull request,
    `resolve_root` admits the folder, and `finish` cleans up a worktree after a merge
    (`WorktreeService.finish_merged`)."""

    def __init__(
        self,
        gh: GhCli,
        reader: PullReader,
        store: SessionStore,
        git: CodeGit,
        resolve_root: WorkspaceMutationResolver,
        finish: Finish,
    ) -> None:
        self._gh = gh
        self._reader = reader
        self._store = store
        self._git = git
        self._resolve_root = resolve_root
        self._finish = finish
        self._lock = threading.Lock()
        self._acting: set[str] = set()

    async def create(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        head_oid: str,
        title: str,
        base: str,
    ) -> Created:
        """Open a draft pull request of the worktree's branch, pushed at `head_oid`, into the
        folder's base branch on the same GitHub repository, titled `title` (hidden characters
        removed, then stripped: 1 to `MAX_TITLE_CHARS`), with an empty body. `base` is the base
        the window showed: the folder's base branch now must be the same (any letter case), else
        `pr_changed`. Refuses `no_base`, `not_pushed`, `pr_exists` and `create_refused` besides
        the shared checks."""
        return await self._open_draft(
            worktree_id,
            policy_revision,
            root_physical_id,
            head_oid,
            _title(title),
            base,
            card=False,
        )

    async def create_card(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        head_oid: str,
        title: str,
        base: str,
        *,
        landing: LandingGate | None = None,
        before_create: Callable[[], None] | None = None,
    ) -> Created:
        """`create` for a Kanban card's Bot copy, which `create` refuses (`bot_copy`), called
        only by `CardPublish.publish` once its pins hold and the branch is pushed. The title is
        the one the owner's confirm showed, sent as it is: one `_title` would change is
        `invalid_body`, so the pull request's title is that one or there is none.
        `before_create`, when given, is called once in a worker thread inside the `gh` slot,
        after the push and open pull request checks and right before `gh pr create`; a
        `CodeError` it raises refuses with no `gh pr create`."""
        return await self._open_draft(
            worktree_id,
            policy_revision,
            root_physical_id,
            head_oid,
            exact_title(title),
            base,
            card=True,
            landing=landing,
            before_create=before_create,
        )

    def landing_pull(
        self, workspace_id: str, worktree_id: str, branch: str, head_oid: str, base: str
    ) -> Pull | None:
        with self._gh.slot(wait=GH_TIMEOUT_S):
            target, status = self._target(workspace_id, worktree_id, branch, head_oid, strict=True)
            if self._base(workspace_id, target) != base:
                raise CodeError("no_base")
            return status.pull

    def merged_pulls(
        self, workspace_id: str, worktree_id: str, branch: str, head_oid: str
    ) -> list[tuple[int, str, str]]:
        """The number, head commit and base branch of each merged pull request of the worktree's
        branch, none while one is open."""
        with self._gh.slot(wait=GH_TIMEOUT_S):
            target = self._gh.target(workspace_id, worktree_id)
            if target.branch != branch or target.head_oid != head_oid:
                raise CodeError("stale_review")
            return self._reader.merged_pulls(target)

    async def refuse_open_pull(self, workspace_id: str, worktree_id: str, head_oid: str) -> None:
        """Before `CardPublish` pushes: the worktree's branch at `head_oid` (`stale_review`), the
        folder's base pushing to the GitHub repository the branch pushes to, as `create` checks
        it (`no_base`: in a fork whose base tracks another repository no draft could be
        opened), and no pull request that may be open on it (`pr_exists`), read as `create`
        reads it, in a `gh` slot (`overloaded`); a failed read refuses with its code
        (`gh_failed`, `gh_timeout`, ...)."""

        def open_on_branch(target: GhTarget) -> bool:
            return _open_on_branch(self._reader.status_of(target))

        await self._refuse_pull(workspace_id, worktree_id, head_oid, open_on_branch, "pr_exists")

    async def refuse_any_pull(self, workspace_id: str, worktree_id: str, head_oid: str) -> None:
        """`refuse_open_pull` for `CardPublish`'s automatic publish: a branch `gh` lists any
        pull request for, open, closed or merged and at any head, is `auto_done`, since only the
        owner's Publish opens another one there (`_ever_pulled`)."""
        await self._refuse_pull(workspace_id, worktree_id, head_oid, self._ever_pulled, "auto_done")

    def _ever_pulled(self, target: GhTarget) -> bool:
        """Whether the same `gh pr list --state all` `PullReader.status_of` runs lists any pull
        request for the target's branch. Read raw: `status_of` keeps a closed or merged one only
        at the branch's head commit, and one closed at an earlier commit counts here too."""
        repo = "/".join(target.repo)
        args = ["pr", "list", "--repo", repo, "--head", target.branch, "--state", "all"]
        args += ["--limit", str(MAX_PULLS), "--json", LIST_FIELDS]
        found = self._gh.read(target.root, args, MAX_OUTPUT_CHARS, git_dir=target.git_dir)
        if not isinstance(found, list):
            raise CodeError("gh_invalid_output")
        return bool(found)

    async def _refuse_pull(
        self,
        workspace_id: str,
        worktree_id: str,
        head_oid: str,
        refused: Callable[[GhTarget], bool],
        code: str,
    ) -> None:
        _require_oid(head_oid)

        def read() -> None:
            with self._gh.slot(wait=GH_TIMEOUT_S):
                target = self._gh.target(workspace_id, worktree_id)
                if target.head_oid != head_oid:
                    raise CodeError("stale_review")
                self._base(workspace_id, target)
                if refused(target):
                    raise CodeError(code)

        await asyncio.to_thread(read)

    async def _open_draft(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        head_oid: str,
        text: str,
        base: str,
        *,
        card: bool,
        landing: LandingGate | None = None,
        before_create: Callable[[], None] | None = None,
    ) -> Created:
        _require_oid(head_oid)
        if not isinstance(base, str) or not valid_branch(base):
            raise CodeError("invalid_body")
        workspace_id, branch = await self._admitted(
            worktree_id, policy_revision, root_physical_id, card=card
        )
        with self._one_action(worktree_id):
            return await asyncio.to_thread(
                self._create,
                workspace_id,
                worktree_id,
                branch,
                head_oid,
                text,
                base,
                landing,
                before_create,
            )

    async def ready(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        number: int,
        head_oid: str,
        *,
        landing: LandingGate | None = None,
    ) -> Readied:
        """Mark draft `number`, the branch's pull request at `head_oid`, ready for review."""
        _require_number(number)
        _require_oid(head_oid)
        workspace_id, branch = await self._admitted(
            worktree_id, policy_revision, root_physical_id, card=True
        )
        with self._one_action(worktree_id):
            await asyncio.to_thread(
                self._ready, workspace_id, worktree_id, branch, number, head_oid, landing
            )
        return Readied(number)

    async def merge(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        number: int,
        head_oid: str,
        base: str,
        *,
        landing: LandingGate | None = None,
    ) -> Merged:
        """Squash-merge `number`, the branch's open pull request at `head_oid` into `base` (the
        base the window showed), pinned to that commit; once GitHub shows it merged at that commit
        into `base`, clean the worktree up (remove-only). Merged into another base, it answers
        `merged` with no cleanup. The worktree stays busy until its cleanup ends."""
        _require_number(number)
        _require_oid(head_oid)
        if not isinstance(base, str) or not valid_branch(base):
            raise CodeError("invalid_body")
        workspace_id, branch = await self._admitted(
            worktree_id, policy_revision, root_physical_id, card=True
        )
        with self._one_action(worktree_id):
            after = await asyncio.to_thread(
                self._merge, workspace_id, worktree_id, branch, number, head_oid, base, landing
            )
            if after.state == "OPEN":
                return Merged("queued", number, None)
            if landing is not None:
                if after.base_ref_name != base:
                    raise CodeError("pr_changed")
                # Automatic cleanup waits until the post-merge proof is durable.
                return Merged("merged", number, None)
            if after.base_ref_name != base:
                _LOGGER.warning("merged into a base other than the one shown: %s", "pr_changed")
                return Merged("merged", number, None)
            known = KnownMerge(after.head_ref_name, head_oid, number, after.base_ref_name)
            return Merged("merged", number, await self.finish_known(worktree_id, known))

    async def finish_known(self, worktree_id: str, known: KnownMerge) -> Decision | None:
        try:
            return await self._finish(worktree_id, known)
        except (WorktreeError, CodeError) as exc:
            _LOGGER.warning("cleanup after a merge refused: %s", exc.code)
        except Exception as exc:
            _LOGGER.warning("cleanup after a merge failed (%s)", type(exc).__name__)
        return None

    def recover_draft(
        self,
        workspace_id: str,
        worktree_id: str,
        pull: Pull,
        title: str,
        body: str,
    ) -> None:
        """A draft without a saved number must belong to the signed-in GitHub user."""
        with self._gh.slot(wait=GH_TIMEOUT_S):
            target = self._gh.target(workspace_id, worktree_id)
            self.require_own_draft(target, pull, title, body)

    def require_own_draft(self, target: GhTarget, pull: Pull, title: str, body: str) -> None:
        """Inside a gh slot, bind recovery to this account and the exact creation intent."""
        if target.branch != pull.head_ref_name or target.head_oid != pull.head_ref_oid:
            raise CodeError("forge")
        item = self._gh.read(
            target.root,
            [
                "pr",
                "view",
                str(pull.number),
                f"--repo={'/'.join(target.repo)}",
                "--json",
                "number,state,isDraft,baseRefName,headRefName,headRefOid,isCrossRepository,"
                "author,title,body",
            ],
            git_dir=target.git_dir,
        )
        if not isinstance(item, dict):
            raise CodeError("forge")
        author = item.pop("author", None)
        if (
            not isinstance(author, dict)
            or author.get("is_bot") is not False
            or item
            != {
                "number": pull.number,
                "state": "OPEN",
                "isDraft": True,
                "baseRefName": pull.base_ref_name,
                "headRefName": target.branch,
                "headRefOid": target.head_oid,
                "isCrossRepository": False,
                "title": title,
                "body": body,
            }
        ):
            raise CodeError("forge")
        own = self._gh.read(
            target.root,
            [
                "pr",
                "list",
                f"--repo={'/'.join(target.repo)}",
                "--author=@me",
                f"--head={target.branch}",
                "--state=open",
                "--limit=2",
                "--json",
                "number,headRefOid,author",
            ],
            git_dir=target.git_dir,
        )
        if (
            not isinstance(author.get("id"), str)
            or not author["id"]
            or not isinstance(author.get("login"), str)
            or not author["login"]
            or own != [{"number": pull.number, "headRefOid": target.head_oid, "author": author}]
        ):
            raise CodeError("forge")

    def recover_landing(
        self, workspace_id: str, base: str, number: int, head: str
    ) -> tuple[str, str, str | None]:
        """Inspect the exact PR from the admitted project, even after the Bot copy is gone. One
        that GitHub shows at another commit or base is `pr_moved`: a merge pinned to `head` can no
        longer happen there. When it merged there, the code is `merged_other`. An answer that
        cannot be read is `pr_changed`."""
        _require_oid(head)
        _require_number(number)
        with self._gh.slot(wait=GH_TIMEOUT_S):
            target = self._gh.target(workspace_id, None)
            if target.branch != base:
                raise CodeError("pr_changed")
            item = self._gh.read(
                target.root,
                [
                    "pr",
                    "view",
                    str(number),
                    f"--repo={'/'.join(target.repo)}",
                    "--json",
                    "state,baseRefName,headRefName,headRefOid,isCrossRepository,mergeCommit",
                ],
                MAX_OUTPUT_CHARS,
                git_dir=target.git_dir,
            )
        if (
            not isinstance(item, dict)
            or item.get("isCrossRepository") is not False
            or not isinstance(item.get("headRefOid"), str)
            or _OID.fullmatch(item["headRefOid"]) is None
            or not isinstance(item.get("baseRefName"), str)
            or item.get("state") not in ("OPEN", "MERGED", "CLOSED")
            or not isinstance(item.get("headRefName"), str)
            or not valid_branch(item["headRefName"])
        ):
            raise CodeError("pr_changed")
        if item["headRefOid"] != head or item["baseRefName"] != base:
            if item["state"] == "MERGED":
                raise MergedElsewhere(number, item["headRefOid"])
            raise CodeError("pr_moved")
        merge = item.get("mergeCommit")
        oid = merge.get("oid") if isinstance(merge, dict) else None
        if item["state"] == "MERGED":
            _require_oid(oid)
        return item["state"], item["headRefName"], oid

    def merge_queued(self, workspace_id: str, number: int, head: str) -> bool:
        """Whether GitHub will still merge open pull request `number` at `head` by itself."""
        _require_oid(head)
        _require_number(number)
        with self._gh.slot(wait=GH_TIMEOUT_S):
            return self._reader.merge_queued(self._gh.target(workspace_id, None), number, head)

    async def _admitted(
        self, worktree_id: str, policy_revision: int, root_physical_id: str, *, card: bool = False
    ) -> tuple[str, str]:
        """The row ready, not a Bot copy (with `card`, a Kanban card's Bot copy passes), then the
        folder admitted: its workspace id and the row's branch."""
        row = await asyncio.to_thread(self._store.get_worktree, worktree_id)
        if row is None:
            raise CodeError("unknown_worktree")
        if row["state"] != "ready":
            raise CodeError("worktree_not_ready")
        if await asyncio.to_thread(is_bot_copy, self._store, worktree_id) and not (
            card and await asyncio.to_thread(self._store.is_card_copy, worktree_id)
        ):
            raise CodeError("bot_copy")
        workspace_id = row["workspace_id"]
        await asyncio.to_thread(
            admit, self._resolve_root, workspace_id, policy_revision, root_physical_id
        )
        return workspace_id, row["branch"]

    @contextmanager
    def _one_action(self, worktree_id: str) -> Iterator[None]:
        with self._lock:
            if worktree_id in self._acting:
                raise CodeError("pr_busy")
            self._acting.add(worktree_id)
        try:
            yield
        finally:
            with self._lock:
                self._acting.discard(worktree_id)

    def _target(
        self,
        workspace_id: str,
        worktree_id: str,
        branch: str,
        head_oid: str,
        *,
        strict: bool = False,
    ) -> tuple[GhTarget, PullStatus]:
        """Inside the caller's slot: the worktree's target on its row's `branch` at `head_oid`,
        and its pull request."""
        target = self._gh.target(workspace_id, worktree_id)
        if target.branch != branch or target.head_oid != head_oid:
            raise CodeError("stale_review")
        if strict:
            return target, self._reader.status_of(target, landing=True)
        return target, self._reader.status_of(target)

    def _run(self, target: GhTarget, args: list[str], refused: str) -> str:
        """`gh`'s output for one write; a non-zero exit but a sign-in is `refused`."""
        try:
            return self._gh.output(target.root, args, MAX_OUTPUT_CHARS, git_dir=target.git_dir)
        except CodeError as exc:
            if exc.code == "gh_invalid_output":  # exit 0 with more output than kept
                return ""
            if exc.code != "gh_failed":
                raise
            _LOGGER.warning("pull request write refused: %s", refused)
            raise (WriteRefused if isinstance(exc, GhRefused) else CodeError)(refused) from None

    def _create(
        self,
        workspace_id: str,
        worktree_id: str,
        branch: str,
        head_oid: str,
        title: str,
        shown: str,
        landing: LandingGate | None = None,
        before_create: Callable[[], None] | None = None,
    ) -> Created:
        with self._gh.slot(wait=GH_TIMEOUT_S):
            target, status = self._target(
                workspace_id,
                worktree_id,
                branch,
                head_oid,
                strict=landing is not None,
            )
            base = self._base(workspace_id, target)
            # The main checkout may have switched branch since the window showed its confirm.
            if base.casefold() != shown.casefold():
                raise CodeError("pr_changed")
            self._pushed(target)
            if _open_on_branch(status):
                raise CodeError("pr_exists")
            if before_create is not None:
                before_create()
            repo = "/".join(target.repo)
            args = ["pr", "create", f"--repo={repo}", "--draft", f"--head={target.branch}"]
            args += [f"--base={base}", f"--title={title}", "--body="]
            if landing is not None:
                if status.pull is not None or base != landing.base:
                    raise CodeError("pr_changed")
                args[-1] = f"--body={landing.body}"
                landing.guard()
                landing.creating()
            out = self._run(target, args, "create_refused")
        return _created(out, target.repo)

    def _base(self, workspace_id: str, target: GhTarget) -> str:
        """The folder's base branch, when it pushes to the target's own GitHub repository and
        is not the target's branch."""
        with self._git.scope():
            folder = self._git.repository(workspace_id)
            base = sync_base(self._git, folder)
            if base is None or base.remote is None:
                raise CodeError("no_base")
            remote, state = select_remote(self._git, folder, base.branch)
        repo = github_repo(remote.url) if remote is not None and state == "ready" else None
        if (
            repo is None
            or (repo[0].lower(), repo[1].lower()) != tuple(part.lower() for part in target.repo)
            or base.branch.casefold() == target.branch.casefold()
        ):
            raise CodeError("no_base")
        return base.branch

    def _pushed(self, target: GhTarget) -> None:
        """The branch's remote-tracking copy is at the target's head."""
        with self._git.scope():
            remote, state = select_remote(self._git, target.root, target.branch)
            if remote is None or state != "ready":
                raise CodeError("not_pushed")
            pushed = tracking_oid(self._git, target.root, remote.name, target.branch)
        if pushed != target.head_oid:
            raise CodeError("not_pushed")

    def _ready(
        self,
        workspace_id: str,
        worktree_id: str,
        branch: str,
        number: int,
        head_oid: str,
        landing: LandingGate | None = None,
    ) -> None:
        with self._gh.slot(wait=GH_TIMEOUT_S):
            target, status = self._target(
                workspace_id,
                worktree_id,
                branch,
                head_oid,
                strict=landing is not None,
            )
            pull = status.pull
            if not _is(pull, number, head_oid) or not pull.is_draft:
                raise CodeError("pr_changed")
            repo = "/".join(target.repo)
            if landing is not None:
                if pull.base_ref_name != landing.base:
                    raise CodeError("pr_changed")
                landing.guard()
            self._run(target, ["pr", "ready", str(number), f"--repo={repo}"], "ready_refused")

    def _merge(
        self,
        workspace_id: str,
        worktree_id: str,
        branch: str,
        number: int,
        head_oid: str,
        base: str,
        landing: LandingGate | None = None,
    ) -> Pull:
        """The pull request as GitHub shows it after the merge: merged at `head_oid` (into any
        base: the caller compares it with `base`) or still open at `head_oid` into `base`, else
        `gh_failed`. Once `gh pr merge` exited 0, a read that fails is `merge_unconfirmed`:
        the merge was sent and its result is unknown."""
        with self._gh.slot(wait=GH_TIMEOUT_S):
            target, status = self._target(
                workspace_id,
                worktree_id,
                branch,
                head_oid,
                strict=landing is not None,
            )
            pull = status.pull
            if not _is(pull, number, head_oid) or pull.is_draft or pull.base_ref_name != base:
                raise CodeError("pr_changed")
            # The window's Merge button may be older than this read.
            if not _merge_ready(pull):
                raise CodeError("pr_changed")
            repo = "/".join(target.repo)
            args = ["pr", "merge", str(number), f"--repo={repo}", "--squash"]
            args += [f"--match-head-commit={head_oid}"]
            if landing is not None:
                if (
                    not landing.settled(pull)
                    or pull.mergeable != "MERGEABLE"
                    or pull.merge_state != "CLEAN"
                ):
                    raise CodeError("forge")
                args += ["--subject=Land a proven Bot change", f"--body={landing.body}"]
                landing.guard()
                landing.reserve(number)
            try:
                self._run(target, args, "merge_refused")
            except CodeError as error:
                # A read after this write can lose authentication too. Only the
                # write itself can say definitively it did not submit a merge.
                if landing is not None and (
                    isinstance(error, WriteRefused) or error.code in ("gh_missing", "gh_signed_out")
                ):
                    raise MergeNotSubmitted(error.code) from None
                raise
            try:
                after = (
                    self._reader.status_of(target, landing=True)
                    if landing is not None
                    else self._reader.status_of(target)
                ).pull
            except CodeError as exc:
                _LOGGER.warning("read after a merge failed: %s", exc.code)
                raise CodeError("merge_unconfirmed") from None
        if after is None or after.number != number or after.head_ref_oid != head_oid:
            raise CodeError("gh_failed")
        if after.state not in ("MERGED", "OPEN"):
            raise CodeError("gh_failed")
        if after.state == "OPEN" and after.base_ref_name != base:
            _LOGGER.warning("still open on a base other than the one shown: %s", "gh_failed")
            raise CodeError("gh_failed")
        return after


def _title(title: object) -> str:
    if not isinstance(title, str):
        raise CodeError("invalid_body")
    text = (_plain(title, len(title)) or "").strip()
    if not text or len(text) > MAX_TITLE_CHARS:
        raise CodeError("invalid_body")
    return text


def exact_title(title: object) -> str:
    """`title` when `_title` keeps it as it is, else `invalid_body`: a title the owner was
    shown is sent unchanged or not at all."""
    text = _title(title)
    if text != title:
        raise CodeError("invalid_body")
    return text


def _require_oid(head_oid: object) -> None:
    if not isinstance(head_oid, str) or _OID.fullmatch(head_oid) is None:
        raise CodeError("invalid_body")


def _require_number(number: object) -> None:
    if not valid_number(number):
        raise CodeError("invalid_body")


def _is(pull: Pull | None, number: int, head_oid: str) -> TypeGuard[Pull]:
    """Whether the branch's pull request is `number`, open, at `head_oid`."""
    return (
        pull is not None
        and pull.number == number
        and pull.state == "OPEN"
        and pull.head_ref_oid == head_oid
    )


def _merge_ready(pull: Pull) -> bool:
    """Whether the window's Merge gate would show `pull`: no review required and no changes
    requested, its merge state not `BLOCKED`, and its checks passed (none at all counts)."""
    return (
        pull.review_decision not in _BLOCKING_REVIEWS
        and pull.merge_state != "BLOCKED"
        and all(_passed(check) for check in pull.checks)
    )


def _passed(check: Check) -> bool:
    """Done and not failed: a conclusion neither failed nor pending, and no unfinished status (a
    commit status has none)."""
    return (
        check.conclusion is not None
        and check.conclusion not in FAILED_CONCLUSIONS
        and check.conclusion not in PENDING_CONCLUSIONS
        and check.status in (None, "COMPLETED")
    )


def _open_on_branch(status: PullStatus) -> bool:
    """Whether the branch may already have an open pull request: the chosen one is open, or
    there are other candidates (open ones, or others at the head, which the numbers alone do not
    tell apart). `gh` refuses a second open one anyway."""
    return (status.pull is not None and status.pull.state == "OPEN") or bool(status.others)


def _created(out: str, repo: tuple[str, str]) -> Created:
    """The first line of `gh`'s output that is a pull request link of `repo` (names in any
    letter case)."""
    for line in out.splitlines():
        link = _PULL_URL.fullmatch(line.strip())
        if (
            link is not None
            and valid_number(int(link[3]))
            and (link[1].lower(), link[2].lower()) == (repo[0].lower(), repo[1].lower())
        ):
            return Created(int(link[3]), link[0])
    return Created(None, None)
