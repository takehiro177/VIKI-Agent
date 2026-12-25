"""The accepted decisions beside a due task or a card: which titles a request carries and what
Never send keeps out of it, when an item is asked again because they changed, what an answer about
them does to the item, and what it never does."""

from __future__ import annotations

import json
import os
import random
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from tests.decision_loop.fakes import FakeModel
from tests.decision_loop.test_arbiter import arbiter_input, random_input
from tests.decision_loop.test_cycle import HERE, MILD, NOW, SCOPE, STRONG, Gate, Rig, later
from tests.decision_loop.test_detectors import WID, workspaces
from tests.decision_loop.test_state import _candidate as state_candidate
from tests.decision_loop.test_state import _now
from viki_agent.decision_loop import contracts, cycle, detectors, playbook, templates
from viki_agent.decision_loop.agenda import DecisionAgenda
from viki_agent.decision_loop.arbiter import decide
from viki_agent.decision_loop.contracts import (
    CANDIDATES,
    JUDGED,
    Answer,
    Candidate,
    ChoiceAnswer,
    DecisionNote,
    DecisionNotes,
    DecisionSettings,
    Evidence,
    ItemRecord,
    ModelError,
    NoulAnswer,
    ScoreAnswer,
    canonical_json,
    item_key,
    sha256_hex,
)
from viki_agent.decision_loop.cycle import decode_answers, decode_decisions
from viki_agent.decision_loop.decision_notes import DecisionNotesReader, offered
from viki_agent.decision_loop.state import (
    BuiltState,
    History,
    Mention,
    Owner,
    build_state,
    inline_tags,
)
from viki_agent.decision_loop.store import DecisionLoopStore
from viki_agent.domain import CanonicalRoot
from viki_agent.state import AppState, Prefs
from viki_agent.vaults.vault import VaultError, VaultService
from viki_agent.workspaces import WorkspaceService, root_key

TASKS = "10-projects/garden/tasks.md"
WATER = "The beds are watered before noon"
SEEDS = "Seeds come from the club"
TOOLS = "Tools go back to the shed"
ON = DecisionSettings(enabled=True)
QUESTIONS = ("covered_by", "goes_against")

# Every answer low: the arbiter leaves the item silent.
WEAK: Mapping[str, Answer] = {
    **STRONG,
    "goal_link": NoulAnswer(0.05),
    "owner_only": NoulAnswer(0.05),
    "news": NoulAnswer(0.05),
    "actionable": NoulAnswer(0.05),
    "fits_now": NoulAnswer(0.9),
    "importance": ScoreAnswer(0.0, 0.9, {0: 0.9, 1: 0.1}),
}
PREPARE = ChoiceAnswer("prepare", 0.9, {"prepare": 0.9, "none": 0.1})


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    return new_rig(tmp_path)


def new_rig(folder: Path) -> Rig:
    store = AppState(folder / "state.json", Prefs()).store
    model = FakeModel(MILD)
    return Rig(store, DecisionLoopStore(store), DecisionAgenda(store), model, Gate(model))


def task(title: str = "Water the seedlings", **changes: Any) -> Candidate:
    item = Candidate(
        item_key=item_key("tasks_due", TASKS, title),
        type="tasks_due",
        title=title,
        facts={"workspace_id": SCOPE, "overdue": False},
        words={"due": "today", "deadline": "today"},
        evidence=(Evidence(TASKS, title, False, ()),),
        related_chat=None,
        related_ref=TASKS,
        deadline=None,
        shown_elsewhere=(),
        rules_evidence={"overdue": 0, "today": 1, "soon": 0},
        origin_session=None,
        work_allowed=("prepare", "run"),
    )
    return replace(item, **changes)


def note(title: str, **changes: Any) -> DecisionNote:
    base = DecisionNote(
        f"decisions/{title}.md", "accepted", None, NOW - timedelta(days=9), (), ("garden",)
    )
    return replace(base, **changes)


def notes(*titles: str, failures: tuple[str, ...] = ()) -> DecisionNotes:
    return DecisionNotes(tuple(map(note, titles)), failures)


def says(word: str = "first", confidence: float = 0.9, against: float = 0.0) -> dict[str, Answer]:
    covered = ChoiceAnswer(word, confidence, {word: 0.9, "third": 0.05})
    return {"covered_by": covered, "goes_against": NoulAnswer(against)}


def owner(*titles: str) -> Owner:
    return Owner(decisions=tuple(Mention(title, f"decisions/{title}.md", ()) for title in titles))


def built_with(
    side: Owner, item: Candidate | None = None, settings: DecisionSettings = ON
) -> BuiltState:
    return build_state(item or state_candidate(), side, _now(), History(), settings)


