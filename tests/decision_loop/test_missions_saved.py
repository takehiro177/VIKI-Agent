"""A mission started from a saved action's item: a plan-only chat, as an idea's, under the Prepare
grant and the drafts' daily limit. The authority guard re-reads the saved record at every start:
only a record that is on (status active), has a plan step and whose stored body shows the plan
button admits a start, the user's always and VIKI's own only when the record starts by itself.
Work "run", a shadow, retired or unknown record and a body without the plan button are refused.
The brief is code only: the record's sentence, never a fact the candidate carried. A saved plan
is watched as a project plan is: the owner's answer to its plan is stored (accepted, turned down,
or neither while a Keep planning chat stays open) and read back by `second_look_rows` for its
name; only its failures are reported, and its waiting plan is reported "ready", as it has no
finding item. Every chat is a `FakeHost`/`FakeActor`."""

from __future__ import annotations

import itertools
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import pytest

from tests.decision_loop.fakes import WALL, FakeClock
from tests.decision_loop.test_missions import (
    FOLDER,
    OTHER,
    SCOPE,
    Rig,
    done,
    insert_look,
    item,
    kept_until_closed,
    plan_card,
    refused,
    rows,
    stored_ending,
)
from tests.decision_loop.test_missions import stored as kept_item
from tests.decision_loop.test_saved_actions import CHAT, NOW, STAMP, line, pic, record_for
from tests.decision_loop.test_saved_actions import SCOPE as RECORD_SCOPE
from viki_agent.decision_loop import action_registry, contracts, saved_actions, templates
from viki_agent.decision_loop.action_registry import ActionRecord, Step
from viki_agent.decision_loop.contracts import (
    PROJECT_PLANS,
    SECOND_LOOKS,
    ActionSpec,
    DecisionLoopError,
    ItemRecord,
    LookRow,
    MissionRecord,
    Outcome,
)
from viki_agent.decision_loop.missions import MissionSpec, _admitted, brief, mission_spec
from viki_agent.decision_loop.saved_actions import Shape
from viki_agent.events import Error, Event, RequestAnswered, SessionClosed, Status
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore

PLAN = Shape("chat", "failed", ("open", "plan"), None)
NO_PLAN = Shape("chat", "failed", ("open", "draft"), "status")
CODE = Shape("terminal", action_registry.LINE_FLAGS["terminal"][0], ("open", "plan"), None)
MARKER = "Marker 5b3f"
# The row changes that give each record status.
STATUS_ROWS: dict[str, dict[str, object]] = {
    "active": {"state": "on", "turned_on_at": STAMP},
    "shadow": {"state": "shadow"},
    "retired": {"state": "retired", "retired_at": STAMP},
}


@pytest.fixture(autouse=True)
def restore_registry(request: pytest.FixtureRequest) -> None:
    """Every test may install saved records; the built-in and look records alone come back."""
    request.addfinalizer(lambda: action_registry.install(()))


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


@pytest.fixture
def rig(store: SessionStore) -> Rig:
    return Rig(store)


def saved(shape: Shape = PLAN, status: str = "active", by_itself: bool = False) -> ActionRecord:
    return record_for(shape, by_itself=int(by_itself), **STATUS_ROWS[status])


def stored(n: object = 1, shape: Shape = PLAN, *, plan_button: bool = True) -> ItemRecord:
    """Item `n` as the cycle stores it: its body rendered from the active record of `shape`, on a
    line with that kind's open action, from a candidate whose facts carry a marker; the plan
    button taken out when `plan_button` is False. The record stays installed."""
    action_registry.install([saved(shape)])
    opens = (
        ActionSpec("open_chat", "Open chat", False, session_id=CHAT)
        if shape.kind == "chat"
        else ActionSpec("open_code", "Open in Code", False, workspace_id=FOLDER)
    )
    key = CHAT if shape.kind == "chat" else "terminal-1"
    (found,) = saved_actions.candidates(
        pic(line(shape.kind, shape.flag, key=key, action=opens)), RECORD_SCOPE, NOW
    )
    found = replace(
        found,
        title=f"{MARKER} title",
        facts={**found.facts, "note": MARKER, "cited": [MARKER], "sentence": MARKER},
        evidence=(contracts.Evidence(None, f"{MARKER}: an excerpt", True, None),),
    )
    outcome = Outcome(
        level="badge",
        timing="now",
        defer_until=None,
        work="none",
        kind="suggest",
        reason=f"rules:{found.type}",
        terms={},
        blocked_by=(),
    )
    body = templates.render(
        found, outcome, {}, mission=None, grants={"prepare": "allowed", "run": "allowed"}
    )
    if not plan_button:
        body = replace(
            body, actions=tuple(one for one in body.actions if one.type != "start_prepare")
        )
    return replace(item(n, candidate=found.type), body=body)


