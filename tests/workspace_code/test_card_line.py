"""A code card's Start and Release (`CardLine`): real profile preparation, store, services, vault
reader and Git in synthetic folders. Start claims the task run for a fresh session and makes the
card's one hooks-off copy, with the folder's baseline, or reuses it; every refusal comes before
any write, a failed add ends the claim, and a released copy still on disk refuses. Release
refuses while a card session is live, else releases the copy and nudges the release sweep
(AC-5)."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import sqlite3
import threading
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest

from tests.automation.test_brief import write
from tests.messaging.test_card_run_watch import drained, feed
from tests.profiles.test_bot_memory import rig as rig
from tests.profiles.test_profile_launch import ident
from tests.profiles.test_profile_launch import setup as setup
from tests.workspace_code.test_bot_code_create import BOT_BRANCH, Copies, Live
from tests.workspace_code.test_bot_code_create import copies as copies
from tests.workspace_code.test_code_git import _git, _repo
from tests.workspace_code.test_workspaces_code import trusted
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.app.settings import SettingsError
from viki_agent.automation.kanban import card_key
from viki_agent.code.card_line import (
    MAX_AUTO_CARDS,
    MAX_AUTO_REMEMBERED,
    MAX_PENDING_RELEASES,
    MSG_CARD_CLEANING,
    MSG_CARD_WORKTREE_STUCK,
    CardLine,
    card_auto_approved,
    keyed_session,
)
from viki_agent.code.code_files import CodeError
from viki_agent.messaging import card_claims
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.session import now_iso
from viki_agent.storage import StateError
from viki_agent.vaults.vault import VaultError, VaultService

pytestmark = needs_git

REF = "kanban/Fix login.md"
HANG_S = 30.0  # bounds every wait on a gate


def card_text(status: str = "todo", tags: str = "owner/engineer, project/demo") -> str:
    return (
        f"---\nstatus: {status}\ntags: [{tags}]\n---\n\n# Fix login\n"
        "## Request\nFix login.\n## Done when\n- [ ] Login works.\n"
    )


class Line:
    """The rig's vault with the card `REF` of project `demo` (the trusted folder), and a
    CardLine wired as the server wires it: the rig's BotCode, a real card-run watch, the rig's
    live actors, a recorded release nudge and a fake launch check (`launch`: its code, None when
    the Bot's profile can start a chat; `asked`: the Bots it was asked about)."""

    def __init__(self, copies: Copies, watch: CardRunWatch, notified: list[str]) -> None:
        self.copies = copies
        self.watch = watch
        self.notified = notified
        self.nudges: list[None] = []
        self.interrupted: list[str] = []
        self.at_rest: set[str] = set()  # sessions an interrupt finds no work in
        self.held = False
        self.held_bots: set[str | None] = set()  # the Bots whose own account holds their starts
        self.held_asked: list[tuple[str | None, str | None]] = []
        self.stops = 0  # Stop alls since launch, as Decision counts them
        self.launch: str | None = None
        self.asked: list[str] = []
        self.key = card_key(copies.wid, REF)
        assert copies.store.ensure_project(copies.folder, ["demo"], now_iso()) == "demo"
        self.card()
        self.line = self.wired()
        self.line.bind_hold(self.hold, lambda: self.stops)

        def launch(bot_id: str) -> str | None:
            self.asked.append(bot_id)
            return self.launch

        self.line.bind_launch(launch)

    def hold(self, workspace_id: str | None, bot_id: str | None) -> bool:
        self.held_asked.append((workspace_id, bot_id))
        return self.held or bot_id in self.held_bots

    def wired(self, **changes: Any) -> CardLine:
        """A CardLine wired as the server wires it, its hold not yet bound."""

        async def interrupt(session_id: str) -> bool:
            self.interrupted.append(session_id)
            return session_id not in self.at_rest

        copies = self.copies
        kwargs: dict[str, Any] = {
            "live": lambda session_id: session_id in copies.live,
            "copies_released": lambda: self.nudges.append(None),
            "now": now_iso,
            "settings": copies.launch.settings,
            "interrupt": interrupt,
            **changes,
        }
        return CardLine(
            copies.store, copies.workspaces, VaultService(copies.workspaces), copies.code,
            self.watch, **kwargs,
        )  # fmt: skip

    def card(
        self, status: str = "todo", tags: str = "owner/engineer, project/demo", ref: str = REF
    ) -> None:
        write(self.copies.tmp_path / "vault" / ref, card_text(status, tags))

    def switch(self, on: bool = True, projects: list[str] | None = None) -> None:
        """The card's project lets its Bots work on their own (`bots.auto_projects`), or
        exactly `projects` do."""
        settings = self.copies.launch.settings
        revision = settings.read().document.revision
        if projects is None:
            projects = [self.copies.folder] if on else []
        value = json.dumps(projects)
        settings.patch(ident(), revision, {"bots.auto_projects": value})

    async def start(
        self,
        session_id: str | None = None,
        *,
        bot_id: str | None = None,
        ref: str = REF,
        auto: bool = False,
    ) -> dict[str, Any]:
        if not auto:
            return await self.line.start(
                self.copies.wid, ref, bot_id or self.copies.bot_id, session_id or ident()
            )
        return await self.line.start(
            self.copies.wid, ref, bot_id or self.copies.bot_id, session_id or ident(), auto=True
        )

    async def refused(self, session_id: str | None = None, **kwargs: Any) -> str:
        with pytest.raises(CodeError) as refusal:
            await self.start(session_id, **kwargs)
        return refusal.value.code

    async def checked(
        self, *, bot_id: str | None = None, ref: str = REF, auto: bool = False
    ) -> str | None:
        """The dry run's first refusal, None when Start would claim; it wrote nothing."""
        copies = self.copies
        before = (
            self.state(), self.line.auto_cards(), list(self.notified),
            copies.store.bot_code_baseline(copies.folder),
        )  # fmt: skip
        try:
            await self.line.check(copies.wid, ref, bot_id or copies.bot_id, auto=auto)
        except CodeError as refusal:
            code: str | None = refusal.code
        else:
            code = None
        after = (
            self.state(), self.line.auto_cards(), list(self.notified),
            copies.store.bot_code_baseline(copies.folder),
        )  # fmt: skip
        assert after == before
        return code

    async def unclaim(self, session_id: str) -> bool:
        return await self.line.unclaim(self.copies.wid, REF, session_id)

    async def release(self) -> dict[str, list[str]]:
        return await self.line.release(self.copies.wid, REF)

    def runs(self) -> list[tuple[str, str, str, str]]:
        with self.copies.store._connection() as connection:
            return connection.execute(
                "SELECT run_id,session_id,kind,state FROM card_runs ORDER BY run_id"
            ).fetchall()

    def end_runs(self) -> None:
        self.copies.sql(
            "UPDATE card_runs SET state='ended',ended_at=? WHERE state='live'", now_iso()
        )

    def approvals(self) -> list[tuple[str, str, str]]:
        with self.copies.store._connection() as connection:
            return connection.execute(
                "SELECT workspace_id,card_key,approved_at FROM card_approvals"
            ).fetchall()

    def links(self) -> list[tuple[str, str, str, str]]:
        with self.copies.store._connection() as connection:
            return connection.execute(
                "SELECT worktree_id,vault_id,card_ref,card_key FROM worktree_cards"
            ).fetchall()

    def state(self) -> tuple[Any, ...]:
        """Every claim, copy and link the store holds."""
        return self.runs(), self.copies.rows(), self.copies.bindings(), self.links()


@pytest.fixture
async def line(copies: Copies) -> AsyncIterator[Line]:
    """Wired as the server wires it: the watch hands each card run's end to the line."""
    notified: list[str] = []
    made: list[Line] = []

    async def ended(run_id: str) -> None:
        await made[0].line.run_ended(run_id)

    watch = CardRunWatch(copies.store, notify=notified.append, now=now_iso, after_end=ended)
    made.append(Line(copies, watch, notified))
    yield made[0]
    await watch.close()


async def test_start_makes_the_cards_hooks_off_copy_and_a_second_start_reuses_it(
    copies: Copies, line: Line
) -> None:
    status = _git(copies.repo, "status", "--porcelain")
    session_id = ident()
    started = await line.start(session_id)
    assert set(started) == {"run_id", "worktree_id", "branch", "made"}
    worktree_id = started["worktree_id"]
    assert started["made"] is True and BOT_BRANCH.fullmatch(started["branch"])
    row = copies.store.get_worktree(worktree_id)
    assert row is not None
    assert (row["state"], row["branch"], Path(row["path"])) == (
        "ready", started["branch"], copies.area / worktree_id
    )  # fmt: skip
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]
    assert copies.bindings() == [
        {
            "worktree_id": worktree_id,
            "bot_id": copies.bot_id,
            "session_id": session_id,
            "thread_id": None,
            "state": "bound",
        }
    ]
    assert line.links() == [(worktree_id, copies.wid, REF, line.key)]
    assert line.notified == [copies.wid]
    assert not copies.marker.exists()
    assert _git(copies.repo, "status", "--porcelain") == status
    baseline = copies.store.bot_code_baseline(copies.folder)
    assert baseline is not None
    assert baseline["git_fingerprint"] == copies.git.settings_fingerprint(copies.repo)
    # The Engineer's task thread, prepared after the claim, spawns in that copy.
    copies.prepare(session_id)
    copy = await copies.resolve(session_id)
    assert copy is not None and Path(copy.path).name == worktree_id
    # The run ends; Resume of the stopped card starts again in the same copy.
    line.end_runs()
    line.card("working")
    again = await line.start()
    assert again["made"] is False
    assert (again["worktree_id"], again["branch"]) == (worktree_id, started["branch"])
    assert again["run_id"] != started["run_id"]
    assert len(copies.rows()) == 1 and len(copies.bindings()) == 1 and len(line.links()) == 1