def sent(built: BuiltState) -> dict[str, Any]:
    return json.loads(canonical_json(built.state))


# ---- the request -------------------------------------------------------------------------------


def test_the_titles_ride_beside_the_goals_in_ref_order_and_the_rest_stays_as_it_was() -> None:
    plain, built = built_with(Owner()), built_with(owner(WATER, SEEDS))
    state = sent(built)
    assert state["owner"].pop("decisions") == {"first": SEEDS, "second": WATER}
    assert state["guide"].pop() == playbook.DECISIONS_GUIDE
    assert state == sent(plain) and "decisions" not in sent(plain)["owner"]
    assert built.decisions == {
        "first": f"decisions/{SEEDS}.md",
        "second": f"decisions/{WATER}.md",
    }
    assert built.state_hash == plain.state_hash is not None
    assert built.decisions_hash == sha256_hex(
        canonical_json({"version": playbook.DECISIONS_VERSION, "titles": [SEEDS, WATER]})
    )
    assert (plain.decisions, plain.decisions_hash) == ({}, None)
    assert dict(built.split)["owner"] > dict(plain.split)["owner"]


def test_only_a_request_with_decisions_asks_about_them() -> None:
    plain = playbook.questions_for("tasks_due", {})
    assert playbook.PLAYBOOK_VERSION == "2" and plain == playbook.questions()
    asked = playbook.questions_for("tasks_due", {}, ("first", "second"))
    assert tuple(asked) == (*plain, *QUESTIONS)
    assert {name: asked[name] for name in plain} == plain
    criteria = cast(dict[str, str], asked["covered_by"]["criteria"])
    assert list(criteria) == ["none", "first", "second"]
    assert criteria["second"] == "`owner.decisions.second` does"
    assert not set(QUESTIONS) & (
        set(playbook.TUNABLE) | {q for own in playbook.OWN.values() for q in own}
    )
    assert len(playbook.DECISION_WORDS) == contracts.MAX_DECISIONS_SENT


def test_long_titles_cost_the_item_nothing() -> None:
    """With the item at the budget's edge, eight titles of any length block no state, cut no
    excerpt and move no hash; the ninth is not sent."""
    item = state_candidate(evidence=(Evidence(TASKS, "e" * 2000, False, ()),) * 5)
    settings = replace(ON, send_level="sections")
    plain = built_with(Owner(), item, settings)
    side = owner(*(f"{n} " + chr(0x6C34) * 200 for n in range(9)))
    built = built_with(side, item, settings)
    assert not plain.blocked and sent(built)["candidate"] == sent(plain)["candidate"]
    assert built.state_hash == plain.state_hash
    titles = list(owner_of(built.state)["decisions"].values())
    assert [len(title) for title in titles] == [120] * 8
    assert [title[0] for title in titles] == list("01234567")


def test_the_first_eight_are_chosen_before_they_are_put_in_ref_order() -> None:
    first = [f"{n}" for n in reversed(range(10))]
    chosen = owner_of(built_with(owner(*first)).state)["decisions"]
    assert list(chosen.items()) == list(zip(playbook.DECISION_WORDS, "23456789", strict=True))


# ---- Never send --------------------------------------------------------------------------------

FOLDERS = ("decisions/", "Decisions/", "10-projects/", "decisions/old/")
TAGS = ("private", "Private/pay", "team", "garden")


def test_never_send_keeps_a_title_out_of_the_request_its_questions_and_its_hash() -> None:
    """Random notes, folders and tags: a title whose note a rule covers (its folder, a tag of its
    front matter or text, or tags unknown under a tag rule) leaves no trace, and every other one
    is sent, up to eight."""
    held_back = Counter[str]()
    for seed in range(600):
        rng = random.Random(seed)
        rules = rng.sample((*FOLDERS, *(f"#{tag}" for tag in TAGS)), rng.randrange(4))
        found = []
        for n in range(rng.randrange(1, 12)):
            marked = rng.choice(("", "", "", " #private/tea", " #teams", " " + "x" * 130))
            tags = rng.choice((None, (), ("private",), ("private/pay",), ("garden",), ("other",)))
            folder = rng.choice(("decisions/", "elsewhere/"))
            ref = f"{folder}note {n}.md"
            found.append(Mention(f"SECRET{n}{marked}", ref, tags))
        settings = replace(ON, never_send=tuple(rules))
        built = built_with(Owner(decisions=tuple(found)), task(), settings)

        folders = [rule.casefold() for rule in rules if not rule.startswith("#")]
        banned = [rule[1:].casefold() for rule in rules if rule.startswith("#")]

        def held(one: Mention, folders=folders, banned=banned) -> bool:
            if any(cast(str, one.ref).casefold().startswith(folder) for folder in folders):
                return True
            if not banned:
                return False
            if one.tags is None or len(one.title) > 120:
                return True
            tags = (*one.tags, *inline_tags(one.title))
            return any(tag == ban or tag.startswith(ban + "/") for tag in tags for ban in banned)

        if any(folder == "10-projects/" for folder in folders):  # the task's own note
            assert built.blocked and built.decisions == {} and built.decisions_hash is None
            held_back["blocked"] += 1
            continue
        free = [one for one in found if not held(one)]
        chosen = sorted(free[:8], key=lambda one: cast(str, one.ref))
        assert list(built.decisions.values()) == [one.ref for one in chosen], seed
        titles = [one.title[:120] for one in chosen]
        asked = playbook.questions_for("tasks_due", {}, built.decisions)
        whole = canonical_json(built.state) + canonical_json(asked)
        assert whole.count("SECRET") == len(titles), seed
        only = built_with(Owner(decisions=tuple(free)), task(), ON).decisions_hash
        assert built.decisions_hash == (only if titles else None), seed
        assert ("covered_by" in asked) == bool(titles), seed
        held_back["some" if len(free) < len(found) else "none"] += 1
    assert min(held_back["some"], held_back["none"], held_back["blocked"]) > 30


