"""The Decision service's saved actions over a real store and engine: each of the owner's acts on a
saved action (Turn on, By itself on and off, Retire, Mute, Unmute, Try again) runs through
`engine.saved_act`, so the registry is installed afresh after it, and answers the page; each
refusal of the saved store is the act's answer and installs nothing; other preferences stay off
`saved_act`. An Approve or Reject of an offer goes to `SavedOffers.act` through `saved_act` and
answers the offer's Approvals item, a question proposal's act stays as it was, and the decision
inbox lists the active workspace's offers after the change proposals, the rest still listed when
the offers cannot be read. The page's `saved_actions` read the rows, the shadow week's tally and
its examples and the paused names in the page's worker thread."""

from __future__ import annotations

import asyncio
import threading
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop import test_saved_offers as offers_kit
from tests.decision_loop import test_saved_store as store_kit
from tests.decision_loop.fakes import WALL
from tests.decision_loop.test_server_wiring import (
    AUTH,
    WRITE,
    active_scope,
    file_change,
    serving,
)
from tests.decision_loop.test_server_wiring import PREFIX as WIRING_PREFIX
from tests.decision_loop.test_server_wiring import Rig as WiringRig
from tests.decision_loop.test_service import HANG_GUARD_S, PROPOSED, SCOPE, Rig, put
from viki_agent import server
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import action_registry
from viki_agent.decision_loop.changes import ChangeProposals
from viki_agent.decision_loop.contracts import DecisionLoopError
from viki_agent.decision_loop.saved_actions import SavedRow, Shape
from viki_agent.decision_loop.saved_offers import OfferRecord, SavedOffers
from viki_agent.decision_loop.saved_store import SavedActions

PLAN = Shape("chat", "failed", ("open", "plan"), None)
PLANLESS = Shape("terminal", "failed", ("open",), None)
DAY = timedelta(days=1)


@pytest.fixture(autouse=True)
def keep_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(action_registry, "REGISTRY", action_registry.REGISTRY)


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[Rig]:
    rig = Rig(tmp_path)
    yield rig
    await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


