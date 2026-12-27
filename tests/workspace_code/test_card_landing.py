"""Landing on a local bare repository. All forge responses are synthetic."""

from __future__ import annotations

import asyncio
import contextlib
import sys
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.automation.test_brief import write
from tests.workspace_code.test_card_publish import (
    BRANCH,
    NEXT,
    PULL,
    REF,
    VAULT,
    Rig,
    card,
)
from tests.workspace_code.test_code_git import _commit, _git, needs_git
from tests.workspace_code.test_issues import Done
from tests.workspace_code.test_pulls import _out, _pr
from tests.workspace_code.test_roots_api import _empty_git_environment  # noqa: F401
from viki_agent.automation.card_runner import CardRunner
from viki_agent.automation.routines import stamp
from viki_agent.code import card_landing, card_revert, issues, proof_command
from viki_agent.code.card_landing import CardLanding, Target
from viki_agent.code.card_publish import CardPublish
from viki_agent.code.code_files import CodeError
from viki_agent.code.proof_command import LandingPolicy, holds
from viki_agent.messaging import card_proof, card_runs

pytestmark = needs_git

GREEN = """import os, pathlib
assert pathlib.Path('a.txt').read_text().strip() == 'card work'
assert 'GH_TOKEN' not in os.environ and 'GITHUB_TOKEN' not in os.environ
assert not list(pathlib.Path(os.environ['GH_CONFIG_DIR']).iterdir())
assert os.environ['GIT_NO_REPLACE_OBJECTS'] == '1'
"""


@pytest.fixture
def project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Rig:
    monkeypatch.setenv("GH_TOKEN", "synthetic")
    monkeypatch.setenv("GITHUB_TOKEN", "synthetic")
    return Rig(tmp_path, monkeypatch)


def wire(project: Rig, script: str = GREEN) -> CardPublish:
    def policy(vault: str, folder: str) -> LandingPolicy:
        assert (vault, folder) == (VAULT, project.code.workspace_id)
        if project.gate_code:
            raise CodeError(project.gate_code)
        return LandingPolicy((sys.executable, "-c", script), 30)

    project.publisher = project.build(project.area, landing_policy=policy)
    return project.publisher


@pytest.mark.parametrize("confirmed", [False, True])
async def test_land_proves_and_merges_only_the_bound_commit(project: Rig, confirmed: bool) -> None:
    publisher = wire(project)
    write(project.vault / REF, card().replace("status:", "# Internal comment\nstatus:"))
    run_id = project.check()
    assert publisher.pending(VAULT) == [run_id]
    from tests.messaging.test_card_runs import _seed
    from viki_agent.automation.kanban import card_key

    with project.code.store._connection(write=True) as db:
        key = card_key(VAULT, REF)
        bot, ended = db.execute(
            "SELECT bot_id,ended_at FROM card_runs WHERE run_id=?", (run_id,)
        ).fetchone()
        _seed(
            db,
            workspace_id=VAULT,
            bot_id=bot,
            ref=REF,
            card_key=key,
            kind="routine",
            state="ended",
            ended_at=ended,
        )
    assert publisher.pending(VAULT) == [run_id]
    assert await project.refused(auto=True) == "auto_off"
    project.nothing_left()
    draft = _pr(41, headRefName=BRANCH, headRefOid=project.head, reviewDecision="")
    ready = _out([draft])
    initial = _out([{**draft, "isDraft": True}])
    merged = _out([{**draft, "state": "MERGED"}])
    project.answer(
        _out([]),
        _out([]),
        _out([]),
        Done(stdout=f"{PULL}/41\n"),
        initial,
        initial,
        Done(),
        ready,
        ready,
        Done(),
        merged,
        _out(
            {
                "baseRefName": "main",
                "headRefName": BRANCH,
                "headRefOid": project.head,
                "isCrossRepository": False,
                "state": "MERGED",
                "mergeCommit": {"oid": project.head if confirmed else "c" * 40},
            }
        ),
    )

    def merge_on_bare(argv: list[str]) -> None:
        if argv[1:3] == ["pr", "merge"]:
            _git(project.bare, "update-ref", "refs/heads/main", project.head)

    git_dir = Path(_git(project.path, "rev-parse", "--absolute-git-dir").strip())
    project.run.during = merge_on_bare
    if not confirmed:
        # GitHub names a commit the base does not hold yet. No check failed.
        assert await publisher.land(run_id) == "postcheck"
        assert _row(project, "landing_detail") == ("base_moved",)
        assert publisher.merged_number(run_id) is None and not publisher.to_finish(VAULT)
        return
    assert await publisher.land(run_id) == "merged"
    assert project.run.calls
    for call in project.run.calls:
        if call["argv"][1:3] == ["pr", "view"]:
            root = project.code.folder
            assert Path(call["env"]["GIT_DIR"]) == Path(
                _git(root, "rev-parse", "--absolute-git-dir").strip()
            )
            assert Path(call["env"]["GIT_WORK_TREE"]) == root
            assert call["env"]["GIT_NO_REPLACE_OBJECTS"] == "1"
            continue
        assert Path(call["env"]["GIT_DIR"]) == git_dir
        assert Path(call["env"]["GIT_WORK_TREE"]) == project.path
        assert call["env"]["GIT_NO_REPLACE_OBJECTS"] == "1"
    assert project.remote_branch().strip() == project.head
    assert publisher.merged_number(run_id) == 41
    assert publisher.pending(VAULT) == []
    assert publisher.to_finish(VAULT) == [(run_id, REF, 41)]
    assert await wire(project).land(run_id) == "merged"
    assert len(project.pushes) == 1
    [draft_args] = [call for call in project.argvs() if call[:2] == ["pr", "create"]]
    assert "--title=Fix login" in draft_args
    assert not any("Internal comment" in arg for arg in draft_args)
    [merge] = [call for call in project.argvs() if call[:2] == ["pr", "merge"]]
    assert "--squash" in merge and f"--match-head-commit={project.head}" in merge
    assert not any("--admin" in arg or "--force" in arg for arg in merge)
    assert not any(
        "viki-proof-" in line
        for line in _git(project.path, "worktree", "list", "--porcelain").splitlines()
    )


async def test_red_command_sends_back_once_before_push(project: Rig) -> None:
    publisher = wire(project, "raise SystemExit(2)")
    run_id = project.check()
    project.answer(_out([]))
    assert await publisher.land(run_id) == "sent_back"
    assert await publisher.land(run_id) == "auto_unchecked"
    assert publisher.pending(VAULT) == []
    assert project.pushes == []
    assert all(call[:2] == ["pr", "list"] for call in project.argvs())
    with project.code.store._connection() as db:
        row = db.execute(
            "SELECT verdict,reasons FROM card_runs WHERE run_id=?", (run_id,)
        ).fetchone()
        assert tuple(row) == ("NOT PROVEN", "check_failed")
        assert db.execute("SELECT count(*) FROM card_send_backs").fetchone()[0] == 1


@pytest.mark.parametrize("change", ["head", "predicate", "missing", "stopped"])
async def test_no_release_for_stale_or_missing_proof(project: Rig, change: str) -> None:
    publisher = wire(project)
    run_id = project.check(turn=change != "missing")
    if change == "head":
        project.head = project.commit("new work")
    elif change == "predicate":
        write(project.vault / REF, card().replace("Login works.", "A different claim."))
    elif change == "stopped":
        project.gate_code = "auto_held"
    expected = {"stopped": "auto_held", "missing": "auto_unchecked"}.get(change, "sent_back")
    assert await publisher.land(run_id) == expected
    project.nothing_left()


async def test_each_release_applies_to_one_run_head_and_reason(project: Rig) -> None:
    publisher = wire(project)
    project.head = project.commit("{}", "package.json")
    project.head = project.commit("team", ".github/CODEOWNERS")
    run_id = project.check()
    assert await publisher.land(run_id) == "github"
    for head, reason in [
        ("0" * 40, "github"),
        (project.head, "dependency"),
        (project.head, "forge"),
    ]:
        with pytest.raises(CodeError):
            publisher.release_hold(VAULT, run_id, head, reason)
    publisher.release_hold(VAULT, run_id, project.head, "github")
    assert await wire(project).land(run_id) == "dependency"
    project.nothing_left()


async def test_concealed_private_text_in_earlier_commit_blocks_push(project: Rig) -> None:
    publisher = wire(project)
    project.commit(str(Path.home()))
    project.head = project.commit("card work\n")
    run_id = project.check()
    assert await publisher.land(run_id) == "private_text"
    project.nothing_left()


async def test_only_a_known_pull_can_advance_by_fast_forward(project: Rig) -> None:
    publisher = wire(project)
    first = project.check()
    old = project.head
    _git(project.path, "push", "origin", BRANCH)
    with project.code.store._connection(write=True) as db:
        db.execute(
            "UPDATE card_runs SET verdict='NOT PROVEN',landing='sent_back',landing_pr=41,"
            "landing_project=? WHERE run_id=?",
            (project.code.workspace_id, first),
        )
    project.head = project.commit("follow-up", "fix.txt")
    new = project.check(session_id=NEXT)
    previous = _out([_pr(41, headRefName=BRANCH, headRefOid=old)])
    # The forge asks for review after the fix. No second draft or admin bypass.
    updated = _out([_pr(41, headRefName=BRANCH, headRefOid=project.head)])
    project.answer(previous, previous, updated)
    assert await publisher.land(new) == "forge"
    assert project.remote_branch().strip() == project.head
    assert len(project.pushes) == 1
    assert all(argv[:2] == ["pr", "list"] for argv in project.argvs())


async def test_a_newer_run_between_proof_and_push_invalidates_the_write(project: Rig) -> None:
    publisher = wire(project)
    run_id = project.check()
    project.answer(_out([]))

    def supersede(_argv: list[str]) -> None:
        if len(project.argvs()) == 2:
            project.run_row("fix", NEXT, state="live")

    project.run.during = supersede
    assert await publisher.land(run_id) in {"card_busy", "auto_unchecked"}
    assert project.pushes == []
    assert project.remote_branch() == ""


async def test_an_unrelated_or_cross_repository_pull_cannot_be_adopted(project: Rig) -> None:
    publisher = wire(project)
    run_id = project.check()
    for cross in (False, True):
        project.answer(
            _out(
                [
                    _pr(
                        42,
                        headRefName=BRANCH,
                        headRefOid=project.head,
                        reviewDecision="",
                        isCrossRepository=cross,
                    )
                ]
            )
        )
        assert await publisher.land(run_id) == "forge"
    assert all(argv[:2] == ["pr", "list"] for argv in project.argvs())
    assert project.pushes == []


