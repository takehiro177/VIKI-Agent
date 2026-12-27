"""Offers to save an idea on a real store at step 55: the tally over idea episodes (D-2's accept,
the day of an item's earliest accept in the engine's zone, 3 items on 2 days in 30), D-4's
never-again, the cap with open offers, the sealed row, the Approvals item's exact JSON, and
approve and reject with their refusals, an approval writing one shadow row or nothing."""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Callable
from dataclasses import astuple, fields
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import pytest

from viki_agent import protection
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import action_registry, saved_actions, saved_offers
from viki_agent.decision_loop.action_registry import DRAFTS, LINE_FLAGS, MAX_SAVED
from viki_agent.decision_loop.changes import ChangeProposals
from viki_agent.decision_loop.contracts import DecisionLoopError, canonical_json
from viki_agent.decision_loop.proposals import QuestionProposals
from viki_agent.decision_loop.saved_actions import SavedRow, Shape, record_of, shape_hash
from viki_agent.decision_loop.saved_offers import OFFER, OfferRecord, SavedOffers
from viki_agent.decision_loop.saved_store import SavedActions
from viki_agent.storage import SessionStore, StateError

NOW = datetime(2026, 12, 12, 9, 0, tzinfo=UTC)
DAY1 = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
DAY2 = datetime(2026, 12, 2, 10, 0, tzinfo=UTC)
SCOPE = "00000000-0000-4000-8000-0000000000a1"
OTHER = "00000000-0000-4000-8000-0000000000b2"
PLAN = Shape("chat", "failed", ("open", "draft", "plan"), "status")
PLANLESS = Shape("terminal", "failed", ("open",), None)
CONTEXT = b"VIKI decision saved offer v1\x00"
COLUMNS = ",".join(field.name for field in fields(SavedRow))
TOKYO = timezone(timedelta(hours=9))


@pytest.fixture(autouse=True)
def keep_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(action_registry, "REGISTRY", action_registry.REGISTRY)


@pytest.fixture
def saved(store: SessionStore) -> SavedActions:
    return SavedActions(store)


@pytest.fixture
def offers(store: SessionStore, saved: SavedActions) -> SavedOffers:
    return SavedOffers(store, saved)


def every_shape() -> list[Shape]:
    found: list[Shape] = []
    for kind, flags in LINE_FLAGS.items():
        for flag in flags:
            for steps in (("open",), ("plan",), ("open", "plan"), ("draft",), ("open", "draft")):
                if "draft" not in steps:
                    found.append(Shape(kind, flag, steps, None))
                elif kind == "chat":
                    found.extend(Shape(kind, flag, steps, draft) for draft in DRAFTS)
    return found


def evidence(shape: Shape) -> str:
    return json.dumps(
        {
            "kind": shape.kind,
            "flag": shape.flag,
            "steps": " ".join(shape.steps),
            "draft": shape.draft,
        }
    )


_count = iter(range(1, 1_000_000))


def episode(item: str, at: datetime, how: str = "acted", **changes: Any) -> dict[str, Any]:
    """An `act_idea` decision episode of `item` created at `at`, accepted then by `how`
    ("opened", "acted", "useful" or "none"); `changes` replace its columns."""
    episode_id = str(uuid.UUID(int=next(_count)))
    digest = hashlib.sha256(episode_id.encode()).hexdigest()
    row: dict[str, Any] = {
        "episode_id": episode_id,
        "scope": SCOPE,
        "entry": "decision",
        "created_at": stamp(at),
        "day": at.date().isoformat(),
        "trigger": "app_open",
        "candidate": "act_idea",
        "item_key": hashlib.sha256(item.encode()).hexdigest(),
        "evidence": evidence(PLAN),
        "evidence_key": digest,
        "policy": "rules",
        "policy_version": "rules-1",
        "work": "none",
        "level": "badge",
        "timing": "now",
        "reason": "idea",
        "exposures": 1,
        "observed_until": stamp(at),
        "feedback_revision": 0,
        "dedupe_key": digest,
    }
    if how == "opened":
        row["opened_at"] = stamp(at)
    elif how == "acted":
        row["acted_at"] = stamp(at)
    elif how == "useful":
        row.update(feedback="useful", feedback_at=stamp(at))
    row.update(changes)
    if row.get("feedback") is not None:
        row.setdefault("feedback_source", "rail")
    if row["level"] is None:  # a report has no verdict
        row.update(work=None, timing=None)
    return row


def seed(store: SessionStore, *episodes: dict[str, Any]) -> None:
    with store._connection(write=True) as connection:
        for one in episodes:
            connection.execute(
                f"INSERT INTO decision_episodes ({','.join(one)}) "
                f"VALUES ({','.join('?' * len(one))})",
                tuple(one.values()),
            )