# ---- the authority guard ------------------------------------------------------------------------

MATRIX = list(
    itertools.product(
        (True, False),  # by the owner
        (True, False),  # the record starts by itself
        ("active", "shadow", "retired", "unknown"),
        ("prepare", "run"),
        (True, False),  # the stored body shows the plan button
    )
)


@pytest.mark.parametrize(
    ("by_owner", "by_itself", "status", "work", "plan_button"),
    MATRIX,
    ids=[
        f"{'owner' if o else 'viki'}-{'itself' if i else 'asks'}-{s}-{w}-{'plan' if p else 'bare'}"
        for o, i, s, w, p in MATRIX
    ],
)
def test_the_guard_admits_only_an_on_record_with_its_plan_shown(
    by_owner: bool, by_itself: bool, status: str, work: str, plan_button: bool
) -> None:
    record = stored(plan_button=plan_button)
    if status == "unknown":
        action_registry.install(())
    else:
        action_registry.install([saved(PLAN, status, by_itself)])
    admit = work == "prepare" and status == "active" and plan_button and (by_owner or by_itself)
    assert _admitted(record, work, by_owner) is admit


@pytest.mark.parametrize("by_owner", [True, False], ids=["owner", "viki"])
def test_a_record_without_a_plan_step_admits_nothing(by_owner: bool) -> None:
    record = stored(shape=NO_PLAN)
    assert all(one.type != "start_prepare" for one in record.body.actions)
    planned = replace(
        record,
        body=replace(record.body, actions=(ActionSpec("start_prepare", "Prepare a plan", True),)),
    )  # a body that shows a plan its record does not have
    for status in ("active", "shadow"):
        action_registry.install([saved(NO_PLAN, status)])
        assert _admitted(record, "prepare", by_owner) is False
        assert _admitted(planned, "prepare", by_owner) is False


def test_a_record_that_is_not_saved_admits_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    record = stored()
    # Active, with a plan step and by itself: only its origin is wrong.
    planned = (Step("start_prepare", "Prepare a plan"),)
    for origin in ("built_in", "look"):
        other = replace(saved(PLAN, "active", by_itself=True), origin=origin, steps=planned)
        monkeypatch.setattr(action_registry, "REGISTRY", {record.candidate: other})
        for by_owner in (True, False):
            assert _admitted(record, "prepare", by_owner) is False


# ---- starts -------------------------------------------------------------------------------------


async def test_the_owner_starts_a_saved_plan_in_the_vault(rig: Rig) -> None:
    record = stored()
    mission = await rig.service.start(SCOPE, record, "prepare", by_owner=True)

    assert rig.host.calls == [
        ("remember", mission.session_id, {"new_session": True, "mode": "plan"}),
        ("create", mission.session_id),
    ]
    assert (mission.work, mission.state) == ("prepare", "running")
    assert mission.title == "My chat failed and not opened"
    assert rig.actor(mission).sent == [mission.brief] == [brief(record, "prepare")]
    assert f"Goal: {record.body.what}\n" in mission.brief
    assert record.body.what.startswith("Chat failed and not opened, for ")
    assert "Evidence: none\n" in mission.brief
    assert "How: Plan only." in mission.brief


