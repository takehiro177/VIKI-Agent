"""Landing on a local bare repository. All forge responses are synthetic."""

from __future__ import annotations

import sys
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
from viki_agent.code import card_landing, card_revert
from viki_agent.code.card_publish import CardPublish
from viki_agent.code.code_files import CodeError
from viki_agent.code.proof_command import LandingPolicy, holds
from viki_agent.messaging import card_proof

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
        assert await publisher.land(run_id) == "trunk_red"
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
    project.answer(_out({**response, "headRefOid": "d" * 40}))
    await restarted.land(run_id)
    assert restarted.pending(VAULT) == [run_id]
    project.answer(_out({**response, "state": "OPEN", "mergeCommit": None}))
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
    [("prior", "reverted"), ("untouched", "merged"), ("replaced", "trunk_red")],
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
            assert db.execute(
                "SELECT verdict,restored_oid FROM card_runs WHERE run_id=?", (run,)
            ).fetchone() == ("NOT PROVEN", tip)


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
    assert project.publisher.pending(VAULT) == []
    assert await project.publisher.land(run_id) == "published"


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