def ready(shape: Shape = PLAN, *, scope: str = SCOPE, prefix: str = "") -> list[dict[str, Any]]:
    """Three items of `shape` accepted on two days: enough for an offer."""
    ev = evidence(shape)
    return [
        episode(f"{prefix}a", DAY1, evidence=ev, scope=scope),
        episode(f"{prefix}b", DAY1 + timedelta(hours=1), evidence=ev, scope=scope),
        episode(f"{prefix}c", DAY2, evidence=ev, scope=scope),
    ]


def rows(store: SessionStore) -> list[tuple[Any, ...]]:
    with store._connection() as connection:
        return connection.execute(
            "SELECT proposal_id,scope,name,proposed_sha256,approved_at,rejected_at,reason "
            "FROM decision_proposals ORDER BY created_at,proposal_id"
        ).fetchall()


def table(store: SessionStore) -> list[SavedRow]:
    with store._connection() as connection:
        found = connection.execute(f"SELECT {COLUMNS} FROM decision_saved_actions").fetchall()
    return [SavedRow(*values) for values in found]


def raw_offer(
    store: SessionStore,
    n: int,
    *,
    scope: str = SCOPE,
    digest: str = "0" * 64,
    approved: bool = False,
    rejected: bool = False,
) -> str:
    """An offer row written past the class, with a body that does not open."""
    proposal_id = f"00000000-0000-4000-8000-{n:012d}"
    at = stamp(DAY1 + timedelta(minutes=n))
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO decision_proposals (proposal_id,scope,name,proposed_sha256,body,"
            "created_at,updated_at,approved_at,rejected_at) VALUES (?,?,?,?,?,?,?,?,?)",
            (
                proposal_id,
                scope,
                OFFER,
                digest,
                b"not sealed",
                at,
                at,
                at if approved else None,
                at if rejected else None,
            ),
        )
    return proposal_id


def write_rows(store: SessionStore, count: int, scope: str = OTHER) -> None:
    """`count` saved rows of distinct shapes and names, written past the store's checks."""
    made: list[SavedRow] = []
    for n, shape in enumerate(every_shape()[:count], start=1):
        name = saved_actions.name_for(shape, [row.name for row in made])
        assert name is not None
        at = stamp(DAY1 + timedelta(minutes=n))
        made.append(
            SavedRow(
                name,
                scope,
                f"00000000-0000-4000-9000-{n:012d}",
                shape_hash(shape),
                shape.kind,
                shape.flag,
                " ".join(shape.steps),
                shape.draft,
                "shadow",
                0,
                at,
                at,
                at,
                None,
                None,
                1,
            )
        )
    with store._connection(write=True) as connection:
        connection.executemany(
            f"INSERT INTO decision_saved_actions ({COLUMNS}) VALUES ({','.join('?' * 16)})",
            [astuple(row) for row in made],
        )


def refused(code: str, operation: Callable[[], object]) -> None:
    with pytest.raises(DecisionLoopError) as caught:
        operation()
    assert caught.value.code == code


def offered(store: SessionStore, offers: SavedOffers, shape: Shape = PLAN) -> OfferRecord:
    seed(store, *ready(shape))
    found = offers.offer(SCOPE, NOW)
    assert found is not None
    return found


def test_three_accepts_on_two_days_give_one_sealed_offer(
    store: SessionStore, offers: SavedOffers
) -> None:
    seed(store, *ready())
    found = offers.offer(SCOPE, NOW)
    assert found is not None
    assert (found.scope, found.shape, found.state) == (SCOPE, PLAN, "open")
    assert found.by_day == (("2026-12-01", 2), ("2026-12-02", 1))
    assert (found.created_at, found.updated_at) == (stamp(NOW), stamp(NOW))
    assert (found.approved_at, found.rejected_at) == (None, None)
    assert rows(store) == [
        (found.proposal_id, SCOPE, "save_action", shape_hash(PLAN), None, None, None)
    ]
    with store._connection() as connection:
        (body,) = connection.execute("SELECT body FROM decision_proposals").fetchone()
    context = CONTEXT + SCOPE.encode() + found.proposal_id.encode()
    assert (
        protection.unprotect(body, context=context)
        == canonical_json(
            {
                "by_day": [["2026-12-01", 2], ["2026-12-02", 1]],
                "draft": "status",
                "flag": "failed",
                "kind": "chat",
                "steps": "open draft plan",
            }
        ).encode()
    )
    assert offers.inbox_items(SCOPE)[0]["id"] == found.proposal_id
    assert offers.offer(SCOPE, NOW) is None  # the scope holds its open offer


