"""A red post-merge proof may revert only the server's own, still-current squash."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from dataclasses import replace
from typing import TYPE_CHECKING

from viki_agent.code.code_checkout import admit, held
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import hooks_off
from viki_agent.code.code_remote import remote_oid
from viki_agent.code.issues import GH_TIMEOUT_S, GhTarget
from viki_agent.code.pr_actions import WriteRefused, _created, _merge_ready
from viki_agent.code.proof_command import fetch_base, holds, prove

if TYPE_CHECKING:
    from viki_agent.code.card_landing import Target
    from viki_agent.code.card_publish import CardPublish


async def revert_squash(
    publisher: CardPublish,
    target: Target,
    red: str,
    number: int,
    allowed: Callable[[], None],
    reserve: Callable[[], None],
    permitted: Callable[[], None],
) -> str | None:
    """Return only the restored, proven tip. Hold the project on any doubt."""
    if target.checks:
        return None
    assert target.policy is not None
    policy = target.policy
    actions, git = publisher._actions, publisher._git
    gh, folder = actions._gh, target.folder
    branch = f"viki/revert-{red}"
    title = f"Revert Bot change from PR #{number}"

    def guard() -> GhTarget:
        admit(publisher._resolve_root, target.project, target.revision, target.physical)
        current = gh.target(target.project, None)
        if current.branch != target.base or current.root != folder:
            raise CodeError("pr_changed")
        if remote_oid(git, folder, target.remote, target.base) != red:
            raise CodeError("base_moved")
        allowed()
        return current

    # The original PR's mergeCommit must be the red tip. The branch follows from
    # that id, so a retry cannot mint a second branch, head or pull request.
    run = target.check.run_id

    def journal() -> tuple[str | None, int | None, int | None]:
        with publisher._store._connection() as db:
            row = db.execute(
                "SELECT revert_head,revert_creating,revert_pr FROM card_runs WHERE run_id=?", (run,)
            ).fetchone()
        if not row:
            raise CodeError("pr_changed")
        return row[0], row[1], row[2]

    saved, creating, saved_number = await asyncio.to_thread(journal)

    def remember(head: str, *, intent: bool = False, pr: int | None = None) -> None:
        with publisher._store._connection(write=True) as db:
            if not db.execute(
                "UPDATE card_runs SET revert_head=?,revert_creating=coalesce(?,revert_creating),"
                "revert_pr=coalesce(?,revert_pr) WHERE run_id=? AND landing='trunk_red' "
                "AND landing_pr=? AND verdict='PROVEN' AND (revert_head IS NULL OR revert_head=?) "
                "AND (revert_pr IS NULL OR revert_pr=?)",
                (head, 1 if intent else None, pr, run, number, head, pr),
            ).rowcount:
                raise CodeError("pr_changed")

    def build() -> GhTarget | None:
        current = guard()
        with hooks_off(CodeError("git_failed")) as hooks:
            parents = git.output(folder, *hooks, "rev-list", "--parents", "-1", red).split()
            if parents != [red, target.base_oid]:
                return None
            expected = git.output(
                folder, *hooks, "merge-tree", "--write-tree", target.base_oid, target.check.head
            ).strip()
            if git.output(folder, *hooks, "rev-parse", f"{red}^{{tree}}").strip() != expected:
                return None
            # One parent, one squash, and nothing after it. Recreate precisely the parent tree.
            oid = (
                saved
                or git.output(
                    folder,
                    *hooks,
                    "-c",
                    "user.name=VIKI Agent",
                    "-c",
                    "user.email=viki-agent@users.noreply.github.com",
                    "commit-tree",
                    f"{target.base_oid}^{{tree}}",
                    "-p",
                    red,
                    "-m",
                    title,
                ).strip()
            )
        paths = [
            w["display_root"] for w in publisher._store.list_workspaces() if w["kind"] == "vault"
        ]
        if (
            not re.fullmatch(r"[0-9a-f]{40}", oid)
            or git.output(folder, "rev-list", "--parents", "-1", oid).split() != [oid, red]
            or git.output(folder, "rev-parse", f"{oid}^{{tree}}").strip()
            != git.output(folder, "rev-parse", f"{target.base_oid}^{{tree}}").strip()
            or holds(git, folder, red, oid, branch, title, paths)
        ):
            return None
        permitted()
        if not prove(git, folder, red, oid, policy, publisher.stopping):
            return None
        return replace(current, branch=branch, head_oid=oid)

    def publish(repair: GhTarget) -> bool:
        with gh.slot(wait=GH_TIMEOUT_S), hooks_off(CodeError("git_failed")) as hooks:
            head = repair.head_oid
            repo = f"--repo={'/'.join(repair.repo)}"
            body = f"Restores the prior tree. Proof exit code: 0\n{head}"

            def recheck() -> None:
                if (
                    remote_oid(git, folder, target.remote, branch) != head
                    or guard().repo != repair.repo
                ):
                    raise CodeError("pr_changed")

            def pull():
                result = actions._reader.status_of(repair, landing=True)
                if result.others:
                    raise CodeError("pr_changed")
                current = result.pull
                if current is not None and (
                    current.state != "OPEN"
                    or current.head_ref_name != branch
                    or current.head_ref_oid != head
                    or current.base_ref_name != target.base
                ):
                    raise CodeError("pr_changed")
                return current

            status = pull()
            remote = remote_oid(git, folder, target.remote, branch)
            if not saved:
                if status is not None or remote is not None:
                    return False
                remember(head)
            if remote is None:
                if creating or saved_number or status is not None or guard().repo != repair.repo:
                    return False
                pushed = publisher._integration._push_checked(
                    folder, target.remote, branch, head, hooks
                )
                if pushed.outcome != "pushed" or pushed.remote_oid != head:
                    return False
            recheck()
            pr = saved_number
            if pr is None:
                if status is not None:
                    if not creating or not status.is_draft:
                        return False
                    actions.require_own_draft(repair, status, title, body)
                    pr = status.number
                else:
                    remember(head, intent=True)
                    recheck()
                    created = _created(
                        actions._run(
                            repair,
                            [
                                "pr",
                                "create",
                                repo,
                                "--draft",
                                f"--head={branch}",
                                f"--base={target.base}",
                                f"--title={title}",
                                f"--body={body}",
                            ],
                            "create_refused",
                        )
                    )
                    if created.number is None:
                        return False
                    pr = created.number
                    status = pull()
                remember(head, pr=pr)
            if status is None or status.number != pr:
                return False
            if status.is_draft:
                recheck()
                actions._run(repair, ["pr", "ready", str(pr), repo], "ready_refused")
                status = pull()
            if (
                status is None
                or status.number != pr
                or status.is_draft
                or not _merge_ready(status)
                or status.mergeable != "MERGEABLE"
                or status.merge_state != "CLEAN"
            ):
                return False
            recheck()
            reserve()
            try:
                actions._run(
                    repair,
                    [
                        "pr",
                        "merge",
                        str(pr),
                        repo,
                        "--squash",
                        f"--match-head-commit={head}",
                        f"--subject={title}",
                        f"--body={body}",
                    ],
                    "merge_refused",
                )
            except CodeError as error:
                refused = isinstance(error, WriteRefused)
                if refused or error.code in ("gh_missing", "gh_signed_out"):
                    with publisher._store._connection(write=True) as db:
                        db.execute(
                            "UPDATE card_runs SET landing='trunk_red',"
                            "landing_releases=coalesce(landing_releases,'')||? WHERE run_id=? "
                            "AND landing='reverting' AND revert_pr=?",
                            ("undo_try," if refused else "", run, pr),
                        )
                raise
            after = actions._reader.status_of(repair, landing=True).pull
            return (
                after is not None
                and after.number == pr
                and after.state == "MERGED"
                and after.head_ref_name == branch
                and after.head_ref_oid == head
                and after.base_ref_name == target.base
            )

    repair = await asyncio.to_thread(build)
    if repair is None:
        return None
    root = await asyncio.to_thread(
        admit, publisher._resolve_root, target.project, target.revision, target.physical
    )
    async with held(publisher._integration._coordinator, root, publisher._resolve_root):
        if not await asyncio.to_thread(publish, repair):
            return None

    def restored() -> str | None:
        tip = fetch_base(git, folder, target.remote, target.base)
        original = git.output(folder, "rev-parse", f"{target.base_oid}^{{tree}}").strip()
        if git.output(folder, "rev-parse", f"{tip}^{{tree}}").strip() != original:
            return None
        permitted()
        if not prove(git, folder, tip, tip, policy, publisher.stopping):
            return None
        if remote_oid(git, folder, target.remote, target.base) != tip:
            return None
        permitted()
        return tip

    return await asyncio.to_thread(restored)
