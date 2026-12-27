"""VIKI's "once per item, state and work" rule for its own chats across an app restart.

A restart is what the server's lifespan does on a new launch: a new mission service and engine
over the same store, the service reconciling what the old launch left open. However VIKI's first
chat for an item ended (the user stopped it, it finished, or the app closed while it ran), the
new launch starts no second chat for the same item, state and work. A changed state starts the
work again, unless the user stopped the first chat; a task with a new due date is another item.
The user's own start of the same item and state stays allowed.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import replace
from datetime import datetime, time, timedelta
from pathlib import Path

import pytest

from tests.decision_loop.test_agenda import write
from tests.decision_loop.test_engine import (
    HANG_GUARD_S,
    JST,
    KEY,
    PREPARE,
    SCOPE,
    TASKS,
    TODAY,
    Rig,
    at_wall,
    key_of,
    observation,
    plan_reading,
    task,
)
from viki_agent.automation.brief import SOON_DAYS, Goal
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop.contracts import item_key
from viki_agent.decision_loop.missions import MissionService
from viki_agent.events import TurnDone, Usage

ENDINGS = {
    "owner": ("stopped", "owner"),
    "done": ("done", ""),
    "app_closed": ("unknown", "app_closed"),
}


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[Rig]:
    rig = Rig(tmp_path)
    # This launch's plan reading, well under the brake: without one VIKI starts nothing itself.
    rig.reading = plan_reading(use=0.1, reset=at_wall(3600))
    yield rig
    await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


async def restart(rig: Rig) -> None:
    """A new launch over the same store: the old engine stops, a new mission service and engine
    are built, and the service ends what the old launch left open."""
    await rig.engine.stop()
    rig.missions = MissionService(rig.state, rig.host, rig.settings, wall=rig.clock.wall)
    rig.engine = rig.build(rig.keys)
    await rig.missions.reconcile()


def creates(rig: Rig) -> list[str]:
    """The chat of every create the host was asked for, in order."""
    return [call[1] for call in rig.host.calls if call[0] == "create"]


async def first_chat(rig: Rig, ending: str) -> str:
    """VIKI starts a plan chat for Task a, which then ends as `ending` says ("app_closed" leaves
    it running for the restart to cut off); answer its chat."""
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    rig.observation = observation(task("Task a"))
    await rig.engine.recheck()
    (first,) = rig.missions.running()
    if ending == "owner":
        await rig.missions.stop(first.mission_id)
    elif ending == "done":
        rig.host.actors[first.session_id].emit(TurnDone(status="success", usage=Usage()))
    await rig.engine.recheck()  # the old launch's last cycle
    return first.session_id


@pytest.mark.parametrize("ending", list(ENDINGS))
async def test_a_restart_starts_no_second_chat_for_the_same_item_state_and_work(
    rig: Rig, ending: str
) -> None:
    first = await first_chat(rig, ending)
    await restart(rig)
    await rig.engine.recheck()
    await rig.engine.recheck()
    assert creates(rig) == [first]
    item = rig.agenda.item(SCOPE, key_of("Task a"))
    assert item is not None and item.state_hash is not None
    (row,) = rig.rows("decision_missions")
    assert (row["state"], row["reason"], row["state_hash"]) == (*ENDINGS[ending], item.state_hash)

    # A new state (a project became active) is new work: a second chat, unless the user
    # stopped the first, which holds the item against VIKI's own starts whatever its state.
    rig.observation = replace(rig.observation, goals=(Goal("10-projects/plan/plan.md", "P", ()),))
    await rig.engine.recheck()
    key = key_of("Task a")
    if ending == "owner":
        assert rig.missions.running() == [] and creates(rig) == [first]
        # With a new due date the task is another item.
        due = TODAY + timedelta(days=1)
        rig.observation = observation(task("Task a", due))
        key = key_of("Task a", due)
        await rig.engine.recheck()
    (second,) = rig.missions.running()
    assert second.item_key == key
    assert creates(rig) == [first, second.session_id]


@pytest.mark.parametrize(("days", "held"), [(SOON_DAYS, True), (SOON_DAYS + 1, False)])
async def test_a_chat_stored_before_the_key_held_the_due_date_still_answers_the_task(
    rig: Rig, days: int, held: bool
) -> None:
    """The user stopped VIKI's chat for a task, and the row names the task alone. It holds the
    task for the due date it was started for; one from before the task was listed for this date
    was for an earlier one."""
    first = await first_chat(rig, "owner")
    old_key = item_key("tasks_due", TASKS, "Task a")
    with rig.state._connection(write=True) as connection:
        connection.execute(
            "UPDATE decision_missions SET item_key=?,created_at=?",
            (old_key, stamp(rig.clock.wall() - timedelta(days=days))),
        )
    await restart(rig)
    await rig.engine.recheck()
    await rig.engine.recheck()
    assert creates(rig)[:1] == [first]
    assert len(creates(rig)) == (1 if held else 2)
    if not held:
        return
    # The user's own start is theirs.
    item = rig.agenda.item(SCOPE, key_of("Task a"))
    assert item is not None
    deadline = datetime.combine(TODAY, time.max, tzinfo=JST)
    own = await rig.missions.start(SCOPE, item, "prepare", by_owner=True, deadline=deadline)
    assert own.state == "running"


@pytest.mark.parametrize(
    ("state", "days", "held"),
    [
        ("dismissed", SOON_DAYS, True),
        ("acted", SOON_DAYS, True),
        ("dismissed", SOON_DAYS + 1, False),
        ("stale", SOON_DAYS, False),
    ],
)
async def test_an_item_closed_before_the_key_held_the_due_date_still_answers_the_task(
    rig: Rig, state: str, days: int, held: bool
) -> None:
    """The user closed a task's item, and the row names the task alone. The task is a new item
    under its key with the due date; VIKI starts no chat of its own for what the user closed."""
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    old_key = item_key("tasks_due", TASKS, "Task a")
    then = rig.clock.wall() - timedelta(days=days)
    rig.agenda.upsert(SCOPE, write(item_key=old_key), then)
    rig.agenda.set_state(SCOPE, old_key, state, then)
    rig.observation = observation(task("Task a"))
    await rig.engine.recheck()
    assert len(creates(rig)) == (0 if held else 1)


@pytest.mark.parametrize("ending", list(ENDINGS))
async def test_the_owners_own_start_of_the_same_item_and_state_is_allowed(
    rig: Rig, ending: str
) -> None:
    first = await first_chat(rig, ending)
    await restart(rig)
    await rig.engine.recheck()
    assert creates(rig) == [first]

    # As the page's start does: the item's current record, started by the user.
    item = rig.agenda.item(SCOPE, key_of("Task a"))
    assert item is not None and item.state_hash is not None
    own = await rig.missions.start(SCOPE, item, "prepare", by_owner=True)
    assert own.state == "running" and creates(rig) == [first, own.session_id]
    hashes = {row["session_id"]: row["state_hash"] for row in rig.rows("decision_missions")}
    assert hashes == {first: item.state_hash, own.session_id: item.state_hash}