def test_three_accepts_on_one_day_give_none(store: SessionStore, offers: SavedOffers) -> None:
    seed(store, *(episode(name, DAY1 + timedelta(hours=n)) for n, name in enumerate("abcd")))
    assert offers.offer(SCOPE, NOW) is None
    assert rows(store) == []


def test_an_item_counts_once_however_often_it_was_accepted(
    store: SessionStore, offers: SavedOffers
) -> None:
    seed(store, episode("a", DAY1), episode("a", DAY1 + timedelta(hours=1), "opened"))
    seed(store, episode("b", DAY2), episode("b", DAY2 + timedelta(hours=1), "useful"))
    assert offers.offer(SCOPE, NOW) is None  # four accepts on two days, but two items


@pytest.mark.parametrize("how", ["opened", "acted", "useful"])
def test_each_of_the_ideas_buttons_and_useful_is_an_accept(
    store: SessionStore, offers: SavedOffers, how: str
) -> None:
    seed(store, episode("a", DAY1, how), episode("b", DAY1), episode("c", DAY2))
    assert offers.offer(SCOPE, NOW) is not None


@pytest.mark.parametrize(
    "unaccepted",
    [
        {},
        {"feedback": "later", "feedback_at": stamp(DAY2)},
        {"feedback": "right_to_hold", "feedback_at": stamp(DAY2)},
        {"reviewed_at": stamp(DAY2)},
    ],
    ids=["shown only", "later", "right to hold", "reviewed"],
)
def test_an_episode_without_an_accept_does_not_count(
    store: SessionStore, offers: SavedOffers, unaccepted: dict[str, Any]
) -> None:
    seed(store, episode("a", DAY1), episode("b", DAY1), episode("c", DAY2, "none", **unaccepted))
    assert offers.offer(SCOPE, NOW) is None


@pytest.mark.parametrize("feedback", ["wrong", "mute"], ids=["not useful", "stop these"])
def test_a_not_useful_or_stop_these_takes_the_item_out(
    store: SessionStore, offers: SavedOffers, feedback: str
) -> None:
    turned_down = episode("c", DAY2, "none", feedback=feedback, feedback_at=stamp(DAY2))
    seed(store, *ready(), turned_down)
    assert offers.offer(SCOPE, NOW) is None
    seed(store, episode("d", DAY2))  # a fourth item makes three again
    assert offers.offer(SCOPE, NOW) is not None


def test_an_item_whose_accepts_carry_two_shapes_is_out(
    store: SessionStore, offers: SavedOffers
) -> None:
    other = evidence(Shape("chat", "failed", ("open",), None))
    # c's newest accept carries the offered shape, an older one another shape
    seed(store, *ready(), episode("c", DAY2 - timedelta(hours=1), evidence=other))
    assert offers.offer(SCOPE, NOW) is None
    seed(store, episode("d", DAY2))
    assert offers.offer(SCOPE, NOW) is not None


_BAD = {
    "extra key": {**json.loads(evidence(PLAN)), "note": "x"},
    "missing key": {"kind": "chat", "flag": "failed", "steps": "open"},
    "forbidden step": {"kind": "chat", "flag": "failed", "steps": "open run", "draft": None},
    "draft off a chat": {"kind": "terminal", "flag": "failed", "steps": "draft", "draft": "status"},
    "unknown draft": {"kind": "chat", "flag": "failed", "steps": "draft", "draft": "anything"},
    "steps out of order": {"kind": "chat", "flag": "failed", "steps": "plan open", "draft": None},
    "unknown flag": {"kind": "chat", "flag": "nope", "steps": "open", "draft": None},
}


@pytest.mark.parametrize(
    "text",
    [
        *(json.dumps(value) for value in _BAD.values()),
        '{"kind":"chat","kind":"chat","flag":"failed","steps":"open","draft":null}',
        "[1, 2]",
        "{}",
    ],
    ids=[*_BAD, "duplicate key", "a list", "empty"],
)
def test_evidence_that_is_not_exactly_a_shape_gives_none(
    store: SessionStore, offers: SavedOffers, text: str
) -> None:
    seed(store, episode("a", DAY1, evidence=text), episode("b", DAY1, evidence=text))
    seed(store, episode("c", DAY2, evidence=text))
    assert offers.offer(SCOPE, NOW) is None


def test_the_day_is_the_items_earliest_accept(store: SessionStore, offers: SavedOffers) -> None:
    seed(store, episode("a", DAY1), episode("a", DAY2), episode("b", DAY1), episode("c", DAY1))
    assert offers.offer(SCOPE, NOW) is None  # a's day is DAY1: three items on one day


def test_the_earliest_of_an_episodes_own_stamps_names_its_day(
    store: SessionStore, offers: SavedOffers
) -> None:
    late = stamp(DAY2)
    seed(store, episode("a", DAY1, "opened", acted_at=late, feedback="useful", feedback_at=late))
    seed(store, episode("b", DAY1), episode("c", DAY1))
    assert offers.offer(SCOPE, NOW) is None


