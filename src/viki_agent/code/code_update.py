"""Fetch a code folder's base, update a worktree from it or from its branch's own remote copy,
and abort a stopped merge.

The client names no ref, path or remote: the base comes from `code_health.sync_base`, the
branch's remote from `code_remote.select_remote`, and every argv is fixed around names that pass
`valid_branch` and `REMOTE_NAME`. A fetch asks for one branch ref, at the code folder, without
tags or submodules, into that branch's remote-tracking copy, also in a shallow or single-branch
clone, whose own fetch refspec leaves the branch out; a merge never stashes and overwrites no
ignored file, and right before it every path that differs between HEAD and the source is judged by
the vault writer's own folder walk, so it writes nothing under a protected vault's folder moved
into the worktree. Both run with `gc.auto=0` and `maintenance.auto=false`, so neither starts a
garbage collection. Every call runs under the whole-root lease, and update and abort refuse a Bot
code copy and a checkout where an app session has a turn running (other than the `except_session`
the caller names), before the lease and again under it. The user's hooks run.
Git runs through `CodeGit`, so `HARDENING` applies; logs carry the subcommand and the exception
type only, since Git's stderr may hold a remote's URL with a token.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Literal

from viki_agent.code.code_checkout import (
    Checkout,
    admit,
    busy_in,
    checkout,
    held,
    in_progress,
    is_bot_copy,
    keep_settings_change,
    operation,
)
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit, StatusRecord, nul_fields, status_records
from viki_agent.code.code_health import Base, _local_oid, sync_base
from viki_agent.code.code_integration import (
    _admitted_again,
    _failed,
    _refuse_protected,
    _require_oid,
)
from viki_agent.code.code_remote import select_remote
from viki_agent.storage import SessionStore
from viki_agent.vaults.vault_mutation import MutationCoordinator, OrdinaryMutationRoot
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver
from viki_agent.workspaces import WorkspaceError, canonical_root

FETCH_TIMEOUT_S = 30.0
PROBE_TIMEOUT_S = 10.0
MERGE_TIMEOUT_S = 120.0
ABORT_TIMEOUT_S = 60.0
# `fetch` and `merge` otherwise may start `gc --auto` and background maintenance.
_NO_GC = ("-c", "gc.auto=0", "-c", "maintenance.auto=false")
# The probe follows a fetch that may have shown a credential dialog: it must not show a second.
_NO_PROMPT = ("-c", "credential.interactive=never")

Source = Literal["base", "remote"]
Fetched = Literal["fetched", "git_failed", "timed_out"]


def _checkout_root(admitted: OrdinaryMutationRoot, path: Path) -> OrdinaryMutationRoot:
    """The admitted folder's root, moved to the worktree `path` that Git merges into, so the
    folder walk starts at the worktree's own folder; the protected ids stay the resolver's.
    A worktree that is no longer a plain local folder is `worktree_moved`."""
    try:
        found = canonical_root(str(path), deny=())
    except WorkspaceError:
        raise CodeError("worktree_moved") from None
    return replace(
        admitted, path=Path(found.display), canonical_key=found.key, physical_id=found.physical_id
    )


@dataclass(frozen=True)
class FetchResult:
    outcome: Literal["fetched", "offline", "local"]
    base: str  # the base's name, such as `origin/main` or `main`
    oid: str | None  # offline: the last fetched copy's, None when there is none

    def as_json(self) -> dict[str, Any]:
        return {"outcome": self.outcome, "base": self.base, "oid": self.oid}


@dataclass(frozen=True)
class UpdateResult:
    outcome: Literal["merged", "up_to_date", "conflict"]
    head_oid: str  # a conflict's is the head before the merge, which Git leaves stopped
    # False only when the source's fetch failed and the last fetched copy was used; a local
    # base needs no fetch.
    fetched: bool
    source: str  # the merged ref's short name, such as `origin/main`
    conflicts: int | None = None  # a conflict's unmerged paths; None for every other outcome

    def as_json(self) -> dict[str, Any]:
        found: dict[str, Any] = {
            "outcome": self.outcome,
            "head_oid": self.head_oid,
            "fetched": self.fetched,
            "source": self.source,
        }
        if self.conflicts is not None:
            found["conflicts"] = self.conflicts
        return found


class CodeUpdate:
    def __init__(
        self,
        git: CodeGit,
        store: SessionStore,
        coordinator: MutationCoordinator,
        resolve_root: WorkspaceMutationResolver,
        *,
        busy: Callable[[str], bool],
    ) -> None:
        self._git = git
        self._store = store
        self._coordinator = coordinator
        self._resolve_root = resolve_root
        self._busy = busy

    async def fetch_base(
        self, workspace_id: str, policy_revision: int, root_physical_id: str
    ) -> FetchResult:
        """Fetch the base's one ref from its remote; a local base fetches nothing. A failed or
        timed-out fetch is `offline` with the last fetched copy, unless the fetch failed in Git
        and an `ls-remote` then shows the remote has no such branch: that is `local`, the
        checkout's own branch (a timeout is never probed). It writes only
        the remote's tracking ref, so a running turn does not hold it. An id that is not a code
        folder (a vault) is `unknown_workspace`, before the admission."""
        row = await asyncio.to_thread(self._store.get_workspace, workspace_id)
        if row is None or row["kind"] != "code":
            raise CodeError("unknown_workspace")
        root = await asyncio.to_thread(
            admit, self._resolve_root, workspace_id, policy_revision, root_physical_id
        )
        async with held(self._coordinator, root, self._resolve_root):
            return await asyncio.to_thread(self._fetch_base, workspace_id)

    def _fetch_base(self, workspace_id: str) -> FetchResult:
        with self._git.scope():
            folder = self._git.repository(workspace_id)
            base = self._base(folder)
            if base.remote is None:
                if base.oid is None:
                    raise CodeError("no_commits")
                return FetchResult("local", base.name, base.oid)
            fetched = self._fetch(folder, base.remote, base.branch)
            if fetched != "fetched":
                # Only a fetch Git itself refused is probed: a timeout says nothing of the branch.
                if fetched == "git_failed" and self._lacks_branch(folder, base.remote, base.branch):
                    # A remote that never got the branch: start from the checkout's own, as
                    # a folder with no remote does.
                    own = _local_oid(self._git, folder, f"refs/heads/{base.branch}")
                    if own is not None:
                        return FetchResult("local", base.branch, own)
                return FetchResult("offline", base.name, base.oid)
            return FetchResult("fetched", base.name, _local_oid(self._git, folder, base.ref))

    def _base(self, folder: Path) -> Base:
        base = sync_base(self._git, folder)
        if base is None:
            detached = self._git.branch(folder) is None
            raise CodeError("detached_target" if detached else "unsupported_branch")
        return base

    def _fetch(self, folder: Path, remote: str, branch: str) -> Fetched:
        """One branch ref of `remote` into its tracking copy: `git_failed` when Git ran and
        exited non-zero (`winproc.git` raises `RuntimeError`), `timed_out` for any other failure
        (a timeout). `remote` passed `REMOTE_NAME` and `branch` `valid_branch`
        (`select_remote`)."""
        # `+` as in a clone's own refspec: the copy follows a branch rewritten at the remote.
        refspec = f"+refs/heads/{branch}:refs/remotes/{remote}/{branch}"
        try:
            self._git.git(
                folder,
                *_NO_GC,
                *("fetch", "--no-tags", "--recurse-submodules=no", remote, refspec),
                timeout=FETCH_TIMEOUT_S,
            )
        except CodeError:  # the folder's own check, before Git ran
            raise
        except RuntimeError as exc:
            _failed("fetch", exc)
            return "git_failed"
        except Exception as exc:  # TimeoutExpired (TID251 bans naming it)
            _failed("fetch", exc)
            return "timed_out"
        return "fetched"

    def _lacks_branch(self, folder: Path, remote: str, branch: str) -> bool:
        """After a fetch Git refused: True only when `ls-remote --heads` reached `remote` and
        listed no `refs/heads/<branch>`. Any failure or timeout (`PROBE_TIMEOUT_S`), or any listed
        ref, is False. The answer is the empty output of a command that succeeded: the failure
        text is not read."""
        try:
            listed = self._git.git(
                folder,
                *_NO_PROMPT,
                *("ls-remote", "--heads", remote, f"refs/heads/{branch}"),
                timeout=PROBE_TIMEOUT_S,
            )
        except CodeError:  # the folder's own check, before Git ran
            raise
        except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
            _failed("ls-remote", exc)
            return False
        return not listed.strip()

    async def update(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        head_oid: str,
        source: Source,
        *,
        except_session: str | None = None,
    ) -> UpdateResult:
        """Merge the base (`source` base) or the branch's own remote copy (`source` remote),
        each fetched first, into the worktree at `head_oid`. A turn of `except_session` (the
        chat that asked, on its own worktree) does not count as running."""
        if source not in ("base", "remote"):
            raise CodeError("invalid_body")
        _require_oid(head_oid)
        busy = self._busy_but(except_session)
        work, root = await self._prepare(worktree_id, policy_revision, root_physical_id, True, busy)
        async with held(self._coordinator, root, self._resolve_root):
            await self._idle(work, busy)
            found = await asyncio.to_thread(self._update, work, head_oid, source)
            if isinstance(found, UpdateResult):
                return found
            # A turn may have started during the fetch: the merge alone runs unchecked.
            await self._idle(work, busy)
            return await asyncio.to_thread(self._merge, work, root, head_oid, *found)

    def _busy_but(self, except_session: str | None) -> Callable[[str], bool]:
        if except_session is None:
            return self._busy
        return lambda session_id: session_id != except_session and self._busy(session_id)

    async def _prepare(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        merging: bool,
        busy: Callable[[str], bool],
    ) -> tuple[Checkout, OrdinaryMutationRoot]:
        """Before the lease: a Bot copy, then a running turn, then the checkout."""
        workspace_id = await asyncio.to_thread(self._workspace_of, worktree_id)
        if await busy_in(self._store, busy, workspace_id, worktree_id):
            raise CodeError("checkout_busy")
        return await asyncio.to_thread(
            self._target, workspace_id, worktree_id, policy_revision, root_physical_id, merging
        )

    def _workspace_of(self, worktree_id: str) -> str:
        row = self._store.get_worktree(worktree_id)
        if row is None:
            raise CodeError("unknown_worktree")
        if is_bot_copy(self._store, worktree_id):
            raise CodeError("bot_copy")
        return row["workspace_id"]

    def _target(
        self,
        workspace_id: str,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        merging: bool,
    ) -> tuple[Checkout, OrdinaryMutationRoot]:
        with self._git.scope():  # one operation before the lease; the body checks again
            work = checkout(self._store, self._git, workspace_id, worktree_id)
            root = admit(self._resolve_root, workspace_id, policy_revision, root_physical_id)
            if merging:
                if work.branch is None:
                    raise CodeError("detached_head")
                # The user's identity or none; Git would otherwise guess one from the host.
                for name in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"):
                    if self._git.answer(work.root, "var", name) is None:
                        raise CodeError("identity_missing")
        return work, root

    async def _idle(self, work: Checkout, busy: Callable[[str], bool]) -> None:
        """Under the lease: a turn may have started while it was awaited."""
        if await busy_in(self._store, busy, work.workspace_id, work.worktree_id):
            raise CodeError("checkout_busy")

    def _ready(self, work: Checkout, head_oid: str, *, merging: bool) -> None:
        """Under the lease: still no Bot copy, the row ready, and the head the client saw (on
        the same branch, for a merge)."""
        assert work.worktree_id is not None
        if is_bot_copy(self._store, work.worktree_id):
            raise CodeError("bot_copy")
        row = self._store.get_worktree(work.worktree_id)
        if row is None or row["state"] != "ready" or not Path(row["path"]).is_dir():
            raise CodeError("worktree_not_ready")
        if merging:
            branch = self._git.branch(work.root)
            if branch is None:
                raise CodeError("detached_head")
            if branch != work.branch:
                raise CodeError("stale_review")
        if self._git.head(work.root) != head_oid:
            raise CodeError("stale_review")

    def _update(
        self, work: Checkout, head_oid: str, source: Source
    ) -> UpdateResult | tuple[str, bool, str]:
        """The checks and the fetch: up to date, or the source's full ref, whether its fetch got
        through and its short name, for `_merge`."""
        with self._git.operation(work.root, fresh=True):
            self._clean(work, head_oid)
            root = work.root
            name, ref, fetched = self._source(work, source)
            if _local_oid(self._git, root, ref) is None:
                raise CodeError("source_missing")
            if self._git.answer(root, "merge-base", "--is-ancestor", ref, "HEAD") is not None:
                return UpdateResult("up_to_date", head_oid, fetched, name)
            return ref, fetched, name

    def _clean(self, work: Checkout, head_oid: str) -> None:
        self._ready(work, head_oid, merging=True)
        if in_progress(self._git, work.root):
            raise CodeError("in_progress")
        if self._tracked(work.root):
            raise CodeError("dirty_worktree")

    def _source(self, work: Checkout, source: Source) -> tuple[str, str, bool]:
        """The source's short name and full ref, fetched first when it is a remote's copy, and
        whether that fetch got through (an offline fetch leaves the last copy)."""
        if source == "base":
            base = self._base(work.folder)
            if base.remote is None:
                return base.name, base.ref, True
            got = self._fetch(work.folder, base.remote, base.branch)
            return base.name, base.ref, got == "fetched"
        assert work.branch is not None
        remote, state = select_remote(self._git, work.root, work.branch)
        if state == "none":
            raise CodeError("no_remote")
        if remote is None:
            raise CodeError("remote_unsupported")
        got = self._fetch(work.folder, remote.name, work.branch)
        name = f"{remote.name}/{work.branch}"
        return name, f"refs/remotes/{name}", got == "fetched"

    def _merge(
        self,
        work: Checkout,
        admitted: OrdinaryMutationRoot,
        head_oid: str,
        ref: str,
        fetched: bool,
        name: str,
    ) -> UpdateResult:
        """The checks again (a turn may have run during the fetch), then the merge."""
        current = _admitted_again(self._resolve_root, admitted)
        with self._git.operation(work.root, fresh=True):
            self._clean(work, head_oid)
            root = work.root
            source_oid = _local_oid(self._git, root, ref)
            if source_oid is None:
                raise CodeError("source_missing")
            _refuse_protected(_checkout_root(current, root), self._incoming(root, ref))
            try:
                # Without `--no-overwrite-ignore` Git silently replaces an ignored file at a
                # path the merge adds; without `--ff` a `merge.ff=only` in the user's own
                # configuration refuses every branch with a commit of its own. A `--squash` or
                # `--no-commit` in `branch.<name>.mergeOptions` would exit 0 with nothing committed.
                self._git.git(
                    root,
                    *_NO_GC,
                    *("merge", "--ff", "--commit", "--no-squash"),
                    *("--no-edit", "--no-autostash", "--no-overwrite-ignore"),
                    ref,
                    timeout=MERGE_TIMEOUT_S,
                )
            except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
                keep_settings_change(exc)
                _failed("merge", exc)
                return self._stopped(root, head_oid, source_oid, fetched, name)
            return UpdateResult("merged", self._git.head(root), fetched, name)

    def _incoming(self, root: Path, ref: str) -> list[str]:
        """Every path whose content differs between HEAD and `ref`: the paths the merge may
        write, conflicts included. A tree-to-tree diff, so neither the index nor a file is read
        or written."""
        raw = self._git.output(root, "diff", "--name-only", "-z", "--no-renames", "HEAD", ref, "--")
        try:
            return nul_fields(raw)
        except ValueError:
            raise CodeError("git_failed") from None

    def _stopped(
        self, root: Path, head_oid: str, source_oid: str, fetched: bool, name: str
    ) -> UpdateResult:
        """After a failed merge, by what Git left. The head moved to the source or to a merge
        commit whose second parent is the source: merged, and only a hook after it stopped
        (a stale MERGE_HEAD is cleared by `merge --quit`, which leaves the index and the files
        as they are). The head unchanged with MERGE_HEAD: stopped with conflicts, or stopped
        with none (another program held the index lock, or the pre-merge-commit hook refused).
        Otherwise refused with nothing changed, or failed partway."""
        code = "update_failed"
        try:
            head = self._git.head(root)
            merging = operation(self._git, root) == "merge"
            if head != head_oid:
                if source_oid in (head, _local_oid(self._git, root, "HEAD^2")):
                    if merging:
                        self._quit(root)
                    return UpdateResult("merged", head, fetched, name)
            elif merging:
                conflicts = sum(record.type == "u" for record in self._tracked(root))
                if conflicts:
                    return UpdateResult("conflict", head_oid, fetched, name, conflicts)
                code = "update_stopped"
            elif not self._tracked(root):
                code = "update_refused"
        except CodeError as exc:
            keep_settings_change(exc)
        raise CodeError(code)

    def _quit(self, root: Path) -> None:
        """Forget a committed merge's stale marker; a failure leaves it for `abort` to refuse."""
        try:
            self._git.git(root, "merge", "--quit")
        except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
            keep_settings_change(exc)
            _failed("merge", exc)

    def _tracked(self, root: Path) -> tuple[StatusRecord, ...]:
        """Every tracked change, staged or not, unmerged paths included; untracked and ignored
        files are left out, since Git refuses a merge that would overwrite one."""
        raw = self._git.output(root, "status", "--porcelain=v2", "-z", "--untracked-files=no")
        try:
            return status_records(raw)[1]
        except ValueError:
            raise CodeError("git_failed") from None

    async def abort(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        head_oid: str,
        *,
        except_session: str | None = None,
    ) -> str:
        """Abort the stopped merge in the worktree at `head_oid`; the head after it. A turn of
        `except_session` does not count as running, as for `update`."""
        _require_oid(head_oid)
        busy = self._busy_but(except_session)
        work, root = await self._prepare(
            worktree_id, policy_revision, root_physical_id, False, busy
        )
        async with held(self._coordinator, root, self._resolve_root):
            await self._idle(work, busy)
            return await asyncio.to_thread(self._abort, work, head_oid)

    def _abort(self, work: Checkout, head_oid: str) -> str:
        with self._git.operation(work.root, fresh=True):
            self._ready(work, head_oid, merging=False)
            found = operation(self._git, work.root)
            if found is None:
                raise CodeError("no_merge")
            if found != "merge":
                raise CodeError("other_operation")
            # A stale marker of a merge already committed: aborting would undo nothing.
            merging = _local_oid(self._git, work.root, "MERGE_HEAD")
            if merging is not None and merging == _local_oid(self._git, work.root, "HEAD^2"):
                raise CodeError("merge_committed")
            try:
                self._git.git(work.root, "merge", "--abort", timeout=ABORT_TIMEOUT_S)
            except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
                keep_settings_change(exc)
                _failed("merge", exc)
            if operation(self._git, work.root) == "merge":
                raise CodeError("abort_failed")
            return self._git.head(work.root)
