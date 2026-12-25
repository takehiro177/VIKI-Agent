"""A Kanban card's worktree at spawn (`BotCode.make_card`, `resolve`): real profile preparation,
store, services and Git in synthetic folders. Start makes the card's one hooks-off copy of the
card's project folder, bound to its session and linked to the card in the same write; the card's
task, check and fix sessions all reach that one path, whichever Bot of the vault runs them, and
never make a second copy. A session refuses when the folder is no longer trusted, when another
session of the card has a live process, or when the copy was released, settled or is not ready.
Sessions with no card link get no copy but keep one made before, and a card session's launch is an
ordinary Bot copy's launch: the same single `--add-dir` (AC-5, AC-6)."""

from __future__ import annotations

import asyncio
import threading
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import service_at
from tests.conversations.test_session import HANG_GUARD_S, GatedDriver
from tests.profiles.test_bot_code_provenance import main_bot
from tests.profiles.test_bot_memory import rig as rig
from tests.profiles.test_profile_document import document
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
from viki_agent import events
from viki_agent.automation.kanban import card_key
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.code.bot_code import (
    MSG_CARD_BUSY,
    MSG_NOT_REPOSITORY,
    MSG_UNAVAILABLE,
    MSG_UNTRUSTED,
    BotCode,
)
from viki_agent.drivers.base import StartError, StartFacts
from viki_agent.drivers.claude.control import Launch, build_argv
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.events import CodeCopy
from viki_agent.messaging import card_runs
from viki_agent.messaging.bot_threads import BotThreadService
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.session import SessionManager, now_iso
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError, WorktreeCardRow

pytestmark = needs_git

REF = "kanban/Fix login.md"


class Card:
    """The card `REF` of the rig's vault, its Engineer (the rig's Bot) and a Verifier once given
    the same folder in Bot settings, which no longer counts."""

    def __init__(self, copies: Copies) -> None:
        self.copies = copies
        self.key = card_key(copies.wid, REF)
        self.row = WorktreeCardRow(vault_id=copies.wid, card_ref=REF, card_key=self.key)
        self.engineer = (copies.bot_id, copies.pid)
        self.verifier = copies.other_bot(copies.folder)

    def run(
        self,
        kind: str,
        bot: tuple[str, str],
        *,
        live: bool = False,
        prepared: tuple[str, str, str] | None = None,
    ) -> str:
        """A fresh session claimed for a `kind` run of the card, then prepared as `bot`, or as
        the (Bot, profile, vault) `prepared` when given, as the window claims a task, check or
        fix run before its thread starts."""
        session_id = ident()
        review = uuid.uuid4().hex * 2 if kind in {"check", "fix"} else None
        stamp = now_iso()
        self.copies.sql(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,NULL,?,?,?,?,?,?,?)",
            ident(), self.copies.wid, bot[0], session_id, self.key, REF, kind, review,
            "live" if live else "ended", stamp, None if live else stamp,
        )  # fmt: skip
        if prepared is None:
            return self.copies.prepare(session_id, bot=bot)
        bot_id, profile_id, vault_id = prepared
        self.copies.launch.prepare(
            profile_id, ident(), session_id, 1, vault_id, bot_id, launch_origin="interactive"
        )
        return session_id

    async def start(self) -> tuple[str, CodeCopy]:
        """Start: the task run's session, its claim live while the card's copy is made for it
        (`CardLine.start` claims, then makes), the run's end, then its first spawn."""
        session_id = self.run("task", self.engineer, live=True)
        made = await self.copies.code.make_card(
            self.copies.bot_id, session_id, self.row, self.copies.folder
        )
        assert made is not None
        ended = now_iso()
        self.copies.sql(
            "UPDATE card_runs SET state='ended',ended_at=? WHERE session_id=?", ended, session_id
        )
        copy = await self.copies.resolve(session_id)
        assert copy is not None and Path(copy.path).name == made["worktree_id"]
        return session_id, copy

    def links(self) -> list[tuple[str, str, str, str]]:
        with self.copies.store._connection() as connection:
            return connection.execute(
                "SELECT worktree_id,vault_id,card_ref,card_key FROM worktree_cards"
            ).fetchall()


@pytest.fixture
def card(copies: Copies) -> Card:
    return Card(copies)


# --- Start, check and fix share one path -----------------------------------------------------


