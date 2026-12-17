"""The engine's saved actions over a real store, agenda, cycle and missions on a fake clock: the
registry moves only in `saved_act` (under the cycle lock, after its work, even when its caller is
cancelled) and at the loop's start, never during a pass, so a pass in flight reads one registry
from start to end; a failed load installs no saved record and the pass goes on; each pass's
`save_offers` step files an offer from the scope's idea episodes, at the moment in the engine's
zone, and a store failure there is logged by its code while the pass goes on; `saved_paused`
answers the saved names learning pauses. Last, an offer in Approvals sends no excerpt, and the
Data page counts an offer as neither a wording nor a change."""

from __future__ import annotations

import asyncio
import logging
import threading
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.fakes import WALL, settings_values
from tests.decision_loop.test_engine import LOGGER, SCOPE, observation
from tests.decision_loop.test_engine_saved import (
    GUARD_S,
    HOUR,
    REJECTED,
    SavedRig,
    answered,
    listed,
    plan,
    started,
)
from tests.decision_loop.test_saved_offers import PLAN, episode, evidence, seed
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import action_registry, contracts, saved_actions
from viki_agent.decision_loop.contracts import (
    SECOND_LOOK_ANSWERED,
    DecisionLoopError,
    PageFacts,
)
from viki_agent.decision_loop.detectors import Observation, detect
from viki_agent.decision_loop.saved_actions import SavedRow, Shape
from viki_agent.decision_loop.saved_offers import OFFER, OfferRecord
from viki_agent.decision_loop.saved_store import SavedActions
from viki_agent.decision_loop.stats import DecisionLoopStats

CREATED = "2026-10-14T09:00:00.000Z"
FIRST = Shape("chat", "failed", ("open",), None)
SECOND = Shape("terminal", "failed", ("open",), None)
NOT_LOADED = "decision saved actions not loaded: unavailable"


class OfferRig(SavedRig):
    """`SavedRig` that keeps, in `registries`, the registry each pass's gather saw, and in
    `events`, what happened in which order."""

    def __init__(self, folder: Path) -> None:
        self.registries: list[object] = []
        self.events: list[str] = []
        super().__init__(folder)

    def gather(self, page: PageFacts | None, today: date, kanban: bool = False) -> Observation:
        self.registries.append(action_registry.REGISTRY)
        self.events.append("gather")
        return super().gather(page, today, kanban)


@pytest.fixture(autouse=True)
def keep_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every test leaves the registry as it found it."""
    monkeypatch.setattr(action_registry, "REGISTRY", action_registry.REGISTRY)


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[OfferRig]:
    folder = tmp_path / "loop"
    folder.mkdir()
    rig = OfferRig(folder)
    rig.observation = observation()
    rig.clock.advance(3 * HOUR)  # 21:00 in JST, as `SavedRig`'s tests
    yield rig
    await asyncio.wait_for(rig.engine.stop(), GUARD_S)


@pytest.fixture
def installs(rig: OfferRig, monkeypatch: pytest.MonkeyPatch) -> Iterator[list[bool]]:
    """Each `action_registry.install` call, as whether the cycle lock was held then."""
    held: list[bool] = []
    install = action_registry.install

    def spy(records: Any) -> None:
        held.append(rig.engine._lock.locked())
        rig.events.append("install")
        install(records)

    monkeypatch.setattr(action_registry, "install", spy)
    yield held


def row_of(shape: Shape, number: int) -> SavedRow:
    name = saved_actions.name_for(shape, ())
    assert name is not None
    return SavedRow(
        name=name,
        scope=SCOPE,
        proposal_id=f"00000000-0000-4000-8000-{number:012x}",
        shape=saved_actions.shape_hash(shape),
        line_kind=shape.kind,
        flag=shape.flag,
        steps=" ".join(shape.steps),
        draft=shape.draft,
        state="shadow",
        by_itself=0,
        created_at=CREATED,
        shadow_until=CREATED,
        updated_at=CREATED,
        turned_on_at=None,
        retired_at=None,
        revision=1,
    )


def insert(rig: OfferRig, row: SavedRow) -> None:
    with rig.state._connection(write=True) as connection:
        SavedActions.insert(connection, row)


def installed(name: str) -> bool:
    return action_registry.record(name) is not None


def lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [record.getMessage() for record in caplog.records if record.name == LOGGER]


def offers(rig: OfferRig) -> list[dict[str, Any]]:
    return [row for row in rig.rows("decision_proposals") if row["name"] == OFFER]


# ---- the registry moves only between passes ----------------------------------------------------


async def test_saved_act_installs_the_table_after_its_work_under_the_lock(
    rig: OfferRig, installs: list[bool]
) -> None:
    first, second = row_of(FIRST, 1), row_of(SECOND, 2)
    insert(rig, first)
    assert await rig.engine.saved_act(lambda: "done") == "done"
    assert installs == [True] and installed(first.name) and not installed(second.name)

    def work() -> int:
        rig.events.append("work")
        insert(rig, second)
        return 7

    assert await rig.engine.saved_act(work) == 7
    assert installs == [True, True] and rig.events[-2:] == ["work", "install"]
    assert installed(first.name) and installed(second.name)


async def test_a_refused_work_installs_nothing_and_is_raised(
    rig: OfferRig, installs: list[bool]
) -> None:
    def work() -> None:
        raise DecisionLoopError("not_applicable")

    with pytest.raises(DecisionLoopError) as caught:
        await rig.engine.saved_act(work)
    assert caught.value.code == "not_applicable" and installs == []


async def test_a_pass_installs_nothing(rig: OfferRig, installs: list[bool]) -> None:
    insert(rig, row_of(FIRST, 1))
    await rig.recheck()
    rig.clock.advance(60.0)
    await rig.recheck()
    assert rig.events == ["gather", "gather"] and installs == []


async def test_a_pass_in_flight_reads_one_registry_until_it_ends(
    rig: OfferRig, installs: list[bool], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The pass is held inside its `save_offers` step while `saved_act` is asked for: the work
    and the install wait for the pass to end, so the pass reads, from its gather to its last
    step, the registry it began with."""
    first, second = row_of(FIRST, 1), row_of(SECOND, 2)
    insert(rig, first)
    await rig.engine.saved_act(lambda: None)
    before = action_registry.REGISTRY
    loop = asyncio.get_running_loop()
    entered, release = asyncio.Event(), threading.Event()
    seen: list[object] = []

    def held(scope: str, now: datetime) -> OfferRecord | None:
        seen.append(action_registry.REGISTRY)
        loop.call_soon_threadsafe(entered.set)
        release.wait(GUARD_S)
        seen.append(action_registry.REGISTRY)
        rig.events.append("offer")
        return None

    monkeypatch.setattr(rig.engine.saved_offers, "offer", held)

    def work() -> None:
        rig.events.append("work")
        insert(rig, second)

    passing = asyncio.ensure_future(rig.engine.recheck())
    acting: asyncio.Future[None] | None = None
    try:
        await asyncio.wait_for(entered.wait(), GUARD_S)
        acting = asyncio.ensure_future(rig.engine.saved_act(work))
        await asyncio.sleep(0)  # one turn of the loop: `saved_act` reaches the cycle lock
        assert action_registry.REGISTRY is before and "work" not in rig.events
    finally:
        release.set()
    await asyncio.wait_for(asyncio.gather(passing, acting), GUARD_S)
    assert rig.registries[-1] is before and seen == [before, before]
    assert rig.events[-4:] == ["gather", "offer", "work", "install"]
    assert installed(second.name) and installs == [True, True]