async def test_a_retried_start_of_the_same_session_replays_its_claim(line: Line) -> None:
    session_id = ident()
    started = await line.start(session_id)
    assert await line.start(session_id) == {**started, "made": False}
    assert len(line.runs()) == 1


@pytest.mark.parametrize("grant", ["never_granted", "granted_another_folder"])
async def test_a_bot_with_no_project_starts_a_tagged_card(
    copies: Copies, line: Line, grant: str
) -> None:
    """Bot settings no longer give a Bot a project: any Bot of the vault starts a code card of
    any trusted project, and its copy is of the card's project (AC-1). A Bot once given another
    folder is no different."""
    bot_id, _profile = copies.other_bot(None)
    if grant == "granted_another_folder":
        other = copies.tmp_path / "other"
        other.mkdir()
        copies.grant(bot_id, trusted(copies.workspaces, other))
    session_id = ident()
    started = await line.start(session_id, bot_id=bot_id)
    assert started["made"] is True and BOT_BRANCH.fullmatch(started["branch"])
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]
    row = copies.store.get_worktree(started["worktree_id"])
    assert row is not None and row["workspace_id"] == copies.folder
    found = copies.store.card_copy(copies.wid, line.key)
    assert found is not None
    assert (found["bot_id"], found["session_id"], found["state"]) == (bot_id, session_id, "bound")
    assert line.links() == [(started["worktree_id"], copies.wid, REF, line.key)]


@pytest.mark.parametrize("folder", ["plain", "no_commit"])
async def test_a_card_of_a_project_with_no_repository_or_commit_answers_not_repository(
    copies: Copies, line: Line, folder: str
) -> None:
    """The copy can't be made, so Start answers `not_repository` and its claim ends: no live
    run, copy or link is left (AC-5)."""
    root = copies.tmp_path / "plain"
    if folder == "plain":
        root.mkdir()
    else:
        _repo(root)
    project = trusted(copies.workspaces, root)
    assert copies.store.ensure_project(project, ["plain"], now_iso()) == "plain"
    line.card(tags="owner/engineer, project/plain")
    session_id = ident()
    assert await line.refused(session_id) == "not_repository"
    (run,) = line.runs()
    assert run[1:] == (session_id, "task", "ended")
    assert copies.rows() == [] and copies.bindings() == [] and line.links() == []
    assert line.notified == []


@pytest.mark.parametrize(
    "case",
    [
        "invalid_body",
        "vault_not_ordinary",
        "card_not_found",
        "several_projects",
        "unknown_project",
        "card_changed",
        "unknown_bot",
        "bot_of_another_vault",
        "untrusted",
        "folder_removed",
        "card_held",
        "main_chat",
    ],
)
async def test_each_refusal_leaves_no_claim_copy_or_link(
    copies: Copies, line: Line, case: str
) -> None:
    kwargs: dict[str, Any] = {}
    session_id: str | None = None
    expected = case
    if case == "invalid_body":
        session_id = "not-a-session"
    elif case == "vault_not_ordinary":
        copies.sql(
            "UPDATE workspaces SET policy='existing_readonly' WHERE workspace_id=?", copies.wid
        )
    elif case == "card_not_found":
        kwargs["ref"] = "kanban/Missing.md"
    elif case == "several_projects":
        line.card(tags="project/demo, project/other")
    elif case == "unknown_project":
        line.card(tags="project/other")
    elif case == "card_changed":
        line.card("review")
    elif case == "unknown_bot":
        kwargs["bot_id"] = ident()
        expected = "invalid_input"
    elif case == "bot_of_another_vault":
        kwargs["bot_id"], _profile = copies.other_bot(None)
        copies.sql("UPDATE bots SET workspace_id=? WHERE bot_id=?", ident(), kwargs["bot_id"])
        expected = "invalid_input"
    elif case == "untrusted":
        copies.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", copies.folder)
    elif case == "folder_removed":  # its project row still names it
        copies.sql("UPDATE workspaces SET kind='vault' WHERE workspace_id=?", copies.folder)
        expected = "untrusted"
    elif case == "card_held":
        verifier, stamp = copies.other_bot(copies.folder), now_iso()
        copies.sql(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,NULL,?,?,'check',?,'live',?,NULL)",
            ident(), copies.wid, verifier[0], ident(), line.key, REF, "c" * 64, stamp,
        )  # fmt: skip
    elif case == "main_chat":
        session_id = copies.chat
    # The dry run gives the same first refusal (AC-1); it has no session to refuse.
    checking: dict[str, Any] = {"bot_id": "not-a-bot"} if case == "invalid_body" else kwargs
    assert await line.checked(**checking) == (None if case == "main_chat" else expected)
    before = line.state()
    assert await line.refused(session_id, **kwargs) == expected
    assert line.state() == before
    assert line.notified == []
    assert copies.store.bot_code_baseline(copies.folder) is None


@pytest.mark.parametrize("auto", [False, True])
async def test_a_protected_vault_starts_its_code_card(
    copies: Copies, line: Line, auto: bool
) -> None:
    """The card's copy lives in the work home, so a protected vault is served like an ordinary
    one; only a read-only vault stays out."""
    if auto:
        line.switch()
    copies.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", copies.wid)
    assert await line.checked(auto=auto) is None  # the dry run reads it ready too (AC-2)
    session_id = ident()
    started = await line.start(session_id, auto=auto)
    assert started["made"] is True
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]


@pytest.mark.parametrize("state", ["ended", "live"])
async def test_a_bot_thread_run_is_not_a_start(copies: Copies, line: Line, state: str) -> None:
    """Another Bot's thread turn that named the card (a hand-on) leaves it never started; a
    live one still holds the card."""
    line.switch()
    other, stamp, live = copies.other_bot(copies.folder)[0], now_iso(), state == "live"
    copies.sql(
        "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
        "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
        "(?,?,?,?,?,?,?,'thread',NULL,?,?,?)",
        ident(), copies.wid, other, ident(), ident(), line.key, REF, state, stamp,
        None if live else stamp,
    )  # fmt: skip
    if live:
        assert await line.checked(auto=True) == "card_held"
        before = line.state()
        assert await line.refused(auto=True) == "card_held"
        assert line.state() == before
        return
    assert await line.checked(auto=True) is None  # after a hand-off the dry run is ready (AC-2)
    session_id = ident()
    started = await line.start(session_id, auto=True)
    assert started["made"] is True
    assert [run[1:] for run in line.runs() if run[0] == started["run_id"]] == [
        (session_id, "task", "live")
    ]
    assert len(line.runs()) == 2
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})