def test_the_day_is_in_the_engines_zone_at_midnight(
    store: SessionStore, offers: SavedOffers
) -> None:
    before = datetime(2026, 12, 1, 14, 30, tzinfo=UTC)  # 23:30 in Tokyo
    after = datetime(2026, 12, 1, 15, 30, tzinfo=UTC)  # 00:30 on Dec 2 in Tokyo
    seed(store, episode("a", before), episode("b", before), episode("c", after))
    assert offers.offer(SCOPE, NOW) is None  # one day in UTC
    found = offers.offer(SCOPE, NOW.astimezone(TOKYO))
    assert found is not None
    assert found.by_day == (("2026-12-01", 2), ("2026-12-02", 1))


def test_only_the_scopes_idea_decisions_of_the_last_thirty_days_count(
    store: SessionStore, offers: SavedOffers
) -> None:
    old = NOW - timedelta(days=30, minutes=1)
    seed(
        store,
        episode("a", DAY1),
        episode("b", DAY1),
        episode("c", old),  # before the window
        episode("d", DAY2, scope=OTHER),
        episode("e", DAY2, candidate="act_chat_failed"),
        episode("f", DAY2, entry="report", level=None),
    )
    assert offers.offer(SCOPE, NOW) is None
    seed(store, episode("g", NOW - timedelta(days=30)))
    assert offers.offer(SCOPE, NOW) is not None


def test_the_newest_accepted_shape_is_offered_first(
    store: SessionStore, offers: SavedOffers
) -> None:
    newer = Shape("chat", "waiting", ("open",), None)
    later = [
        episode(name, DAY2 + timedelta(days=n, hours=n), evidence=evidence(newer))
        for n, name in enumerate(("x", "y", "z"))
    ]
    seed(store, *ready(), *later)
    found = offers.offer(SCOPE, NOW)
    assert found is not None and found.shape == newer
    assert offers.offer(SCOPE, NOW) is None


@pytest.mark.parametrize(
    ("scope", "now"),
    [("not-a-uuid", NOW), (SCOPE, NOW.replace(tzinfo=None))],
    ids=["scope", "naive now"],
)
def test_an_offer_checks_its_arguments(offers: SavedOffers, scope: str, now: datetime) -> None:
    refused("invalid_request", lambda: offers.offer(scope, now))


def test_a_declined_offer_blocks_its_shape_for_good(
    store: SessionStore, offers: SavedOffers
) -> None:
    found = offered(store, offers)
    offers.act(SCOPE, found.proposal_id, "reject", found.revision, now=NOW)
    seed(store, *ready(prefix="again-"))
    assert offers.offer(SCOPE, NOW) is None
    assert len(rows(store)) == 1
    seed(store, *ready(PLANLESS, prefix="other-"))
    assert offers.offer(SCOPE, NOW) is not None


def test_only_a_shape_that_will_be_offered_is_sealed(
    store: SessionStore, offers: SavedOffers, monkeypatch: pytest.MonkeyPatch
) -> None:
    sealed: list[bytes] = []
    real = saved_offers._seal

    def counted(context: bytes, plain: bytes, limit: int) -> bytes:
        sealed.append(context)
        return real(context, plain, limit)

    monkeypatch.setattr(saved_offers, "_seal", counted)
    seed(store, *ready(), *ready(PLANLESS, prefix="other-"))
    found = offers.offer(SCOPE, NOW)
    assert found is not None and len(sealed) == 1
    assert offers.offer(SCOPE, NOW) is None  # one is open
    offers.act(SCOPE, found.proposal_id, "reject", found.revision, now=NOW)
    second = offers.offer(SCOPE, NOW)
    assert second is not None and second.shape != found.shape and len(sealed) == 2
    offers.act(SCOPE, second.proposal_id, "reject", second.revision, now=NOW)
    assert offers.offer(SCOPE, NOW) is None and len(sealed) == 2  # both were offered


def test_a_retired_row_blocks_its_shape_for_good(
    store: SessionStore, offers: SavedOffers, saved: SavedActions
) -> None:
    found = offered(store, offers)
    offers.act(SCOPE, found.proposal_id, "approve", found.revision, now=NOW)
    (row,) = table(store)
    saved.retire(SCOPE, row.name, NOW)
    with store._connection(write=True) as connection:
        connection.execute("DELETE FROM decision_proposals")  # only the retired row is left
    seed(store, *ready(prefix="again-"))
    assert offers.offer(SCOPE, NOW) is None


