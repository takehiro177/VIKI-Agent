"""The idea run's trigger and its holds through the engine's real pass, over a real store, agenda,
cycle and detectors on a fake clock, with the real idea host (`IdeaRuns`) over a fake session
manager that never starts Claude: with every hold open exactly one run starts for a line nothing
serves, and none for a served line or one that has not waited; each hold starts nothing and is not
remembered (the switch, the daily limit, a run in flight, Decision off or paused, no window open,
quiet hours, the plan brake, Never send changed or unusable, a line under Never send, a tried line,
Stop all within a cadence); the pass never awaits the run. Then Stop all and the calls view through
the service, the run's own session left out of the picture, and the server's wiring."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Callable, Iterator
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from tests.conversations.test_session import Drivers, gated
from tests.decision_loop.test_engine import DAY, JST, LOGGER, SCOPE, Detect, Rig, observation
from tests.decision_loop.test_engine_gates import in_flight
from tests.decision_loop.test_engine_picture import FakeChats, chat
from tests.decision_loop.test_idea_runs import DONE, FakeManager, text
from tests.decision_loop.test_server_wiring import PREFIX, WRITE, serving
from tests.decision_loop.test_server_wiring import Rig as ServerRig
from viki_agent import server
from viki_agent.automation.kanban import Card, KanbanRead
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import detectors
from viki_agent.decision_loop.chat_watch import ChatWatch
from viki_agent.decision_loop.contracts import OBSERVE_S
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.decision_loop.idea_runs import IdeaRuns, read_record, tried_hash
from viki_agent.decision_loop.key_store import DecisionKeyStore
from viki_agent.decision_loop.picture import ChatSource, PictureLine
from viki_agent.decision_loop.service import DecisionLoopService
from viki_agent.decision_loop.stats import DecisionLoopStats
from viki_agent.events import TurnDone, Usage
from viki_agent.session import SessionActor, SessionManager
from viki_agent.workspaces import WorkspaceService

GUARD_S = 30.0  # bounds a wait that settles in milliseconds; it never fires in a healthy run
HOUR = 3600.0
CHAT = "00000000-0000-4000-8000-0000000000f1"
LATER_CHAT = "00000000-0000-4000-8000-0000000000f2"
CARD_REF = "kanban/card-a.md"
QUIET: dict[str, object] = {  # the rig's wall is 21:00 in JST
    "notifications.quiet_start": "20:00",
    "notifications.quiet_end": "22:00",
}
NO_IDEAS = json.dumps({"ideas": []})


class HoldsRig(Rig):
    """`Rig` whose engine is given a chat source (`chats`) and an idea host (`runs`)."""

    chats: ChatSource | None = None
    runs: IdeaRuns | None = None
    manager: FakeManager

    def build(
        self, keys: DecisionKeyStore, detect: Detect = detectors.detect
    ) -> DecisionLoopEngine:
        return DecisionLoopEngine(
            self.store,
            self.agenda,
            keys,
            self.model,
            self.missions,
            self.presence,
            self.settings,
            self.gather,
            detect,
            clock=self.clock,
            attended=lambda: self.attended,
            zone=JST,
            plan_reading=lambda: self.reading,
            seats=self.seats,
            chats=self.chats,
            ideas=self.runs,
        )

    def attach(self, manager: Any, data: Path) -> IdeaRuns:
        """A new idea host over `manager` and `data`, which the engine is rebuilt with."""
        self.runs = IdeaRuns(manager, self.store, data, wake=lambda: self.engine.wake("mission"))
        self.engine = self.build(self.keys)
        return self.runs

    @property
    def ideas(self) -> IdeaRuns:
        assert self.runs is not None
        return self.runs

    async def recheck(self) -> None:
        """One pass; it never waits for an idea run, so a pass that did would hang here."""
        await asyncio.wait_for(self.engine.recheck(), GUARD_S)

    async def ended(self) -> None:
        """Until the run in flight has ended."""
        task = self.ideas._task
        assert task is not None
        await asyncio.wait_for(asyncio.shield(task), GUARD_S)


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[HoldsRig]:
    folder = tmp_path / "loop"
    folder.mkdir()
    (tmp_path / "data").mkdir()
    rig = HoldsRig(folder)
    rig.clock.advance(3 * HOUR)  # 21:00 in JST: room for a chat that failed 40 minutes ago
    rig.manager = FakeManager([])  # a turn that never ends: a run stays in flight until stopped
    rig.chats = FakeChats(failed_chat(rig, CHAT, 40))
    rig.attach(rig.manager, tmp_path / "data")
    yield rig
    await asyncio.wait_for(rig.engine.stop(), GUARD_S)
    await asyncio.wait_for(rig.ideas.close(), GUARD_S)


@pytest.fixture(autouse=True)
def no_failed_cycle(caplog: pytest.LogCaptureFixture) -> Iterator[None]:
    """A run held here is held by its hold, not by a pass that failed before it."""
    caplog.set_level(logging.WARNING)
    yield
    assert [record.getMessage() for record in caplog.records if record.name == LOGGER] == []


def failed_chat(rig: Rig, session_id: str, minutes: float) -> Any:
    return chat(session_id, rig.clock.monotonic() - minutes * 60.0, "failed")


def started(rig: HoldsRig) -> bool:
    return rig.ideas.running == SCOPE


def tried(rig: HoldsRig) -> tuple[str, ...]:
    return read_record(rig.store.get_json(SCOPE, "ideas"), DAY).tried


def line_of(rig: HoldsRig, key: str) -> PictureLine:
    picture = rig.engine.picture
    assert picture is not None
    (found,) = [line for line in picture.lines if line.key == key]
    return found


def add_unserved_card(rig: HoldsRig) -> None:
    """Leave a card in the picture with no matching item, so it can trigger an idea run."""
    rig.store.mute(SCOPE, "card_needs_you", rig.clock.wall())
    card = Card(CARD_REF, "Card a", "review", (), rig.clock.wall() - timedelta(hours=1))
    rig.observation = replace(observation(), kanban=KanbanRead((card,), (), True))


async def sent_listing(rig: HoldsRig) -> str:
    async with asyncio.timeout(GUARD_S):
        await rig.manager.session.handed.wait()
    return rig.manager.session.sent[0].partition("Items already open:")[0]


async def made(rig: HoldsRig, count: int = 1) -> None:
    """Until the fake manager has created `count` sessions, the record written before each."""
    async with asyncio.timeout(GUARD_S):
        while len(rig.manager.created) < count:
            rig.manager.made.clear()
            await rig.manager.made.wait()


# ---- with every hold open ----------------------------------------------------------------------


async def test_with_every_hold_open_one_run_starts_and_the_pass_never_awaits_it(
    rig: HoldsRig,
) -> None:
    await rig.recheck()  # the run never ends: the pass returned without it

    assert started(rig)
    task = rig.ideas._task
    assert task is not None and not task.done()
    await made(rig)
    ((_session, launch),) = rig.manager.created
    assert launch == {"read_only_tools": True, "no_tools": True}
    line = line_of(rig, CHAT)
    assert tried(rig) == (tried_hash(line),)
    record = read_record(rig.store.get_json(SCOPE, "ideas"), DAY)
    assert record.runs == 1  # counted on the user's day in their zone


async def test_a_run_counts_on_the_users_day(rig: HoldsRig) -> None:
    rig.clock.advance(4 * HOUR)  # 16:00 on the 21st in UTC is 01:00 on the 22nd in JST
    rig.chats = FakeChats(failed_chat(rig, CHAT, 40))
    rig.engine = rig.build(rig.keys)
    await rig.recheck()
    await made(rig)
    stored = rig.store.get_json(SCOPE, "ideas")
    assert isinstance(stored, dict) and (stored["day"], stored["runs"]) == ("2026-10-22", 1)


async def test_a_served_line_starts_no_run(rig: HoldsRig) -> None:
    rig.chats = FakeChats(failed_chat(rig, CHAT, 120))  # Chat failed fits a two-hour-old failure
    rig.engine = rig.build(rig.keys)
    await rig.recheck()
    assert "act_chat_failed" in [row["candidate"] for row in rig.rows("decision_items")]
    assert not started(rig) and rig.store.get_json(SCOPE, "ideas") is None


async def test_a_line_that_has_not_waited_starts_no_run(rig: HoldsRig) -> None:
    rig.chats = FakeChats(failed_chat(rig, CHAT, 10))
    rig.engine = rig.build(rig.keys)
    await rig.recheck()
    assert not started(rig) and rig.store.get_json(SCOPE, "ideas") is None


# ---- a hold saved while the pass is in flight --------------------------------------------------


def saving(rig: HoldsRig, hold: str) -> tuple[Callable[[], None], Callable[[], None]]:
    """What the user does while the pass is in flight for `hold`, and how it is undone."""
    values: dict[str, dict[str, object]] = {
        "switch_off": {"decision.ideas": False},
        "limit_zero": {"decision.limit.idea": 0},
        "decision_off": {"decision.enabled": False},
        "paused": {"decision.paused_until": stamp(rig.clock.wall() + timedelta(hours=1))},
        "quiet": QUIET,
        "never_send_changed": {"decision.never_send": json.dumps(["90-private/"])},
        "never_send_unusable": {"decision.never_send": "not a list"},
    }
    before = {name: rig.values.get(name) for name in values.get(hold, {})}

    def save() -> None:
        if hold == "unattended":  # the last app window closed
            rig.attended = False
        elif hold == "brake":  # no plan reading holds every start that spends plan
            rig.reading = None
        elif hold == "stop_all":
            rig.engine.note_stop_all()
        else:
            rig.values.update(values[hold])

    def undo() -> None:
        if hold == "unattended":
            rig.attended = True
        elif hold == "brake":
            rig.reading = {"status": "allowed", "utilization": 0.1}
        elif hold == "stop_all":  # the hold lasts a cadence: "change", one minute
            rig.clock.advance(OBSERVE_S, wall=False)
        else:
            for name, value in before.items():
                if value is None:
                    rig.values.pop(name, None)
                else:
                    rig.values[name] = value

    return save, undo


@pytest.mark.parametrize(
    "hold",
    [
        "switch_off",
        "limit_zero",
        "decision_off",
        "paused",
        "unattended",
        "quiet",
        "brake",
        "never_send_changed",
        "never_send_unusable",
        "stop_all",
    ],
)
async def test_a_hold_saved_mid_pass_starts_nothing_and_is_not_remembered(
    rig: HoldsRig, monkeypatch: pytest.MonkeyPatch, hold: str
) -> None:
    """The user saves a change after the pass read its settings: the run reads them again just
    before it would start, so none starts and nothing is spent; once undone, the next pass starts
    it."""
    save, undo = saving(rig, hold)
    in_flight(rig, monkeypatch, save)
    await rig.recheck()
    assert not started(rig) and rig.ideas._task is None
    assert rig.store.get_json(SCOPE, "ideas") is None

    undo()
    rig.clock.advance(60.0)
    await rig.recheck()
    assert started(rig)


# ---- holds that stand before the pass ----------------------------------------------------------


async def test_the_switch_off_starts_nothing(rig: HoldsRig) -> None:
    rig.values["decision.ideas"] = False
    await rig.recheck()
    assert not started(rig)
    rig.values["decision.ideas"] = True
    rig.clock.advance(60.0)
    await rig.recheck()
    assert started(rig)


async def test_a_spent_daily_limit_starts_nothing(rig: HoldsRig) -> None:
    spent = {"day": DAY, "runs": 3, "tried": []}
    rig.store.set_json(SCOPE, "ideas", spent, rig.clock.wall())
    await rig.recheck()
    assert not started(rig)
    # Another day's count is not today's; a higher limit leaves room today.
    rig.store.set_json(SCOPE, "ideas", {**spent, "day": "2026-10-20"}, rig.clock.wall())
    rig.clock.advance(60.0)
    await rig.recheck()
    assert started(rig)


async def test_a_higher_limit_leaves_room(rig: HoldsRig) -> None:
    rig.store.set_json(SCOPE, "ideas", {"day": DAY, "runs": 3, "tried": []}, rig.clock.wall())
    rig.values["decision.limit.idea"] = 4
    await rig.recheck()
    assert started(rig)


async def test_stop_all_within_a_cadence_starts_nothing(rig: HoldsRig) -> None:
    rig.engine.note_stop_all()
    rig.clock.advance(OBSERVE_S - 1.0, wall=False)
    await rig.recheck()
    assert not started(rig)
    rig.clock.advance(1.0, wall=False)  # a cadence after the Stop all
    await rig.recheck()
    assert started(rig)


async def test_a_run_in_flight_holds_another_start(rig: HoldsRig) -> None:
    await rig.recheck()
    first = rig.ideas._task
    assert started(rig) and first is not None
    await made(rig)
    # A second chat fails; the first run is still in flight, so none starts for it.
    rig.chats = FakeChats(failed_chat(rig, CHAT, 40), failed_chat(rig, LATER_CHAT, 35))
    rig.engine = rig.build(rig.keys)
    rig.clock.advance(60.0)
    await rig.recheck()
    assert rig.ideas._task is first and len(rig.manager.created) == 1

    rig.ideas.stop()
    await rig.ended()
    rig.clock.advance(60.0)
    await rig.recheck()
    await made(rig, 2)
    assert tried(rig)[-1] == tried_hash(line_of(rig, LATER_CHAT))  # the first chat was tried


async def test_a_tried_line_starts_no_second_run(rig: HoldsRig) -> None:
    rig.manager.events = [text(NO_IDEAS), DONE]  # the run ends with no idea
    await rig.recheck()
    assert started(rig)
    await rig.ended()
    assert not started(rig)
    rig.clock.advance(60.0)
    await rig.recheck()
    assert not started(rig) and len(rig.manager.created) == 1


@pytest.mark.parametrize("rule", ["kanban/", "#private"], ids=["folder", "tag"])
async def test_a_line_under_never_send_is_held_and_other_lines_are_not(
    rig: HoldsRig, rule: str
) -> None:
    """A card's note under a Never send folder, or any card while a tag rule stands (its tags are
    unknown), stays out of the run; the chat beside it does not."""
    add_unserved_card(rig)
    rig.values["decision.never_send"] = json.dumps([rule])
    await rig.recheck()
    assert started(rig)
    await made(rig)
    assert tried(rig) == (tried_hash(line_of(rig, CHAT)),)
    line_of(rig, CARD_REF)  # the card is on the picture, held out of the run only
    assert "card that needs you" not in await sent_listing(rig)


async def test_with_never_send_on_another_folder_the_card_is_tried(rig: HoldsRig) -> None:
    add_unserved_card(rig)
    rig.values["decision.never_send"] = json.dumps(["90-private/"])
    await rig.recheck()
    await made(rig)
    assert set(tried(rig)) == {tried_hash(line_of(rig, CHAT)), tried_hash(line_of(rig, CARD_REF))}
    assert "card that needs you" in await sent_listing(rig)


# ---- the service -------------------------------------------------------------------------------


def service_of(rig: HoldsRig) -> DecisionLoopService:
    active = SimpleNamespace(
        workspace=SimpleNamespace(workspace_id=SCOPE, kind="vault", persistent=True),
        chat_only=False,
    )
    workspaces = SimpleNamespace(
        resolve_active=lambda: active, get=lambda _id: SimpleNamespace(policy="ordinary")
    )
    return DecisionLoopService(
        cast(WorkspaceService, workspaces),
        rig.engine,
        rig.store,
        rig.agenda,
        DecisionLoopStats(rig.state),
        rig.keys,
        rig.missions,
        rig.presence,
        rig.settings,
        now=rig.clock.wall,
        plan_reading=lambda: rig.reading,
        ideas=rig.ideas,
    )


async def test_stop_all_stops_a_run_in_flight_and_the_calls_view_shows_it(rig: HoldsRig) -> None:
    service = service_of(rig)
    assert (await service.calls())["last_idea_run"] is None
    await rig.recheck()
    await made(rig)
    session = rig.manager.session
    async with asyncio.timeout(GUARD_S):
        await session.handed.wait()

    await service.stop_missions()
    await rig.ended()

    assert not started(rig) and session.interrupted == 1
    last = (await service.calls())["last_idea_run"]
    assert last == {
        "at": stamp(rig.clock.wall()),
        "digest": session.sent[0],
        "reason": "stopped",
        "kept": 0,
        "dropped": {},
    }


async def test_the_calls_view_shows_a_finished_runs_record(rig: HoldsRig) -> None:
    rig.manager.events = [text("not json"), DONE]
    service = service_of(rig)
    await rig.recheck()
    await rig.ended()
    last = (await service.calls())["last_idea_run"]
    assert last is not None and (last["reason"], last["kept"]) == ("", 0)
    assert last["dropped"] == {"reply_not_json": 1}


# ---- the run's own session ---------------------------------------------------------------------


async def test_the_idea_runs_own_session_never_shows_in_the_picture(
    rig: HoldsRig, tmp_path: Path
) -> None:
    """Over the real session manager and chat watch, observed as the server observes every chat:
    the idea run's read-only session, even one whose turn failed, is no chat line."""
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    watch = ChatWatch(monotonic=rig.clock.monotonic)

    def observe(actor: SessionActor, envelope: Any) -> None:  # as server.py's observer
        watch.observe(actor.session_id, actor.read_only_tools, envelope)

    manager.bind_observer(observe)
    add_unserved_card(rig)
    rig.chats = watch
    host = rig.attach(manager, tmp_path / "data")
    try:
        await rig.recheck()
        assert started(rig)
        async with asyncio.timeout(GUARD_S):
            while not drivers.made:
                drivers.created.clear()
                await drivers.created.wait()
        (_driver, launch, _prefs, emit) = drivers.made[0]
        assert launch.read_only_tools and launch.no_tools
        emit(TurnDone(status="error", usage=Usage()))  # the run's turn fails
        await rig.ended()

        rig.clock.advance(60.0)
        await rig.recheck()
        picture = rig.engine.picture
        assert picture is not None
        assert [line.kind for line in picture.lines] == ["card"]
        assert picture.counts["chats"] == 0 and watch.snapshot() == ()
    finally:
        await asyncio.wait_for(host.close(), GUARD_S)
        await asyncio.wait_for(manager.close_all(), GUARD_S)