@pytest.mark.parametrize("left", [False, True])
async def test_a_failed_add_ends_the_claim(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch, left: bool
) -> None:
    add = copies.worktrees._git_add

    def failing(root: Path, row: Any, hooks: bool) -> None:
        if left:
            add(root, row, hooks)  # the tree is made, then the add reports a failure
        raise RuntimeError("synthetic failure")

    monkeypatch.setattr(copies.worktrees, "_git_add", failing)
    session_id = ident()
    assert await line.refused(session_id) == "failed"
    (run,) = line.runs()
    assert run[1:] == (session_id, "task", "ended")
    assert line.notified == []
    monkeypatch.setattr(copies.worktrees, "_git_add", add)
    if left:
        # The tree stays `kept` and bound, linked to the card: the next Start refuses before
        # it claims anything, rather than make a second copy, and points to Projects.
        (row,) = copies.rows()
        assert row["state"] == "kept"
        before = line.state()
        assert await line.refused() == "card_worktree_stuck"
        assert line.state() == before
        assert MSG_CARD_WORKTREE_STUCK == (
            "This card's worktree couldn't be made. Remove it in Projects, then Start again."
        )
    else:
        assert copies.rows() == [] and copies.bindings() == [] and line.links() == []
        assert (await line.start())["made"] is True


async def test_after_the_owner_removes_a_stuck_tree_the_next_start_makes_a_fresh_copy(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`card_worktree_stuck` tells the owner to remove the tree in Projects, then Start again.
    The removed tree's copy is released and, with no tree left to settle, settled at once, so
    that next Start makes a fresh copy (while a session of the card is live: `card_busy`)."""
    add = copies.worktrees._git_add

    def failing(root: Path, row: Any, hooks: bool) -> None:
        add(root, row, hooks)  # the tree is made, then the add reports a failure
        raise RuntimeError("synthetic failure")

    monkeypatch.setattr(copies.worktrees, "_git_add", failing)
    assert await line.refused() == "failed"
    monkeypatch.setattr(copies.worktrees, "_git_add", add)
    assert await line.refused() == "card_worktree_stuck"
    (stuck,) = copies.rows()
    (bound,) = copies.bindings()
    folder = copies.workspaces.get(copies.folder, kind="code")
    removal = await copies.worktrees.remove(
        stuck["worktree_id"], folder.policy_revision, folder.root.physical_id
    )
    assert removal.outcome == "removed"
    copies.live[bound["session_id"]] = Live()  # the failed Start's chat still runs
    before = line.state()
    assert await line.refused() == "card_busy"
    assert line.state() == before
    del copies.live[bound["session_id"]]
    # The dry run reads the removed tree's copy as no copy, and leaves it bound.
    assert await line.checked() is None
    assert [b["state"] for b in copies.bindings()] == ["bound"]
    session_id = ident()
    started = await line.start(session_id)
    assert started["made"] is True and started["worktree_id"] != stuck["worktree_id"]
    states = {b["worktree_id"]: (b["session_id"], b["state"]) for b in copies.bindings()}
    assert states == {
        stuck["worktree_id"]: (bound["session_id"], "former"),
        started["worktree_id"]: (session_id, "bound"),
    }
    found = copies.store.card_copy(copies.wid, line.key)
    assert found is not None and found["worktree_id"] == started["worktree_id"]
    copies.prepare(session_id)
    copy = await copies.resolve(session_id)
    assert copy is not None and Path(copy.path).name == started["worktree_id"]


async def test_a_reopened_card_whose_released_tree_is_kept_for_its_pr_goes_on_in_it(
    copies: Copies, line: Line
) -> None:
    """Publish opened a draft, Approve released the copy and the release sweep keeps its tree
    while the pull request is open. Review comes back, the owner moves the card back to todo and
    clicks Start: the claim binds that same tree to the new Engineer, on its branch, and the
    card's Verifier reaches it too; the earlier cycle's Engineer no longer does."""
    first_session = ident()
    first = await line.start(first_session)
    line.end_runs()
    line.card("done")  # Approve
    assert await line.release() == {"released": [first["worktree_id"]]}
    line.card("todo")  # reopened after review
    session_id = ident()
    again = await line.start(session_id)
    assert again["made"] is False
    assert (again["worktree_id"], again["branch"]) == (first["worktree_id"], first["branch"])
    found = copies.store.card_copy(copies.wid, line.key)
    assert found is not None
    assert (found["state"], found["session_id"]) == ("bound", session_id)
    assert len(copies.rows()) == 1 and len(line.links()) == 1
    copies.prepare(session_id)
    engineer = await copies.resolve(session_id)
    assert engineer is not None and Path(engineer.path).name == first["worktree_id"]
    line.end_runs()
    verifier = copies.other_bot(copies.folder)
    check = ident()
    stamp = now_iso()
    copies.sql(
        "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
        "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
        "(?,?,?,?,NULL,?,?,'check',?,'ended',?,?)",
        ident(), copies.wid, verifier[0], check, line.key, REF, "c" * 64, stamp, stamp,
    )  # fmt: skip
    copies.prepare(check, bot=verifier)
    assert await copies.resolve(check) == engineer
    assert copies.store.card_copy_for_session(first_session) is None


@pytest.mark.parametrize("case", ["removing", "tree_gone"])
async def test_a_released_copy_whose_tree_is_not_kept_ready_refuses_card_cleaning(
    copies: Copies, line: Line, case: str
) -> None:
    started = await line.start()
    line.end_runs()
    line.card("done")
    assert await line.release() == {"released": [started["worktree_id"]]}
    line.card("todo")
    if case == "removing":
        copies.sql(
            "UPDATE worktrees SET state='removing' WHERE worktree_id=?", started["worktree_id"]
        )
    else:
        _git(
            copies.repo, "worktree", "remove", "--force", str(copies.area / started["worktree_id"])
        )
    before = line.state()
    assert await line.refused() == "card_cleaning"
    assert line.state() == before
    assert MSG_CARD_CLEANING == "This card's earlier worktree is still being cleaned up."


async def test_a_rebind_refused_in_the_claims_write_takes_the_claim_back(
    copies: Copies, line: Line
) -> None:
    """A session of the card goes live between Start's reads and its claim: the re-bind in the
    claim's write refuses `card_busy` and the claim goes with it."""
    first_session = ident()
    started = await line.start(first_session)
    line.end_runs()
    line.card("done")
    assert await line.release() == {"released": [started["worktree_id"]]}
    line.card("todo")
    real = line.line._admit

    def then_live(*args: Any) -> Any:
        found = real(*args)
        copies.live[first_session] = Live()  # the old Engineer's chat is reopened meanwhile
        return found

    line.line._admit = then_live  # type: ignore[method-assign]
    before = line.state()
    assert await line.refused() == "card_busy"
    assert line.state() == before


async def test_a_card_with_only_former_copies_starts_fresh(copies: Copies, line: Line) -> None:
    first = await line.start()
    line.end_runs()
    line.card("done")
    assert await line.release() == {"released": [first["worktree_id"]]}
    assert copies.store.finish_release(first["worktree_id"])  # settled: `former`
    line.card("todo")
    second = await line.start()
    assert second["made"] is True and second["worktree_id"] != first["worktree_id"]
    found = copies.store.card_copy(copies.wid, line.key)
    assert found is not None and found["worktree_id"] == second["worktree_id"]


async def test_a_card_whose_branch_merged_without_its_work_starts_on_a_new_copy(
    copies: Copies, line: Line
) -> None:
    from tests.messaging.test_card_runs import _seed  # it imports this module

    line.switch(on=False)  # landing is off, so the owner starts it again
    first = await line.start()
    line.end_runs()
    with copies.store._connection(write=True) as db:
        run = _seed(
            db,
            workspace_id=copies.wid,
            bot_id=copies.bot_id,
            card_key=line.key,
            ref=REF,
            kind="check",
            review_key="e" * 64,
            state="ended",
            ended_at=now_iso(),
            verdict="NOT PROVEN",
            reasons="base_changed",
            check_worktree_id=first["worktree_id"],
            landing="reverted",
            landing_detail="branch_merged",
            landing_project=copies.folder,
            restored_oid="a" * 40,
        )
        copies.store.retire_reverted_copy(db, run["run_id"], live=lambda _: False)
    line.card("todo")  # Send back
    second = await line.start()
    assert second["made"] is True
    assert second["worktree_id"] != first["worktree_id"] and second["branch"] != first["branch"]


@pytest.mark.parametrize("auto", [False, True])
async def test_a_card_whose_pull_request_merged_elsewhere_gets_a_new_copy(
    copies: Copies, line: Line, auto: bool
) -> None:
    from tests.messaging.test_card_runs import _seed  # it imports this module

    line.switch()
    first = await line.start()
    line.end_runs()
    with copies.store._connection(write=True) as db:
        _seed(
            db,
            workspace_id=copies.wid,
            bot_id=copies.bot_id,
            card_key=line.key,
            ref=REF,
            kind="check",
            review_key="e" * 64,
            state="ended",
            ended_at=now_iso(),
            verdict="PROVEN",
            check_worktree_id=first["worktree_id"],
            landing="merged_other",
        )
    line.card("todo")  # the owner sent it back
    assert await line.checked(auto=False) is None  # the dry run changes nothing
    if auto:
        key = "f" * 64
        second = await line.line.start(
            copies.wid, REF, copies.bot_id, keyed_session(copies.wid, REF, key),
            auto=True, start_key=key,
        )  # fmt: skip
    else:
        second = await line.start()
    assert second["made"] is True
    assert second["worktree_id"] != first["worktree_id"] and second["branch"] != first["branch"]
    old = copies.store.get_worktree(first["worktree_id"])
    assert old is not None and Path(old["path"]).is_dir()  # its files stay


def cards(line: Line, count: int) -> list[str]:
    """`count` more todo code cards of project `demo`, beside `REF`."""
    refs = [f"kanban/Card {n}.md" for n in range(count)]
    for ref in refs:
        line.card(ref=ref)
    return refs


def gated(line: Line, claims: int) -> None:
    """Hold every Start's copy until `claims` claims were tried, so each claim's checks run with
    the other claims' runs already live and before any copy is made."""
    real_claim, real_copy = line.line._claim, line.line._copy
    tried = [0]
    lock = threading.Lock()

    def claim(*args: Any, **kwargs: Any) -> Any:
        try:
            return real_claim(*args, **kwargs)
        finally:
            with lock:
                tried[0] += 1

    async def copy(*args: Any) -> Any:
        async with asyncio.timeout(30):
            while tried[0] < claims:
                await asyncio.sleep(0.01)
        return await real_copy(*args)

    line.line._claim = claim  # type: ignore[method-assign]
    line.line._copy = copy  # type: ignore[method-assign]


async def outcome(line: Line, **kwargs: Any) -> str:
    try:
        await line.start(**kwargs)
    except CodeError as refusal:
        return refusal.code
    return "started"


async def test_auto_start_first_card(copies: Copies, line: Line) -> None:
    line.switch()
    session_id = ident()
    started = await line.start(session_id, auto=True)
    assert line.approvals() == []  # the project switch applies only to the code card
    assert started["made"] is True and BOT_BRANCH.fullmatch(started["branch"])
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]
    assert line.links() == [(started["worktree_id"], copies.wid, REF, line.key)]
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})
    assert line.notified == [copies.wid]


