"""`parse_card_body` answers each case of `cardBody.cases.json` the way the window's
`parseCardBody` does: `frontend/src/components/Kanban/cardBody.shared.unit.test.ts` runs the same
file, so changing one `expect` fails both suites."""

from __future__ import annotations

import dataclasses
import hashlib
import json
import logging
from pathlib import Path
from typing import Any

import pytest

from viki_agent.automation.card_body import CardFacts, check_context, parse_card_body, proof_key

CASES_FILE = (
    Path(__file__).parents[2] / "frontend" / "src" / "components" / "Kanban" / "cardBody.cases.json"
)
CASES: list[dict[str, Any]] = json.loads(CASES_FILE.read_text(encoding="utf-8"))["cases"]


PROOFS: list[dict[str, Any]] = json.loads(CASES_FILE.read_text(encoding="utf-8"))["proof"]


@pytest.mark.parametrize("case", PROOFS, ids=[case["name"] for case in PROOFS])
def test_shared_proof_fingerprints(case: dict[str, Any]) -> None:
    def key(value: list[str]) -> str:
        wire = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
        return hashlib.sha256(wire).hexdigest()

    source, completion = case["source"], case["completion"]
    assert proof_key(source) == key(case["predicate"])
    assert check_context(
        source,
        completed=completion == "verifier",
        merged=completion if isinstance(completion, int) else None,
    ) == key(case["context"])


def test_the_shared_file_holds_enough_uniquely_named_cases() -> None:
    names = [case["name"] for case in CASES]
    assert len(names) >= 16
    assert len(set(names)) == len(names)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_reads_each_shared_case_like_the_window(case: dict[str, Any]) -> None:
    facts = parse_card_body(case["source"])
    want = case["expect"]
    done = None if facts.done is None else [facts.done, facts.total]
    assert {
        "asks": facts.asks,
        "question": facts.question,
        "done": done,
        "verdict": facts.verdict,
    } == want


def test_facts_are_frozen_and_empty_for_no_text() -> None:
    facts = parse_card_body("")
    assert facts == CardFacts(asks=False, question="", done=None, total=None, verdict=None)
    with pytest.raises(dataclasses.FrozenInstanceError):
        facts.asks = True  # type: ignore[misc]


ODD_SOURCES = (
    "---",
    "---\n",
    "﻿",
    "\r",
    "\x00## Needs you\x00\nq\x00\n",
    "## Needs you\n\ud800 lone surrogate \udfff\n",
    "```\n```\n```",
    "<!--<!--<!-- -->-->",
    "## Done when\n-[\n- [ \n- []\n",
    "## Check\nVerdict:\nVerdict: \n",
    "## ",
    "# \n## \n### \n",
    "  \u0085\u001f",
)


@pytest.mark.parametrize("source", ODD_SOURCES)
def test_never_raises_on_odd_text(source: str) -> None:
    assert isinstance(parse_card_body(source), CardFacts)


def test_long_runs_of_spaces_after_an_option_head_are_read_in_one_pass() -> None:
    """The JS option regex backtracks quadratically here (a run of spaces, then a line separator
    that fails it); the port checks the shape directly, so this size finishes at once."""
    run = " " * 200_000
    facts = parse_card_body(f"## Needs you\n- A.{run}x y\nWhich?\n- B.{run}\n- C.{run}z\n")
    assert facts.asks
    assert facts.question == f"- A.{run}x y"


def test_many_unclosed_openers_and_headings_stay_linear() -> None:
    text = "<!-- a\n" * 50_000 + "## Needs you\n" + "## Done when\n- [x] a\n" * 20_000
    facts = parse_card_body(text)
    assert facts.asks
    assert facts.total == 1


def test_parsing_logs_nothing(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG):
        parse_card_body("## Needs you\nSecret question?\n- A. One\n## Check\nVerdict: PASS\n")
    assert caplog.records == []
