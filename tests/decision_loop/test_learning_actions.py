"""Learned offsets for actions: a snapshot keeps today's exact keys plus at most
`MAX_ACTION_TOPICS` "topic.<action>" keys, each in both "weights" and "support". A snapshot
written before actions existed reads and writes back the same; `relearn` fits the registered
actions with labelled rows, most rows first; `parse` reads any action-shaped extra (a newer
build's name) and refuses one over the cap, one of another shape, one out of bounds and one
missing from either side; and the widest snapshot fits the store."""

from __future__ import annotations

import itertools
import json
import string
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from viki_agent.decision_loop import action_registry, measures
from viki_agent.decision_loop.arbiter import FEATURES, START_WEIGHTS, logit_feature
from viki_agent.decision_loop.contracts import (
    CANDIDATES,
    MIN_LABELS,
    Learned,
    NoulAnswer,
    canonical_json,
)
from viki_agent.decision_loop.cycle import encode_answers
from viki_agent.decision_loop.fit import fit
from viki_agent.decision_loop.learning import BOUNDS, PRECISION, encode, parse, relearn
from viki_agent.decision_loop.stats import LearningRow
from viki_agent.decision_loop.store import MAX_JSON_BYTES, DecisionLoopStore
from viki_agent.state import AppState, Prefs

NOW = datetime(2026, 12, 10, 9, 0, tzinfo=UTC)
SCOPE = "00000000-0000-4000-8000-0000000000a1"
ACTION = action_registry.BUILT_IN[0].name
CAP = action_registry.MAX_ACTION_TOPICS
START = {**START_WEIGHTS, **{f"topic.{candidate}": 0.0 for candidate in CANDIDATES}}
SUPPORT = (
    *(f"topic.{candidate}" for candidate in CANDIDATES),
    *(f"reach.{level}" for level in ("list", "badge", "nudge", "alert")),
    *(f"costs.{level}" for level in ("badge", "nudge", "alert")),
)
# Action names of 32 characters each, the longest the item columns take.
LONG_NAMES = tuple(
    f"act_{'a' * 26}{first}{second}"
    for first, second in itertools.islice(
        itertools.product(string.ascii_lowercase, repeat=2), CAP + 1
    )
)


def _stored(**extras: float) -> dict[str, Any]:
    """A stored snapshot written the way the code before actions wrote one: exactly today's
    keys, with each extra "topic.<name>" added to both weights and support."""
    weights = {**START, "goal_link": 0.812345, "topic.inbox": -0.25}
    support = {name: index for index, name in enumerate(SUPPORT)}
    return {
        "v": 1,
        "fitted_at": "2026-12-10T09:00:00.000Z",
        "labels": 42,
        "weights": weights | {f"topic.{name}": value for name, value in extras.items()},
        "reach": {"list": 0.31, "badge": 0.62, "nudge": 0.88, "alert": 0.9},
        "costs": {"badge": 0.06, "nudge": 0.35, "alert": 1.2},
        "support": support | {f"topic.{name}": 3 for name in extras},
    }


def _row(index: int, candidate: str, label: int, goal_link: float) -> LearningRow:
    created_at = NOW - timedelta(hours=5, minutes=index)
    return LearningRow(
        episode_id=f"ep-{index:05d}",
        created_at=created_at,
        candidate=candidate,
        level="badge",
        timing="now",
        policy="model",
        answers_json=encode_answers({"goal_link": NoulAnswer(goal_link)}),
        p=0.5,
        feedback="useful" if label else "wrong",
        feedback_reason=None,
        feedback_at=created_at + timedelta(minutes=5),
        first_exposed_at=created_at,
        opened_at=None,
        acted_at=None,
        label=label,
    )


def _terms(row: LearningRow, goal_link: float) -> dict[str, float]:
    terms = {"bias": 1.0, f"topic.{row.candidate}": 1.0}
    for name in FEATURES:
        terms[name] = logit_feature(goal_link if name == "goal_link" else None)
    return terms


