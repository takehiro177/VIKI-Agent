"""Saved actions in the decision core: a record in shadow, or a saved name with no installed record
or a retired one, answers silent in the rules ahead of the owner's mute and Later; the cycle asks
no judge for it, stores its episode silent with no work and promotes nothing; an active saved plan
action takes work "prepare" only by itself, not silent, within the policy's cut and with Prepare
drafts not Off; `held_start` holds a saved plan type as a mission type; and the weekly check leaves
the silent saved episodes out of its sample."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.fakes import FakeModel
from viki_agent.decision_loop import action_registry, rules
from viki_agent.decision_loop.action_registry import ActionRecord, Step, When
from viki_agent.decision_loop.agenda import DecisionAgenda
from viki_agent.decision_loop.arbiter import START_LAMBDA, START_WEIGHTS
from viki_agent.decision_loop.contracts import (
    Candidate,
    DecisionSettings,
    ModelError,
    ModelReply,
    ModelRequest,
    Presence,
    item_key,
)
from viki_agent.decision_loop.cycle import CycleContext, CycleResult, Holds, held_start, run_cycle
from viki_agent.decision_loop.state import History, Owner
from viki_agent.decision_loop.stats import DecisionLoopStats, week_start
from viki_agent.decision_loop.store import DecisionLoopStore, EpisodeInput
from viki_agent.state import AppState, Prefs

JST = timezone(timedelta(hours=9))
NOW = datetime(2026, 12, 10, 9, 0, tzinfo=JST)
SCOPE = "00000000-0000-4000-8000-0000000000a1"
CHAT = "00000000-0000-4000-8000-0000000000c1"
SAVED = "act_my_chat_failed"
UNKNOWN = "act_my_task_overdue"
OPEN = Step("open_line", "Open the chat")
DRAFT = Step("draft_chat", "Draft a message to carry on", action_registry.DRAFTS["carry_on"])
PLAN = Step("start_prepare", "Plan the next step")
HERE = Presence(
    focused=True,
    typing=False,
    away=False,
    chat_id=None,
    chat_title=None,
    note_ref=None,
    launcher_open=False,
    page=None,
)


def saved(name: str = SAVED, **changes: Any) -> ActionRecord:
    """A neutral saved record: a failed chat, a plan step, by itself, active."""
    base = ActionRecord(
        name=name,
        when=When("chat", "failed", timedelta(minutes=30)),
        steps=(PLAN,),
        title="my chat whose turn failed",
        what="A chat's turn failed {wait} ago.",
        why="You saved this action from ideas you kept accepting.",
        kind="suggest",
        level_cap="badge",
        cooldown=timedelta(days=1),
        origin="saved",
        scope=SCOPE,
        by_itself=True,
    )
    return replace(base, **changes)


def candidate(name: str = SAVED, **changes: Any) -> Candidate:
    """A saved action's item on one failed chat, built by hand as an idea's is."""
    base = Candidate(
        item_key=item_key(name, CHAT, "failed", "1"),
        type=name,
        title="my chat whose turn failed",
        facts={
            "workspace_id": SCOPE,
            "flag": "failed",
            "session": CHAT,
            "sentence": "A chat's turn failed.",
            "steps": ["plan"],
            "draft": None,
            "open": {"type": "open_chat", "session_id": CHAT},
        },
        words={"kind": "chat", "flag": "failed", "wait": "an hour"},
        evidence=(),
        related_chat=None,
        related_ref=None,
        deadline=None,
        shown_elsewhere=(),
        rules_evidence={"kind": "chat", "flag": "failed", "steps": "plan", "draft": None},
        origin_session=None,
        work_allowed=("prepare",),
    )
    return replace(base, **changes)


@pytest.fixture
def install() -> Iterator[Callable[..., None]]:
    """Installs saved records for one test; the finalizer restores the built-in and look ones."""

    def put(*records: ActionRecord) -> None:
        action_registry.install(records)

    yield put
    action_registry.install(())


async def refuse(
    item_key: str, request: ModelRequest, *, reversal: bool
) -> ModelReply | ModelError | None:
    pytest.fail(f"the judge was asked for {item_key}")


class Counted:
    """A judge that answers from a fake model and counts the requests."""

    def __init__(self) -> None:
        self.model = FakeModel()
        self.seen = 0

    async def __call__(
        self, item_key: str, request: ModelRequest, *, reversal: bool
    ) -> ModelReply | ModelError | None:
        self.seen += 1
        return await self.model.ask(request, key="test-key")


@pytest.fixture
def episodes(tmp_path: Path) -> DecisionLoopStore:
    return DecisionLoopStore(AppState(tmp_path / "state.json", Prefs()).store)


def context(episodes: DecisionLoopStore, **changes: Any) -> CycleContext:
    ctx = CycleContext(
        scope=SCOPE,
        store=episodes,
        agenda=DecisionAgenda(episodes.store),
        settings=DecisionSettings(enabled=True, shadow="latest"),
        presence=HERE,
        owner=Owner(),
        history_for=lambda _key: History(),
        now=NOW,
        lam=START_LAMBDA,
        weights=START_WEIGHTS,
        ask=refuse,
        model_ok=True,
        shadow_ask=refuse,
        trial_ask=refuse,
    )
    return replace(ctx, **changes)


async def cycle(episodes: DecisionLoopStore, *items: Candidate, **changes: Any) -> CycleResult:
    return await run_cycle(context(episodes, **changes), items, trigger="change")


def newest_episode(episodes: DecisionLoopStore, of: Candidate) -> dict[str, Any]:
    with episodes.store._connection() as connection:
        row = connection.execute(
            "SELECT level,timing,work,reason,policy,candidate FROM decision_episodes "
            "WHERE item_key=? ORDER BY created_at DESC LIMIT 1",
            (of.item_key,),
        ).fetchone()
    assert row is not None
    return dict(zip(("level", "timing", "work", "reason", "policy", "candidate"), row, strict=True))


# ---- rules --------------------------------------------------------------------------------------


def verdict(name: str, prefs: rules.Prefs | None = None) -> rules.Verdict:
    return rules.decide(name, {"kind": "chat"}, NOW, prefs or rules.Prefs())


def test_a_saved_name_with_no_record_answers_silent_unknown() -> None:
    found = verdict(UNKNOWN)  # known by its shape, never installed: no routine branch's KeyError
    assert (found.attention, found.reason) == ("silent", "saved_unknown")


@pytest.mark.parametrize(
    ("status", "attention", "reason"),
    [
        ("retired", "silent", "saved_unknown"),
        ("shadow", "silent", "saved_shadow"),
        ("active", "notify", SAVED),
    ],
    ids=["retired", "shadow", "active"],
)
def test_a_saved_record_answers_by_its_status(
    install: Callable[..., None], status: str, attention: str, reason: str
) -> None:
    install(saved(status=status, by_itself=False))
    found = verdict(SAVED)
    assert (found.attention, found.reason, found.defer_until) == (attention, reason, None)


def test_shadow_holds_ahead_of_the_owners_mute_and_later(install: Callable[..., None]) -> None:
    install(saved(status="shadow"))
    later = rules.Prefs(later={SAVED: NOW + timedelta(hours=2)})
    muted = rules.Prefs(muted=frozenset({SAVED}))
    assert verdict(SAVED, later).reason == "saved_shadow"
    assert verdict(SAVED, muted).reason == "saved_shadow"
    install(saved())  # once on, the owner's Later holds it as any item's
    assert verdict(SAVED, later).reason == "later_by_owner"


def test_the_holds_stay_out_of_the_rendered_reasons() -> None:
    assert rules.SAVED_HOLDS == ("saved_shadow", "saved_unknown")
    assert not set(rules.SAVED_HOLDS) & set(rules.REASONS)


# ---- the cycle: shadow and unknown --------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "reason"),
    [("shadow", "rules:saved_shadow"), ("retired", "rules:saved_unknown")],
    ids=["shadow", "retired"],
)
async def test_a_held_saved_item_asks_no_judge_and_logs_silent(
    install: Callable[..., None], episodes: DecisionLoopStore, status: str, reason: str
) -> None:
    install(saved(status=status))
    item = candidate()
    result = await cycle(episodes, item)  # every judge, live, shadow and trial, fails the test
    (done,) = result.committed
    assert (done.outcome.level, done.outcome.work, done.policy) == ("silent", "none", "rules")
    assert (done.item.level, result.asked, result.loud, result.new_list) == ("silent", 0, 0, 0)
    assert newest_episode(episodes, item) == {
        "level": "silent",
        "timing": "now",
        "work": "none",
        "reason": reason,
        "policy": "rules",
        "candidate": SAVED,
    }


async def test_an_active_saved_item_is_judged(
    install: Callable[..., None], episodes: DecisionLoopStore
) -> None:
    install(saved(by_itself=False))
    judge = Counted()
    result = await cycle(episodes, candidate(), ask=judge, shadow_ask=None, trial_ask=None)
    assert judge.seen > 0
    assert result.committed[0].policy == "model"


async def test_shadow_stays_shadow_through_a_month_of_cycles(
    install: Callable[..., None], episodes: DecisionLoopStore
) -> None:
    install(saved(status="shadow"))
    for day in range(30):
        now = NOW + timedelta(days=day)
        item = candidate(item_key=item_key(SAVED, CHAT, "failed", str(day)))
        result = await cycle(episodes, item, now=now)
        assert (result.committed[0].item.level, result.asked) == ("silent", 0)
    found = action_registry.record(SAVED)
    assert found is not None and found.status == "shadow"


# ---- the cycle: by itself -----------------------------------------------------------------------


async def test_a_by_itself_plan_action_takes_prepare(
    install: Callable[..., None], episodes: DecisionLoopStore
) -> None:
    install(saved())
    result = await cycle(episodes, candidate(), model_ok=False)
    (done,) = result.committed
    assert (done.outcome.level, done.outcome.work) == ("list", "prepare")
    assert newest_episode(episodes, candidate())["work"] == "prepare"


@pytest.mark.parametrize(
    ("record", "item", "settings", "mute"),
    [
        ({"by_itself": False}, {}, {}, False),
        ({}, {"work_allowed": ()}, {}, False),
        ({}, {}, {"grant_prepare": "off"}, False),
        ({}, {}, {}, True),
        ({"steps": (DRAFT,), "by_itself": False}, {}, {}, False),
    ],
    ids=["ask-first", "policy-cut", "prepare-off", "muted-silent", "no-plan"],
)
async def test_a_saved_action_takes_no_work_otherwise(
    install: Callable[..., None],
    episodes: DecisionLoopStore,
    record: dict[str, Any],
    item: dict[str, Any],
    settings: dict[str, Any],
    mute: bool,
) -> None:
    install(saved(**record))
    changed = DecisionSettings(enabled=True, **settings)
    now = NOW
    if mute:  # the owner mutes the item it raised, so the next cycle holds it silent
        first = await cycle(episodes, candidate(**item), model_ok=False, settings=changed)
        episodes.feedback(
            SCOPE,
            episode_id=first.committed[0].item.episode_id,
            value="mute",
            reason=None,
            source="launcher",
            now=NOW,
        )
        now = NOW + timedelta(minutes=1)
    result = await cycle(episodes, candidate(**item), model_ok=False, settings=changed, now=now)
    assert result.committed[0].outcome.work == "none"


# ---- held_start ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("holds", "timing", "grant", "held"),
    [
        (Holds(limited=frozenset({"prepare"})), "now", "ask", "limit"),
        (Holds(brake=True), "now", "allowed", "brake"),
        (Holds(quiet=True), "now", "allowed", "quiet"),
        (Holds(busy=True), "now", "allowed", "busy"),
        (Holds(), "at", "allowed", "later"),
        (Holds(), "now", "allowed", None),
    ],
    ids=["limit", "brake", "quiet", "busy", "later", "none"],
)
def test_a_saved_plan_type_takes_every_start_hold(
    install: Callable[..., None], holds: Holds, timing: str, grant: str, held: str | None
) -> None:
    install(saved(by_itself=False, status="shadow"))  # any status: the plan step decides
    assert held_start(SAVED, "prepare", grant, timing, holds) == held


@pytest.mark.parametrize(
    "holds",
    [
        Holds(limited=frozenset({"prepare"})),
        Holds(brake=True),
        Holds(quiet=True),
        Holds(busy=True),
    ],
    ids=["limit", "brake", "quiet", "busy"],
)
def test_a_saved_type_without_a_plan_step_takes_no_start_hold(
    install: Callable[..., None], holds: Holds
) -> None:
    install(saved(steps=(OPEN, DRAFT), by_itself=False))
    assert held_start(SAVED, "prepare", "allowed", "at", holds) is None
    assert held_start(UNKNOWN, "prepare", "allowed", "at", holds) is None  # no record at all


# ---- the weekly check ---------------------------------------------------------------------------


def test_the_weekly_check_leaves_held_saved_episodes_out(episodes: DecisionLoopStore) -> None:
    last_week = week_start(NOW) - timedelta(days=2)

    def episode(name: str, reason: str) -> EpisodeInput:
        return EpisodeInput(
            candidate=name,
            evidence={"kind": "chat"},
            policy="rules",
            policy_version=rules.POLICY_VERSION,
            level="silent",
            timing="now",
            work="none",
            reason=reason,
            item_key=item_key(name, CHAT, reason),
            kind=None,
            rules_level="silent",
        )

    recorded = episodes.record(
        SCOPE,
        [
            episode(SAVED, "rules:saved_shadow"),
            episode(UNKNOWN, "rules:saved_unknown"),
            episode("tasks_due", "rules:due_soon"),
        ],
        trigger="change",
        now=last_week,
        day=last_week.date().isoformat(),
    )
    sample = DecisionLoopStats(episodes.store).audit(SCOPE, NOW)
    assert [row["episode_id"] for row in sample] == [recorded[2].episode_id]
