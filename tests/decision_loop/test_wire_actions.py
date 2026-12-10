"""Action names on the wire: the page's muted list, the summary's topics, the data query's topic
and the unmute body take a registered name, and the window's name shape and bounds equal them."""

from __future__ import annotations

import re
from datetime import timedelta
from typing import Any

import pytest

from tests.decision_loop.test_wire import CLIENT, NOW, _page
from viki_agent.decision_loop import action_registry, wire
from viki_agent.decision_loop.action_registry import ActionRecord, Step, When
from viki_agent.decision_loop.contracts import CANDIDATES, TOPICS, DecisionLoopError

BUILT_IN_NAME = "act_chat_left_unopened"
THROWAWAY = "act_throwaway_check"


@pytest.fixture
def throwaway(monkeypatch: pytest.MonkeyPatch) -> str:
    """The built-in records plus one defined here, registered for the test."""
    record = ActionRecord(
        name=THROWAWAY,
        when=When("chat", "stalled", timedelta(hours=1)),
        steps=(Step("open_chat", "Open the chat"),),
        title="chat that stalled",
        what="A chat stalled {wait} ago.",
        why="It may need a nudge.",
        kind="ready",
        level_cap="badge",
        cooldown=timedelta(days=1),
    )
    monkeypatch.setattr(
        action_registry,
        "REGISTRY",
        action_registry.registry((*action_registry.BUILT_IN, record)),
    )
    return record.name


def _types_ts_constant(name: str) -> str:
    text = (CLIENT / "types.ts").read_text(encoding="utf-8")
    found = re.search(rf'export const {name} = ("[^"]*"|\d+);', text)
    assert found is not None, name
    return found.group(1)


def test_the_windows_name_shape_and_bounds_equal_the_servers() -> None:
    assert _types_ts_constant("ACTION_NAME_SHAPE") == f'"{action_registry.NAME_SHAPE}"'
    assert int(_types_ts_constant("MAX_ACTION_NAME")) == action_registry.MAX_NAME
    assert int(_types_ts_constant("MAX_ACTION_NAMES")) == action_registry.MAX_NAMES


def test_the_page_lists_registered_muted_names_after_the_fixed_ones(throwaway: str) -> None:
    muted = {throwaway, BUILT_IN_NAME, CANDIDATES[3], CANDIDATES[0]}
    listed = _page(muted=muted)["muted"]
    assert listed == [CANDIDATES[0], CANDIDATES[3], BUILT_IN_NAME, throwaway]


def test_the_page_does_not_list_an_unregistered_action_name() -> None:
    assert _page(muted={"act_not_registered", CANDIDATES[0]})["muted"] == [CANDIDATES[0]]


def _summary(topics: list[Any]) -> dict[str, Any]:
    parts = {"days": [], "topics": topics}
    return wire.data_summary_view(parts, now=NOW, key_saved=True, key_changed_at=None)


def test_the_summary_keeps_topics_up_to_the_known_count_plus_the_action_bound() -> None:
    limit = len(TOPICS) + action_registry.MAX_NAMES
    rows = [{"candidate": f"row{index}"} for index in range(limit + 3)]
    assert _summary(rows)["topics"] == rows[:limit]


def _query(kind: str, topic: str) -> dict[str, object]:
    body: dict[str, object] = {
        key: None
        for key in ("ids", "shown", "answer", "state", "outcome", "since", "until", "before")
    }
    body.update(kind=kind, topic=topic)
    return body


@pytest.mark.parametrize("kind", ["decisions", "suggestions"], ids=["decisions", "suggestions"])
def test_a_data_query_takes_a_registered_name_as_its_topic(kind: str, throwaway: str) -> None:
    for name in (BUILT_IN_NAME, throwaway):
        assert wire.parse_data_query(_query(kind, name), delete=False).topic == name


@pytest.mark.parametrize("kind", ["decisions", "suggestions"], ids=["decisions", "suggestions"])
def test_a_data_query_refuses_an_unregistered_name(kind: str) -> None:
    with pytest.raises(DecisionLoopError, match="invalid_request"):
        wire.parse_data_query(_query(kind, "act_not_registered"), delete=False)


def test_only_a_decisions_query_takes_the_unwatched_topic() -> None:
    assert (
        wire.parse_data_query(_query("decisions", "unwatched"), delete=False).topic == "unwatched"
    )
    with pytest.raises(DecisionLoopError, match="invalid_request"):
        wire.parse_data_query(_query("suggestions", "unwatched"), delete=False)


def test_unmute_takes_a_registered_name_and_refuses_another(throwaway: str) -> None:
    for name in (CANDIDATES[0], BUILT_IN_NAME, throwaway):
        assert wire.parse_preference({"name": "unmute", "candidate": name}) == ("unmute", name)
    with pytest.raises(DecisionLoopError, match="invalid_request"):
        wire.parse_preference({"name": "unmute", "candidate": "act_not_registered"})
