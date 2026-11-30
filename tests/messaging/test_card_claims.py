"""Claim runs: check and fix claims, replays, the fix cap and the IntegrityError backstop."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any, cast

import pytest

from tests.messaging.test_card_runs import (
    _LATER,
    _STAMP,
    _at,
    _binding,
    _bot,
    _id,
    _many_cards,
    _plan,
    _row,
    _seed,
    _Spy,
)
from viki_agent.automation.kanban import card_key
from viki_agent.messaging import card_claims, card_runs
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore

_REF = "kanban/card.md"


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


def _key(bot: dict[str, Any]) -> str:
    return card_key(bot["workspace_id"], _REF)


def _ended_check(
    connection: sqlite3.Connection, bot: dict[str, Any], review_key: str, *, now: str = _STAMP
) -> str:
    """Claim and end a check run for `review_key` on the default card: the ended run's id, so a
    fix for the same key may then be claimed."""
    run_id, _ = card_claims.claim_run(
        connection,
        bot_id=bot["bot_id"],
        session_id=_id(),
        ref=_REF,
        kind="check",
        review_key=review_key,
        now=now,
    )
    assert card_runs.set_live(connection, run_id, False, now)
    return run_id


# --- claim_run: shape and basic success ---


def test_claim_run_claims_a_fresh_check(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id, replayed = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
        row = _row(connection, run_id)
    assert replayed is False
    assert row["workspace_id"] == bot["workspace_id"]
    assert row["bot_id"] == bot["bot_id"]
    assert row["session_id"] == session_id
    assert row["thread_id"] is None
    assert row["card_key"] == _key(bot)
    assert row["ref"] == _REF
    assert row["kind"] == "check"
    assert row["review_key"] == "a" * 64
    assert row["state"] == "live"
    assert row["started_at"] == _STAMP
    assert row["ended_at"] is None


def test_claim_run_claims_a_fresh_fix_once_its_check_has_ended(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _ended_check(connection, bot, "b" * 64)
        session_id = _id()
        run_id, replayed = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="fix",
            review_key="b" * 64,
            now=_LATER,
        )
        row = _row(connection, run_id)
    assert replayed is False
    assert row["session_id"] == session_id
    assert row["kind"] == "fix"
    assert row["review_key"] == "b" * 64
    assert row["state"] == "live"


# --- shape validation ---


def test_claim_run_refuses_a_kind_other_than_check_or_fix(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="thread",  # type: ignore[arg-type]
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


@pytest.mark.parametrize(
    "review_key",
    [123, None, "", "a" * 63, "a" * 65, "A" * 64, "g" * 64, ("a" * 63) + "G"],
)
def test_claim_run_refuses_a_malformed_review_key(store: SessionStore, review_key: object) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="check",
                review_key=review_key,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


def test_claim_run_refuses_a_bad_ref(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref="not-kanban/card.md",
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


@pytest.mark.parametrize("field", ["bot_id", "session_id"])
def test_claim_run_refuses_a_malformed_id(store: SessionStore, field: str) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        kwargs = {"bot_id": bot["bot_id"], "session_id": _id(), field: "short"}
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
                **kwargs,
            )
    assert error.value.code == "invalid_input"


def test_claim_run_refuses_an_unknown_bot(store: SessionStore) -> None:
    with (
        store._connection(write=True) as connection,
        pytest.raises(card_claims.CardRunError) as error,
    ):
        card_claims.claim_run(
            connection,
            bot_id=_id(),
            session_id=_id(),
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    assert error.value.code == "not_found"


# --- the session must be fresh ---


def test_claim_run_refuses_a_session_already_bound_by_session_profile_bindings(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


def test_claim_run_refuses_the_bots_own_main_chat_as_a_fresh_session(store: SessionStore) -> None:
    """A prepared main chat (already a row in session_profile_bindings) refuses as `main_chat`,
    not the generic `invalid_input` the fresh-session check alone would give."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _binding(connection, bot, session_id=bot["chat_session_id"])
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=bot["chat_session_id"],
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "main_chat"