async def test_saved_act_installs_even_when_its_caller_is_cancelled(
    rig: OfferRig, installs: list[bool]
) -> None:
    row = row_of(FIRST, 1)
    loop = asyncio.get_running_loop()
    entered, release = asyncio.Event(), threading.Event()

    def work() -> None:
        loop.call_soon_threadsafe(entered.set)
        release.wait(GUARD_S)
        insert(rig, row)

    acting = asyncio.ensure_future(rig.engine.saved_act(work))
    try:
        await asyncio.wait_for(entered.wait(), GUARD_S)
        acting.cancel()
        await asyncio.sleep(0)  # the cancellation reaches `saved_act`, which holds the lock
        assert rig.engine._lock.locked()
    finally:
        release.set()
    await asyncio.wait((acting,), timeout=GUARD_S)
    assert acting.cancelled()
    assert installed(row.name) and installs == [True] and not rig.engine._lock.locked()


async def test_the_loop_installs_the_table_before_its_first_pass(
    rig: OfferRig, installs: list[bool]
) -> None:
    row = row_of(FIRST, 1)
    insert(rig, row)
    seen = len(rig.clock.waits)
    rig.engine.start()
    await rig.parked(seen)
    assert rig.events == ["install", "gather"] and installs == [True]
    assert rig.registries[0] is action_registry.REGISTRY and installed(row.name)


# ---- a failed load installs no saved record ----------------------------------------------------


def failing(rig: OfferRig, monkeypatch: pytest.MonkeyPatch) -> None:
    def load() -> tuple[action_registry.ActionRecord, ...]:
        raise DecisionLoopError("unavailable")

    monkeypatch.setattr(rig.engine.saved, "load", load)