@pytest.fixture
def acts(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Each `engine.saved_act` call, noted as it starts."""
    noted: list[str] = []
    real = rig.engine.saved_act

    async def spy(work: Callable[[], Any]) -> Any:
        noted.append("saved_act")
        return await real(work)

    monkeypatch.setattr(rig.engine, "saved_act", spy)
    return noted


@pytest.fixture
def installs(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[tuple[str, ...]]]:
    """Each `action_registry.install`, as the names it installed."""
    seen: list[tuple[str, ...]] = []
    install = action_registry.install

    def spy(records: Sequence[action_registry.ActionRecord]) -> None:
        records = tuple(records)
        seen.append(tuple(record.name for record in records))
        install(records)

    monkeypatch.setattr(action_registry, "install", spy)
    yield seen


def saved_row(shape: Shape = PLAN, n: int = 1, *, ready: bool = True, **changes: Any) -> SavedRow:
    """A shadow row of the rig's scope, created eight days before WALL; its shadow week ended a
    day before WALL (`ready`) or ends a day after it."""
    created = WALL - 8 * DAY
    until = WALL - DAY if ready else WALL + DAY
    row = store_kit.row_for(
        shape,
        n,
        created_at=stamp(created),
        updated_at=stamp(created),
        shadow_until=stamp(until),
    )
    return replace(row, **changes)


def insert(rig: Rig, row: SavedRow) -> None:
    with rig.state._connection(write=True) as connection:
        SavedActions.insert(connection, row)


def table(rig: Rig) -> list[SavedRow]:
    return rig.engine.saved.rows(SCOPE)


def shown(page: dict[str, Any], name: str) -> dict[str, Any]:
    (found,) = [one for one in page["saved_actions"] if one["name"] == name]
    return found


async def refused(code: str, call: Awaitable[object]) -> None:
    with pytest.raises(DecisionLoopError) as caught:
        await call
    assert caught.value.code == code


# ---- the owner's acts ---------------------------------------------------------------------------


async def test_turn_on_runs_through_saved_act_and_answers_the_page(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    row = saved_row()
    insert(rig, row)
    page = await rig.service.preference("turn_on", row.name)
    assert acts == ["saved_act"] and installs == [(row.name,)]
    assert shown(page, row.name)["state"] == "on"
    (written,) = table(rig)
    assert (written.state, written.turned_on_at) == ("on", stamp(WALL))
    record = action_registry.record(row.name)
    assert record is not None and record.status == "active"
    assert rig.engine.wakes == ["change"]


async def test_by_itself_switches_both_ways_through_saved_act(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    row = saved_row(by_itself=0)
    insert(rig, row)
    page = await rig.service.preference("by_itself_on", row.name)
    assert shown(page, row.name)["by_itself"] is True
    record = action_registry.record(row.name)
    assert record is not None and record.by_itself
    page = await rig.service.preference("by_itself_off", row.name)
    assert shown(page, row.name)["by_itself"] is False
    record = action_registry.record(row.name)
    assert record is not None and not record.by_itself
    assert acts == ["saved_act"] * 2 and len(installs) == 2
    assert [one.revision for one in table(rig)] == [3]


async def test_retire_keeps_the_row_and_answers_it_retired(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    row = saved_row()
    insert(rig, row)
    page = await rig.service.preference("retire", row.name)
    assert acts == ["saved_act"] and installs == [(row.name,)]
    assert shown(page, row.name)["state"] == "retired"
    (written,) = table(rig)
    assert (written.state, written.retired_at) == ("retired", stamp(WALL))
    record = action_registry.record(row.name)
    assert record is not None and record.status == "retired"


async def test_mute_and_unmute_a_saved_action_through_saved_act(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    row = saved_row()
    insert(rig, row)
    page = await rig.service.preference("mute", row.name)
    assert shown(page, row.name)["muted"] is True and row.name in page["muted"]
    stored = {one["name"]: one["value"] for one in rig.rows("decision_preferences")}
    assert stored[f"mute:{row.name}"] == "1"
    page = await rig.service.preference("unmute", row.name)
    assert shown(page, row.name)["muted"] is False and row.name not in page["muted"]
    stored = {one["name"]: one["value"] for one in rig.rows("decision_preferences")}
    assert stored[f"mute:{row.name}"] == "0"
    assert acts == ["saved_act"] * 2 and len(installs) == 2


async def test_try_again_of_a_saved_action_stamps_its_restart(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    row = saved_row()
    insert(rig, row)
    await rig.service.preference("try_again", row.name)
    assert rig.store.saved_restarts(SCOPE) == {row.name: WALL}
    assert acts == ["saved_act"] and installs == [(row.name,)]


async def test_mute_of_a_saved_name_writes_through_the_store(rig: Rig) -> None:
    """`DecisionLoopStore.mute` upserts the scope's mark and refuses a name it does not know."""
    rig.store.mute(SCOPE, "act_my_chat_failed", WALL)
    rig.store.mute(SCOPE, "act_my_chat_failed", WALL)
    marks = [
        (one["name"], one["value"])
        for one in rig.rows("decision_preferences")
        if one["name"].startswith("mute:")
    ]
    assert marks == [("mute:act_my_chat_failed", "1")]
    with pytest.raises(DecisionLoopError) as caught:
        rig.store.mute(SCOPE, "act_nobody_knows", WALL)
    assert caught.value.code == "invalid_request"


REFUSALS: dict[str, tuple[str, Callable[[], SavedRow | None], str]] = {
    "turn_on_in_shadow": ("turn_on", lambda: saved_row(ready=False), "not_applicable"),
    "turn_on_when_on": (
        "turn_on",
        lambda: saved_row(state="on", turned_on_at=stamp(WALL - DAY)),
        "not_applicable",
    ),
    "turn_on_no_row": ("turn_on", lambda: None, "unknown_item"),
    "by_itself_planless": ("by_itself_on", lambda: saved_row(PLANLESS), "not_applicable"),
    "by_itself_retired": (
        "by_itself_off",
        lambda: saved_row(state="retired", retired_at=stamp(WALL - DAY)),
        "not_applicable",
    ),
    "retire_twice": (
        "retire",
        lambda: saved_row(state="retired", retired_at=stamp(WALL - DAY)),
        "not_applicable",
    ),
    "retire_no_row": ("retire", lambda: None, "unknown_item"),
}


@pytest.mark.parametrize("case", list(REFUSALS), ids=list(REFUSALS))
async def test_each_refusal_of_the_saved_store_answers_and_installs_nothing(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]], case: str
) -> None:
    name, made, code = REFUSALS[case]
    row = made()
    if row is not None:
        insert(rig, row)
    before = table(rig)
    target = "act_my_chat_failed" if row is None else row.name
    await refused(code, rig.service.preference(name, target))
    assert acts == ["saved_act"] and installs == [] and table(rig) == before
    assert rig.engine.wakes == []