async def test_a_saved_plans_brief_holds_only_code_sentences(rig: Rig) -> None:
    record = stored()
    mission = await rig.service.start(SCOPE, record, "prepare", by_owner=True)
    (row,) = rows(rig.store)
    for text in (mission.title, mission.brief, *rig.actor(mission).sent):
        assert MARKER not in text
    assert MARKER.encode() not in row["body"]


async def test_viki_starts_a_saved_plan_only_when_it_starts_by_itself(rig: Rig) -> None:
    record = stored()
    await refused("no_work", rig.service.start(SCOPE, record, "prepare", by_owner=False))
    assert rig.host.calls == [] and rows(rig.store) == []

    action_registry.install([saved(PLAN, "active", by_itself=True)])
    mission = await rig.service.start(SCOPE, record, "prepare", by_owner=False)
    assert mission.state == "running"


async def test_the_record_is_read_again_at_every_start(rig: Rig) -> None:
    record = stored()
    for refusing in ((), [saved(PLAN, "shadow")], [saved(PLAN, "retired")]):
        action_registry.install(refusing)
        await refused("no_work", rig.service.start(SCOPE, record, "prepare", by_owner=True))
    assert rig.host.calls == [] and rows(rig.store) == []

    action_registry.install([saved(PLAN)])
    assert (await rig.service.start(SCOPE, record, "prepare", by_owner=True)).state == "running"


async def test_a_saved_action_only_plans(store: SessionStore) -> None:
    rig = Rig(store, {"decision.grant.run": "allowed"})
    record = stored()
    action_registry.install([saved(PLAN, "active", by_itself=True)])
    for by_owner in (True, False):
        await refused("no_work", rig.service.start(SCOPE, record, "run", by_owner=by_owner))
    assert rig.host.calls == [] and rows(store) == []


async def test_a_body_without_the_plan_button_is_refused(rig: Rig) -> None:
    await refused(
        "no_work", rig.service.start(SCOPE, stored(plan_button=False), "prepare", by_owner=True)
    )
    assert rig.host.calls == [] and rows(rig.store) == []


async def test_a_saved_plan_on_a_code_line_runs_in_that_folder(rig: Rig) -> None:
    record = stored(shape=CODE)
    mission = await rig.service.start(SCOPE, record, "prepare", by_owner=True)
    assert rig.host.calls == [
        ("root", mission.session_id, FOLDER),
        ("remember", mission.session_id, {"new_session": True, "mode": "plan"}),
        ("create", mission.session_id),
    ]


async def test_the_prepare_grant_decides_a_saved_start(store: SessionStore) -> None:
    rig = Rig(store, {"decision.grant.prepare": "off", "decision.grant.run": "allowed"})
    record = stored()
    await refused("off", rig.service.start(SCOPE, record, "prepare", by_owner=True))
    rig.values = {**rig.values, "decision.grant.prepare": "ask"}
    action_registry.install([saved(PLAN, "active", by_itself=True)])
    await refused("off", rig.service.start(SCOPE, record, "prepare", by_owner=False))
    assert (await rig.service.start(SCOPE, record, "prepare", by_owner=True)).state == "running"


async def test_a_saved_plan_counts_against_the_drafts_daily_limit(store: SessionStore) -> None:
    rig = Rig(store, {"decision.limit.drafts": 1, "decision.limit.look": 3})
    first = await rig.service.start(SCOPE, stored(1), "prepare", by_owner=True)
    rig.actor(first).emit(done())
    assert await rig.service.poll(WALL) == []  # it ended quietly, as a project plan does
    assert rig.service.running() == []
    await refused("limit", rig.service.start(SCOPE, stored(2), "prepare", by_owner=True))
    await refused("limit", rig.start(3))  # and the saved plan took a task's place


# ---- the spec -----------------------------------------------------------------------------------


def test_a_saved_spec_is_an_ideas() -> None:
    record = stored()
    assert mission_spec(record, "prepare") == MissionSpec(
        title="My chat failed and not opened",
        brief=brief(record, "prepare"),
        plan_only=True,
        folder=None,
        grant="grant_prepare",
        family=None,
        limit="limit_drafts",
    )
    assert mission_spec(record, "run").plan_only is True
    assert mission_spec(stored(2, CODE), "prepare").folder == FOLDER


