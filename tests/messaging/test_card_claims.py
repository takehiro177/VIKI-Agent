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
    _insert,
    _many_cards,
    _plan,
    _row,
    _seed,
    _Spy,
)
from tests.persistence.test_storage import _workspace
from viki_agent.automation.kanban import card_key
from viki_agent.messaging import card_claims, card_runs
from viki_agent.messaging.bot_episodes import EpisodeStore
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore, StateError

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


def _taint(
    connection: sqlite3.Connection, *, workspace_id: str, sources: str = "web", now: str = _STAMP
) -> str:
    """A `bot_session_taint` row for `workspace_id`, straight through SQLite: the table has no
    foreign key (`bot_taint`'s module docstring), so no Bot or session is needed to seed one."""
    session_id = _id()
    connection.execute(
        "INSERT INTO bot_session_taint VALUES (?,?,?,?,?,0)",
        (session_id, workspace_id, _id(), sources, now),
    )
    return session_id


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


def test_pruning_keeps_the_fix_limit_across_different_reviews(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        workspace = bot["workspace_id"]
        verifier = _bot(connection, workspace_id=workspace)
        for index, letter in enumerate("ab"):
            key = letter * 64
            _ended_check(connection, verifier, key, now=_at(index * 3))
            run, replay = card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="fix",
                review_key=key,
                now=_at(index * 3 + 1),
            )
            assert not replay
            assert card_runs.set_live(connection, run, False, _at(index * 3 + 2))
        _ended_check(connection, verifier, "c" * 64, now=_at(6))
        for index in range(card_runs.MAX_CARD_RUNS):
            run = card_runs.bind_routine(
                connection,
                session_id=_id(),
                workspace_id=workspace,
                profile_id=verifier["profile_id"],
                ref=f"kanban/Other {index}.md",
                now=_at(10 + index),
            )
            assert run and card_runs.set_live(connection, run, False, _at(10 + index))

        assert card_runs.rows_for_bot(connection, bot["bot_id"])[0]["fixes"] == 2
        with pytest.raises(card_runs.CardRunError) as refused:
            card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=_REF,
                kind="fix",
                review_key="c" * 64,
                now=_at(300),
            )
        assert refused.value.code == "capped"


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
        verifier = _bot(connection, workspace_id=bot["workspace_id"])
        _ended_check(connection, verifier, "a" * 64, now=_at(0))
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
        _ended_check(connection, verifier, "b" * 64, now=_at(3))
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


# --- vault taint inheritance (F4): a claimed session joins the vault's own taint ---


def test_claim_run_inherits_vault_taint_into_a_fresh_check(store: SessionStore) -> None:
    session_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _taint(connection, workspace_id=bot["workspace_id"], sources="web")
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    with store._connection() as connection:
        row = connection.execute(
            "SELECT workspace_id,bot_id,sources FROM bot_session_taint WHERE session_id=?",
            (session_id,),
        ).fetchone()
    assert tuple(row) == (bot["workspace_id"], bot["bot_id"], "web")
    assert EpisodeStore(store).tainted(session_id) is True


def test_claim_run_inherits_joined_sources_into_a_fresh_fix(store: SessionStore) -> None:
    session_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _ended_check(connection, bot, "b" * 64)
        _taint(connection, workspace_id=bot["workspace_id"], sources="web")
        _taint(connection, workspace_id=bot["workspace_id"], sources="mcp")
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="fix",
            review_key="b" * 64,
            now=_LATER,
        )
    with store._connection() as connection:
        (sources,) = connection.execute(
            "SELECT sources FROM bot_session_taint WHERE session_id=?", (session_id,)
        ).fetchone()
    assert sources == "web,mcp"


def test_claim_run_writes_no_taint_row_for_an_untainted_vault(store: SessionStore) -> None:
    session_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    with store._connection() as connection:
        row = connection.execute(
            "SELECT 1 FROM bot_session_taint WHERE session_id=?", (session_id,)
        ).fetchone()
    assert row is None


def test_claim_run_writes_no_taint_row_for_taint_held_only_by_another_vault(
    store: SessionStore,
) -> None:
    session_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _taint(connection, workspace_id=_id())  # a different vault's own taint
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    with store._connection() as connection:
        row = connection.execute(
            "SELECT 1 FROM bot_session_taint WHERE session_id=?", (session_id,)
        ).fetchone()
    assert row is None


def test_claim_run_refused_claim_writes_no_taint_row(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _taint(connection, workspace_id=bot["workspace_id"])
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="task",
            state="live",
            ended_at=None,
        )
        session_id = _id()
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
        assert error.value.code == "card_held"
        row = connection.execute(
            "SELECT 1 FROM bot_session_taint WHERE session_id=?", (session_id,)
        ).fetchone()
    assert row is None


