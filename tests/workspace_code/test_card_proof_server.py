"""One real server round trip. Only the model and GitHub replies are synthetic."""

from __future__ import annotations

import asyncio
import json
import re
import sys
import uuid
from pathlib import Path

import pytest

from tests.messaging.test_card_run_wiring import HANG_GUARD_S
from tests.persistence.test_storage import _workspace
from tests.persistence.test_storage_bot_code import _insert
from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch_api import AUTH
from tests.workspace_code.test_bot_code_server import Driver, Stack
from tests.workspace_code.test_card_publish import OTHER_CODE
from tests.workspace_code.test_code_git import _commit, _git, _repo, needs_git
from tests.workspace_code.test_issues import REPO, Done, _gh
from tests.workspace_code.test_pulls import FakeRuns, _out, _pr
from tests.workspace_code.test_roots_api import _empty_git_environment  # noqa: F401
from tests.workspace_code.test_worktree_card_server import AUTO_REF, SECOND_REF, AutoStack
from viki_agent import server, storage
from viki_agent.automation.card_runner import CardRunner, dependencies
from viki_agent.automation.kanban import read_kanban
from viki_agent.code import card_landing, issues, pr_actions
from viki_agent.code.code_files import CodeError
from viki_agent.conversations.commands import CommandInput, CommandRecord
from viki_agent.events import ToolDone, ToolRow, ToolStarted, TurnDone, Usage
from viki_agent.messaging import card_proof, card_runs
from viki_agent.messaging.bot_team import SEATS
from viki_agent.profiles.service import ProfileService


@pytest.fixture(autouse=True)
def _patient_store(monkeypatch: pytest.MonkeyPatch) -> None:
    """The app writes the store from its own threads while these tests read and write it on the
    event loop, where the store hardly waits. A loaded machine can hold the write lock for
    longer, which no test here is about."""
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", HANG_GUARD_S)