# ---- snapshots stored before actions ----------------------------------------------------------


def test_a_snapshot_without_action_topics_reads_as_before() -> None:
    stored = _stored()
    learned = parse(json.loads(canonical_json(stored)))
    assert learned is not None
    assert learned == Learned(
        fitted_at=NOW,
        labels=42,
        weights=stored["weights"],
        reach=stored["reach"],
        costs=stored["costs"],
        support=stored["support"],
    )
    assert canonical_json(encode(learned)) == canonical_json(stored)  # written back the same


# ---- relearn -----------------------------------------------------------------------------------


def test_relearn_fits_a_registered_action_topic() -> None:
    made = [(_row(i, "inbox", 1, 0.8), 0.8) for i in range(15)]
    made += [(_row(20 + i, ACTION, 0, 0.8), 0.8) for i in range(10)]
    made += [(_row(40 + i, "act_not_registered", 0, 0.8), 0.8) for i in range(4)]
    rows = [row for row, _ in made]

    learned = relearn(rows, now=NOW)

    topic = f"topic.{ACTION}"
    prior = {**START, topic: 0.0}
    expected = fit(
        [(_terms(row, goal_link), row.label or 0) for row, goal_link in made],
        prior=prior,
        precision=dict.fromkeys(prior, PRECISION),
        bounds={**BOUNDS, topic: (-1.5, 1.5)},
    )
    assert learned.weights == pytest.approx(expected, abs=1e-6)
    assert learned.weights[topic] < 0  # its calls were marked wrong
    assert "topic.act_not_registered" not in learned.weights
    assert tuple(learned.support) == (*SUPPORT, topic)
    assert learned.support[topic] == 10
    assert parse(encode(learned)) == learned
    assert parse(json.loads(canonical_json(encode(learned)))) == learned


def test_relearn_below_the_floors_keeps_the_action_topic_at_zero() -> None:
    rows = [_row(i, ACTION, i % 2, 0.5) for i in range(MIN_LABELS - 1)]
    learned = relearn(rows, now=NOW)
    assert learned.weights == {**START, f"topic.{ACTION}": 0.0}
    assert learned.support[f"topic.{ACTION}"] == MIN_LABELS - 1
    assert parse(encode(learned)) == learned


def test_relearn_keeps_the_actions_with_the_most_rows_up_to_the_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    base = action_registry.BUILT_IN[0]
    names = LONG_NAMES  # one more than the cap
    monkeypatch.setattr(
        action_registry,
        "REGISTRY",
        action_registry.registry(replace(base, name=name) for name in names),
    )
    rows = [_row(i, name, i % 2, 0.5) for i, name in enumerate(names)]
    rows.append(_row(len(names), names[-1], 1, 0.5))  # the last name has the most rows

    learned = relearn(rows, now=NOW)

    kept = [names[-1], *names[: CAP - 1]]
    assert [name for name in learned.weights if name not in BOUNDS] == [
        f"topic.{name}" for name in kept
    ]
    assert [name for name in learned.support if name not in SUPPORT] == [
        f"topic.{name}" for name in kept
    ]
    assert parse(encode(learned)) == learned


# ---- parse -------------------------------------------------------------------------------------


def test_action_topics_round_trip_and_an_unregistered_one_reads() -> None:
    stored = _stored(**{ACTION: -0.5, "act_from_a_newer_build": 1.5})
    learned = parse(stored)
    assert learned is not None
    assert learned.weights[f"topic.{ACTION}"] == -0.5
    assert learned.weights["topic.act_from_a_newer_build"] == 1.5
    assert learned.support[f"topic.{ACTION}"] == 3
    assert encode(learned) == stored


def test_parse_reads_the_cap_and_not_one_more() -> None:
    at_cap = _stored(**dict.fromkeys(LONG_NAMES[:CAP], 0.25))
    assert parse(at_cap) is not None
    assert parse(_stored(**dict.fromkeys(LONG_NAMES, 0.25))) is None


