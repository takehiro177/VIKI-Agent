"""A code card's Start and Release (`CardLine`): real profile preparation, store, services, vault
reader and Git in synthetic folders. Start claims the task run for a fresh session and makes the
card's one hooks-off copy, with the folder's baseline, or reuses it; every refusal comes before
any write, a failed add ends the claim, and a released copy still on disk refuses. Release
refuses while a card session is live, else releases the copy and nudges the release sweep
(AC-5)."""

from __future__ import annotations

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
from tests.workspace_code.test_code_git import _git
from tests.workspace_code.test_workspaces_code import trusted
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.automation.kanban import card_key
from viki_agent.code.card_line import (
    MAX_PENDING_RELEASES,
    MSG_CARD_CLEANING,
    MSG_CARD_WORKTREE_STUCK,
    CardLine,
)
from viki_agent.code.code_files import CodeError
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.session import now_iso
from viki_agent.storage import StateError
from viki_agent.vaults.vault import VaultError, VaultService

pytestmark = needs_git

REF = "kanban/Fix login.md"


def card_text(status: str = "todo", tags: str = "owner/engineer, project/demo") -> str:
    return f"---\nstatus: {status}\ntags: [{tags}]\n---\n\n# Fix login\n"


class Line:
    """The rig's vault with the card `REF` of project `demo` (the granted folder), and a
    CardLine wired as the server wires it: the rig's BotCode, a real card-run watch, the rig's
    live actors and a recorded release nudge."""

    def __init__(self, copies: Copies, watch: CardRunWatch, notified: list[str]) -> None:
        self.copies = copies
        self.watch = watch
        self.notified = notified
        self.nudges: list[None] = []
        self.key = card_key(copies.wid, REF)
        assert copies.store.ensure_project(copies.folder, ["demo"], now_iso()) == "demo"
        self.card()
        self.line = CardLine(
            copies.store, copies.workspaces, VaultService(copies.workspaces), copies.code, watch,
            live=lambda session_id: session_id in copies.live,
            copies_released=lambda: self.nudges.append(None), now=now_iso,
        )  # fmt: skip

    def card(self, status: str = "todo", tags: str = "owner/engineer, project/demo") -> None:
        write(self.copies.tmp_path / "vault" / REF, card_text(status, tags))

    async def start(
        self, session_id: str | None = None, *, bot_id: str | None = None, ref: str = REF
    ) -> dict[str, Any]:
        return await self.line.start(
            self.copies.wid, ref, bot_id or self.copies.bot_id, session_id or ident()
        )

    async def refused(self, session_id: str | None = None, **kwargs: Any) -> str:
        with pytest.raises(CodeError) as refusal:
            await self.start(session_id, **kwargs)
        return refusal.value.code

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


# --- Start ---------------------------------------------------------------------------------------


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
    assert line.notified == [copies.wid]  # the watch took the claimed run
    # Hooks off, the original folder untouched, the folder's baseline recorded.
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


@pytest.mark.parametrize(
    "case",
    [
        "invalid_body",
        "vault_not_ordinary",
        "card_not_found",
        "not_code_card",
        "several_projects",
        "unknown_project",
        "card_changed",
        "not_granted",
        "granted_another_folder",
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
    elif case == "not_code_card":
        line.card(tags="owner/engineer")
    elif case == "several_projects":
        line.card(tags="project/demo, project/other")
    elif case == "unknown_project":
        line.card(tags="project/other")
    elif case == "card_changed":
        line.card("review")
    elif case == "not_granted":
        copies.grant(copies.bot_id, None)
    elif case == "granted_another_folder":
        other = copies.tmp_path / "other"
        other.mkdir()
        copies.grant(copies.bot_id, trusted(copies.workspaces, other))
        expected = "not_granted"
    elif case == "card_held":
        checker, stamp = copies.other_bot(copies.folder), now_iso()
        copies.sql(
            "INSERT INTO card_runs VALUES (?,?,?,?,NULL,?,?,'check',?,'live',?,NULL)",
            ident(), copies.wid, checker[0], ident(), line.key, REF, "c" * 64, stamp,
        )  # fmt: skip
    elif case == "main_chat":
        session_id = copies.chat
    before = line.state()
    assert await line.refused(session_id, **kwargs) == expected
    assert line.state() == before
    assert line.notified == []
    assert copies.store.bot_code_baseline(copies.folder) is None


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
    assert run[1:] == (session_id, "task", "ended")  # no live run is left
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
        assert (await line.start())["made"] is True  # the card is not held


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
    card's Checker reaches it too; the earlier cycle's Engineer no longer does."""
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
    checker = copies.other_bot(copies.folder)
    check = ident()
    stamp = now_iso()
    copies.sql(
        "INSERT INTO card_runs VALUES (?,?,?,?,NULL,?,?,'check',?,'ended',?,?)",
        ident(), copies.wid, checker[0], check, line.key, REF, "c" * 64, stamp, stamp,
    )  # fmt: skip
    copies.prepare(check, bot=checker)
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


# --- Release -------------------------------------------------------------------------------------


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
    feed(line.watch, session_id, "turn.started", "turn.done")  # the turn ends quiet
    await drained(line.watch)
    assert line.runs() == [(started["run_id"], session_id, "task", "ended")]
    assert [b["state"] for b in copies.bindings()] == ["released"]
    assert line.nudges == [None]
    assert line.line._pending == {}  # the success cleared it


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
    assert line.line._pending == {}  # dropped: a later end releases nothing either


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
            "INSERT INTO card_runs VALUES (?,?,?,?,NULL,?,?,'task',NULL,'ended',?,?)",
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
    line.end_runs()  # the launch's reconcile has ended every run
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