async def test_a_failed_load_in_saved_act_installs_none_and_answers_the_work(
    rig: OfferRig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    row = row_of(FIRST, 1)
    insert(rig, row)
    await rig.engine.saved_act(lambda: None)
    assert installed(row.name)
    failing(rig, monkeypatch)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        assert await rig.engine.saved_act(lambda: 3) == 3
    assert not installed(row.name) and lines(caplog) == [NOT_LOADED]
    assert not rig.engine._lock.locked()


async def test_a_failed_load_at_the_start_installs_none_and_the_pass_goes_on(
    rig: OfferRig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    record = plan()
    action_registry.install([record])
    failing(rig, monkeypatch)
    seen = len(rig.clock.waits)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        rig.engine.start()
        await rig.parked(seen)
    assert not installed(record.name) and rig.events == ["gather"]
    assert lines(caplog) == [NOT_LOADED]


# ---- each pass's offer -------------------------------------------------------------------------


def accepted(rig: OfferRig) -> None:
    """Three items of `PLAN` accepted on two days in the last week: enough for an offer."""
    wall = rig.clock.wall()
    ev = evidence(PLAN)
    seed(
        rig.state,
        episode("a", wall - timedelta(days=3), evidence=ev),
        episode("b", wall - timedelta(days=3, hours=-1), evidence=ev),
        episode("c", wall - timedelta(days=2), evidence=ev),
    )


async def test_a_pass_files_the_offer_its_episodes_are_ready_for(
    rig: OfferRig, monkeypatch: pytest.MonkeyPatch
) -> None:
    accepted(rig)
    asked: list[datetime] = []
    offer = rig.engine.saved_offers.offer

    def spy(scope: str, now: datetime) -> OfferRecord | None:
        asked.append(now)
        return offer(scope, now)

    monkeypatch.setattr(rig.engine.saved_offers, "offer", spy)
    await rig.recheck()
    (row,) = offers(rig)
    assert row["scope"] == SCOPE and row["proposed_sha256"] == saved_actions.shape_hash(PLAN)
    (now,) = asked
    assert now == rig.clock.wall() and now.utcoffset() == timedelta(hours=9)  # the engine's zone
    (item,) = rig.engine.saved_offers.inbox_items(SCOPE)
    assert item["kind"] == "action_proposal" and item["state"] == "open"

    rig.clock.advance(60.0)
    await rig.recheck()  # the open offer holds the scope's next one
    assert len(offers(rig)) == 1 and len(asked) == 2


async def test_a_store_failure_at_the_offer_is_logged_and_the_pass_goes_on(
    rig: OfferRig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """The `start_missions` step after it still starts a by-itself saved plan."""
    record = plan()
    action_registry.install([record])
    rig.failed((1, 40))

    def refused(scope: str, now: datetime) -> OfferRecord | None:
        raise DecisionLoopError("unavailable")

    monkeypatch.setattr(rig.engine.saved_offers, "offer", refused)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await rig.recheck()
    assert lines(caplog) == ["decision saved offer not filed: unavailable"]
    assert len(started(rig, record.name)) == 1


# ---- the saved names learning pauses ------------------------------------------------------------


async def test_saved_paused_answers_the_names_learning_pauses(rig: OfferRig) -> None:
    record = plan()
    action_registry.install([record])
    other = "act_my_terminal_failed"
    settings = rig.settings()
    assert rig.engine.saved_paused(SCOPE, (), settings) == frozenset()
    assert rig.engine.saved_paused(SCOPE, (record.name, other), settings) == frozenset()

    keys = await listed(rig, record, SECOND_LOOK_ANSWERED)
    answered(rig, keys, [REJECTED] * SECOND_LOOK_ANSWERED)
    paused = rig.engine.saved_paused(SCOPE, (record.name, other), rig.settings())
    assert paused == frozenset({record.name})

    rig.clock.advance(60.0)
    rig.store.restart_saved(SCOPE, record.name, rig.clock.wall())  # Try again
    assert rig.engine.saved_paused(SCOPE, (record.name, other), rig.settings()) == frozenset()


# ---- an offer in Approvals and on the Data page -------------------------------------------------


WID = "00000000-0000-4000-8000-0000000000a1"


def test_an_offer_in_approvals_sends_its_ref_and_no_excerpt() -> None:
    def pending(kind: str, title: str) -> dict[str, object]:
        return {"kind": kind, "title": title, "attention": True, "origin": {"workspace_id": WID}}

    approvals = (
        pending("action_proposal", "Save as an action: My chat failed"),
        pending("change_proposal", "Replace a.md with b.md"),
        {**pending("vault_proposal", "notes.md"), "ref": "notes.md"},
    )
    obs = Observation(WID, "vault", None, (), approvals, None, ())
    settings = contracts.parse_settings(settings_values())
    (found,) = detect(obs, settings, (), WALL)
    assert found.rules_evidence == {"native": 0, "proposals": 3}
    assert found.evidence == (
        contracts.Evidence(None, "", False, None),
        contracts.Evidence(None, "", False, None),
        contracts.Evidence("notes.md", "notes.md", False, None),
    )


def test_the_data_page_counts_an_offer_as_neither_a_wording_nor_a_change(tmp_path: Path) -> None:
    rig = OfferRig(tmp_path)
    now = rig.clock.wall()
    with rig.state._connection(write=True) as connection:
        for n, name in enumerate(("wording", contracts.CHANGES[0], OFFER, OFFER)):
            connection.execute(
                "INSERT INTO decision_proposals (proposal_id,scope,name,proposed_sha256,"
                "body,created_at,updated_at) VALUES (?,?,?,?,x'7b7d',?,?)",
                (str(uuid.uuid4()), SCOPE, name, f"{n:064x}", stamp(now), stamp(now)),
            )
    found = DecisionLoopStats(rig.state).data_summary(SCOPE, now)["proposals"]
    assert (found["wordings"], found["changes"]) == (1, 1)