async def test_start_makes_the_cards_one_hooks_off_copy_linked_in_the_same_write(
    copies: Copies, card: Card
) -> None:
    status = _git(copies.repo, "status", "--porcelain")
    start, copy = await card.start()
    worktree_id = Path(copy.path).name
    assert BOT_BRANCH.fullmatch(copy.branch) and Path(copy.path).parent == copies.area
    made = copies.copy_of(copy)
    assert made["state"] == "ready"
    assert made["binding"] == {
        **made["binding"],
        "bot_id": copies.bot_id,
        "session_id": start,
        "thread_id": None,
        "state": "bound",
    }
    assert card.links() == [(worktree_id, copies.wid, REF, card.key)]
    assert copies.store.card_copy(copies.wid, card.key) == made["binding"]
    # Hooks off, the original folder untouched, the folder's baseline recorded.
    assert not copies.marker.exists()
    assert _git(copies.repo, "status", "--porcelain") == status
    baseline = copies.store.bot_code_baseline(copies.folder)
    assert baseline is not None
    assert baseline["git_fingerprint"] == copies.git.settings_fingerprint(copies.repo)
    # A second Start of the card makes nothing: one card, one copy.
    again = card.run("task", card.engineer)
    assert await copies.code.make_card(copies.bot_id, again, card.row, copies.folder) is None
    assert len(copies.rows()) == 1 and len(card.links()) == 1


async def test_start_check_and_fix_sessions_reach_one_path_and_never_a_second_copy(
    copies: Copies, card: Card
) -> None:
    start, copy = await card.start()
    check = card.run("check", card.verifier)
    fix = card.run("fix", card.engineer, live=True)
    assert await copies.resolve(check) == copy
    assert await copies.resolve(fix) == copy
    assert await copies.resolve(start) == copy  # resume included
    assert len(copies.rows()) == 1 and len(copies.bindings()) == 1
    assert not copies.marker.exists()


async def test_list_names_only_the_task_sessions_bound_to_this_copy(
    copies: Copies, card: Card
) -> None:
    start, copy = await card.start()
    worktree = Path(copy.path).name
    check = card.run("check", card.verifier)
    fix = card.run("fix", card.engineer)
    tasks = copies.code.describe([worktree])[worktree].get("tasks")
    assert tasks is not None
    assert tasks["vault_id"] == copies.wid
    assert sorted(tasks["session_ids"]) == sorted([start, check, fix])
    assert copies.store.release_card(copies.wid, card.key, live=lambda _: False) == [worktree]
    assert "tasks" not in copies.code.describe([worktree])[worktree]


# --- refusals ----------------------------------------------------------------------------------


@pytest.mark.parametrize("bot", ["settings_cleared", "another_folder", "never_given"])
async def test_any_bot_of_the_vault_reaches_the_cards_copy(
    copies: Copies, card: Card, bot: str
) -> None:
    """Bot settings name no project any more: a card session of any Bot of the vault reaches the
    card's copy, whatever an old grant row says."""
    _start, copy = await card.start()
    verifier = copies.other_bot(None) if bot == "never_given" else card.verifier
    check = card.run("check", verifier)
    if bot == "settings_cleared":
        copies.grant(verifier[0], None)
    elif bot == "another_folder":
        other = copies.tmp_path / "other"
        other.mkdir()
        copies.grant(verifier[0], trusted(copies.workspaces, other))
    rows = copies.rows()
    assert await copies.resolve(check) == copy
    assert copies.rows() == rows  # never a copy of its own instead


def other_vault(copies: Copies) -> str:
    """A second ordinary vault, registered as the rig's own vault is."""
    root = copies.tmp_path / "other-vault"
    root.mkdir()
    vault, _ = copies.workspaces.register_existing(ident(), str(root))
    copies.sql("UPDATE workspaces SET policy='ordinary' WHERE workspace_id=?", vault.workspace_id)
    return vault.workspace_id


@contextmanager
def opened(copies: Copies, vault_id: str) -> Iterator[None]:
    """The app restarted with `vault_id` open (a launch prepares and spawns in its open vault
    only), then with the rig's vault open again."""
    launch, workspaces = copies.launch, copies.launch.workspaces
    launch.workspaces = service_at(copies.tmp_path, copies.store)
    launch.workspaces.select(ident(), vault_id)
    try:
        yield
    finally:
        launch.workspaces = workspaces
        workspaces.select(ident(), copies.wid)


