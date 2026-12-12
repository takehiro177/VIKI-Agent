"""The card healer's limits are written twice, in the window's deciders and in the card line; they
must agree (as `test_kanban_names.py` does for Kanban's own names)."""

from __future__ import annotations

import re
from pathlib import Path

from viki_agent.code import card_line

REPO = Path(__file__).resolve().parents[1]
KANBAN = REPO / "frontend/src/components/Kanban"
HEALS = (KANBAN / "cardHeals.ts").read_text(encoding="utf-8")
STARTS = (KANBAN / "cardStarts.ts").read_text(encoding="utf-8")


def _ts_const(source: str, name: str) -> int:
    match = re.search(rf"export const {name} = (\d+);", source)
    assert match, name
    return int(match[1])


def test_the_healer_and_the_card_line_agree_on_the_retry_and_ops_limits() -> None:
    assert _ts_const(HEALS, "RETRY_WAIT_S") == card_line.RETRY_WAIT_S == 60
    assert _ts_const(HEALS, "MAX_OPS_RUNS_DAY") == card_line.MAX_OPS_RUNS_DAY == 6
    assert _ts_const(HEALS, "MAX_CARD_STARTS") == card_line.MAX_CARD_STARTS == 8


def test_the_starter_and_the_card_line_agree_on_how_many_cards_run_by_themselves() -> None:
    assert _ts_const(STARTS, "MAX_AUTO_CARDS") == card_line.MAX_AUTO_CARDS == 2