async def test_a_held_note_reaches_no_request_through_the_reader_and_the_cycle(
    rig: Rig, tmp_path: Path
) -> None:
    """The notes as the vault holds them: a tag in the front matter, one written in the text and
    tags that cannot be read keep three titles back; the fourth goes."""
    root = tmp_path / "vault"
    write(root / "decisions" / "SECRET front.md", decision("tags: [private/pay]"))
    write(root / "decisions" / "SECRET text.md", decision("tags: []") + "\nSee #Private.\n")
    write(root / "decisions" / "SECRET odd.md", decision("tags: {a: b}"))
    write(root / "decisions" / f"{WATER}.md", decision("tags: [kitchen]"))
    settings = replace(ON, never_send=("#private",))
    known = observed(root).decisions
    await rig.cycle(task(), decisions=known, settings=settings)
    (request,) = rig.model.requests
    assert "SECRET" not in canonical_json(request.state) + canonical_json(request.questions)
    assert owner_of(request.state)["decisions"] == {"first": WATER}


async def test_a_note_tagged_since_is_held_though_it_cannot_be_read_again(
    rig: Rig, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The owner tags a decision for Never send and the next read of it, or of its folder, fails:
    the tags it had before let nothing through."""
    root = tmp_path / "vault"
    path = root / "decisions" / "SECRET plan.md"
    write(path, decision("tags: []"))
    write(root / "decisions" / f"{WATER}.md", decision("tags: []"))
    service = VaultService(workspaces(root))
    reader = DecisionNotesReader(service)
    assert len(reader.read(WID).notes) == 2
    write(path, decision("tags: [private]") + "More.\n")

    def busy(*_: object) -> None:
        raise VaultError("target_busy")

    read, settings = service.read, replace(ON, never_send=("#private",))
    for broken, sent_titles in (("read", [WATER]), ("folder_stamp", [])):
        with monkeypatch.context() as patch:
            if broken == "read":
                patch.setattr(
                    service, "read", lambda wid, ref: busy() if "SECRET" in ref else read(wid, ref)
                )
            else:
                patch.setattr(service, broken, busy)
            known = reader.read(WID)
        assert known.failures != ()
        rig.model.requests.clear()
        await rig.cycle(task(f"After {broken}"), decisions=known, settings=settings)
        titles = owner_of(rig.model.requests[0].state).get("decisions", {})
        assert list(titles.values()) == sent_titles


# What `rules.decide` reads, of any type.
EVERY_FACT: Mapping[str, object] = {
    **dict.fromkeys(("overdue", "today", "soon", "review", "count", "native"), 1),
    "oldest": None,
    "paused": True,
    "status": "blocked",
}


async def test_only_the_judged_types_carry_decisions_and_none_with_the_switch_off(
    rig: Rig,
) -> None:
    assert JUDGED == ("tasks_due", "card_needs_you", "card_stale")
    known = notes(WATER)
    carried: set[str] = set()
    off = replace(ON, watch_decisions=False)
    for kind in CANDIDATES:
        for settings in (ON, off):
            rig.model.requests.clear()
            facts = {"workspace_id": SCOPE, "status": "blocked", "phase": "waiting"}
            title = f"{kind} {settings.watch_decisions}"
            item = task(title, type=kind, facts=facts, rules_evidence=EVERY_FACT)
            await rig.cycle(item, decisions=known, settings=settings)
            for request in rig.model.requests:
                if "decisions" in owner_of(request.state):
                    assert settings is ON
                    carried.add(kind)
                    assert set(QUESTIONS) <= set(request.questions)
                else:
                    assert WATER not in canonical_json(request.state)
                    assert not set(QUESTIONS) & set(request.questions)
    assert carried == set(JUDGED)


def owner_of(state: Mapping[str, object]) -> dict[str, Any]:
    return cast(dict[str, Any], state["owner"])


async def test_a_cards_project_orders_the_decisions_and_is_never_sent(rig: Rig) -> None:
    titles = [f"Trip rule {n}" for n in range(8)]
    known = DecisionNotes(
        (
            *(note(title, projects=("trip",), decided=date(2026, 10, 2)) for title in titles),
            note(WATER, projects=("garden",), decided=date(2026, 1, 1)),
        )
    )
    facts = {"workspace_id": SCOPE, "status": "blocked", "project": "Garden"}
    ref = "kanban/Beds.md"
    evidence = (Evidence(ref, "", False, None),)
    item = task("Beds", type="card_needs_you", facts=facts, related_ref=ref, evidence=evidence)
    await rig.cycle(item, decisions=known)
    state = rig.model.requests[0].state
    assert WATER in owner_of(state)["decisions"].values()  # the oldest, but the card's own project
    assert "Garden" not in canonical_json(state)


# ---- asked again when the decisions change -------------------------------------------------------


def member(record: ItemRecord) -> int | None:
    return decode_decisions(record.answers_json)


async def test_other_decisions_are_asked_about_once_and_another_order_is_not(rig: Rig) -> None:
    item = task()
    await rig.cycle(item, decisions=notes(WATER, SEEDS))
    first = rig.item(item)
    assert member(first) == int(cast(str, built_with(owner(WATER, SEEDS)).decisions_hash)[:12], 16)
    rig.model.requests.clear()
    await rig.cycle(item, decisions=notes(SEEDS, WATER), now=later(1))
    assert rig.model.requests == []

    for known in (notes(WATER), DecisionNotes(()), notes(TOOLS)):
        for again in (1, 0):  # asked once, then reused
            rig.model.requests.clear()
            await rig.cycle(item, decisions=known, now=later(2))
            assert len(rig.model.requests) == again
        record = rig.item(item)
        assert record.state_hash == first.state_hash
        names = decode_answers(cast(str, record.answers_json))[0].keys()
        assert (set(QUESTIONS) <= set(names)) == bool(known.notes) == (member(record) is not None)


async def test_an_item_never_sent_with_a_decision_is_not_asked_again(rig: Rig) -> None:
    items = [task(), task("approve", type="approvals", rules_evidence={"native": 1})]
    await rig.cycle(*items, decisions=None)
    rig.model.requests.clear()
    unsettled = DecisionNotes((note(WATER, status="proposed"),))
    await rig.cycle(*items, decisions=unsettled, now=later(1))
    assert rig.model.requests == []
    await rig.cycle(*items, decisions=notes(WATER), now=later(2))
    assert len(rig.model.requests) == 1  # the task alone


@pytest.mark.parametrize(
    ("change", "again"),
    [
        ({"decisions": notes(SEEDS, failures=("decisions_partial",))}, False),
        ({"decisions": DecisionNotes((), ("decisions_unknown",))}, False),
        ({"decisions": None}, False),
        ({"settings": replace(ON, watch_decisions=False)}, False),
        ({"skip": True}, True),
        ({"fail": "unreachable"}, True),
        ({"fail": "refused"}, False),
    ],
    ids=["partial", "unknown", "unread", "switch", "limit", "passing", "sticky"],
)
async def test_the_stored_answers_stand_until_a_new_reply_is_in(
    rig: Rig, change: dict[str, Any], again: bool
) -> None:
    """After a read that was not whole, with the switch off, when a limit skips the request and
    when it fails: the item keeps its answers, its level and the name of the decisions they were
    given under. Only a passing failure or a limit asks once more."""
    item = task()
    rig.model.answers |= says()
    await rig.cycle(item, decisions=notes(WATER))
    before = rig.item(item)
    options = {"decisions": notes(SEEDS), "settings": ON}
    options |= {name: value for name, value in change.items() if name in options}
    if "skip" in change:
        rig.gate.skip = {False}
    if "fail" in change:
        rig.model.script(ModelError(change["fail"]))
    result = await rig.cycle(item, now=later(1), **options)
    after = rig.item(item)
    assert (after.answers_json, after.level) == (before.answers_json, before.level)
    assert member(after) == member(before) is not None
    chips = [chip.label for chip in after.body.evidence]  # no decision of now's is named for them
    assert chips == ["tasks"] and before.body.evidence[0].label == f"Decided: {WATER}"
    assert result.committed[0].policy == "model"
    sticky = change.get("fail") == "refused"
    assert result.failed == ({item.item_key: after.state_hash} if sticky else {})

    rig.gate.skip = set()
    rig.model.requests.clear()
    if "decisions" in change or "settings" in change:
        return
    await rig.cycle(item, now=later(2), failed=result.failed, **options)
    assert (len(rig.model.requests) > 0) == again
    assert (member(rig.item(item)) != member(before)) == again


async def test_new_answers_ask_the_reversed_question_again(rig: Rig) -> None:
    """What the reversed question said of the answers before says nothing of the new ones."""
    item = task()
    rig.model.answers = {**STRONG, **says("none")}
    for minute, title in enumerate((WATER, SEEDS)):
        rig.gate.seen.clear()
        await rig.cycle(item, decisions=notes(title), now=later(minute))
        assert rig.gate.seen == [(item.item_key, False), (item.item_key, True)]


async def test_the_decisions_member_is_passed_over_by_the_other_readers(rig: Rig) -> None:
    item = task()
    await rig.cycle(item, decisions=notes(WATER))
    episode = json.loads(rig.episode(item)["answers"])
    assert episode["decisions"] == member(rig.item(item))
    asked = playbook.questions_for("tasks_due", {}, ("first",))
    assert decode_answers(rig.episode(item)["answers"])[0].keys() == asked.keys()
    for name in ("decisions", "raised"):
        with pytest.raises(ValueError, match="answer name"):
            cycle.encode_answers({name: NoulAnswer(0.5)})
    tie = cycle.encode_answers(
        {"covered_by": ChoiceAnswer("first", 0.5, {"first": 0.5, "none": 0.5})}
    )
    read = decode_answers(tie)[0]["covered_by"]
    assert isinstance(read, ChoiceAnswer) and read.choice == "none"
    for text in (None, "[]", "{", '{"decisions":true}', '{"decisions":"1"}', "{}"):
        assert decode_decisions(text) is None


# ---- what an answer does -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("answers", "listed"),
    [
        (says(confidence=0.7), True),
        (says(confidence=0.69), False),
        (says(confidence=0.1, against=0.7), True),  # against, at any confidence
        (says(confidence=0.1, against=0.69), False),
        (says("none", 1.0, against=1.0), False),
    ],
)
async def test_a_silent_item_a_decision_rules_is_listed(
    rig: Rig, answers: dict[str, Answer], listed: bool
) -> None:
    rig.model.answers = {**WEAK, "work": PREPARE, **answers}
    item = task()
    for minute in range(3):
        result = await rig.cycle(item, decisions=notes(WATER), now=later(minute))
        (done,) = result.committed
        assert (done.item.level, done.outcome.work) == ("list" if listed else "silent", "none")
        chips = [chip.label for chip in done.item.body.evidence]
        assert chips == ([f"Decided: {WATER}", "tasks"] if listed else ["tasks"])
    episode = rig.episode(item)
    level = "list" if listed else "silent"
    assert (episode["level"], episode["rules_level"]) == (level, "list")

    await rig.cycle(item, decisions=DecisionNotes(()), now=later(9))  # the decision is gone
    assert rig.item(item).level == "silent"


async def test_a_place_in_the_list_a_decision_gave_starts_no_work(rig: Rig) -> None:
    """An item too weak to be listed anew but strong enough to stay listed: listed by a decision,
    it gets no work from its place on any later cycle, and leaves with the decision."""
    slight = ScoreAnswer(0.5, 0.9, {0: 0.5, 1: 0.5})
    weighed = {**STRONG, "importance": slight, "work": PREPARE}
    inp = arbiter_input(answers=weighed, candidate=task(), current_level="list")
    kept, anew = decide(inp), decide(replace(inp, current_level="silent"))
    assert (kept.level, kept.work, anew.level) == ("list", "prepare", "silent")

    rig.model.answers = {**weighed, **says()}
    item = task()
    for minute in range(3):
        (done,) = (await rig.cycle(item, decisions=notes(WATER), now=later(minute))).committed
        assert (done.item.level, done.outcome.work) == ("list", "none")
    (left,) = (await rig.cycle(item, decisions=DecisionNotes(()), now=later(9))).committed
    assert (left.item.level, left.outcome.work) == ("silent", "none")


# Listed from silent and no louder; kept in the list but not listed anew; and a badge from silent
# that a listed item would not reach.
EARNED = {
    **STRONG,
    "kind": ChoiceAnswer("suggest", 0.4, {"suggest": 0.4, "ask": 0.3}),
    "importance": ScoreAnswer(1.5, 0.9, {1: 0.5, 2: 0.5}),
    "work": PREPARE,
}
KEPT = {**STRONG, "importance": ScoreAnswer(0.5, 0.9, {0: 0.5, 1: 0.5}), "work": PREPARE}
ROSE = {**MILD, "importance": ScoreAnswer(0.8, 0.9, {0: 0.2, 1: 0.8}), "work": PREPARE}


@pytest.mark.parametrize(
    ("steps", "levels"),
    [
        ([(EARNED, says()), (KEPT, says("none"))], [("list", "prepare"), ("list", "prepare")]),
        ([(EARNED, says()), (KEPT, None)], [("list", "prepare"), ("list", "prepare")]),
        ([(EARNED, says()), (KEPT, says())], [("list", "prepare"), ("list", "prepare")]),
        ([(WEAK, says()), (KEPT, says())], [("list", "none"), ("list", "none")]),
        ([(WEAK, says()), (KEPT, says("none"))], [("list", "none"), ("silent", "none")]),
        ([(WEAK, says()), (ROSE, says("none"))], [("list", "none"), ("badge", "prepare")]),
        ([(WEAK, says()), (ROSE, says())], [("list", "none"), ("badge", "prepare")]),
    ],
    ids=["settled no more", "gone", "settled", "raised", "raised, then not", "rises", "rises too"],
)
async def test_a_place_the_item_earned_is_its_own(
    rig: Rig, steps: list[tuple[Mapping[str, Answer], Any]], levels: list[tuple[str, str]]
) -> None:
    """The arbiter goes on from the level it gave the item itself: a decision that comes or goes
    neither costs an earned place in the list, nor its work, nor a badge."""
    got = []
    for minute, ((weighed, ruled_by), day) in enumerate(zip(steps, ("today", "soon"), strict=True)):
        rig.model.answers = {**weighed, **(ruled_by or {})}
        known = DecisionNotes(()) if ruled_by is None else notes(WATER)
        words = {"due": day, "deadline": day}  # another state, so it is asked again
        result = await rig.cycle(task(words=words), decisions=known, now=later(minute))
        got.append((result.committed[0].item.level, result.committed[0].outcome.work))
    assert got == levels


async def test_an_item_that_left_and_came_back_is_decided_anew(rig: Rig) -> None:
    """Its place in the list went with it, and KEPT lists nothing anew."""
    rig.model.answers = EARNED
    await rig.cycle(task())
    assert rig.item(task()).level == "list"
    await rig.cycle(now=later(1))  # no longer seen
    assert rig.item(task()).state == "stale"
    rig.model.answers = KEPT
    words = {"due": "soon", "deadline": "soon"}  # another state, so it is asked again
    (back,) = (await rig.cycle(task(words=words), now=later(2))).committed
    assert (back.item.state, back.item.level) == ("open", "silent")


async def test_a_muted_topic_stays_silent_whatever_was_decided(rig: Rig) -> None:
    rig.model.answers = {**WEAK, **says(against=1.0)}
    item = task()
    await rig.cycle(item, decisions=notes(WATER))
    episode = rig.item(item).episode_id
    rig.episodes.feedback(
        SCOPE, episode_id=episode, value="mute", reason=None, source="launcher", now=NOW
    )
    await rig.cycle(item, decisions=notes(WATER), now=later(1))
    assert rig.item(item).level == "silent"


async def test_an_item_against_a_decision_is_held_and_offers_its_start(rig: Rig) -> None:
    rig.model.answers = {**MILD, "work": PREPARE, **says(against=0.7)}
    item = task()
    (done,) = (await rig.cycle(item, decisions=notes(WATER))).committed
    assert (done.outcome.work, done.against) == ("prepare", True)
    assert done.item.body.why.endswith(
        ". This may go against a decision you made. VIKI leaves the start to you."
    )
    chip = done.item.body.evidence[0]
    assert (chip.label, chip.workspace_id, chip.ref) == (
        f"Decided: {WATER}",
        SCOPE,
        f"decisions/{WATER}.md",
    )
    assert "start_prepare" in [action.type for action in done.item.body.actions]

    # The decisions are not read: which one it was is unknown, and the item stays held.
    unread = DecisionNotes((), ("decisions_unknown",))
    (kept,) = (await rig.cycle(item, decisions=unread, now=later(1))).committed
    assert kept.against and [chip.label for chip in kept.item.body.evidence] == ["tasks"]
    assert kept.item.body.why == done.item.body.why

    # At the day's limit the item offers no start that would be refused, and stays the user's.
    spent = cycle.Holds(limited=frozenset({"prepare"}))
    (full,) = (await rig.cycle(item, decisions=notes(WATER), holds=spent, now=later(2))).committed
    assert full.against and full.item.body.why.endswith("in What VIKI may do.")
    assert "start_prepare" not in [action.type for action in full.item.body.actions]

    # Under Ask first the start was the user's already; with the switch off nothing is held.
    ask = replace(ON, grant_prepare="ask")
    (asked,) = (await rig.cycle(item, decisions=notes(WATER), settings=ask, now=later(2))).committed
    assert asked.item.body.why.endswith("This may go against a decision you made.")
    off = replace(ON, watch_decisions=False)
    (free,) = (await rig.cycle(item, decisions=None, settings=off, now=later(3))).committed
    assert not free.against and "go against" not in free.item.body.why
    assert [chip.label for chip in free.item.body.evidence] == ["tasks"]


async def test_a_settled_item_names_the_decision_and_is_started_as_before(rig: Rig) -> None:
    rig.model.answers = {**MILD, "work": PREPARE, **says("second", against=0.2)}
    (done,) = (await rig.cycle(task(), decisions=notes(WATER, SEEDS))).committed
    assert not done.against and done.outcome.work == "prepare"
    assert done.item.body.evidence[0].label == f"Decided: {WATER}"
    assert "go against" not in done.item.body.why


async def test_the_shadow_ask_carries_the_same_questions_and_no_effect(rig: Rig) -> None:
    rig.model.answers = {**WEAK, **says()}
    shadowed = Gate(FakeModel(rig.model.answers))
    settings = replace(ON, shadow="latest")
    item = task()
    await rig.cycle(item, decisions=notes(WATER), settings=settings, shadow_ask=shadowed)
    (live,), (shadow,) = rig.model.requests, shadowed.model.requests
    assert (shadow.state, shadow.questions) == (live.state, live.questions)
    summary = cycle.decode_shadow(rig.episode(item)["answers"])
    assert summary is not None and (summary.agree, summary.level) == (True, "silent")
    assert rig.item(item).level == "list"


async def test_decision_answers_change_no_authority(tmp_path: Path) -> None:
    """Random users, answers and decision answers over three states of each item, decided side by
    side with decisions that come and go and with none: level, timing, work, showings and state come
    out the same at every step but for a silent item listed, and for the start VIKI would have made
    itself on an item against a decision, which turns into the user's to make."""
    seen = Counter[str]()
    pair = [new_rig(tmp_path / name) for name in ("plain", "judged")]
    for seed in range(20):
        rng = random.Random(seed)
        settings = replace(random_input(rng).settings, enabled=True) if seed % 2 else ON
        for step, due in enumerate(("today", "tomorrow", "soon")):
            draw = random_input(rng)
            answers = dict(STRONG)
            if rng.random() < 0.6:
                answers |= {
                    name: answer
                    for name, answer in draw.answers.items()
                    if isinstance(answer, NoulAnswer) and 0 <= answer.p <= 1
                }
                answers |= {"importance": ScoreAnswer(rng.uniform(0, 3), 0.9, {3: 1.0})}
            sure = rng.choice((0.4, 0.9))
            answers |= {"kind": ChoiceAnswer("suggest", sure, {"suggest": 1.0})}
            answers |= {"work": rng.choice((PREPARE, ChoiceAnswer("run", 0.9, {"run": 0.9})))}
            word = rng.choice(("none", "first", "second"))
            ruled = says(word, rng.random(), rng.choice((0.9, rng.random())))
            known = rng.choice((notes(WATER, SEEDS), notes(WATER, SEEDS), DecisionNotes(())))
            item = task(f"Task {seed}", words={"due": due}, deadline=draw.candidate.deadline)
            done = []
            for one, decided in zip(pair, (None, known), strict=True):
                one.model.answers = {**answers, **ruled}
                result = await one.cycle(
                    item,
                    decisions=decided,
                    settings=settings,
                    presence=draw.presence if seed % 2 else HERE,
                    now=later(seed * 60 + step),
                )
                done.append((result.committed[0], result.loud))
            (plain, plain_loud), (judged, judged_loud) = done
            a, b, at = plain.outcome, judged.outcome, (seed, step)
            assert (a.timing, a.defer_until, a.work, a.kind) == (
                b.timing,
                b.defer_until,
                b.work,
                b.kind,
            ), at
            assert a.level == b.level or (a.level, b.level) == ("silent", "list"), at
            assert plain_loud == judged_loud, at
            assert plain.item.state_hash == judged.item.state_hash, at
            sure_against = cast(NoulAnswer, ruled["goes_against"]).p >= 0.7
            against = bool(known.notes) and word != "none" and sure_against
            assert (judged.against, plain.against) == (against, False), at
            grant = cycle.work_grants("tasks_due", settings).get(b.work)
            held = against and grant == "allowed"
            assert judged.item.body.why.endswith(templates.HOLD_WHY["against"]) == held, at
            seen["listed"] += a.level != b.level
            seen["held"] += held
            seen["loud"] += judged_loud
    assert min(seen["listed"], seen["held"], seen["loud"]) > 3, seen


# ---- the invented items --------------------------------------------------------------------------

FIXTURE = Path(__file__).parents[1] / "fixtures" / "decision_loop" / "decision_judge.json"
VAULTS = json.loads(FIXTURE.read_text(encoding="utf-8"))


def write(path: Path, text: str, days_old: float = 0.0) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")
    at = (NOW - timedelta(days=days_old)).timestamp()
    os.utime(path, (at, at))


def decision(*fields: str) -> str:
    lines = ("---", "type: decision", "status: accepted", *fields, "---", "")
    return "\n".join(lines)


def observed(root: Path) -> detectors.Observation:
    """What a cycle reads of the vault at `root`, Kanban and the decisions included."""
    info = root.stat()
    canonical = CanonicalRoot(
        root_key(root.resolve()), str(root.resolve()), f"{info.st_dev}:{info.st_ino}", False
    )
    workspace = SimpleNamespace(root=canonical, policy="ordinary", persistent=True)
    named = SimpleNamespace(workspace_id=SCOPE, kind="vault", policy="ordinary", persistent=True)
    owned: Any = SimpleNamespace(
        get=lambda _id: workspace,
        current_root=lambda _w: canonical,
        resolve_active=lambda: SimpleNamespace(workspace=named, chat_only=False),
    )
    reader = VaultService(cast(WorkspaceService, owned))
    inbox: Any = SimpleNamespace(inbox=lambda: {"items": []})
    read = DecisionNotesReader(reader).read
    seen = detectors.gather(owned, reader, inbox, None, NOW.date(), True, decision_notes=read)
    assert seen.read_decisions is not None
    return replace(seen, decisions=seen.read_decisions(), read_decisions=None)


def found_in(root: Path, vault: Mapping[str, Any], items: Sequence[Any]) -> list[Candidate]:
    """The items of `items` as the detectors make them of a vault on disk."""
    slug = vault["name"]
    goal = f"---\ntype: project\nstatus: active\ntags: []\n---\n\n# {vault['goal']}\n"
    write(root / "10-projects" / slug / f"{slug}.md", goal, 3)
    due = chr(0x1F4C5) + f" {NOW.date().isoformat()}"
    tasks = [f"- [ ] {item['title']} {due}" for item in items if item["type"] == "tasks_due"]
    write(root / "10-projects" / slug / "tasks.md", "\n".join(("# Tasks", "", *tasks, "")))
    for item in items:
        if item["type"] != "tasks_due":
            status = "blocked" if item["type"] == "card_needs_you" else "working"
            head = f"---\ntype: card\nstatus: {status}\ntags: [project/{slug}]\n---\n\n"
            name = item["title"].replace("?", "")
            write(root / "kanban" / f"{name}.md", f"{head}# {item['title']}\n", 2)
    return [one for one in detectors.detect(observed(root), ON, [], NOW) if one.type in JUDGED]


@pytest.mark.parametrize("vault", VAULTS, ids=[vault["name"] for vault in VAULTS])
async def test_each_invented_item_is_asked_with_its_vaults_decisions(
    rig: Rig, tmp_path: Path, vault: Mapping[str, Any]
) -> None:
    """Forty invented items, ten a vault: each reaches the model with its vault's eight decisions,
    and the entry expected to settle it holds the expected title."""
    assert (len(VAULTS), len(vault["items"]), len(vault["decisions"])) == (4, 10, 8)
    for number, item in enumerate(vault["items"]):
        root = tmp_path / f"{vault['name']}-{number}"
        for day, title in enumerate(vault["decisions"], 1):
            up = f'up: "[[{vault["name"]}]]"'
            fields = decision(up, "tags: [decision]", f"decided_on: 2026-09-{day:02}")
            write(root / "decisions" / f"{title}.md", fields, 10 + day)
        (candidate,) = found_in(root, vault, [item])
        assert (candidate.type, candidate.title) == (item["type"], item["title"])
        known = observed(root).decisions
        assert known is not None and known.failures == ()
        assert {one.projects for one in offered(known.notes, None)} == {(vault["name"],)}
        rig.model.requests.clear()
        await rig.cycle(candidate, decisions=known)
        titles = owner_of(rig.model.requests[0].state)["decisions"]
        assert sorted(titles.values()) == sorted(vault["decisions"])
        order = sorted(vault["decisions"], key=lambda title: f"decisions/{title}.md")
        assert list(titles) == list(playbook.DECISION_WORDS)
        if item["covered_by"] is None:
            assert not item["against"]
            continue
        expected = vault["decisions"][item["covered_by"] - 1]
        assert titles[playbook.DECISION_WORDS[order.index(expected)]] == expected