async def test_other_preferences_stay_off_saved_act(rig: Rig, acts: list[str]) -> None:
    await rig.service.preference("unmute", "tasks_due")
    await rig.service.preference("try_again", "long_task_look")
    await rig.service.preference("review_seen", None)
    assert acts == []


async def test_a_saved_act_on_a_built_in_name_is_refused(rig: Rig, acts: list[str]) -> None:
    await refused("invalid_request", rig.service.preference("turn_on", "act_chat_failed"))
    await refused("invalid_request", rig.service.preference("mute", None))
    assert acts == []


# ---- an act on an offer -------------------------------------------------------------------------


def offer(rig: Rig, shape: Shape = PLAN) -> OfferRecord:
    offers_kit.seed(rig.state, *offers_kit.ready(shape))
    found = rig.engine.saved_offers.offer(SCOPE, offers_kit.NOW)
    assert found is not None
    return found


async def test_approving_an_offer_goes_through_saved_act_and_answers_its_item(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    found = offer(rig)
    answer = await rig.service.act_proposal(found.proposal_id, "approve", found.revision, None)
    approved = replace(found, updated_at=stamp(WALL), approved_at=stamp(WALL))
    assert answer == {"proposal": SavedOffers.item(approved)}
    assert answer["proposal"]["state"] == "approved"
    (row,) = table(rig)
    assert (row.proposal_id, row.state, row.created_at) == (
        found.proposal_id,
        "shadow",
        stamp(WALL),
    )
    assert acts == ["saved_act"] and installs == [(row.name,)]
    record = action_registry.record(row.name)
    assert record is not None and record.status == "shadow"
    assert rig.engine.wakes == ["change"]


async def test_rejecting_an_offer_saves_nothing(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    found = offer(rig)
    answer = await rig.service.act_proposal(found.proposal_id, "reject", found.revision, None)
    assert (
        answer["proposal"]["state"] == "rejected" and answer["proposal"]["id"] == found.proposal_id
    )
    assert table(rig) == [] and acts == ["saved_act"] and installs == [()]


async def test_an_offer_act_refused_installs_nothing(
    rig: Rig, acts: list[str], installs: list[tuple[str, ...]]
) -> None:
    found = offer(rig)
    await refused(
        "not_applicable", rig.service.act_proposal(found.proposal_id, "approve", "0" * 64, None)
    )
    await refused(
        "invalid_request",
        rig.service.act_proposal(found.proposal_id, "approve", found.revision, "because"),
    )
    assert table(rig) == [] and acts == ["saved_act"] * 2 and installs == []
    assert rig.engine.wakes == []


async def test_a_question_proposal_is_acted_on_as_before(rig: Rig, acts: list[str]) -> None:
    created = (await rig.service.create_proposal("goal_link", PROPOSED))["proposal"]
    answer = await rig.service.act_proposal(created["id"], "approve", created["revision"], None)
    assert answer["proposal"]["kind"] == "question_proposal"
    assert answer["proposal"]["state"] == "approved"
    assert acts == []


async def test_an_unknown_proposal_is_unknown_and_stays_off_saved_act(
    rig: Rig, acts: list[str]
) -> None:
    await refused(
        "unknown_item", rig.service.act_proposal(str(uuid.uuid4()), "approve", "0" * 64, None)
    )
    assert acts == []


async def test_delete_all_keeps_saved_actions_and_open_offers(rig: Rig) -> None:
    insert(rig, saved_row(PLANLESS))
    found = offer(rig)
    saved_before = table(rig)
    offers_before = rig.engine.saved_offers.inbox_items(SCOPE)
    assert len(saved_before) == 1 and len(offers_before) == 1

    assert await rig.service.delete_all() == {"deleted": 3}

    assert table(rig) == saved_before
    assert rig.engine.saved_offers.inbox_items(SCOPE) == offers_before
    assert offers_before[0]["id"] == found.proposal_id


# ---- the decision inbox -------------------------------------------------------------------------


async def test_inbox_lists_the_offers_after_the_change_proposals(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The active workspace's offers come last, as `SavedOffers.inbox_items` words them, and
    not another workspace's; while they cannot be read the rest is still listed."""
    vault_item: dict[str, Any] = {"kind": "vault_proposal", "id": str(uuid.uuid4())}
    monkeypatch.setattr(server.ProposalService, "inbox_items", lambda _self: [vault_item])
    wiring = WiringRig(tmp_path, monkeypatch)
    store = wiring.state.store
    scope = active_scope(tmp_path, wiring.state)
    file_change(wiring.state, scope)
    other = str(uuid.uuid4())
    offers_kit.seed(store, *offers_kit.ready(scope=scope), *offers_kit.ready(scope=other))
    saved_offers = SavedOffers(store, SavedActions(store))
    assert saved_offers.offer(scope, offers_kit.NOW) is not None
    assert saved_offers.offer(other, offers_kit.NOW) is not None
    changes = ChangeProposals(store).inbox_items(scope)
    listed_offers = saved_offers.inbox_items(scope)
    assert [item["kind"] for item in listed_offers] == ["action_proposal"]

    def unreadable(_self: object, scope: str) -> list[dict[str, object]]:
        raise DecisionLoopError("unavailable")

    async with serving(wiring.app) as client:
        listed = await client.get("/api/v2/decisions", headers=AUTH)
        assert (listed.status_code, listed.json()) == (
            200,
            {"items": [vault_item, *changes, *listed_offers]},
        )
        with monkeypatch.context() as patch:
            patch.setattr(SavedOffers, "inbox_items", unreadable)
            rest = await client.get("/api/v2/decisions", headers=AUTH)
        assert (rest.status_code, rest.json()) == (200, {"items": [vault_item, *changes]})
        # The owner's Approve through the route answers the approved item.
        (item,) = listed_offers
        acted = await client.post(
            f"{WIRING_PREFIX}proposals/{item['id']}",
            headers=WRITE,
            json={"action": "approve", "revision": item["revision"], "reason": None},
        )
    assert acted.status_code == 200
    assert acted.json()["proposal"]["state"] == "approved"


# ---- the page -----------------------------------------------------------------------------------


def shadow_episode(n: int, name: str, key: str, minutes: int) -> dict[str, Any]:
    """A silent shadow decision of `name` on item `key`, `minutes` after the row's creation."""
    at = WALL - 8 * DAY + timedelta(minutes=minutes)
    return store_kit.episode(
        n, None, candidate=name, item_key=key, created_at=stamp(at), observed_until=stamp(at)
    )


async def test_the_page_reads_rows_tally_examples_and_paused_in_its_thread(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = saved_row(by_itself=1)
    on = saved_row(PLANLESS, 2, state="on", turned_on_at=stamp(WALL - DAY))
    insert(rig, row)
    insert(rig, on)
    first = put(rig, "Chat failed and not opened, for an hour.", candidate=row.name)
    second = put(rig, "Chat failed and not opened, for two hours.", candidate=row.name)
    gone = "f" * 64  # an item since pruned: counted, no example
    store_kit.seed(
        rig.state,
        shadow_episode(101, row.name, first.item_key, 10),
        shadow_episode(102, row.name, first.item_key, 20),
        shadow_episode(103, row.name, gone, 30),
        shadow_episode(104, row.name, second.item_key, 40),
        shadow_episode(105, row.name, "e" * 64, -10),  # before the row was saved
        shadow_episode(106, on.name, first.item_key, 50),
    )
    seen: list[tuple[str, tuple[str, ...], bool]] = []
    main = threading.current_thread()

    def paused(scope: str, names: Sequence[str], settings: object) -> frozenset[str]:
        seen.append((scope, tuple(names), threading.current_thread() is not main))
        return frozenset({on.name})

    monkeypatch.setattr(rig.engine, "saved_paused", paused)
    page = await rig.service.page()
    assert seen == [(SCOPE, (row.name, on.name), True)]
    assert page["saved_actions"] == [
        {
            "name": row.name,
            "title": "My chat failed and not opened",
            "state": "ready",
            "shadow_until": row.shadow_until,
            "by_itself": True,
            "muted": False,
            "paused": False,
            "shadow": {
                "count": 3,
                "examples": [
                    {"what": second.body.what, "at": second.created_at},
                    {"what": first.body.what, "at": first.created_at},
                ],
            },
        },
        {
            "name": on.name,
            "title": "My terminal that exited with an error",
            "state": "on",
            "shadow_until": on.shadow_until,
            "by_itself": None,
            "muted": False,
            "paused": True,
            "shadow": None,
        },
    ]


async def test_a_page_with_no_saved_action_lists_none(rig: Rig) -> None:
    assert (await rig.service.page())["saved_actions"] == []