def test_claim_run_replay_keeps_one_taint_row_and_merges_newly_grown_taint(
    store: SessionStore,
) -> None:
    """A replay re-runs the inheritance (claim_run's docstring), so taint that reached the vault
    between the first claim and the replay still lands in the already-claimed session's row -
    without ever inserting a second one."""
    session_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _taint(connection, workspace_id=bot["workspace_id"], sources="web")
        run_id1, _ = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        _taint(connection, workspace_id=bot["workspace_id"], sources="mcp")
        run_id2, replayed = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_LATER,
        )
        (count,) = connection.execute(
            "SELECT count(*) FROM bot_session_taint WHERE session_id=?", (session_id,)
        ).fetchone()
        (sources,) = connection.execute(
            "SELECT sources FROM bot_session_taint WHERE session_id=?", (session_id,)
        ).fetchone()
    assert replayed is True
    assert run_id1 == run_id2
    assert count == 1
    assert sources == "web,mcp"


def test_claim_run_untaint_clears_the_inherited_row_itself(store: SessionStore) -> None:
    new_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _taint(connection, workspace_id=bot["workspace_id"])
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=new_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    episodes = EpisodeStore(store)
    assert episodes.untaint(new_id) is True
    assert episodes.tainted(new_id) is False


def test_claim_run_clearing_the_original_taint_leaves_the_inherited_row(
    store: SessionStore,
) -> None:
    new_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        original = _taint(connection, workspace_id=bot["workspace_id"])
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=new_id,
            ref=_REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
        )
    episodes = EpisodeStore(store)
    assert episodes.untaint(original) is True
    assert episodes.tainted(new_id) is True


def test_claim_run_raises_and_writes_no_card_run_when_the_taint_insert_fails(
    store: SessionStore,
) -> None:
    """A trigger that aborts `_inherit_taint`'s own insert must still roll back the whole claim
    (its docstring: no try/except, on purpose): the refused session gets no `card_runs` row."""
    session_id = _id()
    with pytest.raises(StateError) as error, store._connection(write=True) as connection:
        bot = _bot(connection)
        _taint(connection, workspace_id=bot["workspace_id"])
        connection.execute(
            "CREATE TEMP TRIGGER abort_taint_insert BEFORE INSERT ON bot_session_taint "
            "BEGIN SELECT RAISE(ABORT, 'boom'); END"
        )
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
    with store._connection() as connection:
        row = connection.execute(
            "SELECT 1 FROM card_runs WHERE session_id=?", (session_id,)
        ).fetchone()
    assert row is None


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