def test_an_offer_or_row_of_the_shape_in_another_scope_does_not_block(
    store: SessionStore, offers: SavedOffers
) -> None:
    raw_offer(store, 1, scope=OTHER, digest=shape_hash(PLAN), rejected=True)
    assert offered(store, offers).shape == PLAN


def test_a_row_that_does_not_read_back_still_blocks_and_holds(
    store: SessionStore, offers: SavedOffers
) -> None:
    raw_offer(store, 1, digest=shape_hash(PLAN), rejected=True)
    seed(store, *ready())
    assert offers.offer(SCOPE, NOW) is None
    assert offers.inbox_items(SCOPE) == []
    with store._connection(write=True) as connection:
        connection.execute("DELETE FROM decision_proposals")
    raw_offer(store, 2)  # open, of another shape
    assert offers.offer(SCOPE, NOW) is None


@pytest.mark.parametrize(
    ("saved_rows", "open_offers", "comes"),
    [(23, 0, True), (24, 0, False), (20, 3, True), (20, 4, False), (0, 24, False)],
    ids=["23 rows", "24 rows", "20 rows and 3 open", "20 rows and 4 open", "24 open"],
)
def test_the_cap_counts_rows_and_open_offers_of_every_scope(
    store: SessionStore, offers: SavedOffers, saved_rows: int, open_offers: int, comes: bool
) -> None:
    write_rows(store, saved_rows)
    for n in range(open_offers):
        raw_offer(store, n + 1, scope=f"00000000-0000-4000-8000-{n + 1:012d}")
    raw_offer(store, 90, scope=OTHER, approved=True)  # closed offers do not count
    raw_offer(store, 91, scope=OTHER, rejected=True)
    seed(store, *ready())
    assert (offers.offer(SCOPE, NOW) is not None) is comes


WHY = "You saved this from ideas you kept accepting. VIKI raises it again for the same thing."


def test_the_item_is_exactly_the_record_an_approval_would_save(
    store: SessionStore, offers: SavedOffers
) -> None:
    found = offered(store, offers)
    assert offers.item(found) == {
        "kind": "action_proposal",
        "id": found.proposal_id,
        "origin": {"workspace_id": SCOPE, "session_id": None},
        "revision": found.revision,
        "state": "open",
        "attention": True,
        "title": "Save as an action: My chat failed and not opened",
        "record": {
            "title": "My chat failed and not opened",
            "when": "A chat failed and not opened, after about half an hour or longer.",
            "what": "Chat failed and not opened, for about half an hour.",
            "why": WHY + " Its plan-only chat starts by itself; you can switch that to ask first.",
            "buttons": [
                {"type": "open_line", "label": "Open chat", "text": None},
                {"type": "draft_chat", "label": "Draft it in this chat", "text": DRAFTS["status"]},
                {"type": "start_prepare", "label": "Prepare a plan", "text": None},
            ],
            "cap": "badge",
            "cooldown": "One item a day for each thing it matches.",
            "shadow": "It runs silently for a week first. Then you see what it would have raised "
            "and turn it on.",
            "by_itself": True,
        },
        "accepts": [{"day": "2026-12-01", "count": 2}, {"day": "2026-12-02", "count": 1}],
        "created_at": stamp(NOW),
        "updated_at": stamp(NOW),
        "approved_at": None,
        "rejected_at": None,
    }
    assert offers.inbox_items(SCOPE) == [offers.item(found)]


def test_a_planless_item_asks_first_and_shows_no_by_itself(
    store: SessionStore, offers: SavedOffers
) -> None:
    record = offers.item(offered(store, offers, PLANLESS))["record"]
    assert isinstance(record, dict)
    assert record["by_itself"] is None
    assert record["why"] == WHY + " Nothing happens until you press a button."
    assert (
        record["when"]
        == "A terminal that exited with an error, after about half an hour or longer."
    )
    assert record["buttons"] == [{"type": "open_line", "label": "Open project", "text": None}]


def test_the_items_record_is_the_row_an_approval_inserts(
    store: SessionStore, offers: SavedOffers
) -> None:
    found = offered(store, offers)
    shown = offers.item(found)["record"]
    offers.act(SCOPE, found.proposal_id, "approve", found.revision, now=NOW)
    (row,) = table(store)
    built = record_of(row)
    assert built is not None and isinstance(shown, dict)
    assert (shown["title"], shown["why"], shown["by_itself"]) == (built.title, built.why, True)
    assert shown["buttons"] == [
        {"type": step.type, "label": step.label, "text": step.text} for step in built.steps
    ]


ITEM_KEYS = {
    "kind",
    "id",
    "origin",
    "revision",
    "state",
    "attention",
    "title",
    "record",
    "accepts",
    "created_at",
    "updated_at",
    "approved_at",
    "rejected_at",
}
RECORD_KEYS = {"title", "when", "what", "why", "buttons", "cap", "cooldown", "shadow", "by_itself"}