def _with(stored: dict[str, Any], part: str, name: str, value: object) -> dict[str, Any]:
    changed = json.loads(canonical_json(stored))
    changed[part][name] = value
    return changed


def _without(stored: dict[str, Any], part: str, name: str) -> dict[str, Any]:
    changed = json.loads(canonical_json(stored))
    del changed[part][name]
    return changed


_PAIRED = _stored(**{ACTION: 0.5})
_REFUSED: list[tuple[str, dict[str, Any]]] = [
    ("weight_without_support", _without(_PAIRED, "support", f"topic.{ACTION}")),
    ("support_without_weight", _without(_PAIRED, "weights", f"topic.{ACTION}")),
    ("weight_alone", _with(_stored(), "weights", f"topic.{ACTION}", 0.5)),
    ("support_alone", _with(_stored(), "support", f"topic.{ACTION}", 3)),
    ("not_an_action", _stored(nope=0.5)),
    ("no_topic_prefix", _with(_with(_stored(), "weights", ACTION, 0.5), "support", ACTION, 3)),
    (
        "other_prefix",
        _with(_with(_stored(), "weights", f"x.{ACTION}", 0.5), "support", f"x.{ACTION}", 3),
    ),
    ("name_too_long", _stored(**{f"act_{'a' * 29}": 0.5})),
    ("weight_over", _with(_PAIRED, "weights", f"topic.{ACTION}", 1.6)),
    ("weight_under", _with(_PAIRED, "weights", f"topic.{ACTION}", -1.6)),
    ("weight_flag", _with(_PAIRED, "weights", f"topic.{ACTION}", True)),
    ("weight_text", _with(_PAIRED, "weights", f"topic.{ACTION}", "0.5")),
    ("count_negative", _with(_PAIRED, "support", f"topic.{ACTION}", -1)),
    ("count_float", _with(_PAIRED, "support", f"topic.{ACTION}", 3.0)),
    ("count_flag", _with(_PAIRED, "support", f"topic.{ACTION}", True)),
]


@pytest.mark.parametrize(
    "stored", [value for _, value in _REFUSED], ids=[name for name, _ in _REFUSED]
)
def test_parse_refuses_an_extra_that_is_not_a_paired_bounded_action_topic(
    stored: dict[str, Any],
) -> None:
    assert parse(_PAIRED) is not None  # the paired snapshot itself reads
    assert parse(stored) is None


def test_encode_leaves_out_a_weight_that_is_no_action_topic() -> None:
    learned = parse(_stored(**{ACTION: 0.5}))
    assert learned is not None
    odd = replace(
        learned,
        weights={**learned.weights, "topic.nope": 0.5},
        support={**learned.support, "topic.nope": 1},
    )
    assert encode(odd) == encode(learned)


# ---- size --------------------------------------------------------------------------------------


def _longest(low: float, high: float) -> float:
    """A number inside (low, high) that needs all 6 places, negative where the bounds allow."""
    return round(low + (high - low) / 7, 6)


def test_the_widest_snapshot_with_every_action_topic_fits_the_store(tmp_path: Path) -> None:
    extras = {f"topic.{name}": (-1.5, 1.5) for name in LONG_NAMES[:CAP]}
    widest = Learned(
        fitted_at=NOW + timedelta(milliseconds=123),
        labels=999_999_999,
        weights={name: _longest(*bounds) for name, bounds in (dict(BOUNDS) | extras).items()},
        reach={level: _longest(*bounds) for level, bounds in measures.REACH_BOUNDS.items()},
        costs={level: _longest(*bounds) for level, bounds in measures.COST_BOUNDS.items()},
        support=dict.fromkeys((*SUPPORT, *extras), 999_999_999),
    )
    stored = encode(widest)
    assert len(canonical_json(stored)) <= MAX_JSON_BYTES

    episodes = DecisionLoopStore(AppState(tmp_path / "state.json", Prefs()).store)
    episodes.set_json(SCOPE, "learned", stored, NOW)
    assert parse(episodes.get_json(SCOPE, "learned")) == widest