def test_claim_run_refuses_the_claiming_bots_unprepared_main_chat(store: SessionStore) -> None:
    """A main chat id is reserved in `bots.chat_session_id` from the Bot's creation, before it is
    ever prepared (no `session_profile_bindings` row yet): the fresh-session check alone would
    see it as unused and miss it, so claim_run must refuse it as `main_chat` on its own."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=bot["chat_session_id"],
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "main_chat"


def test_claim_run_refuses_another_bots_unprepared_main_chat(store: SessionStore) -> None:
    """The check is not scoped to the claiming Bot: any Bot's reserved, unprepared main chat id
    refuses too, however `bot_id` is given."""
    with store._connection(write=True) as connection:
        claiming_bot = _bot(connection)
        other_bot = _bot(connection)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=claiming_bot["bot_id"],
                session_id=other_bot["chat_session_id"],
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "main_chat"


# --- replay ---


def test_claim_run_replays_an_identical_check_claim(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id1, replayed1 = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        run_id2, replayed2 = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_LATER,
        )
        (count,) = connection.execute("SELECT count(*) FROM card_runs").fetchone()
    assert replayed1 is False
    assert replayed2 is True
    assert run_id1 == run_id2
    assert count == 1


def test_claim_run_replays_even_once_the_run_has_ended(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id1, _ = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
        assert card_runs.set_live(connection, run_id1, False, _LATER)
    with store._connection(write=True) as connection:
        run_id2, replayed2 = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_at(2),
        )
    assert replayed2 is True
    assert run_id2 == run_id1


def test_claim_run_refuses_a_session_replaying_onto_a_different_review_key(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    with (
        store._connection(write=True) as connection,
        pytest.raises(card_claims.CardRunError) as error,
    ):
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="b" * 64,
            now=_LATER,
        )
    assert error.value.code == "invalid_input"


# --- card_held: a live run on the card refuses any claim, including its own kind ---


def test_claim_run_refuses_while_a_live_run_holds_the_card(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="task",
            state="live",
            ended_at=None,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "card_held"


def test_claim_run_prioritizes_card_held_over_checked_for_a_live_duplicate(
    store: SessionStore,
) -> None:
    """A still-live check is itself a live run on the card, so the generic card-wide rule fires
    before the per-review-key `checked` rule is even reached."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="check",
            review_key="a" * 64,
            state="live",
            ended_at=None,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_LATER,
            )
    assert error.value.code == "card_held"


def test_claim_run_refuses_a_fix_while_its_check_is_still_live(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="check",
            review_key="a" * 64,
            state="live",
            ended_at=None,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="fix",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "card_held"


# --- checked: a second check or fix for the same review key ---


def test_claim_run_refuses_a_second_check_for_an_ended_review_key(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="check",
            review_key="a" * 64,
            state="ended",
            ended_at=_STAMP,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_LATER,
            )
    assert error.value.code == "checked"


def test_claim_run_refuses_a_second_fix_for_an_ended_review_key(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _ended_check(connection, bot, "a" * 64)
        run_id, _ = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="fix",
            review_key="a" * 64,
            now=_LATER,
        )
        assert card_runs.set_live(connection, run_id, False, _at(2))
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="fix",
                review_key="a" * 64,
                now=_at(3),
            )
    assert error.value.code == "checked"


# --- fix: its check must exist and have ended ---