@pytest.mark.parametrize("kind", ["task", "check", "fix"])
async def test_a_card_session_prepared_as_a_bot_of_another_vault_never_reaches_the_copy(
    copies: Copies, card: Card, kind: str
) -> None:
    """A session claimed for a run of the rig's vault's card, then prepared as a Bot of another
    ordinary vault, is refused and gets no copy; the same claim prepared as a Bot of the card's
    vault reaches the card's tree (hard rule 4: any Bot of the card's vault)."""
    _start, copy = await card.start()
    profile_id = ident()
    copies.launch.profiles.create(profile_id, ident(), document())
    vault_id = other_vault(copies)
    stranger = (main_bot(copies.launch, profile_id, vault_id)[0], profile_id, vault_id)
    rows, bindings = copies.rows(), copies.bindings()
    with opened(copies, vault_id):
        await copies.refused(card.run(kind, card.verifier, prepared=stranger), MSG_UNAVAILABLE)
    assert copies.rows() == rows and copies.bindings() == bindings  # nor a copy of its own
    assert await copies.resolve(card.run(kind, card.verifier)) == copy


async def test_a_card_folder_no_longer_trusted_refuses_every_card_session(
    copies: Copies, card: Card
) -> None:
    start, _copy = await card.start()
    check = card.run("check", card.verifier)
    copies.sql(
        "UPDATE workspaces SET policy='existing_readonly' WHERE workspace_id=?", copies.folder
    )
    for session_id in (start, check):
        await copies.refused(session_id, MSG_UNTRUSTED)  # never the vault instead


@pytest.mark.parametrize("folder", ["plain", "no_commit"])
async def test_start_in_a_project_with_no_repository_or_commit_answers_not_repository(
    copies: Copies, card: Card, folder: str
) -> None:
    root = copies.tmp_path / "project"
    if folder == "plain":
        root.mkdir()
    else:
        _repo(root)
    project = trusted(copies.workspaces, root)
    session_id = card.run("task", card.engineer, live=True)
    with pytest.raises(StartError) as refusal:
        await copies.code.make_card(copies.bot_id, session_id, card.row, project)
    assert (refusal.value.code, refusal.value.message) == ("bad_request", MSG_NOT_REPOSITORY)
    assert MSG_NOT_REPOSITORY == (
        "This card's project isn't a Git repository with a commit yet, so its worktree can't be "
        "made."
    )
    assert copies.rows() == [] and copies.bindings() == [] and card.links() == []


async def test_another_card_session_with_a_live_process_refuses_the_spawn(
    copies: Copies, card: Card
) -> None:
    start, copy = await card.start()
    check = card.run("check", card.verifier)
    copies.live[start] = Live()  # the Engineer's chat is still open
    await copies.refused(check, MSG_CARD_BUSY)
    del copies.live[start]
    assert await copies.resolve(check) == copy
    copies.live[check] = Live()  # and the other way round
    await copies.refused(start, MSG_CARD_BUSY)
    # A live session outside the card does not hold it.
    del copies.live[check]
    copies.live[copies.prepare()] = Live()
    assert await copies.resolve(start) == copy


class Runtime:
    """The real SessionManager with gated drivers; its Bot-code hook a BotCode wired as server.py
    wires it: the manager's actors, and its probe for a copy's driver that has not finished
    closing."""

    def __init__(self, copies: Copies, tmp_path: Path) -> None:
        self.copies = copies
        self.drivers: list[tuple[GatedDriver, Launch]] = []
        self.state = AppState(tmp_path / "state.json", Prefs(mode="auto", effort="low"))
        home = tmp_path / "synthetic-home"
        (home / "sessions").mkdir(parents=True)
        self.manager = SessionManager(
            config=DriverConfig(cli=("claude.exe",), vault=tmp_path / "vault", env={}),
            state=self.state,
            claude_home=home,
            make_driver=self.factory,
        )
        self.manager.bind_profiles(self.guard, self.catalog, initialized=self.initialized)
        self.manager.bind_bot_memory(self.memory)
        code = BotCode(
            copies.store, copies.workspaces, copies.roots, copies.launch.profiles,
            BotThreadService(copies.store, copies.workspaces), actor=self.manager.get,
            copy_held=self.manager.code_copy_held_by, area=copies.area,
            worktrees=copies.worktrees,
        )  # fmt: skip
        self.manager.bind_bot_code(code.resolve)

    def factory(self, launch: Launch, _prefs: Prefs, _emit: Any) -> GatedDriver:
        driver = GatedDriver()
        driver.release.set()
        self.drivers.append((driver, launch))
        return driver

    async def guard(self, _session_id: str, _prefs: Prefs) -> None:
        pass

    async def catalog(self, _started: events.SessionStarted) -> None:
        pass

    async def initialized(self, _session_id: str, _facts: StartFacts | None) -> None:
        pass

    async def memory(self, session_id: str) -> str:
        path = self.copies.launch.bot_memory_settings_path(session_id)
        assert path is not None
        return path

    def actor(self, session_id: str) -> Any:
        self.state.remember(session_id, mode="auto", effort="low")
        return self.manager.attach_prepared(session_id, profile=True)

    async def aclose(self) -> None:
        for driver, _launch in self.drivers:
            driver.close_gate.set()
        await self.manager.close_all()


