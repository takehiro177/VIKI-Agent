"""Registered action names in the store, the agenda and improve: each keyed place takes a
registered name, retired ones included, and a name swapped in at call time; an action-shaped
name nobody registered is refused as any unknown type is; and a lone action topic with enough
wrong labels picks a question to tune instead of raising."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from viki_agent.decision_loop import action_registry, improve
from viki_agent.decision_loop.agenda import DecisionAgenda, ItemWrite
from viki_agent.decision_loop.contracts import (
    ActionSpec,
    DecisionLoopError,
    ItemBody,
    NoulAnswer,
    item_key,
)
from viki_agent.decision_loop.cycle import encode_answers
from viki_agent.decision_loop.rules import POLICY_VERSION
from viki_agent.decision_loop.stats import LearningRow
from viki_agent.decision_loop.store import DecisionLoopStore, EpisodeInput
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore

NOW = datetime(2026, 12, 10, 9, 0, tzinfo=UTC)
DAY = "2026-12-10"
SCOPE = "00000000-0000-4000-8000-0000000000a1"
SESSION = "00000000-0000-4000-8000-0000000000c1"
EPISODE = "00000000-0000-4000-8000-0000000000e1"
LATER = NOW + timedelta(hours=1)
ACTION = action_registry.BUILT_IN[0].name
UNKNOWN = "act_nope"
THROWAWAY = "act_sample_only"
RETIRED = "act_sample_retired"


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


@pytest.fixture
def episodes(store: SessionStore) -> DecisionLoopStore:
    return DecisionLoopStore(store)


@pytest.fixture
def agenda(store: SessionStore) -> DecisionAgenda:
    return DecisionAgenda(store)


@pytest.fixture
def swapped(monkeypatch: pytest.MonkeyPatch) -> None:
    """A registry that also holds a throwaway active record and a retired one."""
    base = action_registry.BUILT_IN[0]
    monkeypatch.setattr(
        action_registry,
        "REGISTRY",
        action_registry.registry(
            (
                *action_registry.BUILT_IN,
                replace(base, name=THROWAWAY),
                replace(base, name=RETIRED, status="retired"),
            )
        ),
    )


def _code(call: Any) -> str:
    with pytest.raises(DecisionLoopError) as raised:
        call()
    return raised.value.code


def _episode(name: str, **overrides: Any) -> EpisodeInput:
    values: dict[str, Any] = {
        "candidate": name,
        "evidence": {"count": 1},
        "policy": "rules",
        "policy_version": POLICY_VERSION,
        "level": "badge",
        "timing": "now",
        "work": "none",
        "reason": name,
        "item_key": item_key(name, SESSION, "1"),
        "kind": "ready",
        "rules_level": "badge",
        **overrides,
    }
    return EpisodeInput(**values)


def _record(episodes: DecisionLoopStore, name: str) -> str:
    [recorded] = episodes.record(SCOPE, [_episode(name)], trigger="change", now=NOW, day=DAY)
    assert recorded.candidate == name
    return recorded.episode_id


def _write(name: str) -> ItemWrite:
    return ItemWrite(
        item_key=item_key(name, SESSION, "1"),
        episode_id=EPISODE,
        candidate=name,
        kind="ready",
        level="badge",
        timing="now",
        defer_until=None,
        state_hash=None,
        answers_json=None,
        mission_id=None,
        body=ItemBody(
            title="chat that finished and was left unopened",
            what="A chat finished hours ago and is still unopened.",
            why="Open it while the context is fresh.",
            evidence=(),
            actions=(ActionSpec("open_chat", "Open the chat", True, session_id=SESSION),),
        ),
    )


# ---- store -------------------------------------------------------------------------------------


@pytest.mark.usefixtures("swapped")
@pytest.mark.parametrize(
    "name", [ACTION, THROWAWAY, RETIRED], ids=["built_in", "swapped", "retired"]
)
def test_the_store_keeps_a_registered_action_and_its_mute_and_later(
    episodes: DecisionLoopStore, name: str
) -> None:
    episode_id = _record(episodes, name)

    found = episodes.decision_records(SCOPE, topic=name, limit=10)
    assert [row["topic"] for row in found["rows"]] == [name]

    _, prefs = episodes.feedback(
        SCOPE, episode_id=episode_id, value="later", reason=None, source="launcher", now=NOW
    )
    assert name in prefs.later
    _, prefs = episodes.feedback(
        SCOPE, episode_id=episode_id, value="mute", reason=None, source="launcher", now=NOW
    )
    assert name in prefs.muted
    assert name not in episodes.unmute(SCOPE, name, NOW).muted

    assert episodes.delete_decisions(SCOPE, topic=name, until=LATER) == (1, 0)


def test_the_store_refuses_an_action_name_nobody_registered(episodes: DecisionLoopStore) -> None:
    assert _code(lambda: _record(episodes, UNKNOWN)) == "invalid_request"
    assert _code(lambda: episodes.unmute(SCOPE, UNKNOWN, NOW)) == "invalid_request"
    assert _code(lambda: episodes.decision_records(SCOPE, topic=UNKNOWN, limit=10)) == (
        "invalid_request"
    )
    assert (
        _code(lambda: episodes.delete_decisions(SCOPE, topic=UNKNOWN, until=LATER))
        == "invalid_request"
    )


def test_the_store_filter_still_takes_the_report_topic(episodes: DecisionLoopStore) -> None:
    assert episodes.decision_records(SCOPE, topic="unwatched", limit=10)["rows"] == []


# ---- agenda ------------------------------------------------------------------------------------


@pytest.mark.usefixtures("swapped")
@pytest.mark.parametrize(
    "name", [ACTION, THROWAWAY, RETIRED], ids=["built_in", "swapped", "retired"]
)
def test_the_agenda_keeps_a_registered_action_item(agenda: DecisionAgenda, name: str) -> None:
    write = _write(name)
    stored = agenda.upsert(SCOPE, write, NOW)
    assert (stored.candidate, stored.body) == (name, write.body)

    found = agenda.item_records(SCOPE, topic=name, limit=10)
    assert [row["topic"] for row in found["rows"]] == [name]
    assert agenda.delete_items(SCOPE, topic=name, until=LATER) == (0, 1)  # open items are kept


def test_the_agenda_refuses_an_action_name_nobody_registered(agenda: DecisionAgenda) -> None:
    assert _code(lambda: agenda.upsert(SCOPE, _write(UNKNOWN), NOW)) == "invalid_request"
    assert _code(lambda: agenda.item_records(SCOPE, topic=UNKNOWN, limit=10)) == ("invalid_request")
    assert (
        _code(lambda: agenda.delete_items(SCOPE, topic=UNKNOWN, until=LATER)) == "invalid_request"
    )


# ---- improve -----------------------------------------------------------------------------------


def _wrong(index: int, name: str) -> LearningRow:
    return LearningRow(
        episode_id=f"ep-{index}",
        created_at=NOW - timedelta(hours=index),
        candidate=name,
        level="badge",
        timing="now",
        policy="model",
        answers_json=encode_answers({"goal_link": NoulAnswer(0.3), "news": NoulAnswer(0.8)}),
        p=0.9,
        feedback="wrong",
        feedback_reason=None,
        feedback_at=NOW - timedelta(hours=index),
        first_exposed_at=None,
        opened_at=None,
        acted_at=None,
        label=0,
    )


def test_a_lone_action_topic_with_enough_wrong_labels_picks_a_question() -> None:
    rows = [_wrong(index, ACTION) for index in range(5)]
    assert improve._worst_topic_feature(rows) == "news"


def test_an_action_topic_ties_after_the_built_in_types() -> None:
    rows = [_wrong(index, ACTION) for index in range(5)]
    rows += [
        replace(
            _wrong(10 + index, "tasks_due"),
            answers_json=encode_answers({"goal_link": NoulAnswer(0.8), "news": NoulAnswer(0.3)}),
        )
        for index in range(5)
    ]
    assert improve._worst_topic_feature(rows) == "goal_link"  # tasks_due wins the tie