@pytest.mark.parametrize(
    "moved,wait,stop",
    [(False, False, False), (True, False, False), (False, True, False), (False, False, True)],
)
async def test_red_trunk_reverts_only_the_attested_squash(
    project: Rig, moved: bool, wait: bool, stop: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The post-merge proof rejects this tree. The previous tree still passes.
    script = (
        "import pathlib; p=pathlib.Path('a.txt'); "
        "assert not p.exists() or p.read_text().strip() != 'card work'"
    )
    publisher = wire(project, script)
    run_id = project.check()
    landing = publisher._landing
    with project.code.git.original_objects():
        target = landing._prepare(landing._run(run_id), project.code.workspace_id)
        landing._reserve(target, 41)
        _git(project.path, "push", "origin", BRANCH)
        _git(project.bare, "update-ref", "refs/heads/main", project.head)
        if moved:
            extra = project.commit("other", "later.txt")
            _git(project.path, "push", "origin", f"{extra}:refs/heads/main")
        branch = f"viki/revert-{project.head}"
        answers = {"draft": False, "state": "OPEN", "created": False}

        def forge(argv: list[str]) -> None:
            command = argv[2]
            response = Done()
            if command == "view":
                response = _out(
                    {
                        "state": "MERGED",
                        "baseRefName": "main",
                        "headRefName": BRANCH,
                        "headRefOid": project.head,
                        "isCrossRepository": False,
                        "mergeCommit": {"oid": project.head},
                    }
                )
            elif command == "list":
                if answers["created"]:
                    oid = _git(project.bare, "rev-parse", f"refs/heads/{branch}").strip()
                    response = _out(
                        [
                            _pr(
                                42,
                                headRefName=branch,
                                headRefOid=oid,
                                state=answers["state"],
                                isDraft=answers["draft"],
                                mergeable="UNKNOWN" if wait else "MERGEABLE",
                                reviewDecision="",
                            )
                        ]
                    )
                else:
                    response = _out([])
            elif command == "create":
                answers.update(draft=True, created=True)
                response = Done(stdout=f"{PULL}/42\n")
            elif command == "ready":
                answers["draft"] = False
            elif command == "merge":
                answers["state"] = "MERGED"
                oid = _git(project.bare, "rev-parse", f"refs/heads/{branch}").strip()
                _git(project.bare, "update-ref", "refs/heads/main", oid)
            project.answer(response)

        project.run.during = forge
        if stop:
            remote = card_revert.remote_oid

            def stopping(*args):
                result = remote(*args)
                if args[-1] == branch and answers["created"] and not answers["draft"]:
                    project.gate_code = "auto_held"
                return result

            monkeypatch.setattr(card_revert, "remote_oid", stopping)
        result = await landing._after_merge(target, 41)
        if stop:
            assert project.gate_code == "auto_held"
            assert result == "trunk_red"
            assert not [argv for argv in project.argvs() if argv[:2] == ["pr", "merge"]]
            return
        if wait:
            assert result == "trunk_red"
            with project.code.store._connection() as db:
                pin = db.execute("SELECT revert_head, revert_pr FROM card_runs").fetchone()
            assert tuple(pin) == (
                _git(project.bare, "rev-parse", f"refs/heads/{branch}").strip(),
                42,
            )
            wait = False
            result = await wire(project, script).land(run_id)
            assert len([a for a in project.argvs() if a[:2] == ["pr", "create"]]) == 1
            assert len([a for a in project.argvs() if a[:2] == ["pr", "ready"]]) == 1
    if moved:
        assert result == "trunk_red"
        assert not project.pushes and not answers["created"]
    else:
        assert result == "reverted"
        assert len(project.pushes) == 1
        [merge] = [argv for argv in project.argvs() if argv[:2] == ["pr", "merge"]]
        restored = _git(project.bare, "rev-parse", "refs/heads/main").strip()
        assert f"--match-head-commit={restored}" in merge
        with project.code.store._connection() as db:
            assert db.execute(
                "SELECT verdict,restored_oid FROM card_runs WHERE run_id=?", (run_id,)
            ).fetchone() == ("NOT PROVEN", restored)
            assert db.execute(
                "SELECT c.state FROM bot_code_copies c JOIN card_runs r "
                "ON r.check_worktree_id=c.worktree_id WHERE r.run_id=?",
                (run_id,),
            ).fetchone() == ("former",)
        assert _git(project.bare, "rev-parse", f"{restored}^{{tree}}") == _git(
            project.bare, "rev-parse", f"{target.base_oid}^{{tree}}"
        )
        # Simulate losing the process after the revert merged but before send-back.
        with project.code.store._connection(write=True) as db:
            db.execute("DELETE FROM card_send_backs")
            db.execute("UPDATE card_runs SET verdict='PROVEN', reasons=NULL, landing='reverting'")
        restarted = wire(project, script)
        assert await restarted.land(run_id) == "reverted"
        assert restarted.to_finish(VAULT) == []
        assert len(project.pushes) == 1


async def test_crash_after_merge_recovers_without_the_card_copy(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    class PowerLoss(BaseException):
        pass

    publisher = wire(project)
    run_id = project.check()
    base = _git(project.bare, "rev-parse", "refs/heads/main").strip()
    # The proof ran on a newer base than the check recorded.
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET base_oid=?", ("a" * 40,))
    pull = _pr(41, headRefName=BRANCH, headRefOid=project.head, reviewDecision="")
    opened = _out([pull])
    draft = _out([{**pull, "isDraft": True}])
    project.answer(
        _out([]),
        _out([]),
        _out([]),
        Done(stdout=f"{PULL}/41\n"),
        draft,
        draft,
        Done(),
        opened,
        opened,
        Done(),
        _out([{**pull, "state": "MERGED"}]),
    )
    cleanup = []

    async def finish(*_args):
        cleanup.append(publisher.merged_number(run_id))
        raise CodeError("worktree_not_ready")

    async def lose_power(*_args):
        raise PowerLoss()

    def merged(argv: list[str]) -> None:
        if argv[1:3] == ["pr", "merge"]:
            _git(project.bare, "update-ref", "refs/heads/main", project.head)

    monkeypatch.setattr(project.actions, "_finish", finish)
    monkeypatch.setattr(publisher._landing, "_after_merge", lose_power)
    project.run.during = merged
    with pytest.raises(PowerLoss):
        await publisher.land(run_id)
    assert cleanup == []
    with project.code.store._connection(write=True) as db:
        row = db.execute("SELECT landing, landing_pr, base_oid FROM card_runs").fetchone()
        assert tuple(row) == ("merging", 41, base)
        db.execute("UPDATE bot_code_copies SET state='released'")
        db.execute("UPDATE worktrees SET state='removed'")
    restarted = wire(project)
    assert restarted.pending(VAULT) == [run_id]
    response = {
        "baseRefName": "main",
        "headRefName": BRANCH,
        "headRefOid": project.head,
        "isCrossRepository": False,
        "state": "MERGED",
        "mergeCommit": {"oid": project.head},
    }
    project.answer(_out({**response, "headRefOid": "unreadable"}))
    await restarted.land(run_id)
    assert restarted.pending(VAULT) == [run_id]
    project.answer(
        _out({**response, "state": "OPEN", "mergeCommit": None}), _queue(project.head, True)
    )
    assert await restarted.land(run_id) == "queued"

    def interrupt_proof(*_args):
        raise PowerLoss()

    with monkeypatch.context() as patch:
        patch.setattr(card_landing, "prove", interrupt_proof)
        project.answer(_out(response))
        with pytest.raises(PowerLoss):
            await restarted.land(run_id)
    restarted = wire(project)
    assert restarted.pending(VAULT) == [run_id]
    project.answer(_out({**response, "state": "CLOSED", "mergeCommit": None}))
    assert await restarted.land(run_id) == "postcheck"
    project.answer(_out(response))
    assert await restarted.land(run_id) == "merged"
    assert restarted.pending(VAULT) == []
    assert len([call for call in project.argvs() if call[:2] == ["pr", "merge"]]) == 1
    assert cleanup == [41]


@pytest.mark.parametrize("existing", [True, False])
async def test_stop_while_recording_the_remote_blocks_create_and_merge(
    project: Rig, monkeypatch: pytest.MonkeyPatch, existing: bool
) -> None:
    pub = wire(project)
    run = project.check()
    if existing:
        _git(project.path, "push", "origin", BRANCH)
        with project.code.store._connection(write=True) as db:
            db.execute("UPDATE card_runs SET landing_pr=41 WHERE run_id=?", (run,))
        clean = _out([_pr(41, headRefName=BRANCH, headRefOid=project.head, reviewDecision="")])
        project.answer(clean, clean, Done(), clean)
    else:
        project.answer(_out([]), _out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    original = card_landing.select_remote

    def pause(*args):
        project.gate_code = "auto_held"
        return original(*args)

    monkeypatch.setattr(card_landing, "select_remote", pause)
    assert await pub.land(run) == "auto_held"
    assert not [a for a in project.argvs() if a[:2] in (["pr", "create"], ["pr", "merge"])]
    assert pub._landing._in_flight(run) is None


async def test_recheck_permission_and_tip_before_finishing_a_recovered_merge(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    pub = wire(project, "pass")
    run = project.check()
    landing = pub._landing
    with project.code.git.original_objects():
        target = landing._prepare(landing._run(run), project.code.workspace_id)
        landing._reserve(target, 41)
        _git(project.path, "push", "origin", BRANCH)
        _git(project.bare, "update-ref", "refs/heads/main", project.head)
        restored = _git(
            project.path,
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit-tree",
            f"{target.base_oid}^{{tree}}",
            "-p",
            project.head,
            "-m",
            "restore",
        ).strip()
    view = _out(
        {
            "state": "MERGED",
            "baseRefName": "main",
            "headRefName": BRANCH,
            "headRefOid": project.head,
            "isCrossRepository": False,
            "mergeCommit": {"oid": project.head},
        }
    )

    def disable(argv: list[str]) -> None:
        if argv[1:3] == ["pr", "view"]:
            project.gate_code = "auto_off"

    attempts = []

    def proof(*_args):
        attempts.append(project.gate_code)
        _git(project.path, "push", "origin", f"{restored}:refs/heads/main")
        return True

    with monkeypatch.context() as patch:
        patch.setattr(card_landing, "prove", proof)
        patch.setattr(project.run, "during", disable)
        project.answer(view)
        assert await pub.land(run) == "postcheck"
        assert project.gate_code == "auto_off" and not attempts
        project.gate_code = None
        patch.setattr(project.run, "during", None)
        project.answer(view)
        assert await pub.land(run) == "postcheck"
        assert len(attempts) == 1 and not pub.to_finish(VAULT)
    # A released copy may still be retained by the worktree service when
    # recovery sees the restored base. Keep its files and make room for repair.
    assert project.code.store.release_card_copy(target.check.worktree_id, live=lambda _: False)
    project.answer(view)
    assert await pub.land(run) == "reverted"
    assert not pub.to_finish(VAULT) and project.path.is_dir()
    with project.code.store._connection() as db:
        assert db.execute(
            "SELECT verdict,restored_oid FROM card_runs WHERE run_id=?", (run,)
        ).fetchone() == ("NOT PROVEN", restored)


@pytest.mark.parametrize(
    ("content", "expected"),
    [("prior", "reverted"), ("untouched", "merged"), ("replaced", "reverted")],
)
async def test_merge_recovery_compares_changed_paths_after_other_work(
    project: Rig, content: str, expected: str
) -> None:
    # Even an owner's weak green exit cannot turn a restored file into shipped work.
    pub = wire(project, "from pathlib import Path; assert Path('a.txt').exists()")
    run = project.check()
    landing = pub._landing
    head = project.head
    with project.code.git.original_objects():
        target = landing._prepare(landing._run(run), project.code.workspace_id)
        landing._reserve(target, 41)
        _git(project.path, "push", "origin", BRANCH)
        _git(project.bare, "update-ref", "refs/heads/main", head)
        folder = project.path
        if content == "prior":
            _git(folder, "restore", f"--source={target.base_oid}", "--", "a.txt")
            _commit(folder, "Undo the change")
        elif content == "replaced":
            (folder / "a.txt").write_text("different behavior", encoding="utf8")
            _commit(folder, "Someone replaced the implementation")
        (folder / "notes.txt").write_text("Changelog", encoding="utf8")
        _commit(folder, "Unrelated notes")
        tip = _git(folder, "rev-parse", "HEAD").strip()
        _git(folder, "push", "origin", f"{tip}:refs/heads/main")

    project.answer(
        _out(
            {
                "state": "MERGED",
                "baseRefName": "main",
                "headRefName": BRANCH,
                "headRefOid": head,
                "isCrossRepository": False,
                "mergeCommit": {"oid": head},
            }
        )
    )
    assert await pub.land(run) == expected
    assert bool(pub.to_finish(VAULT)) == (content == "untouched")
    assert _git(project.bare, "rev-parse", "refs/heads/main").strip() == tip
    with project.code.store._connection() as db:
        assert card_proof.proven(db, VAULT, REF, card()) == (content == "untouched")
        if expected == "reverted":
            # Work that took the change's place frees the project, and the card is not credited.
            replaced = content == "replaced"
            assert db.execute(
                "SELECT verdict,restored_oid,reasons,landing_detail FROM card_runs WHERE run_id=?",
                (run,),
            ).fetchone() == (
                "NOT PROVEN",
                tip,
                "base_changed" if replaced else "trunk_red",
                "replaced" if replaced else None,
            )


async def test_stop_all_during_final_remote_check_prevents_push(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    generation = 0

    def policy(_vault: str, _folder: str) -> LandingPolicy:
        return LandingPolicy((sys.executable, "-c", GREEN), 30, generation=generation)

    original = card_landing.remote_oid

    def stop(git, folder, remote, branch):
        nonlocal generation
        result = original(git, folder, remote, branch)
        if branch == BRANCH:
            generation += 1  # the pause may have expired before the next local check
        return result

    monkeypatch.setattr(card_landing, "remote_oid", stop)
    publisher = project.build(project.area, landing_policy=policy)
    run_id = project.check()
    project.answer(_out([]), _out([]))
    assert await publisher.land(run_id) == "auto_held"
    assert project.pushes == []
    assert project.remote_branch() == ""


def test_dependency_lock_and_escaped_vault_paths_are_held(project: Rig) -> None:
    base = project.head
    project.commit("hashes", "go.work.sum")
    head = project.commit(r'{"note":"D:\\Team\\Vault\\note.md"}', "paths.json")
    assert holds(project.code.git, project.path, base, head, BRANCH, "", [r"d:\Team\Vault"]) == {
        "dependency",
        "private_text",
    }


def test_a_nested_requirement_file_is_held(project: Rig) -> None:
    base = project.head
    head = project.commit("example==1.0", "requirements/base.txt")
    held = holds(project.code.git, project.path, base, head, BRANCH, "", [])
    assert held == {"dependency"}


async def test_lost_create_result_resumes_only_the_authenticated_matching_draft(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    class PowerLoss(BaseException):
        pass

    publisher = wire(project)
    run_id = project.check()
    original = project.actions.create_card

    async def lose_power(*args, **kwargs):
        await original(*args, **kwargs)
        raise PowerLoss()

    project.answer(_out([]), _out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    with monkeypatch.context() as patch:
        patch.setattr(project.actions, "create_card", lose_power)
        with pytest.raises(PowerLoss):
            await publisher.land(run_id)
    with project.code.store._connection() as db:
        row = db.execute(
            "SELECT landing,landing_pr,length(landing_context) FROM card_runs"
        ).fetchone()
        assert tuple(row) == ("creating", None, 64)
    [create] = [args for args in project.argvs() if args[:2] == ["pr", "create"]]
    body = next(arg.removeprefix("--body=") for arg in create if arg.startswith("--body="))
    held = _pr(41, headRefName=BRANCH, headRefOid=project.head, reviewDecision="REVIEW_REQUIRED")
    draft = _out([{**held, "isDraft": True}])
    view = {
        "number": 41,
        "state": "OPEN",
        "isDraft": True,
        "baseRefName": "main",
        "headRefName": BRANCH,
        "headRefOid": project.head,
        "isCrossRepository": False,
        "author": {"is_bot": False, "login": "owner", "id": "A1"},
        "title": "Fix login",
        "body": body,
    }
    restarted = wire(project)
    project.answer(draft, _out({**view, "body": "foreign"}))
    assert await restarted.land(run_id) == "forge"
    project.answer(draft, _out(view), _out([]))  # Another user's draft.
    assert await restarted.land(run_id) == "forge"
    assert not any(args[:2] == ["pr", "ready"] for args in project.argvs())
    project.answer(
        draft,
        _out(view),
        _out([{"number": 41, "headRefOid": project.head, "author": view["author"]}]),
        draft,
        Done(),
        _out([held]),
    )
    assert await restarted.land(run_id) == "forge"  # Review still required after ready.
    owned = [a for a in project.argvs() if "--author=@me" in a]
    assert len(owned) == 2 and all(f"--head={BRANCH}" in argv for argv in owned)
    assert restarted._landing._run(run_id).number == 41
    assert len([args for args in project.argvs() if args[:2] == ["pr", "create"]]) == 1
    assert len([args for args in project.argvs() if args[:2] == ["pr", "ready"]]) == 1
    assert len(project.pushes) == 1


async def test_required_failure_beats_generic_blocked_and_names_the_check(project: Rig) -> None:
    publisher = wire(project)
    run_id = project.check()
    _git(project.path, "push", "origin", BRANCH)
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing_pr=41 WHERE run_id=?", (run_id,))
    failure = {
        "__typename": "CheckRun",
        "name": "smoke tests",
        "status": "COMPLETED",
        "conclusion": "FAILURE",
    }
    project.answer(
        _out(
            [
                _pr(
                    41,
                    headRefName=BRANCH,
                    headRefOid=project.head,
                    mergeStateStatus="BLOCKED",
                    statusCheckRollup=[failure],
                )
            ]
        )
    )
    assert await publisher.land(run_id) == "sent_back"
    with project.code.store._connection() as db:
        assert tuple(
            db.execute("SELECT verdict,reasons,landing_detail FROM card_runs").fetchone()
        ) == (
            "NOT PROVEN",
            "check_failed",
            "smoke tests",
        )
    assert publisher.pending(VAULT) == [] and not project.pushes


async def test_open_pr_conflict_goes_back_for_a_base_update(project: Rig) -> None:
    publisher = wire(project)
    run_id = project.check()
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing_pr=41 WHERE run_id=?", (run_id,))
    project.answer(
        _out(
            [
                _pr(
                    41,
                    headRefName=BRANCH,
                    headRefOid=project.head,
                    reviewDecision="",
                    mergeable="CONFLICTING",
                    mergeStateStatus="DIRTY",
                )
            ]
        )
    )
    assert await publisher.land(run_id) == "sent_back"
    with project.code.store._connection() as db:
        assert db.execute(
            "SELECT verdict,reasons FROM card_runs WHERE run_id=?", (run_id,)
        ).fetchone() == ("NOT PROVEN", "base_changed")
    assert not project.pushes


async def test_unavailable_proof_executable_reports_only_its_label(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher = wire(project)
    run_id = project.check()
    project.answer(_out([]))

    def fail(*_args):
        raise CodeError("check_failed")

    monkeypatch.setattr(card_landing, "prove", fail)
    assert await publisher.land(run_id) == "sent_back"
    with project.code.store._connection() as db:
        assert (
            db.execute("SELECT landing_detail FROM card_runs WHERE run_id=?", (run_id,)).fetchone()[
                0
            ]
            == f"project proof ({Path(sys.executable).name})"
        )
    assert not project.pushes


async def test_no_cli_at_merge_does_not_reserve_project_forever(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher = wire(project)
    run_id = project.check()
    _git(project.path, "push", "origin", BRANCH)
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing_pr=41 WHERE run_id=?", (run_id,))
    clean = _out([_pr(41, headRefName=BRANCH, headRefOid=project.head, reviewDecision="")])
    project.answer(clean, clean)

    def refused(*_args):
        raise CodeError("gh_missing")

    monkeypatch.setattr(project.actions, "_run", refused)
    assert await publisher.land(run_id) == "forge"
    assert publisher._landing._in_flight(run_id) is None
    assert publisher.pending(VAULT) == [run_id]


@pytest.mark.parametrize("lost", ["write", "read"])
async def test_ambiguous_gh_reply_keeps_the_merge_reservation(project: Rig, lost: str) -> None:
    publisher = wire(project)
    run_id = project.check()
    _git(project.path, "push", "origin", BRANCH)
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing_pr=41 WHERE run_id=?", (run_id,))
    clean = _out([_pr(41, headRefName=BRANCH, headRefOid=project.head, reviewDecision="")])
    answers = [Done(returncode=1)] if lost == "write" else [Done(), Done(returncode=4)]
    project.answer(clean, clean, *answers)

    def merged(argv: list[str]) -> None:
        if argv[1:3] == ["pr", "merge"]:
            _git(project.bare, "update-ref", "refs/heads/main", project.head)

    project.run.during = merged
    assert await publisher.land(run_id) == "merging"
    assert publisher._landing._in_flight(run_id) is not None
    assert not publisher.to_finish(VAULT)
    project.answer(
        _out(
            {
                "baseRefName": "main",
                "headRefName": BRANCH,
                "headRefOid": project.head,
                "isCrossRepository": False,
                "state": "MERGED",
                "mergeCommit": {"oid": project.head},
            }
        )
    )
    assert await wire(project).land(run_id) == "merged"
    assert len([argv for argv in project.argvs() if argv[:2] == ["pr", "merge"]]) == 1


async def test_replaced_evidence_or_handoff_needs_new_proof(project: Rig) -> None:
    publisher = wire(project)
    run_id = project.check()
    write(project.vault / REF, card() + "  see: replacement.md\n")
    assert await publisher.land(run_id) == "sent_back"
    project.nothing_left()


def _no_command(project: Rig) -> CardPublish:
    """The app's own wiring for a project with no proof command: a policy that is empty."""
    project.publisher = project.build(
        project.area, landing_policy=lambda _vault, _folder: LandingPolicy((), 30)
    )
    return project.publisher


@pytest.mark.parametrize("policy", [False, True], ids=["no-policy", "no-command"])
async def test_the_owner_publishes_a_proven_card_without_a_proof_command(
    project: Rig, policy: bool
) -> None:
    run_id = project.check()
    if policy:
        _no_command(project)
        assert await project.publisher.land(run_id) == "no_proof_command"
    project.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    assert (await project.publish()).number == 41
    assert project.remote_branch().strip() == project.head
    # Published once. The server's own landing leaves it alone from now on.
    assert await project.refused() == "auto_done"
    pushed = len(project.pushes)
    assert await project.publisher.land(run_id) == "published"
    assert project.publisher.pending(VAULT) == [] and len(project.pushes) == pushed
    assert _row(project, "landing_pr,landing_context") == (
        41,
        project.publisher._landing.bound(project.code.workspace_id),
    )


@pytest.mark.parametrize(
    "change,code",
    [
        ("head", "proof_moved"),
        ("predicate", "predicate_changed"),
        ("report", "not_proven"),
        ("handoff", "not_proven"),
        ("not_proven", "not_proven"),
        ("missing", "not_proven"),
        ("newer_run", "not_proven"),
        ("newer_check", "not_proven"),
        ("merged", "auto_done"),
    ],
)
async def test_the_owners_publish_needs_a_standing_proof(
    project: Rig, change: str, code: str
) -> None:
    _no_command(project)
    run_id = project.check(turn=change != "missing")
    note = project.vault / REF
    text = note.read_text(encoding="utf-8")
    if change == "head":
        project.head = project.commit("new work")
    elif change == "predicate":
        write(note, text.replace("Login works.", "A different claim."))
    elif change == "report":
        write(note, text.replace("Verdict: PROVEN", "Verdict: NOT PROVEN"))
    elif change == "handoff":
        write(note, text + "## Handoff\n- 2026-12-05 \u00b7 engineer \u00b7 review \u00b7 a.txt\n")
    elif change == "newer_run":
        project.run_row("fix", NEXT)
    elif change == "newer_check":
        project.check(turn=False, session_id=NEXT)
    elif change in ("not_proven", "merged"):
        column = "landing='merged'" if change == "merged" else "verdict='NOT PROVEN'"
        with project.code.store._connection(write=True) as db:
            db.execute(f"UPDATE card_runs SET {column} WHERE run_id=?", (run_id,))
    assert await project.refused() == code
    project.nothing_left()


@pytest.mark.parametrize("state", sorted(card_landing.LANDING))
async def test_the_owners_publish_refuses_a_card_the_server_began_to_land(
    project: Rig, state: str
) -> None:
    _no_command(project)
    run_id = project.check()
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing=? WHERE run_id=?", (state, run_id))
    assert await project.refused() == "card_landing"
    project.nothing_left()


async def test_a_publish_during_a_landing_is_refused_before_landing_writes_its_state(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher = wire(project)
    run_id = project.check()
    refusals = []

    async def advance(_target: object) -> str:
        refusals.append(await project.refused())
        return "waiting"

    monkeypatch.setattr(publisher._landing, "_advance", advance)
    assert await publisher.land(run_id) == "waiting"
    assert refusals == ["card_landing"] and publisher._landing.cards == set()
    project.nothing_left()


async def test_landing_waits_while_the_owner_publishes(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher = wire(project)
    run_id = project.check()
    landings = []

    async def refuse_open_pull(*_args: object) -> None:
        landings.append(await publisher.land(run_id))
        raise CodeError("pr_exists")

    monkeypatch.setattr(project.actions, "refuse_open_pull", refuse_open_pull)
    assert await project.refused() == "pr_exists"
    assert landings == ["pr_busy"]


@pytest.mark.parametrize("when", ["push", "draft"])
async def test_a_proof_lost_during_the_publish_stops_the_next_write(
    project: Rig, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    run_id = project.check()

    def lose() -> None:
        with project.code.store._connection(write=True) as db:
            db.execute("UPDATE card_runs SET verdict='NOT PROVEN' WHERE run_id=?", (run_id,))

    if when == "push":

        async def refuse_open_pull(*_args: object) -> None:
            lose()

        monkeypatch.setattr(project.actions, "refuse_open_pull", refuse_open_pull)
    else:
        real = project.integration.push

        async def push(*args: Any, **options: Any) -> Any:
            pushed = await real(*args, **options)
            lose()
            return pushed

        monkeypatch.setattr(project.integration, "push", push)
        project.answer(_out([]), _out([]))
    assert await project.refused() == "not_proven"
    assert all(argv[:2] != ["pr", "create"] for argv in project.argvs())
    assert bool(project.pushes) == (when == "draft")


@pytest.mark.parametrize(
    "path",
    [
        "package.json",
        "web/package-lock.json",
        ".npmrc",
        "requirements.txt",
        "Requirements-Dev.txt",
        "dev-requirements.txt",
        "requirements.in",
        "requirements/base.txt",
        "deploy/requirements/linux/prod.in",
        "constraints/ci.txt",
        "environment.yml",
        "poetry.lock",
        "gradle/libs.versions.toml",
        "gradle/wrapper/gradle-wrapper.properties",
        "gradle/wrapper/gradle-wrapper.jar",
        "app/deps.gradle.kts",
        "Directory.Packages.props",
        "src/packages.config",
        "tool.gemspec",
        ".gitmodules",
    ],
)
def test_a_file_that_declares_dependencies_is_held(path: str) -> None:
    assert proof_command._is_dependency(path.split("/"))


@pytest.mark.parametrize(
    "path",
    ["src/app.py", "docs/requirements.md", "requirements/README.md", "notes/base.txt", "a.json"],
)
def test_an_ordinary_file_is_not_a_dependency(path: str) -> None:
    assert not proof_command._is_dependency(path.split("/"))


BEATS = """import pathlib, subprocess, sys, time
beat, runs, slow_run = {beat!r}, pathlib.Path({runs!r}), {slow_run}
with runs.open("a") as note:
    note.write("x")
if runs.stat().st_size != slow_run:
    raise SystemExit(0)
child = "import sys, time; f = open(sys.argv[1], 'a', buffering=1)"
child += chr(10) + "while True: f.write('x' + chr(10)); time.sleep(0.05)"
subprocess.Popen([sys.executable, "-c", child, beat])
time.sleep(600)
"""


def _runner(publisher: CardPublish) -> CardRunner:
    """Only what settling a landing and closing use."""
    unused: Any = None
    return CardRunner(
        store=publisher._store,
        reader=publisher._reader,
        settings=unused,
        line=unused,
        publisher=publisher,
        active=lambda: VAULT,
        held=lambda _bot: False,
        account=lambda _bot: "",
        stops=lambda: 0,
        now=lambda: datetime.now(UTC),
        claim=unused,
        prepare=unused,
        drafts=unused,
        commands=unused,
        recover=unused,
        finish=unused,
    )


async def _until(ready: Callable[[], bool]) -> None:
    async with asyncio.timeout(240):
        while not ready():
            await asyncio.sleep(0.05)


def _landing(project: Rig) -> str:
    with project.code.store._connection() as db:
        return db.execute("SELECT landing FROM card_runs WHERE kind='check'").fetchone()[0]


@pytest.mark.parametrize("submitted", [False, True], ids=["before-push", "after-merge"])
async def test_closing_the_app_ends_a_proof_command_and_its_children(
    project: Rig, tmp_path: Path, submitted: bool
) -> None:
    beat = tmp_path / "beat"
    # After the merge, the first run (before it) passes and the second one hangs.
    script = BEATS.format(
        beat=str(beat), runs=str(tmp_path / "runs"), slow_run=2 if submitted else 1
    )
    publisher = wire(project, script)
    run_id = project.check()
    if submitted:
        merged = _merge_answers(project)
    else:
        merged = _out([])
        project.answer(merged)
    runner = _runner(publisher)
    runner.landing = task = asyncio.create_task(runner.settle_landing(run_id))
    await _until(lambda: beat.exists() or task.done())
    assert beat.exists()
    started = time.monotonic()
    await runner.close()
    assert time.monotonic() - started < 10  # 5 s, with room for a busy computer
    assert task.done()
    size = beat.stat().st_size
    await asyncio.sleep(0.5)
    assert beat.stat().st_size == size  # the grandchild is gone too
    with project.code.store._connection() as db:
        assert db.execute("SELECT verdict FROM card_runs WHERE kind='check'").fetchone() == (
            "PROVEN",
        )
        assert db.execute("SELECT count(*) FROM card_send_backs").fetchone() == (0,)
    assert bool(project.pushes) == submitted
    # The next start goes on from the saved state.
    restarted = wire(project, script)
    assert restarted.pending(VAULT) == [run_id]
    if submitted:
        assert _landing(project) == "postcheck"
        project.answer(merged)
    else:
        _merge_answers(project)
    assert await restarted.land(run_id) == "merged"
    assert len([a for a in project.argvs() if a[:2] == ["pr", "merge"]]) == 1


def _queue(head: str, queued: bool, auto: bool = False) -> Done:
    pull = {
        "state": "OPEN",
        "headRefOid": head,
        "isInMergeQueue": queued,
        "autoMergeRequest": {"enabledAt": "2026-12-05T00:00:00Z"} if auto else None,
    }
    return _out({"data": {"repository": {"pullRequest": pull}}})


def _merge_answers(project: Rig) -> Done:
    """GitHub's answers from the first read to the merge; the last one is the merged view."""
    draft = _pr(41, headRefName=BRANCH, headRefOid=project.head, reviewDecision="")
    ready = _out([draft])
    initial = _out([{**draft, "isDraft": True}])
    view = _out(
        {
            "baseRefName": "main",
            "headRefName": BRANCH,
            "headRefOid": project.head,
            "isCrossRepository": False,
            "state": "MERGED",
            "mergeCommit": {"oid": project.head},
        }
    )
    project.answer(
        _out([]),
        _out([]),
        _out([]),
        Done(stdout=f"{PULL}/41\n"),
        initial,
        initial,
        Done(),
        ready,
        ready,
        Done(),
        _out([{**draft, "state": "MERGED"}]),
        view,
    )

    def merge_on_bare(argv: list[str]) -> None:
        if argv[1:3] == ["pr", "merge"]:
            _git(project.bare, "update-ref", "refs/heads/main", project.head)

    project.run.during = merge_on_bare
    return view


async def test_closing_during_a_submitted_merge_keeps_its_hold_for_the_next_start(
    project: Rig,
) -> None:
    publisher = wire(project)
    run_id = project.check()
    view = _merge_answers(project)
    submit, entered, release = project.run.during, threading.Event(), threading.Event()

    def slow(argv: list[str]) -> None:
        assert submit is not None
        submit(argv)
        if argv[1:3] == ["pr", "merge"]:
            entered.set()
            assert release.wait(240)

    project.run.during = slow
    runner = _runner(publisher)
    runner.landing = task = asyncio.create_task(runner.settle_landing(run_id))
    try:
        await _until(lambda: entered.is_set() or task.done())
        assert entered.is_set()
        started = time.monotonic()
        await runner.close()
        assert time.monotonic() - started < 10  # 5 s, with room for a busy computer
        assert _landing(project) == "merging"
    finally:
        release.set()
    await _until(lambda: not project.run.answers or len(project.run.answers) == 1)
    project.run.answers.clear()
    project.run.during = None
    project.answer(view)
    restarted = wire(project)
    assert restarted.pending(VAULT) == [run_id]
    assert await restarted.land(run_id) == "merged"
    assert len([a for a in project.argvs() if a[:2] == ["pr", "merge"]]) == 1


@pytest.mark.parametrize(
    "change,step",
    [
        ("", "ready"),
        ("policy_held", "wait"),
        ("no_command", "end"),
        ("live", "wait"),
        ("unread", "wait"),
        ("done", "end"),
        ("handoff", "end"),
        ("verifier_removed", "end"),
        ("ended", "end"),
    ],
)
async def test_the_server_closes_a_merged_card_only_while_it_can(
    project: Rig, change: str, step: str
) -> None:
    publisher = wire(project)
    run_id = project.check()
    with project.code.store._connection(write=True) as db:
        db.execute(
            "UPDATE card_runs SET landing='merged',landing_pr=41,landing_project=?",
            (project.code.workspace_id,),
        )
    note = project.vault / REF
    text = note.read_text(encoding="utf-8")
    if change == "policy_held":
        project.gate_code = "auto_held"
    elif change == "no_command":
        _no_command(project)
        publisher = project.publisher
    elif change == "live":
        project.run_row("fix", NEXT, state="live")
    elif change == "unread":
        note.unlink()
    elif change == "done":
        write(note, text.replace("status: review", "status: done"))
    elif change == "handoff":
        write(note, text + "## Handoff\n- 2026-12-05 \u00b7 engineer \u00b7 done\n")
    elif change == "verifier_removed":
        with project.code.store._connection(write=True) as db:
            db.execute("UPDATE card_runs SET bot_id=?", ("7" * 8 + NEXT[8:],))
    elif change == "ended":
        publisher.end_closing(run_id)
        assert not publisher.can_finish(VAULT, run_id, REF, 41, accepted=True)
    assert publisher.closing(run_id) == (step, (run_id, REF, 41) if step == "ready" else None)
    assert publisher.merged(VAULT) == ([] if change == "ended" else [run_id])


REFUSAL = "GraphQL: Squash merges are not allowed on this repository. (mergePullRequest)"
RED = (
    "import pathlib; p=pathlib.Path('a.txt'); "
    "assert not p.exists() or p.read_text().strip() != 'card work'"
)


class ComputerStopped(BaseException):
    pass


class Forge:
    """GitHub as the landing sees it: its pull requests, by number, and what it does to a merge."""

    def __init__(self, project: Rig) -> None:
        self.project = project
        self.pulls: dict[int, dict[str, Any]] = {41: self.pull(BRANCH, project.head)}
        self.queued = self.auto = False
        self.queue_answer: Done | None = None
        self.refusal = ""
        self.lost = False  # the computer stops as the merge is sent
        project.run.during = self

    @staticmethod
    def pull(branch: str, head: str) -> dict[str, Any]:
        return {"state": "OPEN", "branch": branch, "head": head, "draft": False, "shown": {}}

    def __call__(self, argv: list[str]) -> None:
        self.project.answer(self.reply(argv[1:]))

    def reply(self, argv: list[str]) -> Done:
        project, command = self.project, argv[1]
        if command == "graphql":
            number = int(argv[-1].removeprefix("--field=number="))
            return self.queue_answer or _queue(self.pulls[number]["head"], self.queued, self.auto)
        if command == "list":
            branch = argv[argv.index("--head") + 1]
            return _out(
                [
                    _pr(
                        number,
                        headRefName=branch,
                        headRefOid=pull["head"],
                        state=pull["state"],
                        isDraft=pull["draft"],
                        reviewDecision="",
                        **pull["shown"],
                    )
                    for number, pull in self.pulls.items()
                    if pull["branch"] == branch
                ]
            )
        if command == "create":
            [branch] = [a.removeprefix("--head=") for a in argv if a.startswith("--head=")]
            head = _git(project.bare, "rev-parse", f"refs/heads/{branch}").strip()
            self.pulls[42] = self.pull(branch, head) | {"draft": True}
            return Done(stdout=f"{PULL}/42\n")
        pull = self.pulls[int(argv[2])]
        if command == "ready":
            pull["draft"] = False
        elif command == "merge":
            if self.lost:
                self.lost = False
                raise ComputerStopped
            if self.refusal:
                return Done(returncode=1, stderr=self.refusal)
            self.merge(int(argv[2]))
        elif command == "view":
            merged = pull["state"] == "MERGED"
            return _out(
                {
                    "state": pull["state"],
                    "baseRefName": "main",
                    "headRefName": pull["branch"],
                    "headRefOid": pull["head"],
                    "isCrossRepository": False,
                    "mergeCommit": {"oid": pull["head"]} if merged else None,
                    "mergedAt": "2099-01-01T00:00:00Z" if merged else None,
                }
            )
        return Done()

    def merge(self, number: int) -> None:
        self.pulls[number]["state"] = "MERGED"
        _git(self.project.bare, "update-ref", "refs/heads/main", self.pulls[number]["head"])

    def merges(self) -> list[list[str]]:
        return [a for a in self.project.argvs() if a[:2] == ["pr", "merge"]]


def _opened(project: Rig, script: str = GREEN) -> tuple[CardPublish, str, Forge]:
    """A proven card whose pull request 41 is open and ready."""
    publisher = wire(project, script)
    run_id = project.check()
    _git(project.path, "push", "origin", BRANCH)
    with project.code.store._connection(write=True) as db:
        db.execute(
            "UPDATE card_runs SET landing='waiting',landing_pr=41,landing_project=?",
            (project.code.workspace_id,),
        )
    return publisher, run_id, Forge(project)


def _submitted(project: Rig, script: str = GREEN) -> tuple[CardPublish, str, Forge]:
    """The same card with its merge reserved, as a crash around `gh pr merge` leaves it."""
    publisher, run_id, forge = _opened(project, script)
    landing = publisher._landing
    with project.code.git.original_objects():
        target = landing._prepare(landing._run(run_id), project.code.workspace_id)
        landing._reserve(target, 41)
    return publisher, run_id, forge


def _later(project: Rig) -> None:
    """The time a merge on its way to GitHub may take is over."""
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing_at='2020-01-01T00:00:00.000Z'")


def _row(project: Rig, columns: str) -> tuple[Any, ...]:
    with project.code.store._connection() as db:
        return tuple(db.execute(f"SELECT {columns} FROM card_runs WHERE kind='check'").fetchone())


async def test_a_refused_merge_frees_the_project_and_is_tried_three_times(project: Rig) -> None:
    publisher, run_id, forge = _opened(project)
    forge.refusal = REFUSAL
    for tries in (1, 2, 3, 3, 3):
        assert await publisher.land(run_id) == "merge_refused"
        assert len(forge.merges()) == tries
        assert publisher._landing._in_flight(run_id) is None  # other cards of the project go on
    assert _row(project, "verdict,landing") == ("PROVEN", "merge_refused")
    # The owner allows squash merges and lets it land.
    forge.refusal = ""
    publisher.release_hold(VAULT, run_id, project.head, "merge_refused")
    assert await publisher.land(run_id) == "merged"
    assert len(forge.merges()) == 4


async def test_a_merge_that_never_ran_goes_through_every_check_again(project: Rig) -> None:
    _, run_id, forge = _submitted(project)
    restarted = wire(project, "pass")  # the owner also changed the proof command meanwhile
    assert await restarted.land(run_id) == "merging"
    assert not forge.merges()  # it may still be on its way
    _later(project)
    assert await restarted.land(run_id) == "merged"
    [merge] = forge.merges()
    assert f"--match-head-commit={project.head}" in merge


async def test_a_merge_that_never_runs_ends_with_the_owner(project: Rig) -> None:
    publisher, run_id, forge = _submitted(project)
    forge.refusal = "lost connection"  # nobody can tell what became of it
    results = []
    for _ in range(6):
        _later(project)
        results.append(await publisher.land(run_id))
    assert results[-1] == "merge_refused" and len(forge.merges()) == 2
    assert publisher._landing._in_flight(run_id) is None


@pytest.mark.parametrize("auto", [False, True], ids=["merge-queue", "auto-merge"])
async def test_queued_is_what_github_shows(project: Rig, auto: bool) -> None:
    publisher, run_id, forge = _submitted(project)
    _later(project)
    forge.queued, forge.auto = not auto, auto
    assert await publisher.land(run_id) == "queued"
    assert not forge.merges()
    forge.queued = forge.auto = False  # GitHub dropped it from the queue
    assert await publisher.land(run_id) == "merged"
    assert len(forge.merges()) == 1


async def test_an_unknown_queue_answer_never_submits_again(project: Rig) -> None:
    publisher, run_id, forge = _submitted(project)
    _later(project)
    for answer in (Done(returncode=1), _out({"data": {"repository": None}}), _out([])):
        forge.queue_answer = answer
        assert await publisher.land(run_id) == "merging"
        assert not forge.merges() and publisher.pending(VAULT) == [run_id]
        assert _row(project, "landing_detail")[0] in ("gh_failed", "pr_changed")
    forge.queue_answer = None
    assert await publisher.land(run_id) == "merged"


@pytest.mark.parametrize("change", ["closed", "pushed"])
async def test_a_pull_request_that_cannot_merge_any_more_frees_the_project(
    project: Rig, change: str
) -> None:
    publisher, run_id, forge = _submitted(project)
    forge.pulls[41].update({"state": "CLOSED"} if change == "closed" else {"head": "d" * 40})
    assert await publisher.land(run_id) == "forge"
    assert publisher._landing._in_flight(run_id) is None and not forge.merges()


async def test_the_owners_repair_of_a_red_base_frees_the_project(project: Rig) -> None:
    publisher, run_id, forge = _submitted(project, RED)
    forge.merge(41)
    (project.path / "a.txt").write_text("card work, repaired", encoding="utf8")
    _commit(project.path, "Owner repairs the base")
    _git(project.path, "push", "origin", "HEAD:refs/heads/main")
    assert await publisher.land(run_id) == "reverted"
    assert publisher.pending(VAULT) == [] and not publisher.to_finish(VAULT)
    assert _row(project, "verdict,reasons,landing_detail") == (
        "NOT PROVEN",
        "base_changed",
        "replaced",
    )
    assert not project.pushes and 42 not in forge.pulls


async def test_a_red_base_is_proved_again_with_the_owners_present_command(project: Rig) -> None:
    publisher, run_id, forge = _submitted(project, "raise SystemExit(1)")
    forge.merge(41)
    assert await publisher.land(run_id) == "trunk_red"
    assert await wire(project).land(run_id) == "merged"


async def test_a_hold_follows_the_repository_not_the_spelling_of_its_remote(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher, run_id, forge = _submitted(project)
    forge.merge(41)
    calls = len(project.argvs())
    with monkeypatch.context() as patch:
        patch.setattr(card_landing, "github_repo", lambda _url: ("octo", "another"))
        assert await publisher.land(run_id) == "merging"
        assert _row(project, "landing_detail") == ("remote_changed",)
        assert len(project.argvs()) == calls  # nothing asked about the other repository
    real = card_landing.github_repo

    def respelled(url: str) -> tuple[str, str] | None:
        found = real(url)
        return (found[0].upper(), found[1].title()) if found else None

    monkeypatch.setattr(card_landing, "github_repo", respelled)
    assert await publisher.land(run_id) == "merged"


@pytest.mark.parametrize("off", ["auto_off", "no_proof_command"])
@pytest.mark.parametrize("became", ["merged", "open", "queued", "undone"])
async def test_a_hold_ends_when_automatic_work_is_off(project: Rig, off: str, became: str) -> None:
    publisher, run_id, forge = _submitted(project)
    base = _git(project.bare, "rev-parse", "refs/heads/main").strip()
    _later(project)
    project.gate_code = off
    forge.queued = became == "queued"
    if became in ("merged", "undone"):
        forge.merge(41)
    if became == "undone":
        restored = _git(
            project.path,
            *("-c", "user.name=Test", "-c", "user.email=test@example.com"),
            *("commit-tree", f"{base}^{{tree}}", "-p", project.head, "-m", "restore"),
        ).strip()
        _git(project.path, "push", "origin", f"{restored}:refs/heads/main")
    expected = {"merged": "merged", "open": off, "queued": "queued", "undone": "reverted"}[became]
    assert await publisher.land(run_id) == expected
    assert not project.pushes and not forge.merges() and 42 not in forge.pulls
    assert (publisher._landing._in_flight(run_id) is not None) == (became == "queued")
    if became == "merged":
        with project.code.store._connection() as db:
            [entry] = card_runs.kanban_runs(db, VAULT, (REF,))
            assert not card_proof.proven(db, VAULT, REF, card())
        run = entry["run"]
        assert (run["landing"], run["landing_reason"], run["closing"]) == (
            "merged",
            "base_unproven",
            False,
        )
        assert publisher.pending(VAULT) == publisher.merged(VAULT) == []


async def test_a_crash_as_the_undo_is_sent_submits_it_again(project: Rig) -> None:
    publisher, run_id, forge = _submitted(project, RED)
    forge.merge(41)
    forge.lost = True
    with pytest.raises(ComputerStopped):
        await publisher.land(run_id)
    assert _row(project, "landing,revert_pr") == ("reverting", 42)
    restarted = wire(project, RED)
    assert await restarted.land(run_id) == "reverting"  # it may still be on its way
    _later(project)
    assert await restarted.land(run_id) == "trunk_red"
    assert await restarted.land(run_id) == "reverted"
    assert [a[2] for a in forge.merges()] == ["42", "42"]
    assert len([a for a in project.argvs() if a[:2] == ["pr", "create"]]) == 1


async def test_an_undo_github_refuses_stops_after_three_tries(project: Rig) -> None:
    publisher, run_id, forge = _submitted(project, RED)
    forge.merge(41)
    forge.refusal = REFUSAL
    for _ in range(5):
        assert await publisher.land(run_id) == "trunk_red"
    assert len(forge.merges()) == 3


@pytest.mark.parametrize("green", [True, False])
async def test_the_owners_own_merge_is_proved_and_never_undone(project: Rig, green: bool) -> None:
    publisher, run_id, forge = _opened(project)
    forge.merge(41)
    if not green:
        publisher = wire(project, RED)  # the base without the change would pass
    for _ in range(2):
        assert await publisher.land(run_id) == ("merged" if green else "trunk_red")
    assert 42 not in forge.pulls and not project.pushes and not forge.merges()


async def test_a_proven_card_whose_copy_is_gone_goes_back(project: Rig) -> None:
    publisher, run_id, _forge = _submitted(project)
    _later(project)
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE bot_code_copies SET state='released'")
    assert await publisher.land(run_id) == "sent_back"
    assert _row(project, "reasons") == ("head_changed",)


async def test_a_nested_requirement_file_holds_the_landing(project: Rig) -> None:
    project.head = project.commit("example==1.0", "requirements/prod.txt")
    publisher = wire(project)
    assert await publisher.land(project.check()) == "dependency"
    project.nothing_left()


CHECK_RUN = {"__typename": "CheckRun", "name": "ci"}
RUNNING = {**CHECK_RUN, "status": "IN_PROGRESS", "conclusion": ""}
PASSED = {**CHECK_RUN, "status": "COMPLETED", "conclusion": "SUCCESS"}


@pytest.mark.parametrize(
    "state,checks,expected",
    [
        ("BLOCKED", [RUNNING], "waiting"),
        ("BLOCKED", [PASSED], "forge"),
        ("BEHIND", [PASSED], "sent_back"),
    ],
)
async def test_a_blocked_pull_request_waits_for_its_running_checks(
    project: Rig, state: str, checks: list[dict[str, str]], expected: str
) -> None:
    publisher, run_id, forge = _opened(project)
    forge.pulls[41]["shown"] = {"mergeStateStatus": state, "statusCheckRollup": checks}
    runner = _runner(publisher)
    await runner.settle_landing(run_id)
    assert _landing(project) == expected
    assert (run_id in runner.monitor) == (expected == "waiting")
    assert not forge.merges()


@pytest.mark.parametrize(
    "stderr,refused",
    [
        (REFUSAL, True),
        ("GraphQL: Merge already in progress (mergePullRequest)", False),
        ("GraphQL: Head branch was modified. Review and try again. (mergePullRequest)", True),
        ("X Pull request octo/repo#41 is not mergeable: the base branch policy says no.", True),
        ("HTTP 403: Resource not accessible (https://api.github.com/graphql)", True),
        ("GraphQL: Something went wrong while executing your query. (mergePullRequest)", False),
        ("HTTP 502: Bad gateway", False),
        ("Post https://api.github.com/graphql: EOF", False),
        ("", False),
    ],
)
def test_only_a_plain_no_from_github_is_a_refusal(stderr: str, refused: bool) -> None:
    assert bool(issues._REFUSED.search(stderr)) == refused


@pytest.mark.parametrize(
    "function,trouble,reason",
    [
        ("fetch_base", CodeError("git_failed"), "git_failed"),
        ("fetch_base", CodeError("no_base"), "no_base"),
        ("remote_oid", CodeError("git_unavailable"), "failed"),
        ("prove", OSError("disk full"), "failed"),
    ],
)
async def test_a_base_nobody_could_check_is_not_called_red(
    project: Rig, monkeypatch: pytest.MonkeyPatch, function: str, trouble: Exception, reason: str
) -> None:
    publisher, run_id, forge = _submitted(project)
    forge.merge(41)

    def fail(*_args: Any) -> None:
        raise trouble

    with monkeypatch.context() as patch:
        patch.setattr(card_landing, function, fail)
        for _ in range(2):
            assert await publisher.land(run_id) == "postcheck"
            with project.code.store._connection() as db:
                [entry] = card_runs.kanban_runs(db, VAULT, (REF,))
            assert (entry["run"]["landing"], entry["run"]["landing_reason"]) == (
                "postcheck",
                reason,
            )
            assert publisher._landing._in_flight(run_id) is not None  # the project is still held
    assert not project.pushes and 42 not in forge.pulls
    assert await publisher.land(run_id) == "merged"
    assert _row(project, "landing_detail") == (None,)


async def test_a_command_that_runs_out_of_time_makes_the_base_red(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher, run_id, forge = _submitted(project)
    forge.merge(41)

    def fail(*_args: Any) -> None:
        raise CodeError("check_failed")

    def unread(*_args: Any) -> None:
        raise CodeError("git_failed")

    monkeypatch.setattr(card_landing, "prove", fail)
    assert await publisher.land(run_id) == "trunk_red"
    # What the command said stands until it passes, also when the base cannot be read again.
    monkeypatch.setattr(card_landing, "fetch_base", unread)
    assert await publisher.land(run_id) == "trunk_red"
    assert _row(project, "landing_detail") == ("git_failed",)


def test_a_stored_landing_is_always_one_the_window_knows(project: Rig) -> None:
    landing = wire(project)._landing
    run_id = project.check()
    workspace = project.code.workspace_id
    assert set(card_runs.LANDING_STATES) >= card_landing.LANDING
    assert landing._failed(run_id, workspace, "gh_timeout") == "gh_timeout"
    assert _row(project, "landing") == ("failed",)
    landing._failed(run_id, workspace, "dependency")
    assert _row(project, "landing") == ("dependency",)
    landing._state(run_id, "merging", workspace)
    landing._failed(run_id, workspace, "gh_timeout")
    assert _row(project, "landing,landing_detail") == ("merging", "failed")


async def test_an_undone_merge_goes_back_for_repair_after_its_verifier_was_removed(
    project: Rig,
) -> None:
    publisher, run_id, forge = _submitted(project, RED)
    forge.merge(41)
    with project.code.store._connection(write=True) as db:
        db.execute(
            "UPDATE card_runs SET verdict=NULL,reasons=? WHERE run_id=?",
            (card_runs.REMOVED_PROOF, run_id),
        )
    base = _git(project.path, "rev-parse", f"{project.head}~1^{{tree}}").strip()
    restored = _git(
        project.path,
        *("-c", "user.name=Test", "-c", "user.email=test@example.com"),
        *("commit-tree", base, "-p", project.head, "-m", "restore"),
    ).strip()
    _git(project.path, "push", "origin", f"{restored}:refs/heads/main")
    assert await publisher.land(run_id) == "reverted"
    # The server saw it fail itself. Without a verdict its review key would block every new check.
    assert _row(project, "verdict,reasons,landing") == ("NOT PROVEN", "trunk_red", "reverted")


DEPLOY = "on:\n  push:\n    branches: [main]\n"
JOBS = "jobs:\n  a:\n    runs-on: x\n"


def _with_workflows(
    project: Rig, on: str = DEPLOY
) -> tuple[CardPublish, str, Forge, list[datetime]]:
    """A project whose workflow runs on its main branch only, so its pull requests get no check."""
    project.on_base({".github/workflows/deploy.yml": on + JOBS})
    project.head = _git(project.path, "rev-parse", "HEAD").strip()
    _, run_id, forge = _opened(project)
    clock = [datetime(2026, 12, 5, 12, tzinfo=UTC)]
    return _clocked(project, clock), run_id, forge, clock


def _clocked(project: Rig, clock: list[datetime]) -> CardPublish:
    policy = LandingPolicy((sys.executable, "-c", GREEN), 30, workflows=True)
    return project.build(
        project.area, landing_policy=lambda *_: policy, now=lambda: stamp(clock[0])
    )


async def test_a_project_without_pull_request_checks_lands_after_a_while(project: Rig) -> None:
    publisher, run_id, forge, clock = _with_workflows(project)
    start = clock[0]
    assert await publisher.land(run_id) == "waiting"
    clock[0] = start + timedelta(minutes=9)
    restarted = _clocked(project, clock)  # the time is stored
    assert await restarted.land(run_id) == "waiting" and not forge.merges()
    # GitHub computes again. That is no answer, and the time goes on.
    forge.pulls[41]["shown"] = {"mergeable": "UNKNOWN", "mergeStateStatus": "UNKNOWN"}
    clock[0] = start + timedelta(minutes=11)
    assert await restarted.land(run_id) == "waiting" and not forge.merges()
    forge.pulls[41]["shown"] = {}
    assert await restarted.land(run_id) == "merged"
    assert len(forge.merges()) == 1


@pytest.mark.parametrize("shown", ["check", "blocked"])
async def test_a_check_that_appears_counts_and_starts_the_wait_again(
    project: Rig, shown: str
) -> None:
    publisher, run_id, forge, clock = _with_workflows(project)
    assert await publisher.land(run_id) == "waiting"
    clock[0] += timedelta(minutes=11)
    forge.pulls[41]["shown"] = (
        {"statusCheckRollup": [RUNNING]} if shown == "check" else {"mergeStateStatus": "BLOCKED"}
    )
    assert await publisher.land(run_id) == "waiting"
    forge.pulls[41]["shown"] = {}
    assert await publisher.land(run_id) == "waiting" and not forge.merges()
    clock[0] += timedelta(minutes=11)
    assert await publisher.land(run_id) == "merged"


@pytest.mark.parametrize("late", ["running", "gone"])
async def test_the_checks_count_again_right_before_the_merge(
    project: Rig, monkeypatch: pytest.MonkeyPatch, late: str
) -> None:
    publisher, run_id, forge, clock = _with_workflows(project)
    if late == "running":
        assert await publisher.land(run_id) == "waiting"
        clock[0] += timedelta(minutes=11)
    else:  # a check passed, and then GitHub shows none, for the first time
        forge.pulls[41]["shown"] = {"statusCheckRollup": [PASSED]}
    merge = project.actions.merge

    async def later(*args: Any, **kwargs: Any) -> Any:
        forge.pulls[41]["shown"] = {"statusCheckRollup": [RUNNING] if late == "running" else []}
        return await merge(*args, **kwargs)

    monkeypatch.setattr(project.actions, "merge", later)
    assert await publisher.land(run_id) not in ("merged", "merging")
    assert not forge.merges()


@pytest.mark.parametrize("found", ["listed", "after-submit"])
async def test_a_merge_at_another_commit_is_the_owners_to_close(project: Rig, found: str) -> None:
    publisher, run_id, forge = _opened(project) if found == "listed" else _submitted(project)
    other = project.commit("base work", "x.txt")  # the owner's Update branch on GitHub
    _git(project.path, "push", "origin", f"HEAD:refs/heads/{BRANCH}")
    _git(project.path, "reset", "--hard", project.head)
    forge.pulls[41] |= {"head": other, "state": "MERGED"}
    _git(project.bare, "update-ref", "refs/heads/main", other)
    for _ in range(2):
        assert await publisher.land(run_id) == "merged_other"
    assert _row(project, "landing,verdict") == ("merged_other", "PROVEN")
    assert publisher.pending(VAULT) == publisher.merged(VAULT) == publisher.to_finish(VAULT) == []
    assert publisher._landing._in_flight(run_id) is None  # other cards of the project go on
    assert not project.pushes and not forge.merges() and 42 not in forge.pulls
    with project.code.store._connection() as db:
        assert card_proof.verdict_for(db, VAULT, REF, card()) is None  # no credit, waits stay


async def test_a_merge_already_in_progress_is_not_a_refusal(project: Rig) -> None:
    publisher, run_id, forge = _opened(project)
    forge.refusal = "GraphQL: Merge already in progress (mergePullRequest)"
    assert await publisher.land(run_id) == "merging"
    forge.merge(41)
    assert await publisher.land(run_id) == "merged" and len(forge.merges()) == 1


PULL_CI = "on:\n  pull_request:\n"


@pytest.mark.parametrize(
    "on",
    [
        PULL_CI,
        "on:\n  push:\n    branches: ['**']\n",
        f"on:\n  push:\n    branches: [main, {BRANCH.upper()}]\n",
        "on: [push\n",
    ],
    ids=["pull_request", "glob", "own-branch", "unreadable"],
)
async def test_missing_checks_wait_for_the_owner_unless_none_can_start(
    project: Rig, on: str
) -> None:
    publisher, run_id, forge, clock = _with_workflows(project, on)
    assert await publisher.land(run_id) == "waiting"
    clock[0] += timedelta(minutes=11)
    for _ in range(2):
        assert await publisher.land(run_id) == "no_checks"
    assert not forge.merges()
    assert publisher._landing._in_flight(run_id) is None  # other cards of the project go on
    assert _landing(project) == "no_checks" and publisher.pending(VAULT) == [run_id]


async def test_a_skipped_ci_commit_lands_only_on_the_owners_release(project: Rig) -> None:
    project.on_base({".github/workflows/ci.yml": PULL_CI + JOBS})
    _git(project.path, "commit", "-q", "--amend", "-m", "Fix login [skip ci]")
    project.head = _git(project.path, "rev-parse", "HEAD").strip()
    _, run_id, forge = _opened(project)
    clock = [datetime(2026, 12, 5, 12, tzinfo=UTC)]
    publisher = _clocked(project, clock)
    assert await publisher.land(run_id) == "waiting"
    clock[0] += timedelta(minutes=11)
    assert await publisher.land(run_id) == "no_checks"
    with pytest.raises(CodeError, match="card_changed"):
        publisher.release_hold(VAULT, run_id, "d" * 40, "no_checks")
    publisher.release_hold(VAULT, run_id, project.head, "no_checks")
    # A check that does appear counts, released or not.
    forge.pulls[41]["shown"] = {"statusCheckRollup": [RUNNING]}
    assert await publisher.land(run_id) == "waiting"
    forge.pulls[41]["shown"] = {"mergeStateStatus": "BLOCKED"}
    assert await publisher.land(run_id) == "waiting" and not forge.merges()
    forge.pulls[41]["shown"] = {}
    assert await publisher.land(run_id) == "waiting"  # and the wait starts again
    clock[0] += timedelta(minutes=11)
    assert await publisher.land(run_id) == "merged"
    [merge] = forge.merges()
    assert f"--match-head-commit={project.head}" in merge


async def test_a_check_after_the_hold_is_waited_for_and_can_fail(project: Rig) -> None:
    publisher, run_id, forge, clock = _with_workflows(project, PULL_CI)
    assert await publisher.land(run_id) == "waiting"
    clock[0] += timedelta(minutes=11)
    assert await publisher.land(run_id) == "no_checks"
    forge.pulls[41]["shown"] = {"statusCheckRollup": [RUNNING]}
    assert await publisher.land(run_id) == "waiting"
    failed = {**CHECK_RUN, "status": "COMPLETED", "conclusion": "FAILURE"}
    forge.pulls[41]["shown"] = {"statusCheckRollup": [failed]}
    assert await publisher.land(run_id) == "sent_back" and not forge.merges()


async def test_a_release_ends_with_its_commit(project: Rig) -> None:
    publisher, run_id, forge, clock = _with_workflows(project, PULL_CI)
    assert await publisher.land(run_id) == "waiting"
    clock[0] += timedelta(minutes=11)
    assert await publisher.land(run_id) == "no_checks"
    publisher.release_hold(VAULT, run_id, project.head, "no_checks")
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET verdict='NOT PROVEN' WHERE run_id=?", (run_id,))
    project.head = project.commit("follow-up", "fix.txt")
    _git(project.path, "push", "origin", BRANCH)
    forge.pulls[41]["head"] = project.head
    second = project.check(session_id=NEXT)
    with project.code.store._connection(write=True) as db:
        db.execute(
            "UPDATE card_runs SET landing='waiting',landing_pr=41,landing_project=? WHERE run_id=?",
            (project.code.workspace_id, second),
        )
    assert await publisher.land(second) == "waiting"
    clock[0] += timedelta(minutes=11)
    assert await publisher.land(second) == "no_checks" and not forge.merges()


async def test_the_missing_check_rule_is_asked_again_right_before_the_merge(
    project: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher, run_id, forge, clock = _with_workflows(project, PULL_CI)
    assert await publisher.land(run_id) == "waiting"
    clock[0] += timedelta(minutes=11)
    ready = CardLanding._ready

    def once(self: CardLanding, target: Target, pull: Any) -> None:
        with contextlib.suppress(CodeError):
            ready(self, target, pull)

    monkeypatch.setattr(CardLanding, "_ready", once)
    assert await publisher.land(run_id) == "no_checks" and not forge.merges()


def _merged_at(project: Rig, forge: Forge, head: str) -> None:
    """The owner merged pull request 41 on GitHub while its head was `head`."""
    forge.pulls[41] |= {"head": head, "state": "MERGED"}


def _worked_again(project: Rig, first: str, landing: str, number: int | None) -> str:
    """The first check's landing ended so, and a new commit in the same copy is proven."""
    with project.code.store._connection(write=True) as db:
        db.execute(
            "UPDATE card_runs SET landing=?,landing_pr=? WHERE run_id=?", (landing, number, first)
        )
    project.head = project.commit("more work", "more.txt")
    return project.check(session_id=NEXT)


def _ended(project: Rig, run_id: str) -> tuple[Any, ...]:
    with project.code.store._connection() as db:
        return tuple(
            db.execute(
                "SELECT landing,verdict,landing_detail,restored_oid FROM card_runs WHERE run_id=?",
                (run_id,),
            ).fetchone()
        )


@pytest.mark.parametrize(
    "landing,number",
    [("merged", 41), ("published", 41), ("published", None), ("waiting", 41)],
    ids=["merged", "published", "published-by-an-older-build", "still-open-when-proven"],
)
async def test_a_merge_without_the_proven_commit_never_closes_its_card(
    project: Rig, landing: str, number: int | None
) -> None:
    """Whenever the owner merged it: the new work is in no merge, so it moves to a new branch."""
    publisher, first, forge = _opened(project)
    old = project.head
    second = _worked_again(project, first, landing, number)
    _merged_at(project, forge, old)
    base = _git(project.bare, "rev-parse", "refs/heads/main").strip()
    assert await publisher.land(second) == "reverted"
    assert _ended(project, second) == ("reverted", "NOT PROVEN", "branch_merged", base)
    assert not project.pushes and not forge.merges() and 42 not in forge.pulls
    with project.code.store._connection() as db:
        assert db.execute("SELECT state FROM bot_code_copies").fetchone()[0] == "former"
    assert project.path.is_dir()


@pytest.mark.parametrize("submitted", [False, True])
async def test_a_merge_that_holds_the_proven_commit_is_read_from_github(
    project: Rig, submitted: bool
) -> None:
    """The owner clicked Update branch: only GitHub has the commit the pull request merged at."""
    publisher, run_id, forge = _submitted(project) if submitted else _opened(project)
    tree = _git(project.bare, "rev-parse", f"{project.head}^{{tree}}").strip()
    identity = ("-c", "user.name=Test", "-c", "user.email=test@example.com")
    updated = _git(
        project.bare, *identity, "commit-tree", tree, "-p", project.head, "-m", "Update branch"
    ).strip()
    _merged_at(project, forge, updated)
    # Its commit cannot be read yet. The card stays held and never offers to close.
    held = await publisher.land(run_id)
    assert held == ("merging" if submitted else "git_failed")
    assert _row(project, "landing") == (("merging",) if submitted else ("failed",))
    assert publisher.pending(VAULT) == [run_id]
    _git(project.bare, "update-ref", "refs/pull/41/head", updated)
    assert await publisher.land(run_id) == "merged_other"
    assert publisher.pending(VAULT) == [] and publisher._landing._in_flight(run_id) is None
    assert _row(project, "landing_pr") == (41,)


async def test_a_submitted_merge_of_other_work_goes_back(project: Rig) -> None:
    publisher, run_id, forge = _submitted(project)
    _merged_at(project, forge, _git(project.path, "rev-parse", "HEAD~1").strip())
    assert await publisher.land(run_id) == "reverted"
    assert _ended(project, run_id)[:3] == ("reverted", "NOT PROVEN", "branch_merged")


def _cut_short(project: Rig, forge: Forge) -> str:
    """The pull request merged at an update of the proven commit, and this clone holds that merge
    without the commits before it."""
    tree = _git(project.bare, "rev-parse", f"{project.head}^{{tree}}").strip()
    identity = ("-c", "user.name=Test", "-c", "user.email=test@example.com")
    made = _git(project.bare, *identity, "commit-tree", tree, "-p", project.head, "-m", "Update")
    _git(project.bare, "update-ref", "refs/pull/41/head", made.strip())
    _git(project.path, "fetch", "--depth=1", str(project.bare), "refs/pull/41/head")
    _merged_at(project, forge, made.strip())
    return made.strip()


@pytest.mark.parametrize("off", [None, "auto_off", "published"])
@pytest.mark.parametrize("deepens", [True, False])
async def test_a_shallow_clone_is_deepened_once_and_never_answers_no(
    project: Rig, monkeypatch: pytest.MonkeyPatch, deepens: bool, off: str | None
) -> None:
    publisher, run_id, forge = _opened(project)
    _cut_short(project, forge)
    if off == "published":
        with project.code.store._connection(write=True) as db:
            db.execute("UPDATE card_runs SET landing='published'")
    else:
        project.gate_code = off
    output, fetches = project.code.git.output, []

    def deepen(root: Path, *args: str, **options: Any) -> str:
        if any(arg.startswith("--deepen") for arg in args):
            fetches.append(args)
            if not deepens:
                raise CodeError("git_failed")
        return output(root, *args, **options)

    monkeypatch.setattr(project.code.git, "output", deepen)
    result = await publisher.land(run_id)
    if deepens:
        assert result == "merged_other" and len(fetches) == 1
        return
    held = off or "forge"
    assert result == held
    for _ in range(2):  # the reason stays, and nothing is fetched again
        assert _ended(project, run_id)[:3] == (held, "PROVEN", "shallow_clone")
        publisher._landing._looked.clear()
        assert await publisher.land(run_id) == held
    assert len(fetches) == 1
    with project.code.store._connection() as db:
        shown = card_runs.kanban_runs(db, VAULT, (REF,))
    assert "'landing_reason': 'shallow_clone'" in str(shown)
    # The owner completes the clone.
    _git(project.path, "fetch", "--unshallow", str(project.bare), "refs/pull/41/head")
    publisher._landing._looked.clear()
    assert await publisher.land(run_id) == "merged_other"
    assert _ended(project, run_id)[2] is None


async def test_a_shallow_base_does_not_hide_that_the_work_is_missing(project: Rig) -> None:
    """The clone ends before the proven work began, so what it cannot see does not matter."""
    publisher, first, forge = _opened(project)
    old = project.head
    second = _worked_again(project, first, "merged", 41)
    _merged_at(project, forge, old)
    root = _git(project.path, "rev-list", "--max-parents=0", "HEAD").split()[0]
    shallow = Path(
        _git(project.path, "rev-parse", "--path-format=absolute", "--git-path", "shallow").strip()
    )
    shallow.write_text(root + "\n", encoding="ascii", newline="\n")
    assert await publisher.land(second) == "reverted"


READS = {"pr": {"list", "view"}, "api": {"graphql"}}
GIT_WRITES = {"push", "commit", "commit-tree", "update-ref", "merge", "merge-tree", "worktree"}


def _only_reads(project: Rig, forge: Forge, monkeypatch: pytest.MonkeyPatch) -> None:
    """Any write from here on fails the test: on GitHub, by Git, or the project's own command."""

    def gh(argv: list[str]) -> None:
        assert argv[2] in READS[argv[1]], argv
        forge(argv)

    def refused(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("a pass with landing off acted")

    git = project.code.git.git

    def reads(root: Path, *args: str, **options: Any) -> str:
        assert not GIT_WRITES.intersection(args), args
        return git(root, *args, **options)

    project.run.during = gh
    monkeypatch.setattr(project.code.git, "git", reads)
    monkeypatch.setattr(card_landing, "prove", refused)
    monkeypatch.setattr(card_landing, "revert_squash", refused)
    monkeypatch.setattr(project.integration, "push", refused)


def _looks(project: Rig) -> int:
    return len([a for a in project.argvs() if a[:2] == ["pr", "list"]])


@pytest.mark.parametrize(
    "off", ["auto_off", "no_proof_command", "unguarded", "workflows", "published"]
)
@pytest.mark.parametrize("became", ["contained", "without", "exact", "open", "unread"])
async def test_an_owners_merge_is_recorded_while_landing_is_off(
    project: Rig, monkeypatch: pytest.MonkeyPatch, off: str, became: str
) -> None:
    if off == "workflows":  # the project's workflows were never allowed
        project.on_base({".github/workflows/ci.yml": PULL_CI + JOBS})
        project.head = _git(project.path, "rev-parse", "HEAD").strip()
    publisher, run_id, forge = _opened(project)
    proven = project.head
    if off == "published":
        with project.code.store._connection(write=True) as db:
            db.execute("UPDATE card_runs SET landing='published'")
    elif off != "workflows":
        project.gate_code = off
    if became == "contained":  # Update branch: only GitHub has its commit
        tree = _git(project.bare, "rev-parse", f"{proven}^{{tree}}").strip()
        identity = ("-c", "user.name=Test", "-c", "user.email=test@example.com")
        made = _git(project.bare, *identity, "commit-tree", tree, "-p", proven, "-m", "Update")
        _git(project.bare, "update-ref", "refs/pull/41/head", made.strip())
        _merged_at(project, forge, made.strip())
    elif became == "without":
        _merged_at(project, forge, _git(project.path, "rev-parse", "HEAD~1").strip())
    elif became == "exact":
        _merged_at(project, forge, proven)
    elif became == "unread":
        _merged_at(project, forge, "d" * 40)
    _only_reads(project, forge, monkeypatch)
    assert publisher.pending(VAULT) == [run_id]
    result = await publisher.land(run_id)
    expected = {"contained": "merged_other", "without": "reverted"}.get(became, off)
    assert result == expected and _landing(project) == expected
    assert publisher._landing._in_flight(run_id) is None
    detail = _row(project, "landing_detail")[0]
    assert detail == ("branch_merged" if became == "without" else None)
    # The next passes ask GitHub nothing until the interval is over.
    asked = _looks(project)
    assert asked == 1
    for _ in range(3):
        await publisher.land(run_id)
    assert _looks(project) == asked
    if expected == off:
        publisher._landing._looked = {run_id: time.monotonic() - card_landing.LOOK_S}
        assert publisher.pending(VAULT) == [run_id]
        assert await publisher.land(run_id) == off and _looks(project) == asked + 1


async def test_a_closed_card_is_not_looked_at_again(project: Rig) -> None:
    publisher, run_id, forge = _opened(project)
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing='published'")
    _merged_at(project, forge, _git(project.path, "rev-parse", "HEAD~1").strip())
    note = project.vault / REF
    write(note, note.read_text(encoding="utf-8").replace("status: review", "status: done"))
    assert await publisher.land(run_id) == "published"
    assert _looks(project) == 0 and _row(project, "verdict") == ("PROVEN",)


def _published(project: Rig, context: str | None = None) -> None:
    with project.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET landing='published',landing_context=?", (context,))


async def test_stop_all_also_pauses_the_look(project: Rig) -> None:
    publisher, run_id, forge = _opened(project)
    _published(project)
    _merged_at(project, forge, _git(project.path, "rev-parse", "HEAD~1").strip())
    project.gate_code = "auto_held"
    assert await publisher.land(run_id) == "published"
    assert _looks(project) == 0 and _row(project, "verdict") == ("PROVEN",)
    project.gate_code = None
    assert await publisher.land(run_id) == "reverted"


async def test_a_look_in_another_repository_stores_nothing(project: Rig) -> None:
    publisher, run_id, forge = _opened(project)
    _published(project, "e" * 64)
    _merged_at(project, forge, _git(project.path, "rev-parse", "HEAD~1").strip())
    assert await publisher.land(run_id) == "published"
    assert _looks(project) == 0 and _row(project, "verdict") == ("PROVEN",)
    _published(project, publisher._landing.bound(project.code.workspace_id))
    publisher._landing._looked.clear()
    assert await publisher.land(run_id) == "reverted"


@pytest.mark.parametrize("off", ["auto_off", "published"])
async def test_the_proven_commit_merged_into_another_base_is_not_a_plain_merge(
    project: Rig, off: str
) -> None:
    publisher, run_id, forge = _opened(project)
    if off == "published":
        _published(project)
    else:
        project.gate_code = off
    _merged_at(project, forge, project.head)
    forge.pulls[41]["shown"] = {"baseRefName": "release"}
    assert await publisher.land(run_id) == "merged_other"
    assert _row(project, "landing,landing_pr") == ("merged_other", 41)