async def test_a_card_session_still_closing_holds_off_a_sibling_until_its_close_ends(
    copies: Copies, card: Card, tmp_path: Path
) -> None:
    """`_drop_driver` clears `live` before the driver's close finishes: the dying process may
    still be in the tree, so no other session of the card spawns there until the close ends."""
    start, copy = await card.start()
    check = card.run("check", card.verifier)
    rt = Runtime(copies, tmp_path)
    try:
        engineer = rt.actor(start)
        assert await engineer.send("synthetic prompt")
        old, old_launch = rt.drivers[-1]
        assert old_launch.code_worktree == copy.path and engineer.live
        checking = rt.actor(check)
        assert await checking.send("synthetic check") is False  # live: card_busy
        # The Engineer's close starts (as the card-run watch's `before_end` does) and is held in
        # the driver's close: the process has not exited.
        old.close_gate.clear()
        closing = asyncio.create_task(rt.manager.close(start))
        await asyncio.wait_for(old.closing.wait(), HANG_GUARD_S)
        assert not engineer.live and rt.manager.code_copy_held_by(start)
        assert await checking.send("synthetic check") is False  # still closing: card_busy
        assert len(rt.drivers) == 1 and not closing.done()
        old.close_gate.set()
        await closing
        assert not rt.manager.code_copy_held_by(start)
        # Once the close has ended, the Verifier spawns in the card's tree.
        assert await checking.send("synthetic check")
        new, new_launch = rt.drivers[-1]
        assert new is not old and new_launch.code_worktree == copy.path
        assert rt.manager.code_copy_held_by(check) and not rt.manager.code_copy_held_by(start)
    finally:
        await rt.aclose()


async def test_a_close_slower_than_before_end_still_completes_and_frees_the_card(
    copies: Copies, card: Card, tmp_path: Path
) -> None:
    """The card-run watch's `before_end` is `manager.close`, as server.py wires it. A close that
    outlasts `before_end_s` is not cancelled halfway: the run's end is written on time and the
    close completes in the background, so the copy is no longer held and the Verifier spawns."""
    start, copy = await card.start()
    copies.sql("UPDATE card_runs SET state='live',ended_at=NULL WHERE session_id=?", start)
    run_id, _state = card_run(copies, start)
    check = card.run("check", card.verifier)
    rt = Runtime(copies, tmp_path)
    watch = CardRunWatch(
        copies.store, notify=lambda _w: None, now=now_iso, before_end=rt.manager.close,
        before_end_s=0.05,
    )  # fmt: skip
    try:
        engineer = rt.actor(start)
        assert await engineer.send("synthetic prompt")
        old, _launch = rt.drivers[-1]
        old.close_gate.clear()  # the process takes longer to exit than `before_end_s`
        watch.track(start, run_id=run_id, workspace_id=copies.wid, kind="task")
        for kind, data in (("turn.started", {"turn_id": "t"}), ("turn.done", {})):
            watch.observe(start, {"type": kind, "data": data})
        async with asyncio.timeout(HANG_GUARD_S):  # the end is written once the wait times out
            while not run_ended(copies, start):
                await asyncio.sleep(0.02)  # a store read every turn keeps the file busy
        assert old.closing.is_set() and rt.manager.code_copy_held_by(start)  # still closing
        old.close_gate.set()  # the process is gone now
        async with asyncio.timeout(HANG_GUARD_S):  # polled to a deadline, never a fixed count
            while rt.manager.code_copy_held_by(start) or rt.manager.get(start) is not None:
                await asyncio.sleep(0.02)
        assert "close" in old.calls  # the close finished: the copy is free, the actor forgotten
        checking = rt.actor(check)
        assert await checking.send("synthetic check")
        assert rt.drivers[-1][1].code_worktree == copy.path
    finally:
        await watch.close()
        await rt.aclose()


