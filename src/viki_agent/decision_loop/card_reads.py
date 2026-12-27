"""The card memo: what the picture knows of each waiting card's body, kept between passes.

Reading a card means a bounded vault read per card, so a pass reads only the cards whose file
time moved since the memo's stamp, at most `CARD_READS` of them. `due` and `keep` run on the
event loop and own the memo; `read` runs on a worker thread and touches only `note_source`. A card
that cannot be read keeps `None` under its stamp, so it is tried again only when the card changes;
one whose read failed only this time is tried again behind the others.
Card text is untrusted: nothing here logs it or keeps more than the four facts `parse_card_body`
returns.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from datetime import datetime

from viki_agent.automation.card_body import CardFacts, parse_card_body
from viki_agent.automation.kanban import _TRANSIENT_REASONS, Card
from viki_agent.decision_loop import rules
from viki_agent.vaults.vault import VaultError

# One pass reads this many cards at most, so a vault with many changed cards fills in over a few
# passes instead of stalling one.
CARD_READS = 4
# Read errors that say the read failed this time, not that the card is wrong.
_PASSING = _TRANSIENT_REASONS | {"changed"}


class CardReads:
    def __init__(
        self,
        note_source: Callable[[str, str], str],
        verdict: Callable[[str, str, str], str | None] | None = None,
    ) -> None:
        """`note_source(scope, ref)` is the card's whole text; it may raise."""
        self._note_source = note_source
        self._verdict = verdict
        self._scope: str | None = None
        # Without a stamp: the last read failed for now.
        self._memo: dict[str, tuple[datetime | None, CardFacts | None]] = {}

    def invalidate(self) -> None:
        """A claim can change the server's verdict without changing the file time."""
        self._memo.clear()

    def due(self, scope: str, cards: Sequence[Card]) -> tuple[tuple[str, datetime], ...]:
        """The `(ref, changed)` of the waiting cards to read now: those whose memo stamp differs
        from their file time, oldest first and those that failed last time at the end, at most
        `CARD_READS`. A new scope clears the memo; a card that no longer waits leaves it."""
        if scope != self._scope:
            self._scope = scope
            self._memo.clear()
        waiting = {
            card.ref: card.changed
            for card in cards
            if rules.present("card_needs_you", {"status": card.status})
        }
        self._memo = {ref: kept for ref, kept in self._memo.items() if ref in waiting}
        moved = sorted(
            (ref in self._memo and self._memo[ref][0] is None, changed, ref)
            for ref, changed in waiting.items()
            if ref not in self._memo or self._memo[ref][0] != changed
        )
        return tuple((ref, changed) for _, changed, ref in moved[:CARD_READS])

    def read(
        self, scope: str, due: Sequence[tuple[str, datetime]]
    ) -> dict[str, tuple[datetime | None, CardFacts | None]]:
        """Reads the `due` cards; a read that fails gives no facts, and no stamp either when it
        failed only this time. Keeps nothing."""
        found: dict[str, tuple[datetime | None, CardFacts | None]] = {}
        for ref, changed in due:
            try:
                source = self._note_source(scope, ref)
                facts = parse_card_body(source)
                if self._verdict is not None:
                    facts = replace(facts, verdict=self._verdict(scope, ref, source))
                found[ref] = (changed, facts)
            except Exception as error:  # whatever else failed waits for the card to change
                passing = isinstance(error, VaultError) and error.code in _PASSING
                found[ref] = (None if passing else changed, None)
        return found

    def keep(self, found: Mapping[str, tuple[datetime | None, CardFacts | None]]) -> None:
        """Keeps what a pass `found`; a read that failed only this time leaves the older facts."""
        for ref, (changed, facts) in found.items():
            if changed is None and ref in self._memo:
                facts = self._memo[ref][1]
            self._memo[ref] = (changed, facts)

    def facts(self) -> Mapping[str, CardFacts]:
        """The facts of every card read so far, by ref (an unreadable card has none)."""
        return {ref: facts for ref, (_, facts) in self._memo.items() if facts is not None}