def test_claim_run_refuses_a_fix_without_any_check_for_the_key(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="fix",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


def test_claim_run_refuses_a_fix_whose_review_key_is_someone_elses_check(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _ended_check(connection, bot, "a" * 64)
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="fix",
                review_key="b" * 64,
                now=_LATER,
            )
    assert error.value.code == "invalid_input"


# --- capped: MAX_FIXES holds across the whole card ---


def test_claim_run_caps_fixes_even_once_the_first_two_have_ended(store: SessionStore) -> None:
    """MAX_FIXES holds for the whole card across every review key, not per key: the window
    client (P9) also rejects a Bot row whose `fixes` reads at the cap, but this is the
    server-side enforcement that must hold regardless (section 4; AC-16, AC-17)."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        for review_key in ("a" * 64, "b" * 64):
            _seed(
                connection,
                workspace_id=bot["workspace_id"],
                card_key=_key(bot),
                kind="check",
                review_key=review_key,
                state="ended",
                ended_at=_STAMP,
            )
            _seed(
                connection,
                workspace_id=bot["workspace_id"],
                card_key=_key(bot),
                kind="fix",
                review_key=review_key,
                state="ended",
                ended_at=_STAMP,
            )
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="check",
            review_key="c" * 64,
            state="ended",
            ended_at=_STAMP,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="fix",
                review_key="c" * 64,
                now=_LATER,
            )
    assert error.value.code == "capped"


def test_claim_run_allows_exactly_max_fixes(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _ended_check(connection, bot, "a" * 64, now=_at(0))
        run_id1, _ = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="fix",
            review_key="a" * 64,
            now=_at(1),
        )
        assert card_runs.set_live(connection, run_id1, False, _at(2))
        _ended_check(connection, bot, "b" * 64, now=_at(3))
        _run_id2, replayed = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="fix",
            review_key="b" * 64,
            now=_at(4),
        )
        (fixes,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE card_key=? AND kind='fix'", (_key(bot),)
        ).fetchone()
    assert replayed is False
    assert fixes == card_claims.MAX_FIXES


# --- the IntegrityError backstop: a race the pre-checks cannot see ---


def test_claim_run_maps_a_live_index_conflict_to_card_held(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A conflicting live row inserted behind `claim_run`'s back, with its own pre-check
    monkeypatched to miss it (simulating a second process writing between this transaction's
    reads and its insert), must still come back as `card_held`, never a raw IntegrityError."""
    monkeypatch.setattr(card_claims, "_live_holder", lambda *a, **k: None)
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="task",
            state="live",
            ended_at=None,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )
    assert error.value.code == "card_held"


def test_claim_run_maps_a_review_index_conflict_to_checked(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(card_claims, "_review_row", lambda *a, **k: None)
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="check",
            review_key="a" * 64,
            state="ended",
            ended_at=_STAMP,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="check",
                review_key="a" * 64,
                now=_LATER,
            )
    assert error.value.code == "checked"


# --- prune and workspace scoping ---


def test_claim_run_prunes_the_workspace_after_claiming(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        for i in range(card_runs.MAX_CARD_RUNS):
            _seed(
                connection,
                workspace_id=bot["workspace_id"],
                card_key=f"{i:064x}",
                kind="task",
                state="ended",
                ended_at=_at(i),
            )
    with store._connection(write=True) as connection:
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_at(card_runs.MAX_CARD_RUNS + 1),
        )
        (count,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE workspace_id=?", (bot["workspace_id"],)
        ).fetchone()
    assert count == card_runs.MAX_CARD_RUNS


def test_claim_run_scopes_the_card_to_the_bots_own_workspace(store: SessionStore) -> None:
    """The same ref and review key from two different Bots claim two different cards, because
    there is no separate `workspace_id` parameter to cross-check: the Bot's own workspace is
    always the card's (claim_run's docstring)."""
    with store._connection(write=True) as connection:
        bot_a = _bot(connection)
        bot_b = _bot(connection)
        run_id_a, _ = card_claims.claim_run(
            connection,
            bot_id=bot_a["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
        run_id_b, _ = card_claims.claim_run(
            connection,
            bot_id=bot_b["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
        row_a = _row(connection, run_id_a)
        row_b = _row(connection, run_id_b)
    assert row_a["workspace_id"] == bot_a["workspace_id"]
    assert row_b["workspace_id"] == bot_b["workspace_id"]
    assert row_a["card_key"] != row_b["card_key"]


# --- the fix count's query plan (R2-3 / A-9) ---


def test_claim_run_fix_count_searches_the_review_index(store: SessionStore) -> None:
    """The same unscoped fix count R2-3 found in `rows_for_bot` was also in `claim_run`'s
    `capped` check; it takes the same scoping (A-9), so it searches the covering partial index
    `card_runs_review` instead of scanning the whole table."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _many_cards(connection, bot, card_runs.MAX_CARD_RUNS - 1)
        run_id, _ = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
        assert card_runs.set_live(connection, run_id, False, _LATER)
        spy = _Spy(connection)
        card_claims.claim_run(
            cast(sqlite3.Connection, spy),
            bot_id=bot["bot_id"],
            session_id=_id(),
            ref=_REF,
            kind="fix",
            review_key="a" * 64,
            now=_at(2),
        )
        sql, params = next(call for call in spy.calls if "kind='fix'" in call[0])
        plan = _plan(connection, sql, params)
    assert any("SEARCH card_runs" in step and "card_runs_review" in step for step in plan), plan
    assert not any("SCAN card_runs" in step for step in plan), plan