def sized(value: object, low: int, high: int) -> bool:
    return isinstance(value, str) and low <= len(value.encode("utf-16-le")) // 2 <= high


@pytest.mark.parametrize("shape", every_shape(), ids=lambda shape: shape_hash(shape)[:12])
def test_every_shapes_item_keeps_the_windows_limits(shape: Shape) -> None:
    by_day = tuple((f"2026-11-{day:02d}", 2000) for day in range(1, 31)) + (("2026-12-01", 1),)
    record = OfferRecord(
        str(uuid.UUID(int=7)), SCOPE, shape, by_day, stamp(NOW), stamp(NOW), None, None
    )
    item = SavedOffers.item(record)
    assert set(item) == ITEM_KEYS and sized(item["title"], 1, 120)
    shown = item["record"]
    assert isinstance(shown, dict) and set(shown) == RECORD_KEYS
    assert sized(shown["title"], 1, 300) and sized(shown["what"], 1, 300)
    for key in ("when", "why", "cooldown", "shadow"):
        assert sized(shown[key], 1, 400)
    assert "{" not in shown["what"] and shown["cap"] == "badge"
    assert shown["by_itself"] is (True if "plan" in shape.steps else None)
    buttons = shown["buttons"]
    assert isinstance(buttons, list) and 1 <= len(buttons) <= 3
    for button in buttons:
        assert set(button) == {"type", "label", "text"} and sized(button["label"], 1, 120)
        assert button["type"] in ("open_line", "draft_chat", "start_prepare")
        assert button["text"] is None or sized(button["text"], 1, 4000)
    accepts = item["accepts"]
    assert isinstance(accepts, list) and len(accepts) == 31


def test_approve_writes_exactly_one_shadow_row_with_the_offer(
    store: SessionStore, offers: SavedOffers
) -> None:
    found = offered(store, offers)
    at = NOW + timedelta(hours=1)
    written = offers.act(SCOPE, found.proposal_id, "approve", found.revision, now=at)
    assert (written.state, written.approved_at, written.updated_at) == (
        "approved",
        stamp(at),
        stamp(at),
    )
    assert written.revision != found.revision
    assert rows(store)[0][4:] == (stamp(at), None, None)
    assert table(store) == [
        SavedRow(
            "act_my_chat_failed",
            SCOPE,
            found.proposal_id,
            shape_hash(PLAN),
            "chat",
            "failed",
            "open draft plan",
            "status",
            "shadow",
            1,
            stamp(at),
            stamp(at + timedelta(days=7)),
            stamp(at),
            None,
            None,
            1,
        )
    ]
    item = offers.item(written)
    assert (item["state"], item["attention"], item["approved_at"]) == ("approved", False, stamp(at))


def test_a_planless_approval_is_not_by_itself_and_takes_a_free_name(
    store: SessionStore, offers: SavedOffers
) -> None:
    write_rows(store, 1)  # act_my_chat_waiting in another scope
    shape = Shape("chat", "waiting", ("open",), None)
    found = offered(store, offers, shape)
    offers.act(SCOPE, found.proposal_id, "approve", found.revision, now=NOW)
    mine = [row for row in table(store) if row.scope == SCOPE]
    assert [(row.name, row.by_itself) for row in mine] == [("act_my_chat_waiting_b", 0)]


def test_reject_stamps_the_offer_and_writes_no_row(
    store: SessionStore, offers: SavedOffers
) -> None:
    found = offered(store, offers)
    written = offers.act(SCOPE, found.proposal_id, "reject", found.revision, now=NOW)
    assert (written.state, written.rejected_at, written.approved_at) == (
        "rejected",
        stamp(NOW),
        None,
    )
    assert rows(store)[0][4:] == (None, stamp(NOW), None)
    assert table(store) == []
    assert offers.inbox_items(SCOPE)[0]["state"] == "rejected"


@pytest.mark.parametrize("action", ["approve", "reject"])
def test_a_moved_revision_is_not_applicable(
    store: SessionStore, offers: SavedOffers, action: str
) -> None:
    found = offered(store, offers)
    refused("not_applicable", lambda: offers.act(SCOPE, found.proposal_id, action, "a" * 64))
    offers.act(SCOPE, found.proposal_id, "approve", found.revision, now=NOW)
    # a second click at the revision it saw: the offer moved and is no longer open
    refused("not_applicable", lambda: offers.act(SCOPE, found.proposal_id, action, found.revision))
    assert len(table(store)) == 1