async def test_a_message_sent_right_after_turn_done_is_not_interrupted_by_the_close(
    copies: Copies, card: Card, tmp_path: Path
) -> None:
    """The Engineer's run ends after `turn.done`, but the owner's next message has already
    started a turn whose `turn.started` the watch has not folded: the one-writer close leaves
    the running turn alone, the chat stays open and its process keeps the card's tree."""
    start, copy = await card.start()
    copies.sql("UPDATE card_runs SET state='live',ended_at=NULL WHERE session_id=?", start)
    run_id, _state = card_run(copies, start)
    rt = Runtime(copies, tmp_path)
    watch = CardRunWatch(
        copies.store, notify=lambda _w: None, now=now_iso, before_end=rt.manager.close
    )
    try:
        engineer = rt.actor(start)
        assert await engineer.send("synthetic prompt")
        driver, launch = rt.drivers[-1]
        assert launch.code_worktree == copy.path
        driver.busy = True  # the owner's next turn runs in the process now
        watch.track(start, run_id=run_id, workspace_id=copies.wid, kind="task")
        for kind, data in (("turn.started", {"turn_id": "t"}), ("turn.done", {})):
            watch.observe(start, {"type": kind, "data": data})
        async with asyncio.timeout(HANG_GUARD_S):  # the end is written once the close returns
            while not run_ended(copies, start):
                await asyncio.sleep(0.02)
        assert "interrupt" not in driver.calls and "close" not in driver.calls
        assert engineer.live and rt.manager.get(start) is engineer
        assert rt.manager.code_copy_held_by(start)
    finally:
        await watch.close()
        await rt.aclose()


async def test_a_verifier_from_an_earlier_cycle_neither_reaches_the_new_copy_nor_blocks_it(
    copies: Copies, card: Card
) -> None:
    """Cycle 1's Verifier checked in cycle 1's tree. Approve released it and it settled; the
    card is reopened and Start makes cycle 2's tree. The old Verifier's chat, still open, does
    not hold off the new Engineer, and reopened it never spawns in the new tree."""
    _first_start, first = await card.start()
    check = card.run("check", card.verifier)
    assert await copies.resolve(check) == first
    old = Path(first.path).name
    assert copies.store.release_card(copies.wid, card.key, live=lambda _s: False) == [old]
    assert copies.store.finish_release(old)
    copies.live[check] = Live()  # its chat idles open
    start, copy = await card.start()  # cycle 2's Engineer spawns: not held off
    assert copy != first
    assert check not in copies.store.card_sessions(copies.wid, card.key)
    del copies.live[check]
    await copies.refused(check, MSG_UNAVAILABLE)  # never the new tree, never a copy of its own
    copies.live[start] = Live()
    assert copies.store.card_copy_for_session(check) is None


async def test_a_rebound_copy_refuses_the_earlier_cycles_sessions_and_serves_the_new_start(
    copies: Copies, card: Card
) -> None:
    """Cycle 1's Engineer and Verifier worked in the card's tree. Approve released it, kept for
    its open pull request; the card is reopened and Start binds the same tree to cycle 2's
    session and links it again at the claim. The earlier sessions no longer reach the copy, but
    their transcripts name its tree: each is refused, never launched with no worktree."""
    first_start, copy = await card.start()
    check = card.run("check", card.verifier)
    assert await copies.resolve(check) == copy
    worktree_id = Path(copy.path).name
    assert copies.store.release_card(copies.wid, card.key, live=lambda _s: False) == [worktree_id]
    start = card.run("task", card.engineer)
    stamps = {s: card_run_started(copies, s) for s in (first_start, check, start)}
    assert max(stamps[first_start], stamps[check]) < stamps[start]
    with copies.store._connection(write=True) as connection:
        copies.store.rebind_card_copy(
            connection, worktree_id=worktree_id, vault_id=copies.wid, card_key=card.key,
            bot_id=copies.bot_id, session_id=start, now=stamps[start], live=lambda _s: False,
        )  # fmt: skip
    rows, bindings = copies.rows(), copies.bindings()
    for session_id in (first_start, check):
        assert copies.store.card_copy_for_session(session_id) is None
        await copies.refused(session_id, MSG_UNAVAILABLE)
    tasks = copies.code.describe([worktree_id])[worktree_id].get("tasks")
    assert tasks is not None and tasks["session_ids"] == [start]
    assert copies.rows() == rows and copies.bindings() == bindings  # nor a copy of their own
    assert await copies.resolve(start) == copy


def card_run_started(copies: Copies, session_id: str) -> str:
    with copies.store._connection() as connection:
        (started,) = connection.execute(
            "SELECT started_at FROM card_runs WHERE session_id=?", (session_id,)
        ).fetchone()
    return started


