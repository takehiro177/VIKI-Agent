"""A handed-over chat of the role `review`: it reads a copy of the asking chat's folder, made before
its first message and again before each follow-up, and says what changed since. The rig of
`test_handovers` with a stand-in for the copying; `test_review_server.py` has the real chats."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, cast

import pytest

from tests.workspace_code.test_handovers import HANG_GUARD_S, WORKERS, Chats, patient_store
from tests.workspace_code.test_worker_chats import (
    CALLER,
    PROJECT,
    STAMP,
    VAULT,
    FakeHost,
    FakeSession,
    rows,
)
from viki_agent.code import review_copy
from viki_agent.code.code_git import CodeGit
from viki_agent.code.review_copy import CHANGES, CopyRefused, ReviewCopy
from viki_agent.code.review_folders import ReviewFolders
from viki_agent.code.session_roots import NamedFolder
from viki_agent.code.worker_chats import Cleared, Role
from viki_agent.drivers.base import StartError
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.session import FolderLost, ReaderLaunch
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionRootRow, SessionStore, StateError

READERS = tuple(agent for agent in WORKERS if provider(agent).reader_mode is not None)


class Copier:
    """`review_copy` without Git: a copy says how many came before it. `gate` holds the next step
    until a test lets it go on."""

    def __init__(self) -> None:
        self.looked: list[Path] = []
        self.made: list[tuple[Path, str | None]] = []
        self.refuse: str | None = None
        self.changed: list[str] | Exception = []
        self.gate: threading.Event | None = None
        self.entered = threading.Event()

    def hold(self) -> threading.Event:
        self.entered.clear()
        self.gate = threading.Event()
        return self.gate

    def _pass(self) -> None:
        gate, self.gate = self.gate, None
        self.entered.set()
        assert gate is None or gate.wait(HANG_GUARD_S)

    def check(self, _git: object, root: Path) -> None:
        self.looked.append(root)
        if self.refuse is not None:
            raise CopyRefused(self.refuse)

    def make(self, _git: object, root: Path, dest: Path, *, base: str | None) -> ReviewCopy:
        self._pass()
        if self.refuse is not None:
            raise CopyRefused(self.refuse)
        self.made.append((root, base))
        dest.mkdir(parents=True, exist_ok=True)
        (dest / CHANGES).write_text(f"copy {len(self.made)}\n", encoding="utf-8")
        return ReviewCopy("b" * 40, "state", copy_time(len(self.made)), files=1, changed=1)

    def changed_since(self, _git: object, _root: Path, state: str) -> list[str]:
        assert state == "state"
        self._pass()
        if isinstance(self.changed, Exception):
            raise self.changed
        return self.changed


def copy_time(number: int) -> str:
    return f"2026-12-07T11:00:{number:02}.000Z"


class Reviewer(FakeSession):
    """A chat that asks for its launch before each message, as `SessionActor` does, and sends
    nothing after a Stop meanwhile."""

    def __init__(self, session_id: str, prepare: Callable[[str], Awaitable[object]]) -> None:
        super().__init__(session_id)
        self.prepare = prepare
        self.refused: list[str] = []

    async def send(self, text: str) -> bool | None:
        before = self.interrupts
        try:
            await self.prepare(self.session_id)
        except StartError as exc:
            self.refused.append(exc.message)
            return False
        return await super().send(text) if self.interrupts == before else False


class Host(FakeHost):
    def __init__(self, reviews: Reviews) -> None:
        super().__init__()
        self.reviews = reviews
        self.closed: list[str] = []

    def _made(self, session_id: str) -> FakeSession:
        service = self.reviews.service
        reads = self.reviews.store.provider_session(session_id) is not None
        actor = Reviewer(session_id, service.reading if reads else service.launch)
        self.actors[session_id] = actor
        return actor

    async def create_patiently(self, session_id: str, *, agent_cli: bool = False) -> FakeSession:
        await super().create_patiently(session_id, agent_cli=agent_cli)
        return self._made(session_id)

    def open(
        self, session_id: str, *, profile: bool | None = None, agent_cli: bool = False
    ) -> FakeSession:
        super().open(session_id, profile=profile, agent_cli=agent_cli)
        return self._made(session_id)

    async def close(self, session_id: str, *, idle_only: bool = False) -> None:
        await super().close(session_id, idle_only=idle_only)
        if session_id not in self.actors:
            self.closed.append(session_id)
            self.reviews.emit(session_id, "session.closed", closing=True, reason="requested")
            self.reviews.folders.closed(session_id)


class Reviews(Chats):
    def __init__(self, store: SessionStore, tmp_path: Path) -> None:
        self.copier = Copier()
        super().__init__(store, tmp_path)

    def restart(self) -> None:
        """As a new launch: what an earlier one left is swept."""
        folder = self.tmp_path / "data" / "review-runs"
        self.folders = self.copies = ReviewFolders(folder, cast(CodeGit, None))
        self.host = Host(self)
        super().restart()

    def folder(self, child: str) -> Path:
        return self.folders.folder(child)

    async def reviewed(self, agent: AgentProvider = "claude") -> str:
        """A review that has given its first result."""
        child = (await self.ask(agent, role="review")).child
        if provider(agent).own_account:
            self.store.bind_provider_thread(agent, child, "thread")
        self.turn(child, "One fault.")
        await self.settle()
        return child

    async def copying(self, work: Awaitable[Any]) -> asyncio.Task[Any]:
        """`work`, held while it makes a copy or compares one."""
        self.gate = None
        task = asyncio.ensure_future(work)
        assert await asyncio.to_thread(self.copier.entered.wait, HANG_GUARD_S)
        return task

    def asks(self) -> list[tuple[Any, ...]]:
        with self.store._connection() as connection:
            return connection.execute(
                "SELECT call_id,outcome,copied_at,moved FROM handovers ORDER BY rowid"
            ).fetchall()


@pytest.fixture
def reviews(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Reviews:
    patient_store(monkeypatch)
    (tmp_path / "data").mkdir()
    made = Reviews(AppState(tmp_path / "state.json", Prefs()).store, tmp_path)
    monkeypatch.setattr(review_copy, "check", made.copier.check)
    monkeypatch.setattr(review_copy, "make", made.copier.make)
    monkeypatch.setattr(review_copy, "changed_since", made.copier.changed_since)
    return made


@pytest.mark.parametrize(("agent", "mode"), [("claude", "manual"), ("codex", "ask")])
async def test_a_review_starts_on_a_copy_in_the_one_mode_that_only_reads(
    reviews: Reviews, agent: AgentProvider, mode: str
) -> None:
    started = await reviews.ask(agent, role="review")

    assert (started.role, started.state) == ("review", "working")
    assert (started.copied_at, started.moved) == (copy_time(1), None)
    assert reviews.copier.made == [(reviews.vaults.root, None)]  # the asking chat has no root
    assert reviews.actor(started.child).sent == ["Write the tests."]
    [row] = rows(reviews.store)
    assert row[:4] == (started.child, CALLER, None, VAULT) and row.role == "review"
    assert (reviews.folder(started.child) / CHANGES).read_text(encoding="utf-8") == "copy 1\n"
    assert reviews.store.get_session_root(started.child) is None
    if reviews.bindings:
        stored = reviews.store.get(started.child)
        assert stored is not None and stored["mode"] == mode
        reviews.service.check_worker(agent, row, mode)
        with pytest.raises(StartError):  # attached as another kind of chat than its row says
            reviews.service.check_worker(agent, row._replace(role="work"), mode)
    else:
        assert reviews.order[-1][2]["mode"] == mode
        launch = await reviews.service.launch(started.child)
        assert launch == ReaderLaunch(reviews.folder(started.child), mode)
    await reviews.settle()
    assert reviews.asks() == [("toolu_1", None, copy_time(1), None)]


@pytest.mark.parametrize("agent", READERS)
async def test_a_review_of_a_named_folder_copies_that_one_each_time(
    reviews: Reviews, agent: AgentProvider
) -> None:
    """The asking chat itself runs in the vault."""
    tree = reviews.trees.add(1, origin="cli")
    path = Path(reviews.trees.views[tree].path)
    reviews.roots.folders[str(path)] = NamedFolder(PROJECT, tree, path)
    placed: dict[str, SessionRootRow] = {}

    async def prepare(session_id: str, workspace_id: str, worktree_id: str | None) -> object:
        placed[session_id] = {
            "session_id": session_id, "workspace_id": workspace_id, "worktree_id": worktree_id,
            "display_root": str(path), "created_at": STAMP,
        }  # fmt: skip
        return None

    async def resolve(session_id: str) -> Path | None:
        return path if session_id in placed else None

    reviews.roots.prepare, reviews.roots.resolve = prepare, resolve
    reviews.store.get_session_root = placed.get  # type: ignore[method-assign]
    checked = await reviews.handovers.check(
        CALLER, agent=agent, task="Look.", role="review", folder=str(path)
    )
    assert (checked.folder, reviews.copier.looked) == (path, [path])

    child = (await reviews.ask(agent, role="review", folder=str(path))).child
    if provider(agent).own_account:
        reviews.store.bind_provider_thread(agent, child, "thread")
    reviews.turn(child, "One fault.")
    await reviews.settle()
    await reviews.follow_up()
    assert list(placed) == [child]
    assert reviews.copier.made == [(path, "a" * 40)] * 2

    # The asking chat can no longer change that folder, so nothing of it is read again.
    reviews.turn(child, "None left.")
    await reviews.settle()
    reviews.roots.folders.clear()
    assert await reviews.refusal(reviews.follow_up()) == "folder_lost"
    reviews.service._renew.add(child)
    with pytest.raises(FolderLost):
        await reviews.service.reading(child)
    assert len(reviews.copier.made) == 2


async def test_ordinary_work_reads_no_copy(reviews: Reviews) -> None:
    started = await reviews.ask()
    assert (started.role, started.copied_at, started.moved) == ("work", None, None)
    reviews.turn(started.child, "Done.")
    assert await reviews.wait() == [(1, "finished", "Done.")]
    assert (reviews.view().copied_at, reviews.view().moved) == (None, None)
    assert await reviews.handovers.moved(CALLER, 1) is None
    assert reviews.copier.made == [] and [row.role for row in rows(reviews.store)] == ["work"]


@pytest.mark.parametrize("agent", READERS)
async def test_a_chat_in_plan_can_ask_for_a_check(reviews: Reviews, agent: AgentProvider) -> None:
    """The asking chat's mode limits what the other one may change, and this one changes nothing.
    What the owner agrees to is that the other agent reads the folder."""
    check = reviews.handovers.check
    asked = await check(CALLER, agent=agent, task="Look", role="review")
    assert not asked.must_ask  # both in Auto
    reviews.settings.worker_mode = "ask"
    assert (await check(CALLER, agent=agent, task="Look", role="review")).must_ask
    reviews.settings.worker_mode = "auto"
    reviews.mode("plan")
    assert (await check(CALLER, agent=agent, task="Look", role="review")).must_ask
    await reviews.reviewed(agent)
    assert (await reviews.follow_up()).state == "working"
    reviews.settings.worker_mode = "off"
    assert await reviews.refusal(check(CALLER, agent=agent, task="Look", role="review")) == "off"


@pytest.mark.parametrize(
    ("origin", "base"), [("cli", "a" * 40), ("ui", "a" * 40), ("adopted", None)]
)
async def test_the_copy_is_of_the_asking_chats_folder_from_its_worktrees_start(
    reviews: Reviews, origin: str, base: str | None
) -> None:
    tree = reviews.trees.add(1, origin=origin)
    path = Path(reviews.trees.views[tree].path)

    async def resolve(session_id: str) -> Path | None:
        assert session_id == CALLER
        return path

    reviews.roots.resolve = resolve
    pinned = {"workspace_id": PROJECT, "worktree_id": tree, "display_root": str(path)}
    row = {"session_id": CALLER, **pinned, "created_at": STAMP}
    reviews.store.get_session_root = lambda session_id: (  # type: ignore[method-assign]
        row if session_id == CALLER else None
    )
    await reviews.ask(role="review")
    assert reviews.copier.made == [(path, base)]
    assert ("continue_in", CALLER) not in [entry[:2] for entry in reviews.order]


@pytest.mark.parametrize("agent", READERS)
async def test_a_follow_up_reads_the_folder_as_it_is_then(
    reviews: Reviews, agent: AgentProvider
) -> None:
    child = await reviews.reviewed(agent)
    actor = reviews.actor(child)

    again = await reviews.follow_up()

    assert (again.role, again.copied_at, again.moved) == ("review", copy_time(2), None)
    assert reviews.actor(child) is actor and len(reviews.copier.made) == 2
    assert [view.copied_at for view in reviews.handovers.views(CALLER)] == [
        copy_time(1),
        copy_time(2),
    ]
    reviews.turn(child, "Fixed.")
    await reviews.settle()
    assert await actor.send("And this?")  # the user's own message goes on with that copy
    assert len(reviews.copier.made) == 2


@pytest.mark.parametrize("agent", READERS)
async def test_a_chat_opened_again_gets_a_new_copy_before_it_starts(
    reviews: Reviews, agent: AgentProvider
) -> None:
    child = await reviews.reviewed(agent)
    await reviews.host.close(child)
    await reviews.folders.close()
    assert not reviews.folder(child).exists()  # it goes when its chat closes

    opened = reviews.host.open(child)
    assert await opened.send("And this?")  # the user writes there

    assert (reviews.folder(child) / CHANGES).read_text(encoding="utf-8") == "copy 2\n"
    assert reviews.view().copied_at == copy_time(1)  # what the ask read
    reviews.copier.changed = ["a.txt"]
    assert await reviews.handovers.moved(CALLER, 1) is None  # not this copy's changes


async def test_nothing_starts_when_the_role_cannot_be_read(
    reviews: Reviews, monkeypatch: pytest.MonkeyPatch
) -> None:
    child = await reviews.reviewed()

    def unreadable(*_args: object, **_kwargs: object) -> object:
        raise StateError("corrupt")

    monkeypatch.setattr(reviews.store, "_connection", unreadable)
    with pytest.raises(StartError):
        await reviews.service.launch(child)
    assert not await reviews.actor(child).send("Go on")
    assert reviews.actor(child).sent == ["Write the tests."]


async def test_a_reply_that_runs_keeps_the_copy_it_reads(reviews: Reviews) -> None:
    child = (await reviews.ask(role="review")).child
    assert reviews.actor(child).busy
    reviews.service._renew.add(child)
    assert await reviews.service.reading(child) == reviews.folder(child)
    assert len(reviews.copier.made) == 1


@pytest.mark.parametrize("agent", READERS)
async def test_a_check_that_no_copy_can_be_made_for_is_refused_before_the_user_is_asked(
    reviews: Reviews, agent: AgentProvider
) -> None:
    def asks(role: Role) -> Awaitable[Cleared]:
        return reviews.handovers.check(CALLER, agent=agent, task="Look.", role=role)

    reviews.settings.worker_mode = "ask"
    assert (await asks("review")).must_ask  # the user is asked next
    assert reviews.copier.looked == [reviews.vaults.root]
    reviews.copier.refuse = "no_history"
    assert await reviews.refusal(asks("review")) == "no_history"
    assert (await asks("work")).must_ask and len(reviews.copier.looked) == 2
    assert reviews.copier.made == [] and rows(reviews.store) == []


@pytest.mark.parametrize("code", ["no_history", "submodule", "too_large", "git_failed"])
@pytest.mark.parametrize("agent", READERS)
async def test_without_a_copy_nothing_is_asked_and_the_reason_is_told(
    reviews: Reviews, agent: AgentProvider, code: str
) -> None:
    reviews.copier.refuse = code
    assert await reviews.refusal(reviews.ask(agent, role="review")) == code
    [row] = rows(reviews.store)
    assert row.ended_by == "failed" and reviews.host.closed == [row.session_id]
    assert reviews.asks() == [] and reviews.handovers.views(CALLER) == []

    reviews.copier.refuse = None
    child = await reviews.reviewed(agent)
    reviews.copier.refuse = code
    assert await reviews.refusal(reviews.follow_up()) == code
    assert reviews.actor(child).sent == ["Write the tests."]
    assert (reviews.view().state, reviews.view().copied_at) == ("finished", copy_time(1))
    reviews.copier.refuse = None
    assert (await reviews.follow_up()).copied_at == copy_time(2)


@pytest.mark.parametrize("how", ["stop", "stop all", "close"])
@pytest.mark.parametrize("follow_up", [False, True], ids=["start", "follow-up"])
async def test_a_stop_while_the_copy_is_made_sends_nothing(
    reviews: Reviews, how: str, follow_up: bool
) -> None:
    """`stop` and `close` end the asking chat's reply and with it the call, as a real chat does."""
    sent = []
    if follow_up:
        await reviews.reviewed()
        sent = ["Write the tests."]
    gate = reviews.copier.hold()
    call = await reviews.copying(reviews.follow_up() if follow_up else reviews.ask(role="review"))
    child = rows(reviews.store)[0].session_id
    actor = reviews.actor(child)
    assert not reviews.service._spare(child)  # it has its place among the three at work

    if how == "stop all":
        assert await reviews.service.stop_all() == 1
    else:
        reviews.emit(CALLER, "turn.done", closing=how == "close", status="cancelled")
        call.cancel()
    await asyncio.sleep(0)
    gate.set()
    with pytest.raises((asyncio.CancelledError, Exception)) as ended:
        await call
    if how == "stop all":
        assert getattr(ended.value, "code", None) == "held"
    await reviews.settle()

    assert actor.sent == sent
    assert rows(reviews.store)[0].ended_by == "owner"
    assert [view.state for view in reviews.handovers.views(CALLER)] == ["finished"] * len(sent)
    if follow_up:
        assert await reviews.refusal(reviews.follow_up()) == "ended"
    else:
        await reviews.folders.close()
        assert not reviews.folder(child).exists()