@pytest.mark.parametrize("first", ["approve", "reject"])
def test_a_closed_offer_at_its_own_revision_is_not_applicable(
    store: SessionStore, offers: SavedOffers, first: str
) -> None:
    found = offered(store, offers)
    written = offers.act(SCOPE, found.proposal_id, first, found.revision, now=NOW)
    for action in ("approve", "reject"):
        refused(
            "not_applicable",
            lambda action=action: offers.act(SCOPE, found.proposal_id, action, written.revision),
        )
    assert rows(store)[0][4:] == (written.approved_at, written.rejected_at, None)
    assert len(table(store)) == (1 if first == "approve" else 0)


@pytest.mark.parametrize("reason", ["no", "", "  fine  "], ids=["word", "empty", "spaces"])
@pytest.mark.parametrize("action", ["approve", "reject"])
def test_any_reason_is_refused(
    store: SessionStore, offers: SavedOffers, reason: str, action: str
) -> None:
    found = offered(store, offers)
    refused(
        "invalid_request",
        lambda: offers.act(SCOPE, found.proposal_id, action, found.revision, reason, NOW),
    )
    assert rows(store)[0][4:] == (None, None, None)


def test_act_refuses_in_proposals_order(store: SessionStore, offers: SavedOffers) -> None:
    found = offered(store, offers)
    unknown = str(uuid.UUID(int=99))
    good = found.revision
    refused("invalid_request", lambda: offers.act("x", found.proposal_id, "approve", good))
    refused("invalid_request", lambda: offers.act(SCOPE, "x", "approve", good))
    refused("invalid_request", lambda: offers.act(SCOPE, found.proposal_id, "keep", good))
    refused("invalid_request", lambda: offers.act(SCOPE, found.proposal_id, "approve", "A" * 64))
    refused("invalid_request", lambda: offers.act(SCOPE, unknown, "reject", good, "why"))
    naive = NOW.replace(tzinfo=None)
    refused("invalid_request", lambda: offers.act(SCOPE, unknown, "approve", good, now=naive))
    refused("unknown_item", lambda: offers.act(SCOPE, unknown, "approve", "a" * 64))
    refused("unknown_item", lambda: offers.act(OTHER, found.proposal_id, "approve", good))
    bad = raw_offer(store, 5, scope=OTHER)
    refused("unknown_item", lambda: offers.act(OTHER, bad, "approve", "a" * 64))
    assert rows(store)[0][4:] == (None, None, None)


def test_a_refused_insert_leaves_the_offer_open(store: SessionStore, offers: SavedOffers) -> None:
    found = offered(store, offers)
    write_rows(store, MAX_SAVED)
    refused("limit", lambda: offers.act(SCOPE, found.proposal_id, "approve", found.revision))
    assert rows(store)[0][4:] == (None, None, None)
    assert len(table(store)) == MAX_SAVED


def test_a_row_of_the_shape_made_since_leaves_the_offer_open(
    store: SessionStore, offers: SavedOffers
) -> None:
    found = offered(store, offers)
    with store._connection(write=True) as connection:
        SavedActions.insert(
            connection,
            SavedRow(
                "act_my_chat_failed",
                SCOPE,
                str(uuid.UUID(int=55)),
                shape_hash(PLAN),
                "chat",
                "failed",
                "open draft plan",
                "status",
                "shadow",
                1,
                stamp(NOW),
                stamp(NOW),
                stamp(NOW),
                None,
                None,
                1,
            ),
        )
    refused(
        "not_applicable", lambda: offers.act(SCOPE, found.proposal_id, "approve", found.revision)
    )
    assert rows(store)[0][4:] == (None, None, None)
    assert len(table(store)) == 1


GOOD_BODY = {
    "by_day": [["2026-12-01", 2], ["2026-12-02", 1]],
    "draft": "status",
    "flag": "failed",
    "kind": "chat",
    "steps": "open draft plan",
}