async def test_a_vault_card_waits_for_the_owners_start_then_allows_a_keyed_retry(
    copies: Copies, line: Line
) -> None:
    line.card(tags="owner/engineer")
    assert await line.checked() is None
    assert await line.checked(auto=True) == "auto_unapproved"
    assert await line.refused(auto=True) == "auto_unapproved"
    assert line.approvals() == line.runs() == line.notified == []
    assert not line.line.auto_cards()

    owner = ident()
    await line.start(owner)
    with copies.store._connection() as connection:
        (started,) = connection.execute(
            "SELECT started_at FROM card_runs WHERE session_id=?", (owner,)
        ).fetchone()
    assert line.approvals() == [(copies.wid, line.key, started)]
    line.end_runs()
    await line.start()
    line.end_runs()
    assert line.approvals() == [(copies.wid, line.key, started)]
    assert await line.refused(auto=True) == "card_started"
    copies.sql("UPDATE card_runs SET ended_at=?", "2020-01-01T00:00:00.000Z")
    retry_key = "a" * 64
    retry = keyed_session(copies.wid, REF, retry_key)
    result = await line.line.start(
        copies.wid, REF, copies.bot_id, retry, auto=True, start_key=retry_key, retry=True
    )
    assert (result["run_id"], retry, "task", "live") in line.runs()
    assert line.approvals() == [(copies.wid, line.key, started)]


async def test_a_reply_can_wake_an_approved_card_without_granting_approval(
    copies: Copies, line: Line
) -> None:
    line.card(tags="owner/engineer")
    with pytest.raises(CodeError) as refused:
        await line.line.start(copies.wid, REF, copies.bot_id, ident(), wake=True)
    assert refused.value.code == "auto_unapproved"
    assert not line.runs() and not line.approvals()
    await line.start(ident())
    approvals = line.approvals()
    line.end_runs()
    session = ident()
    result = await line.line.start(copies.wid, REF, copies.bot_id, session, wake=True)
    assert (result["run_id"], session, "task", "live") in line.runs()
    assert line.approvals() == approvals


async def test_owner_claim_and_approval_commit_together(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch
) -> None:
    line.card(tags="owner/engineer")
    with copies.store._connection() as connection:
        (main,) = connection.execute(
            "SELECT chat_session_id FROM bots WHERE bot_id=?", (copies.bot_id,)
        ).fetchone()
    assert await line.refused(main) == "main_chat"
    assert line.approvals() == []
    claim = card_claims.claim_task

    def fail_approval(connection: sqlite3.Connection, **kwargs: Any) -> tuple[str, bool]:
        connection.execute(
            "CREATE TEMP TRIGGER refuse_approval BEFORE INSERT ON card_approvals "
            "BEGIN SELECT RAISE(ABORT, 'write failed'); END"
        )
        return claim(connection, **kwargs)

    monkeypatch.setattr(card_claims, "claim_task", fail_approval)
    assert await line.refused() == "unavailable"
    assert line.runs() == line.approvals() == line.notified == []


async def test_auto_start_checks_the_cards_own_project(copies: Copies, line: Line) -> None:
    """A Bot given no project starts a card by itself only when the card's own project is
    switched on: another project switched on is `auto_off` (AC-2)."""
    bot_id, _profile = copies.other_bot(None)
    other = copies.tmp_path / "other"
    other.mkdir()
    line.switch(projects=[trusted(copies.workspaces, other)])
    before = line.state()
    assert await line.refused(bot_id=bot_id, auto=True) == "auto_off"
    assert line.state() == before
    assert line.line.auto_cards() == frozenset()
    line.switch()
    session_id = ident()
    started = await line.start(session_id, bot_id=bot_id, auto=True)
    assert started["made"] is True
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]
    row = copies.store.get_worktree(started["worktree_id"])
    assert row is not None and row["workspace_id"] == copies.folder
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})


@pytest.mark.parametrize(
    "case",
    [
        "ran_before",
        "routine_before",
        "linked",
        "working",
        "off",
        "read_only",
        "settings_unreadable",
        "settings_unwired",
        "untrusted",
    ],
)
async def test_auto_start_refusals(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    """Each leaves no claim, copy or link, and nothing remembered as started by itself. A
    project no longer trusted is the owner's refusal too (`untrusted`), read first."""
    line.switch()
    expected = {
        "ran_before": "card_started",
        "routine_before": "card_started",
        "linked": "card_started",
        "working": "card_changed",
        "untrusted": "untrusted",
    }
    if case == "ran_before":
        verifier, stamp = copies.other_bot(copies.folder), now_iso()
        copies.sql(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,NULL,?,?,'check',?,'ended',?,?)",
            ident(), copies.wid, verifier[0], ident(), line.key, REF, "c" * 64, stamp, stamp,
        )  # fmt: skip
    elif case == "routine_before":  # a routine run still counts as a start
        routine, stamp = copies.other_bot(copies.folder)[0], now_iso()
        copies.sql(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,NULL,?,?,'routine',NULL,'ended',?,?)",
            ident(), copies.wid, routine, ident(), line.key, REF, stamp, stamp,
        )  # fmt: skip
    elif case == "linked":  # a card link with no run left (an owner's Start, its run gone)
        session_id = ident()
        await line.start(session_id)
        copies.prepare(session_id)  # its chat opened, so the link counts (a given-back one doesn't)
        copies.sql("DELETE FROM card_runs")
        assert len(line.links()) == 1
    elif case == "working":
        line.card("working")
    elif case == "off":
        line.switch(False)
    elif case == "read_only":
        real = copies.launch.settings.read

        def read_only() -> Any:
            found = real()
            document = dataclasses.replace(found.document, read_only=True)
            return dataclasses.replace(found, document=document)

        monkeypatch.setattr(copies.launch.settings, "read", read_only)
    elif case == "settings_unreadable":

        def unreadable() -> Any:
            raise SettingsError("storage_unavailable")

        monkeypatch.setattr(copies.launch.settings, "read", unreadable)
    elif case == "settings_unwired":
        line.line = line.wired(settings=None)
        line.line.bind_hold(lambda *_: False, lambda: 0)
    elif case == "untrusted":  # trust changed outside Project settings: still switched on
        copies.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", copies.folder)
    assert await line.checked(auto=True) == expected.get(case, "auto_off")  # AC-1
    before = line.state()
    assert await line.refused(auto=True) == expected.get(case, "auto_off")
    assert line.state() == before
    assert line.line.auto_cards() == frozenset()