def test_a_saved_spec_without_a_title_reads_saved_action() -> None:
    record = stored()
    blank = replace(record, body=replace(record.body, title=" "))
    assert mission_spec(blank, "prepare").title == "Saved action"


# ---- the owner's answer to a saved plan ----------------------------------------------------------

NAME = "act_my_chat_failed"  # `PLAN`'s record name (`saved_actions.name_for`)
SECOND_NAME = "act_my_chat_failed_b"
REJECTED = ("done", "rejected:other")


async def saved_plan(rig: Rig, n: int = 1, *, by_owner: bool = False) -> MissionRecord:
    """Saved plan `n`, kept in `decision_items` as a cycle keeps it, started by VIKI (its record
    starts by itself) or by the owner; running."""
    record = kept_item(rig.store, SCOPE, stored(n))
    action_registry.install([saved(PLAN, "active", by_itself=True)])
    return await rig.service.start(SCOPE, record, "prepare", by_owner=by_owner)


def reasons(rig: Rig, types: tuple[str, ...] = (NAME,)) -> list[str]:
    """The reasons learning reads for the scope's saved plans of `types`, newest first."""
    return [row.reason for row in rig.service.second_look_rows(SCOPE, WALL, types=types)]


@pytest.mark.parametrize(
    ("events", "ending"),
    [
        ([done()], ("done", "nothing")),
        (
            [plan_card(), RequestAnswered(tool_use_id="plan-1"), Status(mode="default"), done()],
            ("done", "accepted:other"),
        ),
        ([plan_card(), RequestAnswered(tool_use_id="plan-1"), done()], REJECTED),
        ([plan_card(), done()], ("done", "")),  # a plan nobody answered
        (  # the app closed the chat after denying its cards: never read as Keep planning
            [
                plan_card(),
                RequestAnswered(tool_use_id="plan-1"),
                SessionClosed(reason="browser_gone"),
            ],
            ("unknown", "app_closed"),
        ),
    ],
    ids=["nothing", "accepted", "turned_down", "unanswered", "app_closed"],
)
@pytest.mark.parametrize("by_owner", [False, True], ids=["viki", "owner"])
async def test_a_saved_plan_records_the_owners_answer_as_a_project_plan_does(
    rig: Rig, events: list[Event], ending: tuple[str, str], by_owner: bool
) -> None:
    assert saved(PLAN).name == NAME
    mission = await saved_plan(rig, by_owner=by_owner)
    actor = rig.actor(mission)
    for event in events:
        actor.emit(event)

    # None of these ends is a failure, so none is reported.
    assert await rig.service.poll(rig.clock.wall()) == []
    assert stored_ending(rig) == ending
    assert rig.service.running() == [] and rig.service.findings() == []
    await kept_until_closed(rig, actor, ending)


async def test_a_kept_saved_plan_reads_as_neither_until_its_chat_approves(rig: Rig) -> None:
    """Keep planning counts as turned down only once its chat ends without an approval: while
    it lives `second_look_rows` reads the plan as neither, and an approval there turns it into
    accepted."""
    mission = await saved_plan(rig)
    actor = rig.actor(mission)
    for event in (plan_card(), RequestAnswered(tool_use_id="plan-1"), done()):
        actor.emit(event)
    assert await rig.service.poll(rig.clock.wall()) == []
    assert stored_ending(rig) == REJECTED and reasons(rig) == [""]

    rig.clock.advance(60)
    actor.emit(Status(mode="default"))
    assert await rig.service.poll(rig.clock.wall()) == []
    assert stored_ending(rig) == ("done", "accepted:other") and reasons(rig) == ["accepted:other"]
    assert actor.subscribers == []