async def test_a_chat_whose_copy_is_being_made_is_one_of_the_three(reviews: Reviews) -> None:
    await reviews.ask()
    await reviews.ask()
    gate = reviews.copier.hold()
    third = await reviews.copying(reviews.ask(role="review"))
    assert await reviews.refusal(reviews.ask()) == "full"
    gate.set()
    assert (await third).copied_at == copy_time(1)


async def test_a_review_ends_with_the_count_of_what_changed_since(reviews: Reviews) -> None:
    child = (await reviews.ask(role="review")).child
    waiting = await reviews.waiting()
    reviews.copier.changed = [f"{number:02}.txt" for number in range(25)]
    gate = reviews.copier.hold()
    reviews.turn(child, "One fault.")
    assert await asyncio.to_thread(reviews.copier.entered.wait, HANG_GUARD_S)
    assert reviews.view().state == "working" and not waiting.done()
    reviews.emit(child, "turn.started")  # the user goes on there meanwhile
    reviews.emit(child, "text.done", text="Something else.")
    gate.set()

    assert await waiting == [(1, "finished", "One fault.")]
    assert (reviews.view().copied_at, reviews.view().moved) == (copy_time(1), 25)
    assert await reviews.handovers.moved(CALLER, 1) == reviews.copier.changed[:20]
    reviews.copier.changed = ["late.txt"]
    assert await reviews.handovers.moved(CALLER, 1) == ["late.txt"]  # compared anew
    assert reviews.view().moved == 25  # and counted once
    await reviews.settle()
    assert reviews.asks() == [("toolu_1", "finished", copy_time(1), 25)]


