"""What VIKI's chats leave in the launcher, through the engine: "a plan is ready" stays only while
that plan waits, and the report of a chat that ended outlives an app restart until the user closes
it, while one they closed, an old one and a quiet one never come back."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import timedelta
from pathlib import Path

import pytest

from tests.decision_loop.test_agenda import write
from tests.decision_loop.test_engine import HANG_GUARD_S, SCOPE, Rig, observation
from tests.decision_loop.test_mission_restart import restart
from tests.decision_loop.test_missions import done, item, plan_card, second_look, uid
from tests.decision_loop.test_missions import stored as kept_item
from tests.decision_loop.test_missions_saved import saved
from tests.decision_loop.test_missions_saved import stored as saved_item
from viki_agent.decision_loop import action_registry
from viki_agent.decision_loop.contracts import ItemRecord, MissionRecord, item_key
from viki_agent.events import Event, RequestAnswered, Status

READY = "A plan from a chat VIKI started is ready for you."


@pytest.fixture
async def rig(tmp_path: Path, request: pytest.FixtureRequest) -> AsyncIterator[Rig]:
    request.addfinalizer(lambda: action_registry.install(()))
    rig = Rig(tmp_path)
    rig.observation = observation()
    yield rig
    await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


def reports(rig: Rig) -> list[str]:
    """What each open mission report says."""
    return [
        one.body.what
        for one in rig.agenda.open_items(SCOPE)[0]
        if one.candidate == "mission_report"
    ]


async def cycles(rig: Rig, count: int) -> None:
    for _ in range(count):
        rig.clock.advance(60)
        await rig.engine.recheck()


async def started(rig: Rig, record: ItemRecord) -> MissionRecord:
    """The user's own plan chat for `record`, kept as a cycle keeps the items it lists."""
    kept_item(rig.state, SCOPE, record)
    return await rig.missions.start(SCOPE, record, "prepare", by_owner=True)


async def ended(rig: Rig, record: ItemRecord, *events: Event) -> MissionRecord:
    """A chat for `record` that ends with `events`, its end seen by a cycle's poll and not listed
    yet."""
    mission = await started(rig, record)
    for event in events or (done(),):
        rig.host.actors[mission.session_id].emit(event)
    await rig.engine.recheck()
    return mission


# ---- a waiting plan ----------------------------------------------------------------------------


@pytest.mark.parametrize("ending", ["approved", "kept_planning", "stopped"])
async def test_a_saved_plans_ready_report_goes_once_the_plan_no_longer_waits(
    rig: Rig, ending: str
) -> None:
    record = saved_item(1)
    action_registry.install([saved()])
    mission = await started(rig, record)
    actor = rig.host.actors[mission.session_id]
    actor.emit(plan_card())
    await cycles(rig, 2)
    assert reports(rig) == [READY]

    if ending == "stopped":
        await rig.missions.stop(mission.mission_id)
    else:
        actor.emit(RequestAnswered(tool_use_id="plan-1"))
        if ending == "approved":
            actor.emit(Status(mode="default"))
        actor.emit(done())
    await cycles(rig, 2)
    assert reports(rig) == []


async def test_the_ready_report_follows_the_plan_while_the_chat_works_on(rig: Rig) -> None:
    mission = await started(rig, item(1))
    actor = rig.host.actors[mission.session_id]
    actor.emit(plan_card())
    await cycles(rig, 2)
    assert reports(rig) == [READY]

    actor.emit(RequestAnswered(tool_use_id="plan-1"))
    await cycles(rig, 1)
    assert reports(rig) == []
    actor.emit(plan_card("plan-2"))  # kept planning, the chat presents another plan
    await cycles(rig, 1)
    assert reports(rig) == [READY]


# ---- a restart ---------------------------------------------------------------------------------