async def test_a_saved_plans_waiting_plan_is_reported_ready_and_is_no_finding(rig: Rig) -> None:
    """`findings` lists the second looks and project plans, whose finding items the engine
    builds; a saved plan has none, so its waiting plan is reported "ready" once, as any other
    prepare mission's is."""
    mission = await saved_plan(rig)
    actor = rig.actor(mission)
    actor.emit(plan_card())

    assert await rig.service.poll(WALL) == [replace(mission, reason="ready")]
    assert rig.service.findings() == [] and rig.service.plans_waiting() == 1
    assert await rig.service.poll(WALL) == []


async def test_a_saved_plan_reports_only_its_failures(store: SessionStore) -> None:
    """A failed plan used up the day's start, so it says so; every other end, Stop and the
    startup reconcile included, is quiet, as a project plan's is."""
    rig = Rig(store, {"decision.limit.drafts": 9})
    watched = await saved_plan(rig, 1)
    rig.actor(watched).emit(done())
    assert await rig.service.poll(WALL) == []

    running = await saved_plan(rig, 2)
    (stopped,) = await rig.service.stop_all()
    assert (stopped.mission_id, stopped.state) == (running.mission_id, "stopped")
    assert await rig.service.poll(WALL) == []

    erred = await saved_plan(rig, 3)
    rig.actor(erred).emit(done("error"))
    rig.actor(erred).emit(Error(code="not_logged_in", message="x", recoverable=False))
    assert [(m.mission_id, m.state, m.reason) for m in await rig.service.poll(WALL)] == [
        (erred.mission_id, "failed", "not_logged_in")
    ]

    # Two left open by an earlier launch: only the one that is not a saved plan is reported.
    kept = await saved_plan(rig, 4, by_owner=True)
    plain = await rig.start(5, work="run")
    after = Rig(store, clock=FakeClock(WALL + timedelta(hours=1)))
    assert await after.service.reconcile() == 2
    assert [(m.mission_id, m.state, m.reason) for m in await after.service.poll(WALL)] == [
        (plain.mission_id, "unknown", "app_closed")
    ]
    assert {row["mission_id"]: row["reason"] for row in rows(store) if row["state"] == "unknown"}[
        kept.mission_id
    ] == "app_closed"


def test_second_look_rows_take_saved_names_and_refuse_other_types(rig: Rig) -> None:
    store = rig.store
    insert_look(store, 1, WALL, candidate=NAME, reason="rejected:other", item_scope=SCOPE)
    insert_look(
        store, 2, WALL + timedelta(hours=1), candidate=SECOND_NAME, reason="accepted:other",
        item_scope=SCOPE,
    )  # fmt: skip
    insert_look(
        store, 3, WALL + timedelta(hours=2), candidate="stalled_project", reason="nothing",
        item_scope=SCOPE,
    )  # fmt: skip
    insert_look(store, 4, WALL, scope=OTHER, candidate=NAME, item_scope=OTHER)

    service = rig.service
    assert service.second_look_rows(SCOPE, WALL, types=(NAME,)) == [
        LookRow(NAME, "done", "rejected:other", WALL)
    ]
    assert service.second_look_rows(SCOPE, WALL, types=(NAME, SECOND_NAME)) == [
        LookRow(SECOND_NAME, "done", "accepted:other", WALL + timedelta(hours=1)),
        LookRow(NAME, "done", "rejected:other", WALL),
    ]
    assert [r.look for r in service.second_look_rows(OTHER, WALL, types=(NAME,))] == [NAME]
    assert [r.look for r in service.second_look_rows(SCOPE, WALL, types=PROJECT_PLANS)] == [
        "stalled_project"
    ]
    for types in (
        (),
        (NAME, "tasks_due"),
        ("act_chat_failed",),
        ("act_my_",),
        ("act_my_Chat",),
        (NAME, *PROJECT_PLANS),
        (*SECOND_LOOKS, NAME),
        (7,),
        [NAME],
        NAME,
    ):
        with pytest.raises(DecisionLoopError) as caught:
            service.second_look_rows(SCOPE, WALL, types=types)  # type: ignore[arg-type]
        assert caught.value.code == "invalid_request"