async def test_two_card_sessions_racing_at_the_check_boundary_never_both_spawn(
    copies: Copies, card: Card, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Engineer's spawn reads the card's sessions in a worker thread; a check claimed right
    after that read spawns before the Engineer's spawn is back on the loop. The card's spawn
    reservation, taken on the loop before the read, refuses the second: exactly one goes live."""
    start, copy = await card.start()
    read, go_on = threading.Event(), threading.Event()
    real = copies.code._check

    def gated(session_id: str, settings_file: str) -> Any:
        found = real(session_id, settings_file)
        if session_id == start:
            read.set()
            assert go_on.wait(HANG_GUARD_S)
        return found

    monkeypatch.setattr(copies.code, "_check", gated)

    async def spawn(session_id: str) -> CodeCopy | str | None:
        try:
            found = await copies.resolve(session_id)
        except StartError as refusal:
            return refusal.message
        copies.live[session_id] = Live()  # live with no await after the hook, as session.py is
        return found

    engineer = asyncio.create_task(spawn(start))
    try:
        assert await asyncio.to_thread(read.wait, HANG_GUARD_S)
        check = card.run("check", card.verifier)  # claimed after the Engineer's read
        verifier = await spawn(check)
    finally:
        go_on.set()
    assert [await engineer, verifier] == [copy, MSG_CARD_BUSY]
    assert copies.code._spawning == {}  # released once each resolve returned or raised


def card_run(copies: Copies, session_id: str) -> tuple[str, str]:
    """The session's card run: (run id, state)."""
    with copies.store._connection() as connection:
        run_id, state = connection.execute(
            "SELECT run_id,state FROM card_runs WHERE session_id=?", (session_id,)
        ).fetchone()
    return run_id, state


def run_ended(copies: Copies, session_id: str) -> bool:
    """Whether the session's card run reads ended; a read that finds the store busy (the
    watch writing the end under load) is "not yet", for a poll that runs to a deadline."""
    try:
        return card_run(copies, session_id)[1] == "ended"
    except StateError:
        return False


async def test_a_task_thread_that_started_on_its_own_is_never_bound_to_a_code_cards_run(
    copies: Copies, card: Card
) -> None:
    """A Kanban wake or a resume used to start a task thread, then bind it `task` (`card-run`):
    its first turn ran in a copy of its own, then it held the card and could never start again.
    A code card's task run comes only from Start's claim."""
    start, copy = await card.start()
    worktree_id = Path(copy.path).name
    thread = copies.prepare()
    own = await copies.seed(thread)  # a copy of its own made before any bind
    assert own != copy
    with (
        pytest.raises(card_runs.CardRunError) as refusal,
        copies.store._connection(write=True) as connection,
    ):
        card_runs.bind_run(
            connection, bot_id=copies.bot_id, session_id=thread, ref=REF, kind="task",
            thread_id=None, now=now_iso(),
        )  # fmt: skip
    assert refusal.value.code == "card_line"
    copies.live[thread] = Live()  # its first process still runs, in its own copy
    assert await copies.resolve(start) == copy  # the card is not held by it
    del copies.live[thread]
    assert await copies.resolve(thread) == own  # never a second copy, never refused
    assert len(copies.rows()) == 2
    assert copies.store.release_card(copies.wid, card.key, live=copies.live.__contains__) == [
        worktree_id
    ]


async def test_a_task_thread_bound_before_start_made_the_copy_is_no_card_session(
    copies: Copies, card: Card
) -> None:
    """A Kanban wake bound a task thread to the card while the card had no copy (its Bot had
    no code folder then, or the card no project). The owner then tags the card and clicks
    Start: that thread was not claimed for the copy before it started (hard rule 4), so it
    keeps its own copy, the new Engineer spawns in the card's tree and Release works while the
    old thread's process idles."""
    thread = copies.prepare()
    own = await copies.seed(thread)  # the card has no copy; a copy of its own made before
    with copies.store._connection(write=True) as connection:
        card_runs.bind_run(
            connection, bot_id=copies.bot_id, session_id=thread, ref=REF, kind="task",
            thread_id=None, now="2026-12-01T00:00:00.000Z",
        )  # fmt: skip
    copies.sql("UPDATE card_runs SET state='ended',ended_at=? WHERE state='live'", now_iso())
    copies.live[thread] = Live()  # its process idles in its task thread's tab
    start, copy = await card.start()  # the Engineer spawns: not held off by the thread
    assert copy != own
    assert thread not in copies.store.card_sessions(copies.wid, card.key)
    del copies.live[thread]
    assert await copies.resolve(thread) == own  # its next turn: its own copy, as before
    copies.live[thread] = Live()
    assert copies.store.release_card(copies.wid, card.key, live=copies.live.__contains__) == [
        Path(copy.path).name
    ]
    assert start in copies.store.card_sessions(copies.wid, card.key)


def bind_before_start(copies: Copies, session_id: str, bot_id: str) -> str:
    """Bind the prepared `session_id` to the card `task` a moment after its preparation, as a
    Kanban wake binds a task thread while the card has no copy, then end its run: the run id."""
    with copies.store._connection() as connection:
        (prepared,) = connection.execute(
            "SELECT created_at FROM session_profile_bindings WHERE session_id=?", (session_id,)
        ).fetchone()
    bound = stamp(parse_stamp(prepared) + timedelta(milliseconds=1))
    with copies.store._connection(write=True) as connection:
        run_id, _replayed = card_runs.bind_run(
            connection, bot_id=bot_id, session_id=session_id, ref=REF, kind="task",
            thread_id=None, now=bound,
        )  # fmt: skip
        assert card_runs.set_live(connection, run_id, False, bound)
    return run_id


def next_turn(copies: Copies, run_id: str) -> None:
    """The session's next turn as the card-run watch writes it: its ended run reopens (no other
    run of the card is live) and ends again once the session is quiet, after the card's tree."""
    with copies.store._connection(write=True) as connection:
        assert card_runs.set_live(connection, run_id, True, now_iso())
        assert card_runs.set_live(connection, run_id, False, now_iso())


@pytest.mark.parametrize("bot", ["engineer", "planner"])
async def test_a_task_thread_with_no_copy_bound_before_start_stays_an_ordinary_chat(
    copies: Copies, card: Card, bot: str
) -> None:
    """A Kanban wake bound a task thread to the card while the card had no copy, so the thread
    has no copy row (no send makes one). Start then makes the card's tree. The thread was bound,
    not claimed, and its run ended before that tree, so it never ran there: it launches as the
    ordinary Bot chat it was, also once its next turn reopened and ended its run after the tree,
    and after the tree settles `former`."""
    owner = copies.other_bot(None) if bot == "planner" else card.engineer
    thread = copies.prepare(bot=owner)
    assert await copies.resolve(thread) is None  # no copy
    copies.sql("UPDATE session_profile_bindings SET native_started=1 WHERE session_id=?", thread)
    run_id = bind_before_start(copies, thread, owner[0])
    _start, copy = await card.start()
    with copies.store._connection() as connection:
        (ended,) = connection.execute(
            "SELECT ended_at FROM card_runs WHERE run_id=?", (run_id,)
        ).fetchone()
    assert ended < copies.copy_of(copy)["created_at"]
    bindings = len(copies.bindings())
    assert await copies.resolve(thread) is None
    next_turn(copies, run_id)
    assert await copies.resolve(thread) is None
    worktree_id = Path(copy.path).name
    assert copies.store.release_card(copies.wid, card.key, live=lambda _s: False) == [worktree_id]
    assert copies.store.finish_release(worktree_id)
    assert await copies.resolve(thread) is None
    assert len(copies.bindings()) == bindings  # never a copy of its own


async def test_a_check_claimed_and_ended_before_start_made_the_copy_keeps_what_it_had(
    copies: Copies, card: Card
) -> None:
    """Verifiers were launched on the card before it had a tree, and their runs ended before
    Start made one, so neither ran there. One with no copy launches as an ordinary chat after
    Start; one that had a copy of its own made before keeps it, also once its next turn reopened
    and ended its run after the tree."""
    planner = copies.other_bot(None)
    bare, checked = card.run("check", planner), card.run("check", card.verifier)
    assert await copies.resolve(bare) is None
    own = await copies.seed(checked, card.verifier[0])
    _start, copy = await card.start()
    assert own != copy
    assert await copies.resolve(bare) is None
    assert await copies.resolve(checked) == own
    next_turn(copies, card_run(copies, checked)[0])
    assert await copies.resolve(checked) == own


@pytest.mark.parametrize("state", ["bound", "released", "former"])
async def test_a_task_bind_is_refused_while_the_card_has_a_worktree_that_is_not_former(
    copies: Copies, card: Card, state: str
) -> None:
    _start, copy = await card.start()
    worktree_id = Path(copy.path).name
    if state != "bound":
        copies.sql("UPDATE bot_code_copies SET state='released' WHERE worktree_id=?", worktree_id)
        if state == "former":
            assert copies.store.finish_release(worktree_id)
    thread = copies.prepare()

    def bind() -> str:
        with copies.store._connection(write=True) as connection:
            run_id, _replayed = card_runs.bind_run(
                connection, bot_id=copies.bot_id, session_id=thread, ref=REF, kind="task",
                thread_id=None, now=now_iso(),
            )  # fmt: skip
        return run_id

    if state == "former":
        assert bind()  # the card's worktree settled: history, no longer its line
        return
    with pytest.raises(card_runs.CardRunError) as refusal:
        bind()
    assert refusal.value.code == "card_line"


@pytest.mark.parametrize("state", ["released", "former", "kept", "creating"])
async def test_a_released_settled_or_unready_card_copy_refuses_every_card_session(
    copies: Copies, card: Card, state: str
) -> None:
    start, copy = await card.start()
    worktree_id = Path(copy.path).name
    check = card.run("check", card.verifier)
    if state in {"released", "former"}:
        copies.sql("UPDATE bot_code_copies SET state='released' WHERE worktree_id=?", worktree_id)
        if state == "former":
            assert copies.store.finish_release(worktree_id)
    else:
        copies.sql("UPDATE worktrees SET state=? WHERE worktree_id=?", state, worktree_id)
    rows, bindings = copies.rows(), copies.bindings()
    for session_id in (start, check):
        await copies.refused(session_id, MSG_UNAVAILABLE)
    # Never the vault and never a fresh copy in its place.
    assert copies.rows() == rows and copies.bindings() == bindings


# --- sessions with no card link ------------------------------------------------------------------


async def test_sessions_with_no_card_link_get_no_copy_and_keep_one_made_before(
    copies: Copies, card: Card
) -> None:
    await card.start()
    # A task thread and a check of a card with no copy get none on a send.
    task = copies.prepare()
    other_key = card_key(copies.wid, "kanban/Other.md")
    check = ident()
    stamp = now_iso()
    copies.sql(
        "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
        "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
        "(?,?,?,?,NULL,?,?,'check',?,'ended',?,?)",
        ident(), copies.wid, card.verifier[0], check, other_key, "kanban/Other.md",
        "c" * 64, stamp, stamp,
    )  # fmt: skip
    copies.prepare(check, bot=card.verifier)
    assert await copies.resolve(task) is None and await copies.resolve(check) is None
    # Nor do two Bots of a Bot thread.
    first, second = copies.prepare(), copies.prepare(bot=card.verifier)
    copies.thread([(card.engineer, first), (card.verifier, second)])
    assert await copies.resolve(first) is None and await copies.resolve(second) is None
    assert len(card.links()) == 1 and len(copies.rows()) == 1
    # A copy of its own made before still serves each, never the card's.
    own, checked = await copies.seed(task), await copies.seed(check, card.verifier[0])
    assert own.path != checked.path
    assert copies.copy_of(own)["binding"]["session_id"] == task
    assert copies.copy_of(checked)["binding"]["session_id"] == check


# --- the launch -----------------------------------------------------------------------------------


async def test_a_card_session_launches_as_an_ordinary_bot_copy_with_one_add_dir(
    copies: Copies, card: Card
) -> None:
    _start, card_copy = await card.start()
    check = card.run("check", card.verifier)
    task = copies.prepare()
    checked, own = await copies.resolve(check), await copies.seed(task)
    assert checked == card_copy
    assert type(checked) is CodeCopy

    def argv(session_id: str, copy: CodeCopy) -> list[str]:
        settings = copies.launch.bot_memory_settings_path(session_id)
        assert settings is not None
        launch = Launch(session_id, bot_memory_settings=settings, code_worktree=copy.path)
        words = build_argv(["claude.exe"], launch, mode="default", effort="low")
        return [
            word.replace(copy.path, "<copy>").replace(session_id, "<sid>").replace(settings, "<s>")
            for word in words
        ]

    card_argv, own_argv = argv(check, checked), argv(task, own)
    assert card_argv == own_argv
    assert [word for word in card_argv if word.startswith("--add-dir")] == ["--add-dir=<copy>"]


async def test_a_bot_chats_first_send_launches_with_no_worktree(
    copies: Copies, tmp_path: Path
) -> None:
    """No send makes a copy: a Bot's main chat, prepared interactively and never started,
    launches with no `code_worktree`, and nothing is made (AC-6)."""
    chat = copies.prepare(copies.chat)
    rt = Runtime(copies, tmp_path)
    try:
        assert await rt.actor(chat).send("synthetic prompt")
        assert rt.drivers[-1][1].code_worktree is None
    finally:
        await rt.aclose()
    assert copies.rows() == [] and copies.bindings() == []