@pytest.mark.parametrize("hold", ["held", "unbound", "failing"])
async def test_auto_start_held(copies: Copies, line: Line, hold: str) -> None:
    """Stop all and the plan pause hold automatic Starts; an unbound or failing hold holds too.
    The owner's Start is never held."""
    line.switch()
    if hold == "held":
        line.held = True
    elif hold == "unbound":
        line.line = line.wired()
    else:

        def failing(*_: object) -> bool:
            raise RuntimeError("synthetic failure")

        line.line.bind_hold(failing, lambda: 0)
    assert await line.checked(auto=True) == "auto_held"  # AC-1
    assert await line.checked() is None
    before = line.state()
    assert await line.refused(auto=True) == "auto_held"
    assert line.state() == before
    assert (await line.start())["made"] is True


async def test_an_auto_start_asks_the_hold_of_the_cards_bot(copies: Copies, line: Line) -> None:
    """The Bot works the card in the vault on its own account, so the hold is asked about the Bot
    and never about the card's project, at the admission and again after the claim."""
    line.switch()
    line.held_bots = {copies.bot_id}
    assert await line.refused(auto=True) == "auto_held"
    line.held_bots = {ident(), None}  # another Bot's account and the vault's
    line.held_asked.clear()
    assert (await line.start(auto=True))["made"] is True
    assert line.held_asked == [(None, copies.bot_id)] * 2


async def test_auto_start_cap(copies: Copies, line: Line) -> None:
    """At most MAX_AUTO_CARDS cards started by themselves have a live run; the owner's Starts
    are not counted, and an ended auto card frees its place."""
    assert MAX_AUTO_CARDS == 2
    line.switch()
    first, second, third, manual = cards(line, 4)
    await line.start(ref=manual)  # the owner's Start: not counted
    one = await line.start(ref=first, auto=True)
    await line.start(ref=second, auto=True)
    assert await line.checked(ref=third, auto=True) == "auto_full"  # AC-1
    assert await line.checked(ref=third) is None  # the owner's Start has no cap
    before = line.state()
    assert await line.refused(ref=third, auto=True) == "auto_full"
    assert line.state() == before
    assert line.line.auto_cards() == frozenset(
        {(copies.wid, card_key(copies.wid, first)), (copies.wid, card_key(copies.wid, second))}
    )
    copies.sql(
        "UPDATE card_runs SET state='ended',ended_at=? WHERE run_id=?", now_iso(), one["run_id"]
    )
    assert (await line.start(ref=third, auto=True))["made"] is True


async def test_auto_start_cap_race(copies: Copies, line: Line) -> None:
    """Three automatic Starts of three cards at once: two start, one is `auto_full` (A1)."""
    line.switch()
    refs = cards(line, 3)
    gated(line, 3)
    results = await asyncio.gather(*(outcome(line, ref=ref, auto=True) for ref in refs))
    assert sorted(results) == ["auto_full", "started", "started"]
    assert len([run for run in line.runs() if run[3] == "live"]) == 2
    assert len(line.line.auto_cards()) == 2


async def test_auto_start_race(copies: Copies, line: Line) -> None:
    """Two automatic Starts of one card at once, by two sessions: one starts."""
    line.switch()
    gated(line, 2)
    results = await asyncio.gather(outcome(line, auto=True), outcome(line, auto=True))
    assert sorted(results) == ["card_started", "started"]
    assert len(line.runs()) == 1 and len(line.links()) == 1


async def test_an_auto_start_replays_only_its_own_live_claim(copies: Copies, line: Line) -> None:
    """A lost answer: the window retries with the same session and gets the same claim and copy
    (A2). Any other session's automatic Start, and the same session's once its run ended, is
    `card_started`."""
    line.switch()
    session_id = ident()
    started = await line.start(session_id, auto=True)
    assert await line.start(session_id, auto=True) == {**started, "made": False}
    assert len(line.runs()) == 1 and len(line.links()) == 1
    before = line.state()
    assert await line.refused(auto=True) == "card_started"
    assert line.state() == before
    line.end_runs()
    before = line.state()
    assert await line.refused(session_id, auto=True) == "card_started"
    assert line.state() == before


async def test_an_auto_start_does_not_replay_an_owners_claim(copies: Copies, line: Line) -> None:
    line.switch()
    session_id = ident()
    await line.start(session_id)
    before = line.state()
    assert await line.refused(session_id, auto=True) == "card_started"
    assert line.state() == before
    assert line.line.auto_cards() == frozenset()


async def test_an_auto_start_replays_its_claim_while_another_auto_card_is_live(
    copies: Copies, line: Line
) -> None:
    """A lost answer at the cap's edge: the card's own live claim is not counted against it."""
    line.switch()
    (other,) = cards(line, 1)
    session_id = ident()
    started = await line.start(session_id, auto=True)
    await line.start(ref=other, auto=True)
    assert await line.start(session_id, auto=True) == {**started, "made": False}
    assert len(line.line.auto_cards()) == 2


@pytest.mark.parametrize("first_done", [False, True])
async def test_a_replay_during_the_first_starts_copy_leaves_that_start_its_claim(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch, first_done: bool
) -> None:
    """The window replays a session (a remount after an unmount abort) while that session's first
    automatic Start still makes the copy: the replay's copy step fails, and while the claim's run
    is live the replay is `card_busy` and takes nothing back, whether the first Start is still
    adding the worktree when the failure is handled or finished just before (`first_done`). The
    first Start's run, link and memory stay, and the next replay gets the claim."""
    line.switch()
    add = copies.worktrees._git_add
    entered, release = threading.Event(), threading.Event()

    def gated_add(root: Path, row: Any, hooks: bool) -> None:
        entered.set()
        assert release.wait(HANG_S)  # held until the test lets the first Start's add finish
        add(root, row, hooks)

    monkeypatch.setattr(copies.worktrees, "_git_add", gated_add)
    real_copy = line.line._copy
    calls = [0]
    session_id = ident()
    first_start = asyncio.ensure_future(line.start(session_id, auto=True))

    async def copy(*args: Any) -> Any:
        calls[0] += 1
        if calls[0] == 1 or not first_done:
            return await real_copy(*args)
        try:
            return await real_copy(*args)
        except CodeError:  # the first Start finishes before this failure is handled
            release.set()
            await asyncio.shield(first_start)
            raise

    line.line._copy = copy  # type: ignore[method-assign]
    async with asyncio.timeout(HANG_S):
        while not entered.is_set():
            await asyncio.sleep(0.01)
    assert await line.refused(session_id, auto=True) == "card_busy"
    release.set()
    first = await first_start
    assert line.runs() == [(first["run_id"], session_id, "task", "live")]
    assert len(line.links()) == 1
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})
    line.line._copy = real_copy  # type: ignore[method-assign]
    assert await line.start(session_id, auto=True) == {**first, "made": False}


async def test_an_auto_start_past_the_memory_bound_keeps_a_live_oldest_card(
    copies: Copies, line: Line
) -> None:
    """The 65th card started by itself drops the oldest remembered card with no live run, not the
    oldest one, whose run is live."""
    line.switch()
    (other,) = cards(line, 1)
    await line.start(auto=True)  # the oldest entry, its run live
    for n in range(MAX_AUTO_REMEMBERED - 1):
        line.line._remember((copies.wid, f"{n:064x}"), ident())
    await line.start(ref=other, auto=True)
    remembered = line.line.auto_cards()
    assert len(remembered) == MAX_AUTO_REMEMBERED
    assert (copies.wid, line.key) in remembered
    assert (copies.wid, f"{0:064x}") not in remembered


