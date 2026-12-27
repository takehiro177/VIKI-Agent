"""The card memo reads only the cards whose file time moved, a few per pass."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from viki_agent.automation.card_body import CardFacts
from viki_agent.automation.kanban import Card
from viki_agent.decision_loop.card_reads import CARD_READS, CardReads
from viki_agent.vaults.vault import VaultError

T0 = datetime(2026, 10, 21, 9, 0, tzinfo=UTC)
SCOPE = "scope-one"
BODY = "## Needs you\nShip it today?\n- A. Yes: now\n"
FACTS = CardFacts(asks=True, question="Ship it today?", done=None, total=None, verdict=None)


def card(name: str, minutes: int = 0, status: str | None = "review") -> Card:
    return Card(
        ref=f"kanban/{name}.md",
        title=name,
        status=status,
        tags=(),
        changed=T0 + timedelta(minutes=minutes),
    )


class Notes:
    """A note source that counts its reads and fails for the refs in `broken`."""

    def __init__(self) -> None:
        self.reads: list[tuple[str, str]] = []
        self.broken: set[str] = set()

    def __call__(self, scope: str, ref: str) -> str:
        self.reads.append((scope, ref))
        if ref in self.broken:
            raise OSError("unreadable")
        return BODY


def one_pass(reads: CardReads, scope: str, cards: list[Card]) -> list[str]:
    due = reads.due(scope, cards)
    reads.keep(reads.read(scope, due))
    return [ref for ref, _ in due]


def test_reads_only_moved_cards_up_to_the_budget() -> None:
    notes = Notes()
    reads = CardReads(notes)
    cards = [card(f"c{n}", minutes=n) for n in range(6)]

    assert CARD_READS == 4
    assert one_pass(reads, SCOPE, cards) == [f"kanban/c{n}.md" for n in range(4)]
    assert one_pass(reads, SCOPE, cards) == ["kanban/c4.md", "kanban/c5.md"]
    assert one_pass(reads, SCOPE, cards) == []
    assert len(notes.reads) == 6

    moved = [*cards[:5], card("c5", minutes=60)]
    assert one_pass(reads, SCOPE, moved) == ["kanban/c5.md"]
    assert len(notes.reads) == 7


def test_unchanged_stamp_is_not_read_again() -> None:
    notes = Notes()
    reads = CardReads(notes)
    cards = [card("a")]
    one_pass(reads, SCOPE, cards)
    one_pass(reads, SCOPE, cards)
    assert notes.reads == [(SCOPE, "kanban/a.md")]
    assert reads.facts() == {"kanban/a.md": FACTS}


def test_a_moved_stamp_is_read_again() -> None:
    notes = Notes()
    reads = CardReads(notes)
    one_pass(reads, SCOPE, [card("a")])
    assert one_pass(reads, SCOPE, [card("a", minutes=5)]) == ["kanban/a.md"]
    assert len(notes.reads) == 2


def test_due_are_the_oldest_first_then_by_ref() -> None:
    reads = CardReads(Notes())
    cards = [card("b", 5), card("z", 1), card("a", 5), card("m", 2), card("k", 3), card("c", 4)]
    assert [ref for ref, _ in reads.due(SCOPE, cards)] == [
        "kanban/z.md",
        "kanban/m.md",
        "kanban/k.md",
        "kanban/c.md",
    ]
    assert dict(reads.due(SCOPE, cards))["kanban/z.md"] == T0 + timedelta(minutes=1)


def test_only_waiting_cards_are_read_and_a_card_that_stops_waiting_leaves_the_memo() -> None:
    notes = Notes()
    reads = CardReads(notes)
    assert one_pass(
        reads, SCOPE, [card("a"), card("b", status="todo"), card("c", status=None)]
    ) == ["kanban/a.md"]
    assert set(reads.facts()) == {"kanban/a.md"}

    assert one_pass(reads, SCOPE, [card("a", status="working")]) == []
    assert reads.facts() == {}
    # back in review with its old stamp: the memo forgot it, so it is read again
    assert one_pass(reads, SCOPE, [card("a")]) == ["kanban/a.md"]
    assert len(notes.reads) == 2


def test_a_scope_switch_clears_the_memo() -> None:
    notes = Notes()
    reads = CardReads(notes)
    cards = [card("a")]
    one_pass(reads, SCOPE, cards)
    assert reads.facts()
    assert [ref for ref, _ in reads.due("scope-two", cards)] == ["kanban/a.md"]
    assert reads.facts() == {}
    assert one_pass(reads, "scope-two", cards) == ["kanban/a.md"]
    assert notes.reads == [(SCOPE, "kanban/a.md"), ("scope-two", "kanban/a.md")]


def test_a_read_error_keeps_none_until_the_stamp_moves() -> None:
    notes = Notes()
    notes.broken.add("kanban/a.md")
    reads = CardReads(notes)
    cards = [card("a"), card("b", 1)]

    assert one_pass(reads, SCOPE, cards) == ["kanban/a.md", "kanban/b.md"]
    assert set(reads.facts()) == {"kanban/b.md"}
    assert one_pass(reads, SCOPE, cards) == []
    assert len(notes.reads) == 2

    notes.broken.clear()
    assert one_pass(reads, SCOPE, [card("a", 9), cards[1]]) == ["kanban/a.md"]
    assert set(reads.facts()) == {"kanban/a.md", "kanban/b.md"}


@pytest.mark.parametrize("code", ["target_busy", "read_failed", "changed"])
def test_a_card_that_could_not_be_read_this_time_is_read_at_the_next_pass(code: str) -> None:
    errors = [VaultError(code)]

    def source(_scope: str, _ref: str) -> str:
        if errors:
            raise errors.pop()
        return BODY

    reads = CardReads(source)
    assert one_pass(reads, SCOPE, [card("a")]) == ["kanban/a.md"]
    assert not reads.facts()
    assert one_pass(reads, SCOPE, [card("a")]) == ["kanban/a.md"]
    assert reads.facts() == {"kanban/a.md": FACTS}


def test_cards_that_keep_failing_wait_behind_the_others() -> None:
    broken = {f"kanban/{index}.md" for index in range(CARD_READS)}

    def source(_scope: str, ref: str) -> str:
        if ref in broken:
            raise VaultError("read_failed")
        return BODY

    # The broken ones are the oldest, so each would come first at every pass.
    cards = [card(str(index)) for index in range(CARD_READS)]
    cards.append(card("new", minutes=60))
    reads = CardReads(source)
    assert set(one_pass(reads, SCOPE, cards)) == broken
    assert one_pass(reads, SCOPE, cards)[0] == "kanban/new.md"
    assert reads.facts() == {"kanban/new.md": FACTS}


def test_a_failed_read_leaves_what_an_earlier_one_found() -> None:
    errors: list[VaultError] = []

    def source(_scope: str, _ref: str) -> str:
        if errors:
            raise errors.pop()
        return BODY

    reads = CardReads(source)
    one_pass(reads, SCOPE, [card("a")])
    errors.append(VaultError("target_busy"))
    one_pass(reads, SCOPE, [card("a", minutes=5)])
    assert reads.facts() == {"kanban/a.md": FACTS}


def test_read_keeps_nothing_until_keep() -> None:
    notes = Notes()
    reads = CardReads(notes)
    cards = [card("a")]
    due = reads.due(SCOPE, cards)
    found = reads.read(SCOPE, due)
    assert found == {"kanban/a.md": (T0, FACTS)}
    assert reads.facts() == {}
    assert reads.due(SCOPE, cards) == due
    reads.keep(found)
    assert reads.due(SCOPE, cards) == ()