@needs_git
@pytest.mark.parametrize(
    ("rollback", "dirty"),
    [(False, ""), (True, ""), (False, "claim"), (False, "capture"), (False, "submodule")],
)
async def test_seated_team_proves_then_lands_and_finishes_the_card(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, rollback: bool, dirty: str
) -> None:
    runners: list[CardRunner] = []
    sent: asyncio.Queue[tuple[Driver, str]] = asyncio.Queue()
    original = Driver.send

    class ManualClockRunner(CardRunner):
        def start(self) -> None:
            runners.append(self)

    async def observe(driver: Driver, text: str) -> None:
        await original(driver, text)
        sent.put_nowait((driver, text))

    monkeypatch.setattr(server, "CardRunner", ManualClockRunner)
    monkeypatch.setattr(Driver, "send", observe)
    stack = Stack(tmp_path, denied_roots=lambda: ())
    async with stack.app.router.lifespan_context(stack.app), stack.client:
        [runner] = runners
        auto = AutoStack(stack, [], [])
        vault = stack.workspace_id
        bare = auto.origin()
        auto.reading()
        second = stack.vault / SECOND_REF
        second.write_bytes(second.read_bytes().replace(b"status: todo", b"status: cancelled"))
        card = stack.vault / AUTO_REF
        bots = {}
        for seat, name, profile in SEATS:
            value = document()
            value["identity"]["name"] = name
            ProfileService(stack.store).create(profile, str(uuid.uuid4()), value)
            stack.profiles.append(profile)
            bots[seat] = await stack.bot(profile=len(stack.profiles) - 1)
        assert len(bots) == 7
        settings = stack.settings
        command = [
            sys.executable,
            "-c",
            "from pathlib import Path; assert Path('fix.txt').read_text().strip() == 'fixed'",
        ]
        settings.patch(
            str(uuid.uuid4()),
            settings.read().document.revision,
            {
                "bots.proof_commands": json.dumps(
                    {stack.folder: {"command": command, "timeout_s": 30, "workflows": False}}
                )
            },
        )
        assert not runner.plans(vault)
        auto.switch_on()

        # No real forge request can be made in this test.
        gh = runner.publisher._actions._gh
        replies = FakeRuns()
        monkeypatch.setattr(gh, "_run", replies)
        monkeypatch.setattr(
            gh, "_environ", {"PATH": str(_gh(tmp_path).parent), "HOME": str(tmp_path / "home")}
        )

        def local(url: str) -> tuple[str, str] | None:
            if Path(url) != bare:
                return None
            owner, repo = REPO.split("/")
            return owner, repo

        monkeypatch.setattr(issues, "github_repo", local)
        monkeypatch.setattr(pr_actions, "github_repo", local)
        monkeypatch.setattr(card_landing, "github_repo", local)

        async def next_chat(kind: str) -> tuple[Driver, str]:
            plans = runner.plans(vault)
            assert [(planned.ref, job.kind) for planned, job, _ in plans] == [(AUTO_REF, kind)]
            await runner.tick()
            return await asyncio.wait_for(sent.get(), 30)

        async def end(driver: Driver) -> None:
            driver.emit(TurnDone(status="success", usage=Usage()))
            await auto.ended(driver.launch.session_id)

        engineer, task = await next_chat("start")
        assert AUTO_REF in task and engineer.launch.code_worktree
        folder = Path(engineer.launch.code_worktree)
        (folder / "fix.txt").write_text("fixed\n", encoding="utf8")
        if dirty == "submodule":
            child = _repo(folder / "component")
            (child / "core.txt").write_text("broken", encoding="utf8")
            _commit(child, "baseline")
            (folder / ".gitmodules").write_text(
                '[submodule "component"]\n  path = component\n  url = ../component.git\n',
                encoding="utf8",
            )
        _commit(folder, "repair the redirect")
        if dirty == "claim":
            (folder / "fix.txt").write_text("uncommitted\n", encoding="utf8")
        branch = _git(folder, "branch", "--show-current").strip()
        head = _git(folder, "rev-parse", "HEAD").strip()
        body = (
            card.read_text(encoding="utf8")
            .replace("status: todo", "status: review")
            .replace("[ ]", "[x]")
        )
        body += (
            "  see: fix.txt\n## Handoff\n"
            "- 2026-12-20 · engineer · review · fix.txt · verify redirect · none\n## Check\n"
        )
        card.write_text(body, encoding="utf8")
        await end(engineer)
        verifier, review = await next_chat("check")
        assert "independent Verifier" in review and "fix.txt" in review
        assert verifier.launch.session_id != engineer.launch.session_id
        assert verifier.launch.code_worktree == engineer.launch.code_worktree
        if dirty == "submodule":
            # The enclosing commit stays identical while a nested checkout changes.
            (folder / "component" / "core.txt").write_text("fixed", encoding="utf8")
        elif dirty:
            # A clean finish cannot excuse a dirty start, or the reverse.
            text = "fixed" if dirty == "claim" else "uncommitted"
            (folder / "fix.txt").write_text(text + "\n", encoding="utf8")
        verifier.emit(ToolStarted(block_id="proof", tool="Read", row=ToolRow(head="Read")))
        verifier.emit(ToolDone(block_id="proof", is_error=False, summary="", preview=""))
        body += "1. PROVEN · opened fix.txt · redirect works\nVerdict: PROVEN\n"
        card.write_text(body, encoding="utf8")
        await end(verifier)
        if dirty:
            assert not runner.publisher.pending(vault)
            with stack.store._connection() as db:
                assert db.execute(
                    "SELECT verdict,reasons FROM card_runs WHERE session_id=?",
                    (verifier.launch.session_id,),
                ).fetchone() == ("NOT PROVEN", "head_changed")
                assert not card_proof.proven(db, vault, AUTO_REF, body)
            assert [action.kind for _, action, _ in runner.plans(vault)] == ["fix"]
            return
        [run_id] = runner.publisher.pending(vault)
        with stack.store._connection() as db:
            assert tuple(
                db.execute(
                    "SELECT bot_id,verdict,head_oid FROM card_runs WHERE run_id=?", (run_id,)
                ).fetchone()
            ) == (bots["verifier"]["bot_id"], "PROVEN", head)
            assert not card_proof.proven(db, vault, AUTO_REF, body)

        if rollback:
            # The landing suite proves the revert itself. Recreate its exact
            # history without changing the project checkout or deleting the old copy.
            old = folder
            restored = _git(
                folder, "commit-tree", "HEAD~1^{tree}", "-p", head, "-m", "Restore last good tree"
            ).strip()
            _git(folder, "push", "origin", f"{restored}:refs/heads/main")
            with stack.store._connection(write=True) as db:
                db.execute(
                    "UPDATE card_runs SET landing_project=?,landing='reverting',landing_pr=40 "
                    "WHERE run_id=?",
                    (stack.folder, run_id),
                )
            assert runner.publisher._landing._reverted(run_id, restored) == "reverted"
            # Started by hand, with the switch off now: the repair waits, unclaimed.
            with stack.store._connection(write=True) as db:
                [own] = db.execute("SELECT auto_kind FROM card_runs WHERE kind='task'").fetchall()
                db.execute("UPDATE card_runs SET auto_kind=NULL WHERE kind='task'")
                review = db.execute(
                    "SELECT review_key FROM card_runs WHERE run_id=?", (run_id,)
                ).fetchone()[0]
            [late] = runner.plans(vault)
            settings.patch(
                str(uuid.uuid4()),
                settings.read().document.revision,
                {"bots.auto_projects": "[]"},
            )
            assert runner.plans(vault) == []
            await runner.tick()
            engineer_id = bots["engineer"]["bot_id"]
            with pytest.raises(CodeError, match="auto_off"):
                runner.line.admit_review(vault, AUTO_REF, engineer_id, repair=review)
            with pytest.raises(CodeError, match="auto_off"):  # planned before the switch
                await runner.dispatch(vault, *late, runner.stops())
            with stack.store._connection(write=True) as db:
                assert not db.execute("SELECT 1 FROM card_runs WHERE kind='fix'").fetchone()
                db.execute("UPDATE card_runs SET auto_kind=? WHERE kind='task'", tuple(own))
            auto.switch_on()
            repair, prompt = await next_chat("fix")
            assert head in prompt and "rolled back" in prompt
            assert repair.launch.code_worktree
            folder = Path(repair.launch.code_worktree)
            assert old != folder and (old / "fix.txt").is_file()
            assert not (folder / "fix.txt").exists()
            assert _git(folder, "rev-parse", "HEAD").strip() == restored
            assert _git(old, "rev-parse", "HEAD").strip() == head
            assert _git(folder, "branch", "--show-current").strip() != branch
            (folder / "fix.txt").write_text("fixed\n", encoding="utf8")
            _commit(folder, "repair on the restored base")
            branch = _git(folder, "branch", "--show-current").strip()
            head = _git(folder, "rev-parse", "HEAD").strip()
            body = (
                body.split("## Check")[0].replace(
                    "## Handoff\n",
                    "## Handoff\n- 2026-12-20 · engineer · review · fix.txt · retry · none\n",
                )
                + "## Check\n"
            )
            card.write_text(body, encoding="utf8")
            await end(repair)
            second_review, _ = await next_chat("check")
            assert second_review.launch.session_id != verifier.launch.session_id
            assert second_review.launch.code_worktree == repair.launch.code_worktree
            second_review.emit(ToolStarted(block_id="proof", tool="Read", row=ToolRow(head="Read")))
            second_review.emit(ToolDone(block_id="proof", is_error=False, summary="", preview=""))
            body += "1. PROVEN · opened fix.txt · repaired redirect works\nVerdict: PROVEN\n"
            card.write_text(body, encoding="utf8")
            await end(second_review)
            [run_id] = runner.publisher.pending(vault)

        pull = _pr(41, headRefName=branch, headRefOid=head, reviewDecision="")
        draft, opened = _out([{**pull, "isDraft": True}]), _out([pull])
        replies.answers = [
            _out([]),
            _out([]),
            _out([]),
            Done(stdout=f"https://github.com/{REPO}/pull/41\n"),
            draft,
            draft,
            Done(),
            opened,
            opened,
            Done(),
            _out([{**pull, "state": "MERGED"}]),
            _out(
                {
                    "state": "MERGED",
                    "headRefName": branch,
                    "baseRefName": "main",
                    "headRefOid": head,
                    "isCrossRepository": False,
                    "mergeCommit": {"oid": head},
                }
            ),
        ]

        def squash(argv: list[str]) -> None:
            if argv[1:3] == ["pr", "merge"]:
                assert f"--match-head-commit={head}" in argv
                assert "--squash" in argv
                _git(bare, "update-ref", "refs/heads/main", head)

        replies.during = squash
        await runner.settle_landing(run_id)
        [entry] = (await stack.client.get("/api/v2/bots", headers=AUTH)).json()["kanban_runs"]
        assert entry["run"]["landing"] == "merged" and entry["run"]["landing_pr"] == 41
        assert runner.publisher.to_finish(vault) == [(run_id, AUTO_REF, 41)]

        # Switching the project off after a merge stops even a queued message.
        enabled = settings.read().effective["bots.auto_projects"]
        settings.patch(
            str(uuid.uuid4()), settings.read().document.revision, {"bots.auto_projects": "[]"}
        )
        assert not await runner.finish(vault, run_id, AUTO_REF, 41)
        await runner.tick()
        assert sent.empty() and runner.publisher.to_finish(vault)
        settings.patch(
            str(uuid.uuid4()), settings.read().document.revision, {"bots.auto_projects": enabled}
        )

        # The same task text on a different registered project cannot inherit this
        # merge. Refuse even a completion that the server planned before the retag.
        with stack.store._connection(write=True) as db:
            _insert(db, "workspaces", _workspace(OTHER_CODE, kind="code"))
        stack.store.ensure_project(OTHER_CODE, ["other"], "2026-12-20T00:00:00.000Z")
        changed = re.sub(r"project/[\w-]+", "project/other", body)
        assert body != changed
        card.write_text(changed, encoding="utf8")
        assert not runner.publisher.to_finish(vault)
        listing = read_kanban(runner.reader, vault, runner.reader.scan(vault))
        cards = {c.ref: c for c in listing.cards}
        waits = f"---\nwaits: [[{Path(AUTO_REF).stem}]]\n---\n"
        with stack.store._connection() as db:
            assert not card_proof.proven(db, vault, AUTO_REF, changed)
            assert dependencies(db, runner.reader, vault, waits, cards) == "waiting"
        assert not await runner.finish(vault, run_id, AUTO_REF, 41)
        assert sent.empty()
        card.write_text(body, encoding="utf8")
        with stack.store._connection() as db:
            assert dependencies(db, runner.reader, vault, waits, cards) == "met"

        # A retag can also happen after saving the prompt, while waiting for
        # the command queue. Do not send, charge a turn or leave text behind.
        lookup = runner.commands.service.lookup

        def during_lookup(value: CommandInput) -> CommandRecord | None:
            if value.command_id == card_runs.completion_id(run_id):
                card.write_text(changed, encoding="utf8")
            return lookup(value)

        with monkeypatch.context() as patch:
            patch.setattr(runner.commands.service, "lookup", during_lookup)
            assert not await runner.finish(vault, run_id, AUTO_REF, 41)
        assert card.read_text(encoding="utf8") == changed
        assert not runner.drafts.get(bots["engineer"]["chat_session_id"]).text
        assert sent.empty()
        card.write_text(body, encoding="utf8")
        assert runner.publisher.to_finish(vault)

        def daily(limit: int) -> None:
            settings.patch(
                str(uuid.uuid4()), settings.read().document.revision, {"bots.daily_runs": limit}
            )

        used = 4 if rollback else 2
        daily(used)
        await runner.tick()
        assert sent.empty() and runner.publisher.to_finish(vault)
        daily(used + 1)
        await runner.tick()
        author, finish = await asyncio.wait_for(sent.get(), 30)
        assert author.launch.session_id == bots["engineer"]["chat_session_id"]
        assert "merged PR #41" in finish and AUTO_REF in finish
        assert not runner.drafts.get(author.launch.session_id).text
        assert not runner._may_work(vault)
        assert not runner.publisher.to_finish(vault)
        with stack.store._connection(write=True) as db:
            db.execute("UPDATE card_runs SET completion_at=NULL WHERE run_id=?", (run_id,))
        # A restart can lose the stamp but the outbox charge still blocks
        # another turn, even if an unrelated card would be chosen first.
        assert not runner._may_work(vault)
        daily(used + 2)
        assert runner._may_work(vault)
        await runner.tick()
        assert sent.empty() and not runner.publisher.to_finish(vault)
        closed = body.replace("status: review", "status: done").replace(
            "## Handoff\n",
            "## Handoff\n- 2026-12-20 · engineer · done · this card · merged PR #41 · none\n",
        )
        card.write_text(closed, encoding="utf8")
        author.emit(TurnDone(status="success", usage=Usage()))
        with stack.store._connection() as db:
            assert card_proof.proven(db, vault, AUTO_REF, closed)
        await runner.tick()
        assert sent.empty() and not runner.publisher.to_finish(vault)
        assert _git(bare, "rev-parse", "main").strip() == head
        assert not stack.marker.exists()
