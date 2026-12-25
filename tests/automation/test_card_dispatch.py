"""The server's autonomous decisions use the card and run records, never the author's verdict."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest

from viki_agent.automation.card_body import handoff_key_text, proof_key
from viki_agent.automation.card_dispatch import choose, digest, message, waits
from viki_agent.automation.kanban import Card
from viki_agent.code.card_line import keyed_session
from viki_agent.messaging.bot_team import SEATS

VAULT = "bb4ec0b1-7ffa-49d2-9051-46c083708c3f"
TEAM = {seat: {"bot_id": profile} for seat, _, profile in SEATS}
SOURCE = """---
type: card
status: todo
tags: [owner/writer]
---
## Request
Explain the stock in the store.
## Done when
- [ ] Names every aisle
## Handoff
- 2026-12-19 · writer · review · stock.md · verify · none
## Check
"""
PREDICATE = proof_key(SOURCE)
KEY = digest(handoff_key_text(SOURCE) or "")


def card(status: str, owner: str = "writer") -> Card:
    return Card("kanban/stock.md", "Stock", status, (f"owner/{owner}",), datetime.now(UTC))


def run(kind: str, seat: str = "writer", **data: Any) -> dict[str, Any]:
    return {
        "kind": kind,
        "session_id": str(uuid.uuid4()),
        "bot_id": TEAM[seat]["bot_id"],
        "proof_key": PREDICATE,
        "state": "ended",
        "auto_kind": kind,
        "review_key": KEY if kind == "check" else None,
        "verdict": None,
        "reasons": None,
        **data,
    }


def test_all_seven_seats_have_distinct_roles_and_the_verifier_cannot_build() -> None:
    assert set(TEAM) == {"chief", "ops", "research", "writer", "engineer", "desk", "verifier"}
    assert len({bot["bot_id"] for bot in TEAM.values()}) == 7
    for seat, bot in TEAM.items():
        action = choose(VAULT, card("todo", seat), SOURCE, TEAM, [])
        assert action
        if seat == "verifier":
            assert (action.kind, action.issue) == ("ops", "owner_unavailable")
        else:
            assert action.kind == "start" and action.bot == bot
    for seat in TEAM:
        action = choose(VAULT, card("review"), SOURCE, TEAM, [run("task", seat)])
        assert action
        if seat == "verifier":
            assert (action.kind, action.issue) == ("ops", "verifier_unavailable")
        else:
            assert action.kind == "check" and action.bot == TEAM["verifier"]
            assert action.key == KEY


def test_missing_criteria_and_reversible_questions_go_to_chief_just_once() -> None:
    for status, source, issue in [
        ("todo", SOURCE.replace("- [ ] Names every aisle", ""), "no_predicate"),
        ("blocked", SOURCE + "\n## Needs you\nUse a table?\n- A. Yes (recommended)", "question"),
    ]:
        current = card(status)
        action = choose(VAULT, current, source, TEAM, [])
        assert action and action.key and action.issue == issue and action.bot == TEAM["chief"]
        assert action.kind == "chief"
        prompt = message(action, current.ref)
        assert "answered:" in prompt and "assumed:" in prompt and "irreversible" in prompt
        once = keyed_session(VAULT, current.ref, action.key)
        previous = run("task", "chief", auto_kind="chief", session_id=once)
        assert choose(VAULT, current, source, TEAM, [previous]) is None
    assert choose(VAULT, card("blocked"), SOURCE, TEAM, []) is None


def test_two_repairs_then_one_replan_for_the_entire_family() -> None:
    author = run("task", "research")
    rejected = run("check", "verifier", verdict="NOT PROVEN", reasons="scope_miss")
    history = [rejected, author]
    for _ in range(2):
        action = choose(VAULT, card("review"), SOURCE, TEAM, history)
        assert action and action.kind == "fix" and action.bot == TEAM["research"]
        assert action.issue == "scope_miss" and action.key == KEY
        history.insert(1, run("fix", "research"))
    escalate = choose(VAULT, card("review"), SOURCE, TEAM, history)
    assert escalate and escalate.kind == "chief" and escalate.issue == "unproven"
    assert "replanned:" in message(escalate, card("review").ref)
    child = SOURCE.replace("stock.md", "replanned: stock.md")
    assert choose(VAULT, card("review"), child, TEAM, history) is None
    closed = SOURCE.replace("writer · review", "owner · done")
    assert choose(VAULT, card("done"), closed, TEAM, history) is None


def test_an_ended_wrong_verdict_cannot_be_replaced_by_editing_the_card() -> None:
    current = card("review")
    author = run("task")
    source = SOURCE + "Verdict: PROVEN"
    assert choose(VAULT, current, source, TEAM, []) is None
    assert choose(VAULT, current, source, TEAM, [run("task", state="live")]) is None
    assert choose(VAULT, current, source, TEAM, [run("task", proof_key=None)]) is None
    rejected = run("check", "verifier", verdict="NOT PROVEN", reasons="no_evidence")
    action = choose(VAULT, current, source, TEAM, [rejected, author])
    assert action and action.kind == "fix"
    changed = source.replace("Names every aisle", "Names a shop")
    action = choose(VAULT, current, changed, TEAM, [rejected, author])
    assert action and action.kind == "ops" and action.issue == "predicate_changed"
    proven = run("check", "verifier", verdict="PROVEN")
    assert choose(VAULT, current, source, TEAM, [proven, author]) is None


def test_repeated_hand_off_and_retry_are_keyed_to_the_worker_entry() -> None:
    next_card = card("todo", "desk")
    source = SOURCE.replace("writer · review", "chief · todo")
    action = choose(VAULT, next_card, source, TEAM, [run("task")])
    assert action and action.key and action.bot == TEAM["desk"]
    once = keyed_session(VAULT, next_card.ref, action.key)
    history = [run("task", "desk", session_id=once, auto_kind="start")]
    retry = choose(VAULT, next_card, source, TEAM, history)
    assert retry and retry.kind == "retry" and retry.key and retry.key != action.key
    history.insert(0, run("task", "desk", auto_kind="retry"))
    escalate = choose(VAULT, next_card, source, TEAM, history)
    assert escalate and escalate.kind == "ops" and escalate.issue == "stopped"
    assert choose(VAULT, next_card, source, TEAM, [], dependencies="waiting") is None
    dead = choose(VAULT, next_card, source, TEAM, [], dependencies="dead")
    assert dead and dead.kind == "ops" and dead.issue == "waits_dead"


@pytest.mark.parametrize(
    ("line", "names"),
    [
        ('["[[A]]", "[[B#title|second]]", "[[A]]"]', ("A", "B")),
        ("\n  - '[[A]]'\n  - '[[B]]'", ("A", "B")),
        ("[]", ()),
        ("[[../outside]]", None),
        ("[[A]]\nwaits: [[Other]]", None),
        ("[[A]], misspelled", None),
        (" ".join(f"[[{i}]]" for i in range(9)), None),
    ],
)
def test_dependencies_are_whole_card_names(line: str, names: tuple[str, ...] | None) -> None:
    assert waits(f"\ufeff---\r\nwaits: {line}\r\n---\r\nwaits: [[not here]]") == names


def test_resume_after_process_exit_preserves_the_one_ordinary_retry() -> None:
    source = SOURCE.replace("writer · review", "writer · working")
    interrupted = run("task", auto_kind="start", interrupted=1, run_id=str(uuid.uuid4()))
    resume = choose(VAULT, card("working"), source, TEAM, [interrupted])
    assert resume and resume.kind == "retry" and resume.key
    replay = run(
        "task", auto_kind="start", session_id=keyed_session(VAULT, card("working").ref, resume.key)
    )
    retry = choose(VAULT, card("working"), source, TEAM, [replay, interrupted])
    assert retry and retry.kind == "retry" and retry.key != resume.key
    interrupted_retry = run("task", auto_kind="retry", interrupted=1, run_id=str(uuid.uuid4()))
    resume = choose(VAULT, card("working"), source, TEAM, [interrupted_retry, replay])
    assert resume and resume.kind == "retry" and resume.key != retry.key
    failed = run(
        "check", "verifier", verdict="NOT PROVEN", reasons="check_failed", landing_detail="lint"
    )
    fix = choose(VAULT, card("review"), SOURCE, TEAM, [run("fix", interrupted=1), failed, replay])
    assert fix and fix.kind == "fix" and "lint" in message(fix, "kanban/stock.md")
    check = choose(
        VAULT, card("review"), SOURCE, TEAM, [run("check", "verifier", interrupted=1), replay]
    )
    assert check and check.kind == "check"


def test_review_as_is_respects_the_owner_pause() -> None:
    source = SOURCE.replace("writer · review", "owner · review")
    assert choose(VAULT, card("review"), source, TEAM, [run("task")]) is None


def test_owner_send_back_returns_to_a_claimed_task_once() -> None:
    source = SOURCE.replace("writer · review", "owner · todo")
    proven = run("check", "verifier", verdict="PROVEN")
    action = choose(VAULT, card("todo"), source, TEAM, [proven, run("task")])
    assert action and action.kind == "start" and action.key and action.bot == TEAM["writer"]
    once = keyed_session(VAULT, card("todo").ref, action.key)
    next_action = choose(VAULT, card("todo"), source, TEAM, [run("task", session_id=once), proven])
    assert not next_action or next_action.kind != "start"


@pytest.mark.parametrize("kind", ["routine", "thread"])
def test_assigned_work_from_a_routine_or_a_thread_needs_fresh_independent_proof(kind: str) -> None:
    assignment = run(kind, auto_kind=None)
    check = choose(VAULT, card("review"), SOURCE, TEAM, [assignment])
    assert check and check.kind == "check" and check.bot == TEAM["verifier"]
    failed = run("check", "verifier", verdict="NOT PROVEN")
    fix = choose(VAULT, card("review"), SOURCE, TEAM, [failed, assignment])
    assert fix and fix.bot == TEAM["writer"] and fix.kind == "fix"
    old = run(kind, proof_key=None, auto_kind=None)
    assert choose(VAULT, card("review"), SOURCE, TEAM, [old]) is None