@pytest.mark.parametrize("left", [False, True])
async def test_a_failed_auto_start_forgets_the_card(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch, left: bool
) -> None:
    """With no copy and no link, the failed claim's run goes and the card is never-started again,
    so a later automatic Start with a fresh session starts it; a failure that left a linked tree
    keeps its ended run, and the card waits for the owner's Start."""
    line.switch()
    add = copies.worktrees._git_add

    def failing(root: Path, row: Any, hooks: bool) -> None:
        if left:
            add(root, row, hooks)
        raise RuntimeError("synthetic failure")

    monkeypatch.setattr(copies.worktrees, "_git_add", failing)
    assert await line.refused(auto=True) == "failed"
    assert line.line.auto_cards() == frozenset()
    monkeypatch.setattr(copies.worktrees, "_git_add", add)
    if left:
        assert [run[3] for run in line.runs()] == ["ended"] and len(line.links()) == 1
        assert await line.refused(auto=True) == "card_started"
        return
    assert line.runs() == [] and line.links() == []
    session_id = ident()
    started = await line.start(session_id, auto=True)
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]


@pytest.mark.parametrize("moved", ["stop_all", "held"])
async def test_a_hold_that_lands_during_an_auto_starts_copy_stops_it(
    copies: Copies, line: Line, moved: str
) -> None:
    """Stop all (the count moves, even once its cadence is over) or the plan pause lands while the
    copy is made: the claim ends, the card is forgotten and the answer is `auto_held`; the copy
    and its link stay, so the window's replay of that session is `card_started` and the card
    waits for the owner's Start."""
    line.switch()
    real_copy = line.line._copy

    async def copy(*args: Any) -> Any:
        if moved == "stop_all":
            line.stops += 1
        else:
            line.held = True
        return await real_copy(*args)

    line.line._copy = copy  # type: ignore[method-assign]
    session_id = ident()
    assert await line.refused(session_id, auto=True) == "auto_held"
    assert [run[1:] for run in line.runs()] == [(session_id, "task", "ended")]
    assert len(line.links()) == 1
    assert line.line.auto_cards() == frozenset()
    assert line.notified == []
    line.line._copy = real_copy  # type: ignore[method-assign]
    line.held = False
    assert await line.refused(session_id, auto=True) == "card_started"


async def test_a_stop_all_before_an_auto_cards_first_turn_interrupts_that_turn(
    copies: Copies, line: Line
) -> None:
    """Stop all after the 201, before the thread's first turn runs (nothing to interrupt yet):
    that first `turn.started` is interrupted. A card admitted after the Stop all, and any later
    turn, is not."""
    line.switch()
    first, second = cards(line, 2)
    stopped, fresh = ident(), ident()
    await line.start(stopped, ref=first, auto=True)
    line.stops += 1  # Stop all, the card's thread not started yet
    await line.start(fresh, ref=second, auto=True)
    line.interrupted.clear()
    for session_id in (fresh, stopped, stopped):
        line.line.observe(session_id, {"type": "turn.started", "data": {}})
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert line.interrupted == [stopped]


async def test_stop_all_waiting_for_a_completion_cannot_interrupt_the_next_owner_turn(
    copies: Copies, line: Line
) -> None:
    session, command = ident(), ident()
    assert line.line.begin_completion(session, command, line.stops)
    assert line.line.begin_completion(session, command, line.stops)
    assert not line.line.begin_completion(session, ident(), line.stops)
    line.stops += 1
    assert await line.line.stop_auto() == 0
    line.line.observe(session, {"type": "turn.started"})
    line.line.observe(session, {"type": "turn.done"})
    line.line.observe(session, {"type": "turn.started"})
    await asyncio.sleep(0)
    assert not line.interrupted
    line.line.observe(session, {"type": "turn.done"})
    assert line.line.begin_completion(session, ident(), line.stops)
    line.line.end_completion(session, command)
    line.stops += 1
    line.line.observe(session, {"type": "turn.started"})
    await asyncio.sleep(0)
    assert line.interrupted == [session]
    line.line.observe(session, {"type": "session.closed"})
    assert not line.line.completing(session)


async def test_a_stop_all_before_a_checks_first_turn_interrupts_that_turn(
    copies: Copies, line: Line
) -> None:
    """As for a Start: a check or fix session of a card started by itself. One claimed after the
    Stop all, one of a card the owner started and any later turn go on."""
    line.switch()
    (ref,) = cards(line, 1)
    await line.start(ident(), ref=ref, auto=True)
    stopped, fresh, manual = ident(), ident(), ident()
    line.line.note_claim(copies.wid, ref, stopped, 0)
    line.line.note_claim(copies.wid, "kanban/the-owners.md", manual, 0)
    line.stops += 1
    line.line.note_claim(copies.wid, ref, fresh, 1)
    line.interrupted.clear()
    for session_id in (fresh, manual, stopped, stopped):
        line.line.observe(session_id, {"type": "turn.started", "data": {}})
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert line.interrupted == [stopped]


def test_at_most_max_auto_remembered_cards_are_kept_and_a_live_one_is_not_dropped(
    copies: Copies, line: Line
) -> None:
    keys = [(copies.wid, f"{n:064x}") for n in range(MAX_AUTO_REMEMBERED + 2)]
    for key in keys[:MAX_AUTO_REMEMBERED]:
        line.line._remember(key, ident())
    line.line._remember(keys[-2], ident(), {keys[0]})  # the oldest has a live run: kept
    assert line.line.auto_cards() == frozenset([keys[0], *keys[2:-1]])
    line.line._remember(keys[-1], ident(), set(keys))  # every one live: the oldest goes
    assert line.line.auto_cards() == frozenset([*keys[2:]])


async def test_the_owners_start_of_an_auto_card_forgets_it(copies: Copies, line: Line) -> None:
    """Resume by the owner: the card no longer counts as started by itself."""
    line.switch()
    await line.start(auto=True)
    line.end_runs()
    line.card("working")
    await line.start()
    assert line.line.auto_cards() == frozenset()


async def test_stop_auto_interrupts_only_live_auto_cards(
    copies: Copies, line: Line, caplog: pytest.LogCaptureFixture
) -> None:
    line.switch()
    first, second, manual = cards(line, 3)
    one, two = ident(), ident()
    await line.start(one, ref=first, auto=True)
    ended = await line.start(two, ref=second, auto=True)
    await line.start(ref=manual)  # the owner's: not stopped here
    copies.sql(
        "UPDATE card_runs SET state='ended',ended_at=? WHERE run_id=?", now_iso(), ended["run_id"]
    )
    assert await line.line.stop_auto() == 1
    assert line.interrupted == [one]
    assert len(line.line.auto_cards()) == 2
    line.at_rest.add(one)
    assert await line.line.stop_auto() == 0  # asked, and there was nothing to stop

    async def failing(session_id: str) -> bool:
        raise RuntimeError("synthetic failure")

    caplog.set_level(logging.WARNING)
    line.line._interrupt = failing
    assert await line.line.stop_auto() == 0
    assert "RuntimeError" in caplog.text and one not in caplog.text
    line.line._interrupt = None  # not wired: logs, interrupts nothing
    assert await line.line.stop_auto() == 0


async def test_stop_auto_interrupts_the_session_of_the_cards_live_check(
    copies: Copies, line: Line
) -> None:
    """A card started by itself whose task run ended and whose check the window's Verifier
    launcher claimed for a fresh session: Stop all interrupts the Verifier's session, not the
    Engineer's idle task session."""
    line.switch()
    (ref,) = cards(line, 1)
    started = await line.start(ident(), ref=ref, auto=True)
    copies.sql(
        "UPDATE card_runs SET state='ended',ended_at=? WHERE run_id=?", now_iso(), started["run_id"]
    )
    verifier = ident()
    verifier_bot = copies.other_bot(copies.folder)[0]
    with copies.store._connection(write=True) as connection:
        card_claims.claim_run(
            connection, bot_id=verifier_bot, session_id=verifier, ref=ref, kind="check",
            review_key="a" * 64, now=now_iso(),
        )  # fmt: skip
    assert await line.line.stop_auto() == 1
    assert line.interrupted == [verifier]


def test_at_most_max_auto_remembered_cards_are_kept_and_the_oldest_is_dropped(
    copies: Copies, line: Line
) -> None:
    keys = [(copies.wid, f"{n:064x}") for n in range(MAX_AUTO_REMEMBERED + 1)]
    for key in keys:
        line.line._remember(key, ident())
    assert line.line.auto_cards() == frozenset(keys[1:])


async def test_check_and_unclaim_refuse_a_malformed_body(line: Line) -> None:
    wid, bot_id = line.copies.wid, line.copies.bot_id
    for vault_id, ref, other in (
        ("not-a-vault", REF, bot_id),
        (wid, "notes/Fix login.md", bot_id),
        (wid, REF, "not-an-id"),
        (wid, REF, bot_id.upper()),
    ):
        with pytest.raises(CodeError) as refusal:
            await line.line.check(vault_id, ref, other)
        assert refusal.value.code == "invalid_body"
        with pytest.raises(CodeError) as refusal:
            await line.line.unclaim(vault_id, ref, other)
        assert refusal.value.code == "invalid_body"
    assert line.asked == []


