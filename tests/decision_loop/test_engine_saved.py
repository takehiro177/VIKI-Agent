"""Saved actions through the engine's real pass, over a real store, agenda, cycle and missions on a
fake clock, a fake chat watch and a fake idea host: a saved action in shadow drops no other
candidate, takes no place in the `MAX_OPEN_ITEMS` cut, is kept to `MAX_SHADOW` a pass and still
stored silent, and the idea run is not told it serves its line; a by-itself saved plan starts only
under Prepare drafts Allowed, within its daily limit, and is held by Stop all, the plan brake,
Never send and quiet hours; a name whose plans the owner keeps turning down (its missions' stored
answers, by `second_looks.yields`' rule) starts nothing by itself until its Try again stamp moves,
while accepted or kept plans and item feedback alone pause nothing; with no saved record installed
a pass is as before. Last, the store's typed helpers for those stamps."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Callable, Iterator, Sequence
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.test_engine import JST, KEY, LOGGER, PREPARE, SCOPE, observation, task
from tests.decision_loop.test_engine_ideas import FakeIdeas, reply
from tests.decision_loop.test_engine_picture import Detect, FakeChats, PictureRig, chat
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import action_registry, detectors, ideas, saved_actions, second_looks
from viki_agent.decision_loop import engine as engine_module
from viki_agent.decision_loop import store as store_module
from viki_agent.decision_loop.action_registry import ActionRecord
from viki_agent.decision_loop.contracts import (
    OBSERVE_S,
    SECOND_LOOK_ANSWERED,
    SECOND_LOOK_WINDOW,
    Candidate,
    DecisionLoopError,
    DecisionSettings,
    MissionRecord,
    item_key,
)
from viki_agent.decision_loop.cycle import CycleResult
from viki_agent.decision_loop.detectors import Observation
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.decision_loop.key_store import DecisionKeyStore
from viki_agent.decision_loop.overlap import drop_repeats
from viki_agent.decision_loop.picture import PictureLine
from viki_agent.decision_loop.saved_actions import SavedRow, Shape
from viki_agent.decision_loop.store import SAVED_RESTARTS
from viki_agent.events import TurnDone, Usage

GUARD_S = 30.0  # bounds a wait that settles in milliseconds; it never fires in a healthy run
HOUR = 3600.0
PROPOSAL = "00000000-0000-4000-8000-0000000000d1"
CREATED = "2026-10-14T09:00:00.000Z"
QUIET: dict[str, object] = {  # the rig's wall is 21:00 in JST
    "notifications.quiet_start": "20:00",
    "notifications.quiet_end": "22:00",
}
LOW_USE: dict[str, object] = {"status": "allowed", "utilization": 0.1}
SAVED = "saved_actions"  # the store's JSON name for the saved actions' restart stamps
ACCEPTED, REJECTED = "accepted:other", "rejected:other"  # a plan mission's stored answers


def chat_id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012x}"


def saved(
    kind: str,
    flag: str,
    steps: tuple[str, ...],
    *,
    state: str = "shadow",
    by_itself: bool = False,
) -> ActionRecord:
    """The saved record a table row of this shape stands for (`saved_actions.record_of`)."""
    shape = Shape(kind, flag, steps, None)
    name = saved_actions.name_for(shape, ())
    assert name is not None
    row = SavedRow(
        name=name,
        scope=SCOPE,
        proposal_id=PROPOSAL,
        shape=saved_actions.shape_hash(shape),
        line_kind=kind,
        flag=flag,
        steps=" ".join(steps),
        draft=None,
        state=state,
        by_itself=int(by_itself),
        created_at=CREATED,
        shadow_until=CREATED,
        updated_at=CREATED,
        turned_on_at=CREATED if state == "on" else None,
        retired_at=None,
        revision=1,
    )
    record = saved_actions.record_of(row)
    assert record is not None
    return record


def plan(*, by_itself: bool = True) -> ActionRecord:
    """A live saved plan action on a failed chat."""
    return saved("chat", "failed", ("open", "plan"), state="on", by_itself=by_itself)


@pytest.fixture
def install() -> Iterator[Callable[..., None]]:
    """`action_registry.install`, restored to the built-in and look records afterwards."""

    def put(*records: ActionRecord) -> None:
        action_registry.install(records)

    yield put
    action_registry.install(())


class SavedRig(PictureRig):
    """`PictureRig` whose engine is given an idea host (`ideas`) and whose `detect` adds the
    installed saved actions' candidates (`saved_actions.candidates`) after the detectors' own, or
    before them while `saved_first`; `detected` keeps each pass's list."""

    ideas: FakeIdeas | None = None
    saved_first = False

    def build(
        self, keys: DecisionKeyStore, detect: Detect = detectors.detect
    ) -> DecisionLoopEngine:
        self.seen: list[Observation] = []
        self.detected: list[list[Candidate]] = []

        def plus(
            obs: Observation,
            settings: DecisionSettings,
            missions: Sequence[MissionRecord],
            now: datetime,
        ) -> Sequence[Candidate]:
            self.seen.append(obs)
            own = [
                found
                for found in detect(obs, settings, missions, now)
                if not action_registry.is_saved_name(found.type)
            ]
            mine = saved_actions.candidates(obs.picture, obs.scope, now)
            found = [*mine, *own] if self.saved_first else [*own, *mine]
            self.detected.append(found)
            return found

        return DecisionLoopEngine(
            self.store,
            self.agenda,
            keys,
            self.model,
            self.missions,
            self.presence,
            self.settings,
            self.gather,
            plus,
            clock=self.clock,
            attended=lambda: self.attended,
            zone=JST,
            plan_reading=lambda: self.reading,
            seats=self.seats,
            chats=self.chats,
            ideas=self.ideas,
        )

    def failed(self, *numbers_minutes: tuple[int, float]) -> None:
        """Rebuild with chats `numbers_minutes`, each one's turn failed that many minutes ago."""
        now = self.clock.monotonic()
        self.rebuild(
            FakeChats(*(chat(chat_id(n), now - m * 60.0, "failed") for n, m in numbers_minutes))
        )

    async def recheck(self) -> None:
        await asyncio.wait_for(self.engine.recheck(), GUARD_S)


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[SavedRig]:
    folder = tmp_path / "loop"
    folder.mkdir()
    rig = SavedRig(folder)
    rig.observation = observation()
    rig.clock.advance(3 * HOUR)  # 21:00 in JST: room for chats that went quiet hours ago
    yield rig
    await asyncio.wait_for(rig.engine.stop(), GUARD_S)