async def test_the_copy_time_is_stored_before_the_call_is_answered(reviews: Reviews) -> None:
    """The window opens the chat at the answer, and that must not meet a write under way."""
    child = (await reviews.ask(role="review")).child
    assert reviews.asks() == [("toolu_1", None, copy_time(1), None)]
    reviews.turn(child, "One fault.")
    await reviews.settle()
    await reviews.follow_up()
    assert reviews.asks()[-1][2] == copy_time(2)


async def test_a_review_that_ends_before_its_call_is_answered_is_counted_too(
    reviews: Reviews, monkeypatch: pytest.MonkeyPatch
) -> None:
    send = Reviewer.send

    async def quick(actor: Reviewer, text: str) -> bool | None:
        sent = await send(actor, text)
        reviews.turn(actor.session_id, "One fault.")
        await asyncio.sleep(0)  # its end is looked at one loop step later
        await asyncio.sleep(0)
        return sent

    monkeypatch.setattr(Reviewer, "send", quick)
    reviews.copier.changed = ["a.txt"]
    await reviews.ask(role="review")
    await reviews.settle()
    assert reviews.asks() == [("toolu_1", "finished", copy_time(1), 1)]


@pytest.mark.parametrize("why", [CopyRefused("git_failed"), RuntimeError("synthetic")], ids=str)
async def test_what_cannot_be_told_is_not_called_nothing(reviews: Reviews, why: Exception) -> None:
    """Nor does it keep the result from the asking chat."""
    child = (await reviews.ask(role="review")).child
    reviews.copier.changed = why
    reviews.turn(child, "One fault.")
    assert await reviews.wait() == [(1, "finished", "One fault.")]
    assert (reviews.view().copied_at, reviews.view().moved) == (copy_time(1), None)
    assert await reviews.handovers.moved(CALLER, 1) is None