@pytest.mark.parametrize("auto", [False, True])
async def test_a_bound_launch_check_refuses_start_before_any_write(
    copies: Copies, line: Line, auto: bool
) -> None:
    """In a protected vault, a Bot whose profile can't start a chat is refused with the launch
    check's code, after the Bot check and before the folder's trust, the automatic rules and any
    claim, copy, link or baseline; the dry run gives the same code. Once the profile can start
    a chat, the card starts (AC-2, AC-3)."""
    copies.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", copies.wid)
    copies.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", copies.folder)
    line.launch = "model_unlisted"  # and, for `auto`, the project is not switched on
    assert await line.checked(auto=auto) == "model_unlisted"
    before = line.state()
    assert await line.refused(auto=auto) == "model_unlisted"
    assert line.state() == before
    assert copies.store.bot_code_baseline(copies.folder) is None
    assert line.notified == [] and line.line.auto_cards() == frozenset()
    assert line.asked == [copies.bot_id, copies.bot_id]
    assert await line.checked(bot_id=ident(), auto=auto) == "invalid_input"
    assert await line.refused(bot_id=ident(), auto=auto) == "invalid_input"
    assert line.asked == [copies.bot_id, copies.bot_id]  # the Bot check comes first
    copies.sql("UPDATE workspaces SET policy='ordinary' WHERE workspace_id=?", copies.folder)
    if auto:
        line.switch()
    line.launch = None  # the owner switched the profile's model
    assert await line.checked(auto=auto) is None
    assert (await line.start(auto=auto))["made"] is True


@pytest.mark.parametrize("case", ["given_back", "given_back_auto"])
async def test_a_given_back_claim_is_not_a_start(copies: Copies, line: Line, case: str) -> None:
    """The window gives back a live claim whose chat didn't open, in a protected vault: its task
    run goes, its copy and link stay and the card is forgotten as started by itself, so the card
    reads never started and the next automatic Start of a fresh session is admitted and reuses
    the copy, which that session reaches (AC-4). A claim the watch already ended is no longer
    given back: `test_unclaim_keeps_an_ended_claim_as_the_cards_start_record`."""
    line.switch()
    copies.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", copies.wid)
    first = ident()
    started = await line.start(first, auto=case == "given_back_auto")
    kept = (copies.rows(), copies.bindings(), line.links())
    assert await line.unclaim(first) is True
    assert line.runs() == []
    assert (copies.rows(), copies.bindings(), line.links()) == kept
    assert line.line.auto_cards() == frozenset()
    assert await line.unclaim(first) is False
    assert await line.checked(auto=True) is None
    session_id = ident()
    again = await line.start(session_id, auto=True)
    assert (again["made"], again["worktree_id"]) == (False, started["worktree_id"])
    assert line.runs() == [(again["run_id"], session_id, "task", "live")]
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})
    assert await line.start(session_id, auto=True) == again
    copies.prepare(session_id)
    copy = await copies.resolve(session_id)
    assert copy is not None and Path(copy.path).name == started["worktree_id"]


async def test_a_prepared_sessions_claim_is_kept_and_still_a_start(
    copies: Copies, line: Line
) -> None:
    """A Start whose chat opened (its session prepared) is not given back: its run stays and
    ends through the watch, so the card still reads started and the owner's Stop sticks. A
    Resume's give-back takes only the Resume's own run (AC-4)."""
    line.switch()
    copies.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", copies.wid)
    first = ident()
    await line.start(first)
    copies.prepare(first)
    before = line.state()
    assert await line.unclaim(first) is False
    assert line.state() == before
    line.end_runs()
    assert await line.checked(auto=True) == "card_started"
    assert await line.refused(auto=True) == "card_started"
    line.card("working")  # the owner's Resume, whose chat doesn't open
    resumed = ident()
    await line.start(resumed)
    assert await line.unclaim(resumed) is True
    assert [run[1:] for run in line.runs()] == [(first, "task", "ended")]
    line.card()
    assert await line.checked(auto=True) == "card_started"
    assert await line.refused(auto=True) == "card_started"


async def test_release_refuses_while_live_then_releases_and_nudges(
    copies: Copies, line: Line
) -> None:
    session_id = ident()
    started = await line.start(session_id)
    worktree_id = started["worktree_id"]
    line.card("done")

    async def busy() -> None:
        with pytest.raises(CodeError) as refusal:
            await line.release()
        assert refusal.value.code == "card_busy"
        assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []

    await busy()  # its claimed run is live
    line.end_runs()
    copies.live[session_id] = Live()  # the run ended, its chat's process still runs
    await busy()
    del copies.live[session_id]
    assert await line.release() == {"released": [worktree_id]}
    assert [b["state"] for b in copies.bindings()] == ["released"]
    assert line.nudges == [None]
    # Nothing bound is left: a second release changes nothing and nudges nothing.
    assert await line.release() == {"released": []}
    assert line.nudges == [None]


@pytest.mark.parametrize("reads", ["todo", "working", "review", "missing"])
async def test_release_refuses_a_card_that_does_not_read_done_or_cancelled(
    copies: Copies, line: Line, reads: str
) -> None:
    """A window misfire can't archive a working card's tree: Release reads the card itself."""
    await line.start()
    line.end_runs()
    if reads == "missing":
        (copies.tmp_path / "vault" / REF).unlink()
    else:
        line.card(reads)
    with pytest.raises(CodeError) as refusal:
        await line.release()
    assert refusal.value.code == ("card_not_found" if reads == "missing" else "card_changed")
    assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []
    assert line.line._pending == {}


async def test_release_refuses_a_malformed_body(line: Line) -> None:
    for vault_id, ref in (("not-a-vault", REF), (line.copies.wid, "notes/Fix login.md")):
        with pytest.raises(CodeError) as refusal:
            await line.line.release(vault_id, ref)
        assert refusal.value.code == "invalid_body"


async def busy_release(line: Line) -> None:
    with pytest.raises(CodeError) as refusal:
        await line.release()
    assert refusal.value.code == "card_busy"


async def test_a_busy_release_is_retried_when_the_watch_ends_the_cards_last_live_run(
    copies: Copies, line: Line
) -> None:
    session_id = ident()
    started = await line.start(session_id)
    line.card("cancelled")
    await busy_release(line)  # Cancel while the Engineer's turn still runs
    assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []
    feed(line.watch, session_id, "turn.started", "turn.done")
    await drained(line.watch)
    assert line.runs() == [(started["run_id"], session_id, "task", "ended")]
    assert [b["state"] for b in copies.bindings()] == ["released"]
    assert line.nudges == [None]
    assert line.line._pending == {}


async def test_a_pending_release_whose_card_is_still_live_after_the_end_stays_pending(
    copies: Copies, line: Line
) -> None:
    session_id = ident()
    started = await line.start(session_id)
    line.card("done")
    await busy_release(line)
    copies.live[session_id] = Live()  # its process outlives the run's end
    feed(line.watch, session_id, "turn.started", "turn.done")
    await drained(line.watch)
    assert line.runs()[0][3] == "ended"
    assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []
    del copies.live[session_id]
    await line.line.run_ended(started["run_id"])  # still pending: the next end releases it
    assert [b["state"] for b in copies.bindings()] == ["released"]
    assert line.nudges == [None]


@pytest.mark.parametrize("reads", ["working", "todo", "missing"])
async def test_a_pending_release_of_a_card_reopened_or_gone_is_dropped_and_keeps_its_copy(
    copies: Copies, line: Line, reads: str
) -> None:
    """The owner Approved the card while the Engineer's turn ran, then reopened it before that
    turn ended: the run's end does not release the copy under the reopened work."""
    session_id = ident()
    await line.start(session_id)
    line.card("done")
    await busy_release(line)
    if reads == "missing":
        (copies.tmp_path / "vault" / REF).unlink()
    else:
        line.card(reads)
    feed(line.watch, session_id, "turn.started", "turn.done")
    await drained(line.watch)
    assert line.runs()[0][3] == "ended"
    assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []
    assert line.line._pending == {}