@pytest.fixture(autouse=True)
def no_failed_cycle(caplog: pytest.LogCaptureFixture) -> Iterator[None]:
    """Each start held here is held by its rule, not by a pass that failed before it."""
    caplog.set_level(logging.WARNING)
    yield
    assert [record.getMessage() for record in caplog.records if record.name == LOGGER] == []


def items_of(rig: SavedRig, name: str) -> list[dict[str, Any]]:
    return [row for row in rig.rows("decision_items") if row["candidate"] == name]


def started(rig: SavedRig, name: str) -> list[MissionRecord]:
    """The running missions of `name`'s items."""
    keys = {row["item_key"] for row in items_of(rig, name)}
    return [mission for mission in rig.missions.running() if mission.item_key in keys]


def asked_to_start(rig: SavedRig, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The item key of every mission start the engine asks for, made or refused."""
    asked: list[str] = []
    start = rig.missions.start

    async def counted(scope: str, item: Any, work: str, **options: Any) -> MissionRecord:
        asked.append(item.item_key)
        return await start(scope, item, work, **options)

    monkeypatch.setattr(rig.missions, "start", counted)
    return asked


def _never(_line: PictureLine) -> bool:
    return False


# ---- a shadow action stays out of the overlap rule and the cut ---------------------------------


async def test_a_shadow_action_drops_no_built_in_action_and_is_stored_silent(
    rig: SavedRig, install: Callable[..., None]
) -> None:
    """Listed first for the same chat and fact, a shadow action would win the overlap rule's tie;
    it never enters the rule, so Chat failed stays and the shadow item is still stored, silent."""
    shadow = saved("chat", "failed", ("open",))
    install(shadow)
    rig.saved_first = True
    rig.failed((1, 120))
    await rig.recheck()

    (built_in,) = items_of(rig, "act_chat_failed")
    assert built_in["state"] == "open" and built_in["level"] != "silent"
    (held,) = items_of(rig, shadow.name)
    assert held["level"] == "silent"


async def test_a_shadow_action_takes_no_place_in_the_cut(
    rig: SavedRig, install: Callable[..., None], monkeypatch: pytest.MonkeyPatch
) -> None:
    """With room for one item, the shadow item ("My ...") would sort ahead of Chat failed; it is
    added after the cut, so Chat failed keeps the place and the shadow item is still stored."""
    monkeypatch.setattr(engine_module, "MAX_OPEN_ITEMS", 1)
    shadow = saved("chat", "unopened", ("open",))
    install(shadow)
    now = rig.clock.monotonic()
    rig.rebuild(
        FakeChats(
            chat(chat_id(1), now - 2 * HOUR, "failed"),  # Chat failed fits it
            chat(chat_id(2), now - HOUR, "done"),  # unopened: only the shadow action fits yet
        )
    )
    await rig.recheck()

    (built_in,) = items_of(rig, "act_chat_failed")
    assert built_in["state"] == "open" and built_in["level"] != "silent"
    (held,) = items_of(rig, shadow.name)
    assert held["level"] == "silent"


async def test_a_shadow_action_hides_no_idea(rig: SavedRig, install: Callable[..., None]) -> None:
    """An idea the host keeps for a failed chat stays listed beside a shadow action for the same
    chat and fact, which the overlap rule would otherwise rank above it."""
    host = rig.ideas = FakeIdeas()
    rig.failed((1, 40))  # 40 minutes: no built-in action fits yet
    await rig.recheck()
    _, inputs, now = host.considered[-1]
    digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
    ((target, _line),) = digest.ids.items()
    found, dropped = ideas.parse_reply(reply(target, f"F{target[1:]}.1"), digest)
    assert not dropped
    host.ideas = list(found)

    shadow = saved("chat", "failed", ("open",))
    install(shadow)
    rig.clock.advance(60.0)
    await rig.recheck()

    (idea,) = items_of(rig, "act_idea")
    assert idea["state"] == "open"
    (held,) = items_of(rig, shadow.name)
    assert held["level"] == "silent"


async def test_the_idea_run_is_not_told_a_shadow_action_serves_its_line(
    rig: SavedRig, install: Callable[..., None]
) -> None:
    """The host's inputs leave the shadow candidate out of what the pass served and its open item
    out of the open types, so the line is still one nothing serves."""
    host = rig.ideas = FakeIdeas()
    shadow = saved("chat", "failed", ("open",))
    install(shadow)
    rig.failed((1, 40))
    await rig.recheck()

    (held,) = items_of(rig, shadow.name)
    assert (held["state"], held["level"]) == ("open", "silent")
    _, inputs, now = host.considered[-1]
    assert shadow.name not in [found.type for found in inputs.served]
    assert shadow.name not in inputs.open_types
    digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
    assert [(line.key, line.flag) for line in digest.ids.values()] == [(chat_id(1), "failed")]


async def test_a_pass_keeps_at_most_max_shadow_shadow_candidates(
    rig: SavedRig, install: Callable[..., None], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine_module, "MAX_SHADOW", 1)
    shadow = saved("chat", "failed", ("open",))
    install(shadow)
    rig.failed((1, 40), (2, 40))
    await rig.recheck()
    assert len(rig.detected[-1]) == 2  # both lines matched; the pass keeps one
    assert len(items_of(rig, shadow.name)) == 1


# ---- a by-itself saved plan starts like a look ---------------------------------------------------


@pytest.mark.parametrize(
    ("grant", "starts"),
    [("allowed", 1), ("ask", 0), ("off", 0)],
    ids=["allowed", "ask", "off"],
)
async def test_a_by_itself_plan_starts_under_allowed_only(
    rig: SavedRig,
    install: Callable[..., None],
    monkeypatch: pytest.MonkeyPatch,
    grant: str,
    starts: int,
) -> None:
    record = plan()
    install(record)
    rig.values["decision.grant.prepare"] = grant
    rig.failed((1, 40))
    asked = asked_to_start(rig, monkeypatch)
    await rig.recheck()
    assert len(asked) == len(started(rig, record.name)) == starts  # the engine asks none either
    (row,) = items_of(rig, record.name)
    assert row["state"] == "open"


async def test_a_plan_not_set_to_start_by_itself_starts_nothing(
    rig: SavedRig, install: Callable[..., None]
) -> None:
    record = plan(by_itself=False)
    install(record)
    rig.failed((1, 40))
    await rig.recheck()
    assert started(rig, record.name) == []


@pytest.mark.parametrize(("limit", "starts"), [(0, 0), (1, 1)], ids=["spent", "room"])
async def test_a_by_itself_plan_starts_within_the_drafts_limit(
    rig: SavedRig, install: Callable[..., None], limit: int, starts: int
) -> None:
    record = plan()
    install(record)
    rig.values["decision.limit.drafts"] = limit
    rig.failed((1, 40))
    await rig.recheck()
    assert len(started(rig, record.name)) == starts


def holding(rig: SavedRig, hold: str) -> tuple[Callable[[], None], Callable[[], None]]:
    """How `hold` is put in place before a pass, and how it is lifted."""

    def put() -> None:
        if hold == "stop_all":
            rig.engine.note_stop_all()
        elif hold == "brake":  # no plan reading holds every start that spends plan
            rig.reading = None
        elif hold == "never_send":
            rig.values["decision.never_send"] = "not a list"
        else:
            rig.values.update(QUIET)

    def lift() -> None:
        if hold == "stop_all":  # the hold lasts a cadence: "change", one minute
            rig.clock.advance(OBSERVE_S, wall=False)
        elif hold == "brake":
            rig.reading = LOW_USE
        elif hold == "never_send":
            rig.values.pop("decision.never_send")
        else:
            for name in QUIET:
                rig.values.pop(name)

    return put, lift


@pytest.mark.parametrize("hold", ["stop_all", "brake", "never_send", "quiet"])
async def test_each_hold_stops_a_by_itself_plan_until_it_lifts(
    rig: SavedRig, install: Callable[..., None], hold: str
) -> None:
    """Held, the start is not made and not remembered: once the hold lifts, the next pass starts
    the same item."""
    record = plan()
    install(record)
    rig.failed((1, 40))
    put, lift = holding(rig, hold)
    put()
    await rig.recheck()
    (row,) = items_of(rig, record.name)
    assert row["state"] == "open" and started(rig, record.name) == []

    lift()
    rig.clock.advance(1.0)
    await rig.recheck()
    (mission,) = started(rig, record.name)
    assert mission.item_key == row["item_key"]


# ---- a by-itself plan the owner keeps turning down pauses ------------------------------------


async def listed(rig: SavedRig, record: ActionRecord, count: int) -> list[str]:
    """The keys of `count` items of `record`, each on its own failed chat and shown, made under
    Ask first so that none starts."""
    rig.values["decision.grant.prepare"] = "ask"
    per_pass = 5  # `picture.MAX_LINES_PER_KIND`
    for first in range(0, count, per_pass):
        rig.clock.advance(60.0)
        rig.failed(*((n, 40) for n in range(100 + first, 100 + min(first + per_pass, count))))
        await rig.recheck()
    keys = [row["item_key"] for row in items_of(rig, record.name)]
    assert len(keys) == count
    rig.agenda.mark(SCOPE, keys, "shown", rig.clock.wall())
    rig.values["decision.grant.prepare"] = "allowed"
    return keys


def turned_down(rig: SavedRig, keys: Sequence[str], value: str = "wrong") -> None:
    """The owner's item feedback `value` on each item of `keys`: Not useful ("wrong") or Stop
    these ("mute")."""
    for key in keys:
        item = rig.agenda.item(SCOPE, key)
        assert item is not None
        rig.store.feedback(
            SCOPE,
            episode_id=item.episode_id,
            value=value,
            reason=None,
            source="launcher",
            now=rig.clock.wall(),
        )


def answered(rig: SavedRig, keys: Sequence[str], reasons: Sequence[str]) -> list[str]:
    """A done plan mission of each item of `keys`, ended with the matching one of `reasons` as
    `MissionService` stores the owner's answer, started two days ago: inside the learning window,
    outside today's drafts limit. Answers the mission ids."""
    at = stamp(rig.clock.wall() - timedelta(days=2))
    ids = [chat_id(500 + n) for n in range(len(keys))]
    with rig.state._connection(write=True) as connection:
        for n, (key, reason) in enumerate(zip(keys, reasons, strict=True)):
            connection.execute(
                "INSERT INTO decision_missions (mission_id,scope,session_id,item_key,work,state,"
                "reason,body,created_at,updated_at,deadline_at,finished_at) "
                "VALUES (?,?,?,?,'prepare','done',?,?,?,?,?,?)",
                (ids[n], SCOPE, chat_id(600 + n), key, reason, b"xx", at, at, at, at),
            )
    return ids


async def starts_next(rig: SavedRig, record: ActionRecord) -> int:
    """How many of `record`'s plans the next pass starts, for a fresh failed chat."""
    rig.clock.advance(60.0)
    rig.failed((1, 40))
    await rig.recheck()
    return len(started(rig, record.name))


async def test_a_name_whose_plans_the_owner_turns_down_pauses_until_its_stamp_moves(
    rig: SavedRig, install: Callable[..., None]
) -> None:
    record = plan()
    install(record)
    keys = await listed(rig, record, SECOND_LOOK_ANSWERED)
    answered(rig, keys, [REJECTED] * SECOND_LOOK_ANSWERED)

    rig.clock.advance(60.0)
    rig.failed((1, 40))
    await rig.recheck()
    fresh = item_key(record.name, chat_id(1), _window(rig, chat_id(1)))
    found = rig.agenda.item(SCOPE, fresh)
    assert found is not None and found.state == "open"
    assert "start_prepare" in [action.type for action in found.body.actions]  # the owner's start
    assert started(rig, record.name) == []

    rig.clock.advance(60.0)
    rig.store.restart_saved(SCOPE, record.name, rig.clock.wall())  # Try again
    await rig.recheck()
    (mission,) = started(rig, record.name)
    assert mission.item_key == fresh


@pytest.mark.parametrize(
    ("reasons", "starts"),
    [
        ([REJECTED] * (SECOND_LOOK_ANSWERED - 1), 1),
        ([ACCEPTED] * 3 + [REJECTED] * 7, 1),  # one in four accepted, or more
        ([ACCEPTED] * 2 + [REJECTED] * 8, 0),
        (["nothing"] * SECOND_LOOK_ANSWERED, 0),  # found nothing counts, as for a project plan
        ([""] * SECOND_LOOK_ANSWERED, 1),  # plans nobody answered
    ],
    ids=["one_short", "one_in_four_accepted", "too_few_accepted", "found_nothing", "unanswered"],
)
async def test_the_plans_answers_decide_the_pause_by_the_second_looks_rule(
    rig: SavedRig, install: Callable[..., None], reasons: list[str], starts: int
) -> None:
    record = plan()
    install(record)
    answered(rig, await listed(rig, record, len(reasons)), reasons)
    assert await starts_next(rig, record) == starts


@pytest.mark.parametrize("case", ["accepted", "kept"])
async def test_accepted_or_kept_plans_do_not_pause_whatever_the_items_feedback(
    rig: SavedRig, install: Callable[..., None], case: str
) -> None:
    """Every item is marked Not useful, but the plans' answers decide: accepted plans, or plans
    turned down while their chats stay open (Keep planning, which `second_look_rows` reads as
    neither), pause nothing."""
    record = plan()
    install(record)
    keys = await listed(rig, record, SECOND_LOOK_ANSWERED)
    turned_down(rig, keys)
    reason = ACCEPTED if case == "accepted" else REJECTED
    ids = answered(rig, keys, [reason] * SECOND_LOOK_ANSWERED)
    if case == "kept":
        rig.missions._pending = frozenset(ids)
    assert await starts_next(rig, record) == 1


async def test_item_feedback_alone_pauses_no_by_itself_plan(
    rig: SavedRig, install: Callable[..., None]
) -> None:
    record = plan()
    install(record)
    turned_down(rig, await listed(rig, record, SECOND_LOOK_ANSWERED))
    assert await starts_next(rig, record) == 1


@pytest.mark.parametrize("value", ["wrong", "mute"], ids=["not_useful", "stop_these"])
async def test_the_pause_reads_the_plans_answers_not_the_items_feedback(
    rig: SavedRig, install: Callable[..., None], monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """The read asks `MissionService.second_look_rows` for the names it is given, from the start
    of the learning window; Not useful and Stop these on their items count for nothing."""
    record = plan()
    install(record)
    turned_down(rig, await listed(rig, record, SECOND_LOOK_ANSWERED), value)
    asked: list[Any] = []
    read = rig.missions.second_look_rows

    def spy(scope: str, since: datetime, *, types: tuple[str, ...]) -> Any:
        asked.append((scope, since, types))
        return read(scope, since, types=types)

    monkeypatch.setattr(rig.missions, "second_look_rows", spy)
    wall = rig.clock.wall()
    settings = rig.settings()
    found = rig.engine._yields(SCOPE, wall, settings, (record.name,), SAVED_RESTARTS)
    assert asked == [(SCOPE, wall - SECOND_LOOK_WINDOW, (record.name,))]
    (trigger,) = found.triggers
    assert (trigger.look, trigger.made, trigger.rejected, trigger.paused) == (
        record.name,
        0,
        0,
        False,
    )
    assert second_looks.paused_looks(found) == ()


def _window(rig: SavedRig, session: str) -> str:
    picture = rig.picture()
    (line,) = [line for line in picture.lines if line.key == session]
    assert line.since is not None
    return str(int(line.since.timestamp() // timedelta(days=1).total_seconds()))


# ---- with no saved record installed, nothing changes -------------------------------------------


async def test_with_no_saved_record_a_pass_is_as_before(
    rig: SavedRig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same candidates in the same order reach the cycle and the idea host, the same start is
    made, and no saved-action store read runs."""
    assert not any(one.origin == "saved" for one in action_registry.REGISTRY.values())
    host = rig.ideas = FakeIdeas()
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    rig.values["decision.grant.prepare"] = "allowed"
    rig.observation = observation(task("Task a"))
    rig.failed((1, 120), (2, 40))
    ran: list[list[Candidate]] = []
    real = engine_module.run_cycle

    async def spy(ctx: Any, candidates: Sequence[Candidate], *, trigger: str) -> CycleResult:
        ran.append(list(candidates))
        return await real(ctx, candidates, trigger=trigger)

    reads: list[str] = []
    monkeypatch.setattr(engine_module, "run_cycle", spy)
    monkeypatch.setattr(
        rig.store, "saved_restarts", lambda *a: reads.append("restarts"), raising=False
    )
    draft_rows = rig.engine._stats.draft_rows

    def rows(*args: Any, **kwargs: Any) -> Any:
        reads.append("rows")
        return draft_rows(*args, **kwargs)

    monkeypatch.setattr(rig.engine._stats, "draft_rows", rows)
    look_rows = rig.missions.second_look_rows

    def looks(*args: Any, **kwargs: Any) -> Any:
        reads.append("looks")
        return look_rows(*args, **kwargs)

    monkeypatch.setattr(rig.missions, "second_look_rows", looks)
    await rig.recheck()

    expected = engine_module._first(drop_repeats(rig.detected[-1]))
    assert ran == [expected]
    _, inputs, _ = host.considered[-1]
    assert inputs.served == tuple(expected)
    assert reads == []
    (mission,) = rig.missions.running()
    assert mission.item_key == item_key("tasks_due", "10-projects/plan/tasks.md", "Task a")


# ---- the store's restart stamps ------------------------------------------------------------------


def test_saved_actions_is_a_json_name() -> None:
    assert store_module.SAVED_RESTARTS == "saved_actions"
    assert "saved_actions" in store_module.JSON_NAMES


async def test_a_restart_stamp_round_trips_per_name(rig: SavedRig) -> None:
    wall = rig.clock.wall()
    first, second = "act_my_chat_failed", "act_my_chat_failed_b"
    assert rig.store.saved_restarts(SCOPE) == {}
    assert rig.store.restart_saved(SCOPE, first, wall) == {first: wall}
    later = wall + timedelta(minutes=5)
    assert rig.store.restart_saved(SCOPE, second, later) == {first: wall, second: later}
    assert rig.store.saved_restarts(SCOPE) == {first: wall, second: later}
    assert rig.store.get_json(SCOPE, SAVED) == {first: stamp(wall), second: stamp(later)}
    # A later Try again moves only its own name's stamp.
    again = later + timedelta(minutes=5)
    assert rig.store.restart_saved(SCOPE, first, again) == {first: again, second: later}


@pytest.mark.parametrize(
    "value",
    [
        ["act_my_chat_failed"],
        {"act_chat_failed": "2026-10-21T09:00:00.000Z"},  # not a saved name
        {"act_my_chat_failed": "yesterday"},
        {"act_my_chat_failed": 1},
        {"act_my_chat_failed": "2026-10-21T09:00:00.000Z", "act_my_chat_stalled": None},
    ],
    ids=["list", "built_in_name", "bad_stamp", "number", "one_bad_entry"],
)
async def test_a_damaged_value_reads_as_no_stamps(rig: SavedRig, value: object) -> None:
    """A damaged value only makes a pause more likely; a Try again writes over it."""
    wall = rig.clock.wall()
    rig.store.set_json(SCOPE, SAVED, value, wall)
    assert rig.store.saved_restarts(SCOPE) == {}
    assert rig.store.restart_saved(SCOPE, "act_my_chat_failed", wall) == {
        "act_my_chat_failed": wall
    }


@pytest.mark.parametrize(
    "name", ["act_chat_failed", "act_idea", "act_my_", "act_my_Chat", 7], ids=str
)
async def test_a_restart_names_a_saved_name_only(rig: SavedRig, name: object) -> None:
    with pytest.raises(DecisionLoopError):
        rig.store.restart_saved(SCOPE, name, rig.clock.wall())  # type: ignore[arg-type]
    assert rig.store.get_json(SCOPE, SAVED) is None


async def test_the_stamps_keep_the_newest_names_within_the_value_cap(rig: SavedRig) -> None:
    wall = rig.clock.wall()
    letters = "abcdefghijklmnopqrstuvwxyz"
    names = [f"act_my_chat_failed_{a}{b}" for a in letters for b in letters[:3]]
    for offset, name in enumerate(names):
        rig.store.restart_saved(SCOPE, name, wall + timedelta(seconds=offset))
    held = rig.store.saved_restarts(SCOPE)
    assert len(held) == action_registry.MAX_NAMES
    assert set(held) == set(names[-action_registry.MAX_NAMES :])
    stored = rig.store.get_json(SCOPE, SAVED)
    assert isinstance(stored, dict)
    text = rig.rows("decision_preferences")
    (value,) = [row["value"] for row in text if row["name"] == SAVED]
    assert len(value) <= store_module.MAX_JSON_BYTES


async def test_a_saved_action_runs_its_plan_only_once_across_wait_intervals(
    rig: SavedRig, install: Callable[..., None]
) -> None:
    record = plan()
    install(record)
    rig.saved_first = True
    rig.failed((1, 40))
    await rig.recheck()
    (item,) = items_of(rig, record.name)

    def plans() -> list[dict[str, Any]]:
        return [row for row in rig.rows("decision_missions") if row["item_key"] == item["item_key"]]

    (first,) = plans()
    rig.host.actors[str(first["session_id"])].emit(TurnDone(status="success", usage=Usage()))
    for minutes in (1, 1, 25):
        rig.clock.advance(minutes * 60.0)
        await rig.recheck()
    (same,) = items_of(rig, record.name)
    assert same["item_key"] == item["item_key"]
    assert len(plans()) == 1


@pytest.mark.parametrize("with_saved", [False, True])
async def test_an_unchanged_failed_chat_is_not_asked_again_as_time_passes(
    rig: SavedRig, install: Callable[..., None], with_saved: bool
) -> None:
    if with_saved:
        install(saved("chat", "failed", ("open",), state="on"))
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    rig.failed((1, 40))
    await rig.recheck()
    # The built-in action first becomes eligible after an hour.
    rig.clock.advance(25 * 60.0)
    await rig.recheck()
    before = len(rig.model.requests)
    assert before > 0
    for minutes in (30, 90):
        rig.clock.advance(minutes * 60.0)
        await rig.recheck()
        assert len(rig.model.requests) == before