@pytest.mark.parametrize("listed", [True, False], ids=["listed_before", "not_listed_yet"])
@pytest.mark.parametrize("failed", [False, True], ids=["finished", "failed"])
async def test_the_report_of_an_ended_chat_outlives_restarts(
    rig: Rig, listed: bool, failed: bool
) -> None:
    await ended(rig, item(1), done("error" if failed else "success"))
    if listed:
        await cycles(rig, 1)
        assert len(reports(rig)) == 1
    for _ in range(2):
        await restart(rig)
        await cycles(rig, 3)
        assert len(reports(rig)) == 1


async def test_a_relaunch_neither_closes_nor_counts_a_listed_report_anew(rig: Rig) -> None:
    mission = await ended(rig, item(1))
    await cycles(rig, 1)
    key = item_key("mission_report", mission.mission_id)
    (before,) = [row for row in rig.rows("decision_items") if row["item_key"] == key]
    await restart(rig)
    seen = len(rig.clock.waits)
    rig.engine.start()
    await rig.parked(seen)
    (after,) = [row for row in rig.rows("decision_items") if row["item_key"] == key]
    # One write, the cycle's own: a report made stale and opened again would take two.
    assert (after["state"], after["revision"]) == ("open", before["revision"] + 1)
    assert rig.engine.glow == 0


@pytest.mark.parametrize("deleted", [False, True], ids=["closed", "closed_then_deleted"])
@pytest.mark.parametrize("state", ["acted", "dismissed"])
async def test_a_closed_report_never_comes_back(rig: Rig, state: str, deleted: bool) -> None:
    mission = await ended(rig, item(1))
    await cycles(rig, 1)
    key = item_key("mission_report", mission.mission_id)
    rig.agenda.set_state(SCOPE, key, state, rig.clock.wall())
    if deleted:  # from the records page: the closed suggestion alone
        assert rig.agenda.delete_items(SCOPE, ids=[key]) == (1, 0)
    for _ in range(2):
        await restart(rig)
        await cycles(rig, 2)
        assert reports(rig) == []


async def test_a_report_never_listed_is_no_news_after_a_week(rig: Rig) -> None:
    await started(rig, item(1))
    await rig.missions.stop_all()
    rig.clock.advance(timedelta(days=7, seconds=1).total_seconds())
    await restart(rig)
    await cycles(rig, 2)
    assert reports(rig) == []


async def test_reports_an_earlier_launch_made_stale_stay_away(rig: Rig) -> None:
    for n in range(3):
        await ended(rig, item(n))
    await cycles(rig, 1)
    assert rig.agenda.close_missing(SCOPE, [], rig.clock.wall()) == 3
    await restart(rig)
    await cycles(rig, 2)
    assert reports(rig) == []


async def test_delete_all_forgets_the_reports_of_earlier_chats(rig: Rig) -> None:
    await ended(rig, item(1))
    await cycles(rig, 1)
    rig.store.delete_episodes(SCOPE)
    rig.agenda.delete_all(SCOPE)
    rig.clock.advance(60)
    # The same task is listed again after Delete all, as a new item of the same key.
    rig.agenda.upsert(SCOPE, write(item_key=item(1).item_key), rig.clock.wall())
    await restart(rig)
    await cycles(rig, 2)
    assert reports(rig) == []


async def test_a_second_looks_quiet_line_survives_a_restart_and_its_quiet_ends_stay_quiet(
    rig: Rig,
) -> None:
    await ended(rig, second_look(uid(1), title="Tidy the garden notes"))  # it found nothing
    await cycles(rig, 1)
    (line,) = reports(rig)
    assert "Tidy the garden notes" in line
    await started(rig, second_look(uid(2)))
    await rig.missions.stop_all()
    cancelled = await started(rig, second_look(uid(3)))
    rig.host.actors[cancelled.session_id].emit(done("cancelled"))
    await rig.engine.recheck()
    await restart(rig)
    await cycles(rig, 2)
    assert reports(rig) == [line]