async def test_at_most_max_pending_releases_wait_and_the_oldest_is_dropped(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch
) -> None:
    refs = [f"kanban/Card {n}.md" for n in range(MAX_PENDING_RELEASES + 1)]
    runs: list[str] = []
    stamp = now_iso()
    for ref in refs:  # each Approved card's ended task run, for the watch's end to name
        write(copies.tmp_path / "vault" / ref, card_text("done"))
        runs.append(ident())
        copies.sql(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,NULL,?,?,'task',NULL,'ended',?,?)",
            runs[-1], copies.wid, copies.bot_id, ident(), card_key(copies.wid, ref), ref, stamp,
            stamp,
        )  # fmt: skip

    def busy(*_args: Any, **_kwargs: Any) -> list[str]:
        raise StateError("card_busy")

    monkeypatch.setattr(copies.store, "release_card", busy)
    for ref in refs:
        with pytest.raises(CodeError):
            await line.line.release(copies.wid, ref)
    asked: list[str] = []

    def released(_vault_id: str, key: str, **_kwargs: Any) -> list[str]:
        asked.append(key)
        return []

    monkeypatch.setattr(copies.store, "release_card", released)
    await line.line.run_ended(runs[0])  # the oldest was dropped
    assert asked == []
    await line.line.run_ended(runs[1])
    await line.line.run_ended(runs[-1])
    assert asked == [card_key(copies.wid, refs[1]), card_key(copies.wid, refs[-1])]


@pytest.mark.parametrize(
    ("status", "released"),
    [
        ("done", True),
        ("cancelled", True),
        ("todo", False),
        ("working", False),
        ("missing", False),
        ("vault_unreadable", False),
    ],
)
async def test_at_launch_a_finished_cards_copy_is_released_and_any_other_stays_bound(
    copies: Copies,
    line: Line,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
    released: bool,
) -> None:
    started = await line.start()
    line.end_runs()
    if status == "missing":
        (copies.tmp_path / "vault" / REF).unlink()
    elif status == "vault_unreadable":

        def unreadable(*_args: Any) -> Any:
            raise VaultError("read_failed")

        monkeypatch.setattr(line.line._reader, "scan", unreadable)
    else:
        line.card(status)
    await line.line.release_finished()
    assert [b["state"] for b in copies.bindings()] == ["released" if released else "bound"]
    assert line.nudges == ([None] if released else [])
    if status in ("missing", "vault_unreadable"):
        code = "card_not_found" if status == "missing" else "vault_unavailable"
        assert code in caplog.text
        for private in (REF, "Fix login", copies.wid, started["worktree_id"]):
            assert private not in caplog.text


@pytest.mark.parametrize(
    ("status", "released"),
    [("done", True), ("cancelled", True), ("todo", False), ("working", False)],
)
async def test_after_a_kanban_change_a_finished_cards_copy_is_released(
    copies: Copies, line: Line, status: str, released: bool
) -> None:
    await line.start()
    line.end_runs()
    line.card(status)
    await line.line.release_finished(copies.wid)
    assert [b["state"] for b in copies.bindings()] == ["released" if released else "bound"]
    assert line.nudges == ([None] if released else [])


async def test_a_kanban_change_in_another_vault_leaves_the_copy_bound(
    copies: Copies, line: Line
) -> None:
    await line.start()
    line.end_runs()
    line.card("done")
    await line.line.release_finished(ident())
    assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []


async def test_a_kanban_change_holds_a_live_cards_release_until_its_run_ends(
    copies: Copies, line: Line
) -> None:
    started = await line.start()
    line.card("done")  # Approved while the Engineer's run is still live
    await line.line.release_finished(copies.wid)
    assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []
    line.end_runs()
    await line.line.run_ended(started["run_id"])
    assert [b["state"] for b in copies.bindings()] == ["released"]
    assert line.nudges == [None]


async def test_a_kanban_change_logs_nothing_for_a_card_it_cannot_read(
    copies: Copies, line: Line, caplog: pytest.LogCaptureFixture
) -> None:
    await line.start()
    line.end_runs()
    (copies.tmp_path / "vault" / REF).unlink()
    await line.line.release_finished(copies.wid)
    assert [b["state"] for b in copies.bindings()] == ["bound"] and line.nudges == []
    assert "card copy kept" not in caplog.text


async def test_auto_start_needs_done_when_before_claim_or_copy(line: Line) -> None:
    line.switch()
    write(line.copies.tmp_path / "vault" / REF, card_text().split("## Done when")[0])
    assert await line.checked(auto=True) == "no_predicate"
    assert await line.refused(auto=True) == "no_predicate"
    assert line.copies.store.card_copy(line.copies.wid, line.key) is None


async def test_landing_requires_switch_and_stop_gate_but_spends_no_plan(line: Line) -> None:
    project = line.copies.folder
    line.switch()
    with pytest.raises(CodeError, match="auto_held"):
        line.line.require_landing(project)
    line.line.bind_hold(lambda *_: True, lambda: line.stops, lambda: line.held)
    with pytest.raises(CodeError, match="auto_held"):
        line.line.require_auto(project, line.copies.bot_id)
    line.line.require_landing(project)
    line.held = True
    with pytest.raises(CodeError, match="auto_held"):
        line.line.require_landing(project)
    line.switch(False)
    with pytest.raises(CodeError, match="auto_held"):  # Stop all comes before the switch
        line.line.require_landing(project)
    line.held = False
    with pytest.raises(CodeError, match="auto_off"):
        line.line.require_landing(project)


async def test_manual_start_allows_review_but_never_enables_landing(
    line: Line, copies: Copies
) -> None:
    line.switch(False)
    await line.start()
    line.end_runs()
    line.card(status="review")
    line.line.bind_hold(lambda *_: line.held, lambda: line.stops, lambda: line.held)
    line.line.admit_review(copies.wid, REF, copies.bot_id)
    with pytest.raises(CodeError, match="auto_off"):
        line.line.require_landing(copies.folder)
    line.held = True
    with pytest.raises(CodeError, match="auto_held"):
        line.line.admit_review(copies.wid, REF, copies.bot_id)
    line.held = False
    copies.sql("UPDATE card_runs SET auto_kind='start' WHERE kind='task'")
    with pytest.raises(CodeError, match="auto_off"):
        line.line.admit_review(copies.wid, REF, copies.bot_id)


async def test_only_the_servers_own_repair_may_follow_a_rollback(
    line: Line, copies: Copies
) -> None:
    """The rolled-back copy is retired, so nothing else of an unapproved card may run: it would
    work in the vault. The repair gets a new copy before it launches."""
    from tests.messaging.test_card_runs import _seed  # it imports this module

    line.switch()
    await line.start()
    line.end_runs()
    line.card(status="review")
    key, other, now = "e" * 64, "f" * 64, now_iso()
    line.line.admit_review(copies.wid, REF, copies.bot_id)
    with copies.store._connection(write=True) as db:
        run = {
            "workspace_id": copies.wid,
            "bot_id": copies.bot_id,
            "card_key": line.key,
            "ref": REF,
            "review_key": key,
        }
        _seed(
            db,
            **run,
            kind="check",
            state="ended",
            ended_at=now,
            started_at=now,
            landing="reverted",
            restored_oid="a" * 40,
        )
        db.execute("UPDATE bot_code_copies SET state='former'")
    line.line.admit_review(copies.wid, REF, copies.bot_id, repair=key)
    for repair in (None, other):
        with pytest.raises(CodeError, match="auto_unapproved"):
            line.line.admit_review(copies.wid, REF, copies.bot_id, repair=repair)

    def approved() -> bool:
        with copies.store._connection() as db:
            return card_auto_approved(db, copies.wid, line.key, copy_at=now)

    assert not approved()
    with copies.store._connection(write=True) as db:
        _seed(db, **run, kind="fix", started_at=now)
    assert not approved()  # the window's own repair makes no copy
    copies.sql("UPDATE card_runs SET auto_kind='fix' WHERE kind='fix'")
    assert approved()


async def test_a_vault_card_missing_both_waits_for_its_first_start_before_its_criteria(
    copies: Copies, line: Line
) -> None:
    path = copies.tmp_path / "vault" / REF
    line.card(tags="owner/engineer")
    write(path, path.read_text(encoding="utf-8").split("## Done when")[0])
    assert await line.checked(auto=True) == "auto_unapproved"
    copies.sql("INSERT INTO card_approvals VALUES (?,?,?)", copies.wid, line.key, now_iso())
    assert await line.checked(auto=True) == "no_predicate"