async def test_a_usage_limit_ends_a_review_with_its_reset(reviews: Reviews) -> None:
    child = (await reviews.ask(role="review")).child
    reviews.emit(child, "turn.started")
    reviews.emit(child, "rate_limit", status="rejected", resets_at=1_800_000_000)
    reviews.emit(child, "turn.done", status="error")
    assert await reviews.wait() == [(1, "limit", "")]
    assert (reviews.view().resets_at, reviews.view().moved) == (1_800_000_000, 0)


async def test_a_stopped_review_ends_at_once(reviews: Reviews) -> None:
    child = (await reviews.ask(role="review")).child
    reviews.copier.entered.clear()
    assert (await reviews.handovers.stop(CALLER, 1)).state == "stopped"
    await reviews.settle()
    assert reviews.asks() == [("toolu_1", "stopped", copy_time(1), None)]
    assert not reviews.copier.entered.is_set() and reviews.host.closed == [child]


async def test_a_closed_chat_still_tells_what_changed(reviews: Reviews) -> None:
    child = (await reviews.ask(role="review")).child
    reviews.copier.changed = ["a.txt"]
    reviews.turn(child, "One fault.")
    await reviews.host.close(child)
    await reviews.settle()
    await reviews.folders.close()
    assert not reviews.folder(child).exists() and reviews.view().moved == 1
    assert await reviews.handovers.moved(CALLER, 1) == ["a.txt"]