@pytest.mark.parametrize(
    ("body", "digest", "reason", "reads"),
    [
        (GOOD_BODY, shape_hash(PLAN), None, True),
        (GOOD_BODY, shape_hash(PLANLESS), None, False),
        (GOOD_BODY, shape_hash(PLAN), "no", False),
        ({**GOOD_BODY, "note": "x"}, shape_hash(PLAN), None, False),
        ({**GOOD_BODY, "by_day": [["2026-12-01", 3]]}, shape_hash(PLAN), None, False),
        (
            {**GOOD_BODY, "by_day": [["2026-12-02", 1], ["2026-12-01", 2]]},
            shape_hash(PLAN),
            None,
            False,
        ),
        (
            {**GOOD_BODY, "by_day": [["2026-12-01", 0], ["2026-12-02", 1]]},
            shape_hash(PLAN),
            None,
            False,
        ),
        (
            {**GOOD_BODY, "by_day": [["2026-02-30", 1], ["2026-12-02", 1]]},
            shape_hash(PLAN),
            None,
            False,
        ),
        ({**GOOD_BODY, "steps": "open run"}, shape_hash(PLAN), None, False),
    ],
    ids=[
        "good",
        "another hash",
        "a reason",
        "extra key",
        "one day",
        "days descending",
        "a zero count",
        "no such day",
        "a forbidden step",
    ],
)
def test_a_row_reads_back_only_when_its_sealed_body_is_exactly_an_offer(
    store: SessionStore,
    offers: SavedOffers,
    body: dict[str, Any],
    digest: str,
    reason: str | None,
    reads: bool,
) -> None:
    proposal_id = str(uuid.UUID(int=31))
    sealed = protection.protect(
        canonical_json(body).encode(), context=CONTEXT + SCOPE.encode() + proposal_id.encode()
    )
    at = stamp(NOW)
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO decision_proposals (proposal_id,scope,name,proposed_sha256,body,"
            "created_at,updated_at,rejected_at,reason) VALUES (?,?,?,?,?,?,?,?,?)",
            (proposal_id, SCOPE, OFFER, digest, sealed, at, at, at if reason else None, reason),
        )
    assert [item["id"] for item in offers.inbox_items(SCOPE)] == ([proposal_id] if reads else [])


def test_a_body_sealed_for_another_row_does_not_read_back(
    store: SessionStore, offers: SavedOffers
) -> None:
    offered(store, offers)
    with store._connection(write=True) as connection:
        connection.execute("UPDATE decision_proposals SET scope=?", (OTHER,))
    assert offers.inbox_items(OTHER) == []


def test_holds_names_the_scopes_offer_rows_only(store: SessionStore, offers: SavedOffers) -> None:
    found = offered(store, offers)
    bad = raw_offer(store, 3)
    assert offers.holds(SCOPE, found.proposal_id) and offers.holds(SCOPE, bad)
    assert not offers.holds(OTHER, found.proposal_id)
    assert not offers.holds(SCOPE, str(uuid.UUID(int=99)))
    refused("invalid_request", lambda: offers.holds(SCOPE, "x"))


def test_the_other_proposal_families_stay_blind_to_offers(
    store: SessionStore, offers: SavedOffers
) -> None:
    found = offered(store, offers)
    questions = QuestionProposals(store)
    assert questions.list(SCOPE) == []
    assert questions.wording(SCOPE)[2] is None
    refused("unknown_item", lambda: questions.get(SCOPE, found.proposal_id))
    changes = ChangeProposals(store)
    assert changes.inbox_items(SCOPE) == []
    assert changes.held(SCOPE, "2026-12-12").keys == frozenset()
    assert changes.today("2026-12-12") == 0


def test_inbox_items_are_newest_first(store: SessionStore, offers: SavedOffers) -> None:
    first = offered(store, offers)
    offers.act(SCOPE, first.proposal_id, "reject", first.revision, now=NOW)
    seed(store, *ready(PLANLESS, prefix="p-"))
    second = offers.offer(SCOPE, NOW + timedelta(minutes=1))
    assert second is not None
    assert [item["id"] for item in offers.inbox_items(SCOPE)] == [
        second.proposal_id,
        first.proposal_id,
    ]
    assert offers.inbox_items(OTHER) == []


OPERATIONS: dict[str, Callable[[SavedOffers, OfferRecord], object]] = {
    "offer": lambda offers, _found: offers.offer(SCOPE, NOW),
    "holds": lambda offers, found: offers.holds(SCOPE, found.proposal_id),
    "inbox_items": lambda offers, _found: offers.inbox_items(SCOPE),
    "act": lambda offers, found: offers.act(SCOPE, found.proposal_id, "approve", found.revision),
}


@pytest.mark.parametrize("operation", OPERATIONS)
@pytest.mark.parametrize("fault", ["private", "store"])
def test_a_store_that_does_not_work_reads_unavailable(
    store: SessionStore,
    offers: SavedOffers,
    monkeypatch: pytest.MonkeyPatch,
    operation: str,
    fault: str,
) -> None:
    found = offered(store, offers)
    seed(store, *ready(PLANLESS, prefix="p-"))

    def not_private(store: object) -> None:
        raise protection.ProtectionError()

    def broken(self: SessionStore, **kwargs: object) -> object:
        raise StateError("busy")

    if fault == "private":
        monkeypatch.setattr(
            "viki_agent.decision_loop.saved_offers.require_private_store", not_private
        )
    else:
        monkeypatch.setattr(SessionStore, "_connection", broken)
    refused("unavailable", lambda: OPERATIONS[operation](offers, found))
    monkeypatch.undo()
    assert len(rows(store)) == 1 and table(store) == []
