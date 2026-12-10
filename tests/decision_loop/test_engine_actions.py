"""An action end to end, over the engine's real store, agenda, cycle and detectors on a fake clock
and a fake chat watch: a throwaway action defined here, not in the registry module, goes through a
full pass (items stored and worded from the record), a mute (silent, listed muted, unmute restores),
a learning fit (its `topic.<name>` weight fitted by the beat, stored, read back and moving `p_of`)
and the statistics (its summary topic row, kept by `data_summary_view`); and the first built-in
action appears through a pass at its limit and not a second before."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.test_engine import HANG_GUARD_S, KEY, SCOPE, STRONG, observation
from tests.decision_loop.test_engine_picture import FakeChats, PictureRig, chat
from tests.decision_loop.test_wire import _page
from viki_agent.decision_loop import action_registry, arbiter, learning, wire
from viki_agent.decision_loop.action_registry import ActionRecord, Step, When
from viki_agent.decision_loop.contracts import MIN_LABELS, item_key
from viki_agent.decision_loop.stats import DecisionLoopStats

NAME = "act_throwaway_check"
FIRST = "act_chat_left_unopened"
CHATS_PER_PASS = 5  # `picture.MAX_LINES_PER_KIND`: a pass reads the first five flagged chats
# The throwaway acts on any failed chat at once and may list at most: no cap or age of its own
# reaches the pass.
THROWAWAY = ActionRecord(
    name=NAME,
    when=When("chat", "failed", timedelta(0)),
    steps=(Step("open_chat", "Open the chat"),),
    title="chat that failed",
    what="A chat failed {wait} ago.",
    why="It may be waiting for a look.",
    kind="inform",
    level_cap="list",
    cooldown=timedelta(days=1),
)


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[PictureRig]:
    folder = tmp_path / "loop"
    folder.mkdir()
    rig = PictureRig(folder)
    rig.observation = observation()
    yield rig
    await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


def chat_id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012x}"


def swap(monkeypatch: pytest.MonkeyPatch, *records: ActionRecord) -> None:
    registry = action_registry.registry((*action_registry.BUILT_IN, *records))
    monkeypatch.setattr(action_registry, "REGISTRY", registry)


async def pass_over(rig: PictureRig, first: int) -> list[Any]:
    """One minute on, then a pass over the five failed chats numbered from `first`, each ended
    ten seconds ago; answers the agenda's throwaway item for each (None when it has none)."""
    rig.clock.advance(60.0)
    ended = rig.clock.monotonic() - 10.0
    numbers = range(first, first + CHATS_PER_PASS)
    assert rig.chats is not None
    rig.chats.chats = tuple(chat(chat_id(n), ended) for n in numbers)
    await rig.engine.recheck()
    lines = {line.key: line for line in rig.picture().lines}
    found: list[Any] = []
    for n in numbers:
        since = lines[chat_id(n)].since
        assert since is not None
        window = str(int(since.timestamp() // timedelta(days=1).total_seconds()))
        found.append(rig.agenda.item(SCOPE, item_key(NAME, chat_id(n), window)))
    return found


def mark(rig: PictureRig, item: Any, value: str) -> None:
    rig.store.feedback(
        SCOPE,
        episode_id=item.episode_id,
        value=value,
        reason=None,
        source="launcher",
        now=rig.clock.wall(),
    )


async def test_a_throwaway_action_goes_through_a_pass_a_mute_a_fit_and_the_statistics(
    rig: PictureRig, monkeypatch: pytest.MonkeyPatch
) -> None:
    swap(monkeypatch, THROWAWAY)
    rig.keys.save(KEY)
    rig.model.answers = dict(STRONG)
    rig.rebuild(FakeChats())

    # A full pass: five failed chats, five items of the action's own type, worded from its record.
    items = await pass_over(rig, 0)
    assert all(item is not None for item in items)
    first = items[0]
    assert (first.candidate, first.kind, first.state, first.level) == (
        NAME,
        "inform",
        "open",
        "list",
    )
    assert first.body.title == THROWAWAY.title
    assert first.body.what == "A chat failed a few minutes ago."
    assert first.body.why == THROWAWAY.why
    assert [(a.type, a.label, a.session_id) for a in first.body.actions] == [
        ("open_chat", "Open the chat", chat_id(0)),
        ("open_context", "See why", None),
    ]

    # A mute on the first item: the next pass holds a new chat's item silent, the page lists the
    # action among the muted, and unmute lists the next chat's item again.
    mark(rig, first, "mute")
    muted = rig.store.preferences(SCOPE, rig.clock.wall()).muted
    assert NAME in muted
    assert _page(muted=muted)["muted"] == [NAME]
    requests = len(rig.model.requests)
    held = await pass_over(rig, 5)
    assert [item.level for item in held] == ["silent"] * CHATS_PER_PASS
    assert len(rig.model.requests) == requests  # a muted type is left to the rules, unasked
    rig.store.unmute(SCOPE, NAME, rig.clock.wall())
    unmuted = rig.store.preferences(SCOPE, rig.clock.wall()).muted
    assert NAME not in unmuted and _page(muted=unmuted)["muted"] == []
    later = [item for start in (10, 15, 20) for item in await pass_over(rig, start)]
    assert {item.level for item in later} == {"list"}
    assert len(rig.model.requests) > requests

    # A learning fit: the user labels the 20 asked decisions (the muted one counts as turned down,
    # three more Not useful, the rest Useful) and the beat fits and stores the snapshot.
    asked = [*items, *later]
    assert len(asked) == MIN_LABELS
    for item, value in zip(asked[1:], ["wrong"] * 3 + ["useful"] * 16, strict=True):
        mark(rig, item, value)
    await rig.engine._beat()  # pyright: ignore[reportPrivateUsage]
    snapshot = rig.store.get_json(SCOPE, "learned")
    learned = learning.parse(snapshot)
    assert learned is not None and snapshot == learning.encode(learned)
    topic = f"topic.{NAME}"
    assert learned.weights[topic] != 0.0  # fitted off its start; its sign is the fit's business
    assert learned.support[topic] == MIN_LABELS
    plain = {name: value for name, value in learned.weights.items() if name != topic}
    assert arbiter.p_of(STRONG, learned.weights, NAME) != arbiter.p_of(STRONG, plain, NAME)

    # The statistics: its topic row counts 20 shown (5 + 15) and 5 held, and the window's summary
    # view keeps the row.
    now: datetime = rig.clock.wall()
    parts = DecisionLoopStats(rig.state).data_summary(SCOPE, now)
    view = wire.data_summary_view(parts, now=now, key_saved=True, key_changed_at=None)
    row = next(one for one in view["topics"] if one["topic"] == NAME)
    assert row == {"topic": NAME, "held": 5, "shown": 20, "reports": 0, "useful": 16, "wrong": 3}


async def test_the_first_action_appears_at_its_limit_through_a_pass(rig: PictureRig) -> None:
    ended = rig.clock.monotonic()
    rig.rebuild(FakeChats(chat(chat_id(0), ended, "done")))
    limit = action_registry.UNOPENED_LONG.total_seconds()

    def raised() -> list[Any]:
        return [row for row in rig.rows("decision_items") if row["candidate"] == FIRST]

    rig.clock.advance(limit - 1.0)
    await rig.engine.recheck()
    assert [(line.kind, line.flag) for line in rig.picture().lines] == [("chat", "unopened")]
    assert raised() == []  # the rail marks it unopened; the action waits for its own limit

    rig.clock.advance(1.0)
    await rig.engine.recheck()
    (row,) = raised()
    assert row["state"] == "open"
    item = rig.agenda.item(SCOPE, row["item_key"])
    assert item is not None and item.kind == "ready"
    assert item.body.what == "A chat finished over an hour ago and is still unopened."
    assert [(a.type, a.session_id) for a in item.body.actions] == [("open_chat", chat_id(0))]