async def test_the_next_launch_knows_what_was_read_and_leaves_no_copy(reviews: Reviews) -> None:
    reviews.copier.changed = ["a.txt", "b.txt"]
    done = await reviews.reviewed()
    killed = (await reviews.ask(role="review")).child
    await reviews.settle()

    reviews.restart()
    reviews.folders.sweep()
    await reviews.folders.close()

    assert list((reviews.tmp_path / "data" / "review-runs").iterdir()) == []
    [first, second] = reviews.handovers.views(CALLER)
    assert (first.role, first.copied_at, first.moved) == ("review", copy_time(1), 2)
    assert (second.child, second.state, second.role) == (killed, "interrupted", "review")
    assert (second.copied_at, second.moved) == (copy_time(2), None)
    assert await reviews.handovers.moved(CALLER, 1) is None
    again = await reviews.follow_up(1)
    assert (again.child, again.role, again.copied_at) == (done, "review", copy_time(3))


async def test_an_agent_can_review_without_write_modes(
    reviews: Reviews, monkeypatch: pytest.MonkeyPatch
) -> None:
    from dataclasses import replace

    from viki_agent.drivers import roster

    monkeypatch.setattr(roster, "CODEX", replace(provider("codex"), worker_modes=None))
    assert (await reviews.ask("codex", role="review")).state == "working"