# ---- the server --------------------------------------------------------------------------------


async def test_the_server_builds_the_idea_host_for_the_engine_and_the_service(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The one host create_app builds, over the app's session manager, the Decision store and the
    data folder, is the engine's; its end wakes the engine; Stop all stops it; the calls view
    carries its last run; and shutdown closes it once the engine has stopped."""
    built: list[IdeaRuns] = []
    stops: list[str] = []
    closed_after: list[list[str]] = []
    holder: list[ServerRig] = []

    class Recording(IdeaRuns):
        def __init__(self, manager: Any, store: Any, data_dir: Path, **kwargs: Any) -> None:
            super().__init__(manager, store, data_dir, **kwargs)
            built.append(self)

        def stop(self) -> None:
            stops.append("stop")
            super().stop()

        async def close(self) -> None:
            closed_after.append(list(holder[0].events))
            await super().close()

    monkeypatch.setattr(server, "IdeaRuns", Recording)
    rig = ServerRig(tmp_path, monkeypatch)
    holder.append(rig)
    (host,) = built
    engine = rig.engine
    assert engine is not None and engine._ideas is host
    assert host._root == tmp_path / "data" / "idea-runs"
    assert host._store is engine._store
    assert isinstance(host._manager, SessionManager)
    async with serving(rig.app) as client:
        await rig.cycles(1)
        calls = await client.get(f"{PREFIX}calls", headers=WRITE)
        assert calls.status_code == 200 and calls.json()["last_idea_run"] is None
        stopped = await client.post(f"{PREFIX}missions/stop", headers=WRITE)
        assert stopped.status_code == 200 and stops == ["stop"]
        assert host._wake is not None
        engine._wake_due = None
        host._wake()
        assert engine._wake_due is not None
        assert closed_after == []
    (seen,) = closed_after
    assert seen[-2:] == ["stop", "stopped"]