@pytest.mark.parametrize("kind", ["thread", "routine"])
def test_claim_run_prunes_the_workspace_after_claiming(store: SessionStore, kind: str) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        for i in range(card_runs.MAX_CARD_RUNS):
            _seed(
                connection,
                workspace_id=bot["workspace_id"],
                card_key=f"{i:064x}",
                kind=kind,
                thread_id=_id() if kind == "thread" else None,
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
    # A thread is prunable. Each routine is its card's only record of a start.
    assert count == card_runs.MAX_CARD_RUNS + (kind == "routine")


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


# --- claim_task: the window's Start claims a fresh session for the card's task run ---


def _task(
    connection: sqlite3.Connection,
    bot: dict[str, Any],
    session_id: str,
    *,
    ref: object = _REF,
    now: str = _STAMP,
) -> tuple[str, bool]:
    return card_claims.claim_task(
        connection, bot_id=bot["bot_id"], session_id=session_id, ref=ref, now=now
    )


def test_claim_task_claims_a_fresh_task(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id, replayed = _task(connection, bot, session_id)
        row = _row(connection, run_id)
    assert replayed is False
    assert dict(row) == {
        "run_id": run_id,
        "workspace_id": bot["workspace_id"],
        "bot_id": bot["bot_id"],
        "session_id": session_id,
        "thread_id": None,
        "card_key": _key(bot),
        "ref": _REF,
        "kind": "task",
        "review_key": None,
        "state": "live",
        "started_at": _STAMP,
        "ended_at": None,
        "proof_key": None,
        "verdict": None,
        "head_oid": None,
        "base_oid": None,
        "check_worktree_id": None,
        "check_context": None,
        "reasons": None,
        "landing": None,
        "landing_pr": None,
        "landing_releases": None,
        "landing_project": None,
        "landing_context": None,
        "landing_at": None,
        "completion_at": None,
        "landing_detail": None,
        "revert_head": None,
        "restored_oid": None,
        "revert_creating": None,
        "revert_pr": None,
        "interrupted": None,
        "owner_stopped": None,
        "auto_kind": None,
    }


def test_claim_task_refuses_while_a_live_run_holds_the_card(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            card_key=_key(bot),
            kind="check",
            review_key="a" * 64,
        )
        with pytest.raises(card_claims.CardRunError) as error:
            _task(connection, bot, _id())
    assert error.value.code == "card_held"


def test_claim_task_maps_a_live_index_conflict_to_card_held(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(card_claims, "_live_holder", lambda *a, **k: None)
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(connection, workspace_id=bot["workspace_id"], card_key=_key(bot))
        with pytest.raises(card_claims.CardRunError) as error:
            _task(connection, bot, _id())
    assert error.value.code == "card_held"


def test_claim_task_refuses_a_prepared_session(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        with pytest.raises(card_claims.CardRunError) as error:
            _task(connection, bot, session_id)
    assert error.value.code == "invalid_input"


@pytest.mark.parametrize("prepared", [False, True])
def test_claim_task_refuses_a_main_chat(store: SessionStore, prepared: bool) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        other = _bot(connection)
        if prepared:
            _binding(connection, bot, session_id=bot["chat_session_id"])
        for session_id in (bot["chat_session_id"], other["chat_session_id"]):
            with pytest.raises(card_claims.CardRunError) as error:
                _task(connection, bot, session_id)
            assert error.value.code == "main_chat"


def test_claim_task_replays_the_same_claim_even_once_ended(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id, _ = _task(connection, bot, session_id)
        assert card_runs.set_live(connection, run_id, False, _LATER)
    with store._connection(write=True) as connection:
        assert _task(connection, bot, session_id, now=_at(2)) == (run_id, True)
        (count,) = connection.execute("SELECT count(*) FROM card_runs").fetchone()
    assert count == 1


def test_claim_task_refuses_a_session_replaying_onto_another_card_or_kind(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id, _ = _task(connection, bot, session_id)
        assert card_runs.set_live(connection, run_id, False, _LATER)
        with pytest.raises(card_claims.CardRunError) as error:
            _task(connection, bot, session_id, ref="kanban/other.md")
        assert error.value.code == "invalid_input"
        checked = _id()
        bot = _bot(connection, workspace_id=bot["workspace_id"])
        _ended_check(connection, bot, "c" * 64)
        card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=checked,
            ref=_REF,
            kind="check",
            review_key="d" * 64,
            now=_at(3),
        )
        with pytest.raises(card_claims.CardRunError) as error:
            _task(connection, bot, checked)
    assert error.value.code == "invalid_input"


@pytest.mark.parametrize("ref", ["not-kanban/card.md", "kanban/a/b.md", 7])
def test_claim_task_refuses_a_bad_ref(store: SessionStore, ref: object) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_claims.CardRunError) as error:
            _task(connection, bot, _id(), ref=ref)
    assert error.value.code == "invalid_input"


def test_claim_task_refuses_an_unknown_bot(store: SessionStore) -> None:
    with (
        store._connection(write=True) as connection,
        pytest.raises(card_claims.CardRunError) as error,
    ):
        _task(connection, {"bot_id": _id()}, _id())
    assert error.value.code == "not_found"


def test_claim_task_inherits_vault_taint(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _taint(connection, workspace_id=bot["workspace_id"], sources="web")
        session_id = _id()
        _task(connection, bot, session_id)
    assert EpisodeStore(store).tainted(session_id) is True


# --- check and fix on a card with a card copy need the copy's folder trusted ---

_FOLDER = "00000000-0000-4000-8000-00000000f001"


def _card_copy(
    connection: sqlite3.Connection, bot: dict[str, Any], *, state: str = "bound"
) -> None:
    """The card's Bot copy in `_FOLDER`, linked in `worktree_cards`, straight through SQLite."""
    worktree_id = _id()
    connection.execute(
        "INSERT INTO bot_code_copies VALUES (?,?,?,?,?,?,?)",
        (worktree_id, _FOLDER, _id(), _id(), None, state, _STAMP),
    )
    connection.execute(
        "INSERT INTO worktree_cards VALUES (?,?,?,?,?)",
        (worktree_id, bot["workspace_id"], _REF, _key(bot), _STAMP),
    )


def _project(connection: sqlite3.Connection, folder: str = _FOLDER, how: str = "trusted") -> None:
    """`folder` registered as a project: a trusted `code` row, or one `how` names that is not
    trusted (a policy other than `ordinary`, a `vault` row); `removed` registers nothing."""
    if how == "removed":
        return
    row = _workspace(folder, kind="vault" if how == "vault" else "code")
    if how not in ("trusted", "vault"):
        row["policy"] = how
    _insert(connection, "workspaces", row)


def _grant(connection: sqlite3.Connection, bot: dict[str, Any], folder: str) -> None:
    """A grant row as the old Bot settings › Project wrote it: the claim no longer reads it."""
    connection.execute(
        "INSERT INTO bot_code_folders VALUES (?,?,?)", (bot["bot_id"], folder, _STAMP)
    )


def _check(connection: sqlite3.Connection, bot: dict[str, Any], **changes: Any) -> tuple[str, bool]:
    arguments: dict[str, Any] = {
        "bot_id": bot["bot_id"],
        "session_id": _id(),
        "ref": _REF,
        "kind": "check",
        "review_key": "a" * 64,
        "now": _LATER,
        **changes,
    }
    return card_claims.claim_run(connection, **arguments)


_UNTRUSTED = ["removed", "protected", "existing_readonly", "vault"]


@pytest.mark.parametrize("how", _UNTRUSTED)
@pytest.mark.parametrize("state", ["bound", "released"])
def test_claim_run_refuses_a_check_on_a_card_copy_of_an_untrusted_folder(
    store: SessionStore, how: str, state: str
) -> None:
    """A grant of the folder does not help: only the folder's own trust decides."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _card_copy(connection, bot, state=state)
        _project(connection, how=how)
        _grant(connection, bot, _FOLDER)
        with pytest.raises(card_claims.CardRunError) as error:
            _check(connection, bot)
        (count,) = connection.execute("SELECT count(*) FROM card_runs").fetchone()
    assert error.value.code == "ungranted"
    assert count == 0


@pytest.mark.parametrize("how", _UNTRUSTED)
def test_claim_run_refuses_a_fix_on_a_card_copy_of_an_untrusted_folder(
    store: SessionStore, how: str
) -> None:
    with store._connection(write=True) as connection:
        verifier = _bot(connection)
        _ended_check(connection, verifier, "b" * 64)
        _card_copy(connection, verifier)
        _project(connection, how=how)
        fixer = _bot(connection, workspace_id=verifier["workspace_id"])
        with pytest.raises(card_claims.CardRunError) as error:
            _check(connection, fixer, kind="fix", review_key="b" * 64)
    assert error.value.code == "ungranted"


def test_claim_run_claims_a_check_on_a_card_copy_of_a_trusted_folder_with_no_grant(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _card_copy(connection, bot)
        _project(connection)
        run_id, replayed = _check(connection, bot)
        row = _row(connection, run_id)
        (grants,) = connection.execute("SELECT count(*) FROM bot_code_folders").fetchone()
    assert replayed is False
    assert row["state"] == "live"
    assert grants == 0


def test_claim_run_claims_a_fix_by_any_bot_of_the_vault_with_no_grant(
    store: SessionStore,
) -> None:
    """The Bot that made the copy, the verifier and the fixer are three Bots; none is granted."""
    with store._connection(write=True) as connection:
        verifier = _bot(connection)
        _project(connection)
        _ended_check(connection, verifier, "b" * 64)
        _card_copy(connection, verifier)
        fixer = _bot(connection, workspace_id=verifier["workspace_id"])
        run_id, replayed = _check(connection, fixer, kind="fix", review_key="b" * 64)
        row = _row(connection, run_id)
    assert replayed is False
    assert row["bot_id"] == fixer["bot_id"]


def test_claim_run_needs_no_trusted_folder_on_a_card_without_a_copy(store: SessionStore) -> None:
    """A copy of another card, or a tree of this card that is no Bot copy, does not count."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        connection.execute(
            "INSERT INTO worktree_cards VALUES (?,?,?,?,?)",
            (_id(), bot["workspace_id"], _REF, _key(bot), _STAMP),
        )
        worktree_id = _id()
        connection.execute(
            "INSERT INTO bot_code_copies VALUES (?,?,?,?,?,?,?)",
            (worktree_id, _FOLDER, _id(), _id(), None, "bound", _STAMP),
        )
        connection.execute(
            "INSERT INTO worktree_cards VALUES (?,?,?,?,?)",
            (worktree_id, bot["workspace_id"], "kanban/other.md", "e" * 64, _STAMP),
        )
        run_id, _ = _check(connection, bot)
    assert run_id


def test_claim_run_replays_a_claim_whose_folder_lost_its_trust_since(store: SessionStore) -> None:
    """A replay returns the run it already holds; the spawn rechecks the folder."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _card_copy(connection, bot)
        _project(connection)
        session_id = _id()
        run_id, _ = _check(connection, bot, session_id=session_id)
        connection.execute(
            "UPDATE workspaces SET policy='protected' WHERE workspace_id=?", (_FOLDER,)
        )
        assert _check(connection, bot, session_id=session_id) == (run_id, True)


def test_claim_task_skips_the_folder_check(store: SessionStore) -> None:
    """Start checks the card's project before it claims; the claim itself does not."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _card_copy(connection, bot)
        run_id, replayed = _task(connection, bot, _id())
    assert run_id and replayed is False


def test_claim_run_ignores_a_former_copy_of_the_card(store: SessionStore) -> None:
    """A reopened card's settled (`former`) copy in an unregistered folder does not refuse the
    check."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _card_copy(connection, bot, state="former")
        run_id, _ = _check(connection, bot)
    assert run_id
