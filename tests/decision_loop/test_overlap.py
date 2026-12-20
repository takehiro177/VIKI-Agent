"""Tests for the overlap rule: which candidate of one pass names which chat for which fact, and the
drop of an action or idea that another candidate already serves. Pure, so nothing reads a clock."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from typing import Any

import pytest

from viki_agent.decision_loop import action_registry, contracts, overlap
from viki_agent.decision_loop.contracts import Candidate

CHAT = "c1"
OTHER = "c2"
HANDOFF = "act_chat_context_nearly_full"
FAILED = "act_chat_failed"
STALLED = "act_chat_stalled"
IDEA = "act_idea"


def cand(
    type_: str,
    facts: Mapping[str, object] | None = None,
    *,
    related_chat: str | None = None,
    key: str = "k",
) -> Candidate:
    return Candidate(
        item_key=f"{type_}:{key}",
        type=type_,
        title="t",
        facts=facts or {},
        words={},
        evidence=(),
        related_chat=related_chat,
        related_ref=None,
        deadline=None,
        shown_elsewhere=(),
        rules_evidence={},
        origin_session=None,
        work_allowed=(),
    )


def action(name: str, chat: str = CHAT) -> Candidate:
    return cand(name, {"workspace_id": "ws", "session": chat})


def idea(chat: str = CHAT, flag: str = "stalled", **more: Any) -> Candidate:
    return cand(IDEA, {"session": chat, "flag": flag, **more})


def handoff(chat: str = CHAT) -> Candidate:
    return cand("context_handoff", {"session": chat}, related_chat=chat)


def report(reason: str, chat: str = CHAT) -> Candidate:
    return cand("seat_report", {"session_id": chat, "reason": reason})


def types(found: list[Candidate]) -> list[str]:
    return [c.type for c in found]


@pytest.mark.parametrize(
    ("candidate", "expected"),
    [
        pytest.param(cand("x", related_chat="a", facts={"session": "b"}), "a", id="related-first"),
        pytest.param(cand("x", {"session": "b", "session_id": "c"}), "b", id="session-second"),
        pytest.param(cand("x", {"session_id": "c"}), "c", id="session-id-third"),
        pytest.param(cand("x", {"session": ""}), None, id="empty-is-none"),
        pytest.param(cand("x", {"session": 3}), None, id="not-text"),
        pytest.param(cand("x"), None, id="none-named"),
    ],
)
def test_chat_of_reads_the_three_places_in_order(
    candidate: Candidate, expected: str | None
) -> None:
    assert overlap.chat_of(candidate) == expected


@pytest.mark.parametrize(
    ("candidate", "expected"),
    [
        pytest.param(handoff(), "context_full", id="handoff"),
        pytest.param(report("failed"), "failed", id="report-failed"),
        pytest.param(report("held"), None, id="report-other-reason"),
        pytest.param(cand("chat_waiting", {"session_id": CHAT}), "waiting", id="chat-waiting"),
        pytest.param(action(STALLED), "stalled", id="action-stalled"),
        pytest.param(action(FAILED), "failed", id="action-failed"),
        pytest.param(action(HANDOFF), "context_full", id="action-context"),
        pytest.param(idea(flag="looping"), "looping", id="idea-flag"),
        pytest.param(cand(IDEA, {"session": CHAT}), None, id="idea-without-flag"),
        pytest.param(cand("seat_working", {"session_id": CHAT}), None, id="seat-working"),
        pytest.param(cand("seat_waiting", {"session_id": CHAT}), None, id="seat-waiting"),
        pytest.param(cand("card_needs_you"), None, id="fixed-type"),
        pytest.param(cand("act_unregistered", {"session": CHAT}), None, id="unregistered"),
    ],
)
def test_fact_of_names_the_flag_a_candidate_answers(
    candidate: Candidate, expected: str | None
) -> None:
    assert overlap.fact_of(candidate) == expected


def test_serves_needs_the_same_line_and_the_same_flag() -> None:
    found = [action(STALLED), handoff(OTHER)]
    assert overlap.serves(found, "chat", CHAT, "stalled")
    assert overlap.serves(found, "chat", OTHER, "context_full")
    assert not overlap.serves(found, "chat", CHAT, "failed")
    assert not overlap.serves(found, "chat", "c3", "stalled")
    assert not overlap.serves([], "chat", CHAT, "stalled")


def test_serves_keeps_kinds_apart() -> None:
    pull = cand(IDEA, {"session": "p1", "flag": "checks_failed", "line_kind": "pull"})
    assert overlap.serves([pull], "pull", "p1", "checks_failed")
    assert not overlap.serves([pull], "chat", "p1", "checks_failed")
    assert not overlap.serves([action(STALLED)], "terminal", CHAT, "stalled")


@pytest.mark.parametrize(
    ("fixed", "kind", "key", "flag"),
    [
        (replace(cand("card_needs_you"), related_ref="a.md"), "card", "a.md", "question"),
        (replace(cand("card_stale"), related_ref="a.md"), "card", "a.md", "verdict_fail"),
        (
            cand("tasks_due", {"line_kind": "task", "session": "tasks.md:7"}),
            "task",
            "tasks.md:7",
            "overdue",
        ),
        (cand("commit_checks", {"folder_id": "project"}), "check", "project", "failed"),
    ],
)
def test_fixed_item_serves_every_flag_of_its_line_only(
    fixed: Candidate, kind: str, key: str, flag: str
) -> None:
    assert overlap.serves([fixed], kind, key, flag)
    assert overlap.serves([fixed], kind, key, "another_flag")
    assert not overlap.serves([fixed], kind, key + "1", flag)
    assert not overlap.serves([fixed], "chat", key, flag)
    first = idea(key, flag, line_kind=kind)
    second = idea(key, "another_flag", line_kind=kind)
    other = idea(key + "1", flag, line_kind=kind)
    found = [first, fixed, second, other]
    assert overlap.drop_repeats(found) == [fixed, other]
    assert overlap.drop_repeats(found, muted={fixed.type}) == found


def test_o1_handoff_beats_the_context_action() -> None:
    kept = overlap.drop_repeats([handoff(), action(HANDOFF)])
    assert types(kept) == ["context_handoff"]


def test_o2_failed_report_beats_the_failed_action() -> None:
    kept = overlap.drop_repeats([report("failed"), action(FAILED)])
    assert types(kept) == ["seat_report"]


def test_a_working_seat_does_not_hide_the_stalled_action() -> None:
    found = [cand("seat_working", {"session_id": CHAT}), action(STALLED)]
    assert overlap.drop_repeats(found) == found


def test_order_is_kept_and_a_later_action_still_loses() -> None:
    found = [action(HANDOFF), cand("card_needs_you"), handoff(), action(STALLED)]
    assert types(overlap.drop_repeats(found)) == ["card_needs_you", "context_handoff", STALLED]


@pytest.mark.parametrize(
    "other",
    [
        pytest.param(handoff(OTHER), id="another-chat"),
        pytest.param(report("failed"), id="another-fact"),
        pytest.param(cand("chat_waiting", {"session_id": CHAT}), id="another-fact-waiting"),
        pytest.param(report("held"), id="no-fact"),
    ],
)
def test_another_chat_or_another_fact_drops_nothing(other: Candidate) -> None:
    found = [other, action(HANDOFF)]
    assert overlap.drop_repeats(found) == found


def test_two_actions_for_one_chat_and_fact_keep_the_first() -> None:
    first, second = action(STALLED), cand(STALLED, {"session": CHAT}, key="again")
    assert overlap.drop_repeats([first, second]) == [first]


def test_an_action_wins_over_an_idea_whatever_the_order() -> None:
    fits, spare = action(STALLED), idea()
    assert overlap.drop_repeats([spare, fits]) == [fits]
    assert overlap.drop_repeats([fits, spare]) == [fits]


def test_an_idea_for_a_flagged_thing_nothing_else_serves_stays() -> None:
    lone = idea(flag="looping")
    assert overlap.drop_repeats([action(STALLED), lone]) == [action(STALLED), lone]


def test_two_ideas_for_one_thing_keep_the_first_but_other_kinds_stay() -> None:
    first, again = idea(), idea(note="again")
    pull = cand(IDEA, {"session": CHAT, "flag": "stalled", "line_kind": "pull"})
    assert overlap.drop_repeats([first, again, pull]) == [first, pull]


def test_a_candidate_that_is_not_an_action_is_never_dropped() -> None:
    twins = [handoff(), handoff(), report("failed"), report("failed")]
    assert overlap.drop_repeats(twins) == twins


@pytest.mark.parametrize(
    ("found", "muted", "kept"),
    [
        pytest.param(
            [report("failed"), action(FAILED)],
            {"seat_report"},
            ["seat_report", FAILED],
            id="muted-fixed-type",
        ),
        pytest.param(
            [report("failed"), action(FAILED)],
            {"chat_waiting"},
            ["seat_report"],
            id="another-type-muted",
        ),
        pytest.param([action(STALLED), idea()], {STALLED}, [IDEA], id="muted-action-gives-way"),
        pytest.param(
            [report("failed"), action(FAILED)], {FAILED}, ["seat_report"], id="muted-loser"
        ),
    ],
)
def test_a_muted_candidate_wins_over_none(
    found: list[Candidate], muted: set[str], kept: list[str]
) -> None:
    assert types(overlap.drop_repeats(found, muted=frozenset(muted))) == kept


def test_the_fixed_types_are_never_dropped() -> None:
    chat_facts = {"session": CHAT, "session_id": CHAT, "flag": "stalled", "reason": "failed"}
    found = [cand(t, chat_facts, related_chat=CHAT) for t in contracts.CANDIDATES]
    assert overlap.drop_repeats(found) == found


def test_every_built_in_action_is_the_only_one_for_its_flag() -> None:
    flags = [
        overlap.fact_of(action(name)) for name in (one.name for one in action_registry.BUILT_IN)
    ]
    assert None not in flags
    assert len(set(flags)) == len(flags)


def test_the_input_is_not_changed() -> None:
    found = [handoff(), action(HANDOFF)]
    before = list(found)
    overlap.drop_repeats(found)
    assert found == before
