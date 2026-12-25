"""A Kanban card's Bot copy: the atomic link, lookups by card and by session, and its release."""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import _workspace
from tests.persistence.test_storage_bot_code import _id, _insert
from viki_agent import storage
from viki_agent.automation.kanban import card_key

STAMP = "2026-12-05T00:00:00.000Z"
EARLY = "2026-12-04T00:00:00.000Z"
CODE, OTHER_CODE, VAULT, OTHER_VAULT = _id(900), _id(901), _id(902), _id(903)
ENGINEER, VERIFIER = _id(904), _id(905)
START, CHECK, FIX, THREAD, ROUTINE, STRANGER = (_id(n) for n in (1, 2, 3, 4, 5, 6))
REF = "kanban/Fix login.md"
KEY = card_key(VAULT, REF)
OTHER_KEY = card_key(VAULT, "kanban/Other.md")


def _never(_session_id: str) -> bool:
    return False


@pytest.fixture
def store(tmp_path: Path) -> storage.SessionStore:
    result = storage.SessionStore(tmp_path / "app.sqlite3", lambda: {})
    with result._connection(write=True) as connection:
        for workspace_id, kind in (
            (CODE, "code"),
            (OTHER_CODE, "code"),
            (VAULT, "vault"),
            (OTHER_VAULT, "vault"),
        ):
            _insert(connection, "workspaces", _workspace(workspace_id, kind=kind))
        for number, bot_id in enumerate((ENGINEER, VERIFIER)):
            _insert(
                connection,
                "bots",
                {
                    "bot_id": bot_id,
                    "profile_id": _id(20000 + number),
                    "workspace_id": VAULT,
                    "chat_session_id": _id(100 + number),
                    "request_hash": "a" * 64,
                    "state_revision": 1,
                    "created_at": STAMP,
                    "updated_at": STAMP,
                },
            )
    return result


def _distrust(store: storage.SessionStore, how: str, folder: str = CODE) -> None:
    """Take the folder's trust away: a policy other than `ordinary`, a `vault` row, or no row."""
    with store._connection(write=True) as connection:
        if how == "removed":
            connection.execute("DELETE FROM workspaces WHERE workspace_id=?", (folder,))
        elif how == "vault":
            connection.execute("UPDATE workspaces SET kind='vault' WHERE workspace_id=?", (folder,))
        else:
            connection.execute("UPDATE workspaces SET policy=? WHERE workspace_id=?", (how, folder))


def _worktree(number: int, state: str = "creating") -> storage.WorktreeRow:
    return {
        "worktree_id": _id(number),
        "workspace_id": CODE,
        "path": f"C:/code/area/{_id(number)}",
        "branch": f"viki/bot-20261205-{number:06x}",
        "base_oid": "a" * 40,
        "state": state,
        "created_at": STAMP,
        "updated_at": STAMP,
    }


def _binding(
    number: int, *, session: str | None = START, thread: str | None = None
) -> storage.BotCodeCopyRow:
    return {
        "worktree_id": _id(number),
        "workspace_id": CODE,
        "bot_id": ENGINEER,
        "session_id": session,
        "thread_id": thread,
        "state": "bound",
        "created_at": STAMP,
    }


def _card(key: str = KEY, *, vault: str = VAULT, ref: str = REF) -> storage.WorktreeCardRow:
    return {"vault_id": vault, "card_ref": ref, "card_key": key}


def _make(store: storage.SessionStore, number: int = 200, **card: Any) -> str:
    store.insert_bot_copy(_worktree(number), _binding(number), limit=32, card=_card(**card))
    return _id(number)


def _run(
    store: storage.SessionStore,
    session_id: str,
    *,
    kind: str = "check",
    key: str = KEY,
    state: str = "ended",
    started_at: str = STAMP,
) -> None:
    with store._connection(write=True) as connection:
        _insert(
            connection,
            "card_runs",
            {
                "run_id": str(uuid.uuid4()),
                "workspace_id": VAULT,
                "bot_id": VERIFIER,
                "session_id": session_id,
                "thread_id": _id(700) if kind == "thread" else None,
                "card_key": key,
                "ref": REF,
                "kind": kind,
                "review_key": "b" * 64 if kind in ("check", "fix") else None,
                "state": state,
                "started_at": started_at,
                "ended_at": None if state == "live" else started_at,
            },
        )


def _set_state(store: storage.SessionStore, worktree_id: str, state: str) -> None:
    with store._connection(write=True) as connection:
        connection.execute(
            "UPDATE bot_code_copies SET state=? WHERE worktree_id=?", (state, worktree_id)
        )


def _counts(store: storage.SessionStore) -> list[int]:
    with store._connection() as connection:
        return [
            connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            for table in ("worktrees", "bot_code_copies", "worktree_cards")
        ]


def _plain_tree(store: storage.SessionStore, number: int, origin: str) -> None:
    """A window's or chat's tree linked to the card: not a Bot copy."""
    with store._connection(write=True) as connection:
        _insert(
            connection,
            "worktrees",
            {
                **_worktree(number, "ready"),
                "name": _id(number),
                "origin": origin,
                "owner_session": _id(800) if origin == "cli" else None,
                "purpose": "",
                "pinned": 0,
            },
        )
        connection.execute(
            "INSERT INTO worktree_cards VALUES (?,?,?,?,?)", (_id(number), VAULT, REF, KEY, STAMP)
        )


# --- insert_bot_copy(card=) ---


def test_card_copy_insert_writes_tree_binding_and_link_in_one_write(
    store: storage.SessionStore,
) -> None:
    worktree_id = _make(store)
    assert store.get_worktree(worktree_id) == _worktree(200)
    assert store.worktree_details([worktree_id])[worktree_id]["origin"] == "bot"
    assert store.bound_copy(START) == _binding(200)
    assert store.worktree_cards([worktree_id]) == {worktree_id: _card()}
    with store._connection() as connection:
        assert connection.execute(
            "SELECT linked_at FROM worktree_cards WHERE worktree_id=?", (worktree_id,)
        ).fetchone() == (STAMP,)


def test_plain_copy_insert_still_writes_no_link(store: storage.SessionStore) -> None:
    store.insert_bot_copy(_worktree(200), _binding(200), limit=32)
    assert store.worktree_cards([_id(200)]) == {}
    assert not store.is_card_copy(_id(200))


@pytest.mark.parametrize(
    "card",
    [
        {"vault_id": VAULT, "card_ref": REF},
        {"vault_id": VAULT, "card_ref": REF, "card_key": KEY, "extra": "x"},
        {"vault_id": VAULT, "card_ref": REF, "card_key": 7},
        ["not", "a", "dict"],
    ],
)
def test_card_copy_insert_refuses_a_malformed_card_and_writes_nothing(
    store: storage.SessionStore, card: Any
) -> None:
    with pytest.raises(storage.StateError) as error:
        store.insert_bot_copy(_worktree(200), _binding(200), limit=32, card=card)
    assert error.value.code == "invalid_input"
    assert _counts(store) == [0, 0, 0]


def test_card_copy_insert_rolls_back_when_the_link_check_refuses(
    store: storage.SessionStore,
) -> None:
    """The tree row and the binding are written before the link; a link the table's CHECK
    refuses (a key that is not 64 hex) takes both back with it."""
    with pytest.raises(storage.StateError) as error:
        _make(store, key="Z" * 64)
    assert error.value.code == "invalid_input"
    assert _counts(store) == [0, 0, 0]


def test_card_copy_insert_refuses_a_thread_binding(store: storage.SessionStore) -> None:
    with pytest.raises(storage.StateError) as error:
        store.insert_bot_copy(
            _worktree(200), _binding(200, session=None, thread=_id(700)), limit=32, card=_card()
        )
    assert error.value.code == "invalid_input"
    assert _counts(store) == [0, 0, 0]


def test_card_copy_insert_refuses_a_card_of_another_vault(store: storage.SessionStore) -> None:
    with pytest.raises(storage.StateError) as error:
        _make(store, vault=OTHER_VAULT, key=card_key(OTHER_VAULT, REF))
    assert error.value.code == "invalid_input"
    assert _counts(store) == [0, 0, 0]


@pytest.mark.parametrize("first_state", ["bound", "released"])
def test_card_copy_insert_refuses_a_second_copy_while_the_first_is_present(
    store: storage.SessionStore, first_state: str
) -> None:
    first = _make(store)
    _set_state(store, first, first_state)
    with pytest.raises(storage.StateError) as error:
        store.insert_bot_copy(_worktree(201), _binding(201, session=CHECK), limit=32, card=_card())
    assert error.value.code == "conflict"
    assert _counts(store) == [1, 1, 1]


def test_a_former_copy_lets_the_card_start_again(store: storage.SessionStore) -> None:
    """A card reopened after its copy was settled (tree removed, `former`) gets a new copy, and
    every lookup by card or session chooses the new one."""
    first = _make(store)
    _set_state(store, first, "former")
    store.insert_bot_copy(_worktree(201), _binding(201, session=CHECK), limit=32, card=_card())
    new = _binding(201, session=CHECK)
    assert _counts(store) == [2, 2, 2]
    assert store.card_copy(VAULT, KEY) == new
    _run(store, FIX, kind="fix")
    assert store.card_copy_for_session(CHECK) == new
    assert store.card_copy_for_session(FIX) == new
    assert store.card_copy_for_session(START) is None
    assert store.card_sessions(VAULT, KEY) == sorted([CHECK, FIX])
    assert store.is_card_copy(first)
    assert store.release_card(VAULT, KEY, live=_never) == [_id(201)]


def test_a_card_with_only_a_former_copy_reads_as_no_copy(store: storage.SessionStore) -> None:
    worktree_id = _make(store)
    _set_state(store, worktree_id, "former")
    assert store.card_copy(VAULT, KEY) is None
    assert store.card_copy_for_session(START) is None
    assert store.card_sessions(VAULT, KEY) == []
    assert store.is_card_copy(worktree_id)
    assert store.release_card(VAULT, KEY, live=_never) == []
    assert not store.release_card_copy(worktree_id, live=_never)
    assert store.copy_states([worktree_id])[worktree_id]["state"] == "former"


def test_card_copy_insert_allows_another_card(store: storage.SessionStore) -> None:
    _make(store)
    store.insert_bot_copy(
        _worktree(201), _binding(201, session=CHECK), limit=32, card=_card(OTHER_KEY)
    )
    assert store.card_copy(VAULT, OTHER_KEY) == _binding(201, session=CHECK)


def test_card_copy_insert_keeps_the_plain_copy_guards(store: storage.SessionStore) -> None:
    store.insert_bot_copy(_worktree(200), _binding(200), limit=32)
    with pytest.raises(storage.StateError) as error:
        store.insert_bot_copy(_worktree(201), _binding(201), limit=32, card=_card())
    assert error.value.code == "conflict"
    assert _counts(store) == [1, 1, 0]


def test_card_copy_insert_and_rebind_need_no_grant_row(store: storage.SessionStore) -> None:
    """A Bot of the card's vault makes and continues a card copy of any trusted folder; no
    `bot_code_folders` row names either Bot."""
    with store._connection() as connection:
        assert connection.execute("SELECT count(*) FROM bot_code_folders").fetchone() == (0,)
    worktree_id = _released_ready(store)
    _rebind(store, worktree_id, bot_id=VERIFIER)
    assert store.card_copy(VAULT, KEY) == {**_binding(200), "bot_id": VERIFIER, "session_id": NEW}


@pytest.mark.parametrize("how", ["removed", "protected", "existing_readonly", "vault"])
def test_card_copy_insert_refuses_a_folder_that_is_not_trusted(
    store: storage.SessionStore, how: str
) -> None:
    _distrust(store, how)
    with pytest.raises(storage.StateError) as error:
        _make(store)
    assert error.value.code == "conflict"
    assert _counts(store) == [0, 0, 0]


def test_card_copy_insert_refuses_a_bot_that_is_gone(store: storage.SessionStore) -> None:
    with store._connection(write=True) as connection:
        connection.execute("DELETE FROM bots WHERE bot_id=?", (ENGINEER,))
    with pytest.raises(storage.StateError) as error:
        _make(store)
    assert error.value.code == "conflict"
    assert _counts(store) == [0, 0, 0]


# --- card_copy, is_card_copy ---


@pytest.mark.parametrize("state", ["bound", "released"])
def test_card_copy_finds_a_bound_or_released_copy(store: storage.SessionStore, state: str) -> None:
    worktree_id = _make(store)
    _set_state(store, worktree_id, state)
    assert store.card_copy(VAULT, KEY) == {**_binding(200), "state": state}
    assert store.is_card_copy(worktree_id)


def test_card_copy_ignores_other_cards_vaults_and_trees_that_are_not_bot_copies(
    store: storage.SessionStore,
) -> None:
    _plain_tree(store, 300, "ui")
    _plain_tree(store, 301, "cli")
    store.insert_bot_copy(_worktree(200), _binding(200), limit=32)
    assert store.card_copy(VAULT, KEY) is None
    assert store.card_copy(OTHER_VAULT, KEY) is None
    assert not store.is_card_copy(_id(300))
    assert not store.is_card_copy(_id(200))
    assert not store.is_card_copy(_id(999))
    store.insert_bot_copy(_worktree(201), _binding(201, session=CHECK), limit=32, card=_card())
    assert store.card_copy(VAULT, KEY) == _binding(201, session=CHECK)
    assert store.card_copy(VAULT, OTHER_KEY) is None


def _second_link(store: storage.SessionStore) -> None:
    """A second Bot copy linked to the same card, past insert_bot_copy's guard."""
    with store._connection(write=True) as connection:
        _insert(
            connection,
            "worktrees",
            {
                **_worktree(201, "ready"),
                "name": _id(201),
                "origin": "bot",
                "owner_session": None,
                "purpose": "",
                "pinned": 0,
            },
        )
        _insert(connection, "bot_code_copies", dict(_binding(201, session=STRANGER)))
        connection.execute(
            "INSERT INTO worktree_cards VALUES (?,?,?,?,?)", (_id(201), VAULT, REF, KEY, STAMP)
        )


def test_card_copy_refuses_more_than_one_copy(store: storage.SessionStore) -> None:
    _make(store)
    _second_link(store)
    with pytest.raises(storage.StateError) as error:
        store.card_copy(VAULT, KEY)
    assert error.value.code == "conflict"


# --- card_copy_for_session ---


@pytest.mark.parametrize("state", ["bound", "released"])
def test_every_claimed_session_of_the_card_reaches_the_one_copy(
    store: storage.SessionStore, state: str
) -> None:
    worktree_id = _make(store)
    _set_state(store, worktree_id, state)
    _run(store, START, kind="task", state="ended")
    _run(store, CHECK, kind="check", state="ended")
    _run(store, FIX, kind="fix", state="live")
    expected = {**_binding(200), "state": state}
    for session_id in (START, CHECK, FIX):
        assert store.card_copy_for_session(session_id) == expected


def test_start_session_reaches_the_copy_by_its_binding_alone(
    store: storage.SessionStore,
) -> None:
    _make(store)
    assert store.card_copy_for_session(START) == _binding(200)


def test_thread_routine_and_unrelated_sessions_reach_no_card_copy(
    store: storage.SessionStore,
) -> None:
    _make(store)
    _run(store, THREAD, kind="thread")
    _run(store, ROUTINE, kind="routine")
    _run(store, STRANGER, kind="check", key=OTHER_KEY)
    for session_id in (THREAD, ROUTINE, STRANGER, _id(999)):
        assert store.card_copy_for_session(session_id) is None


def test_a_plain_copy_is_no_card_copy_for_its_session(store: storage.SessionStore) -> None:
    store.insert_bot_copy(_worktree(200), _binding(200), limit=32)
    assert store.card_copy_for_session(START) is None


def test_a_task_run_started_before_the_copy_was_linked_reaches_no_copy(
    store: storage.SessionStore,
) -> None:
    """A task thread bound to the card before Start made its copy was not claimed for that
    copy before it started (hard rule 4): it is no card session, so it neither reaches the
    tree nor holds off the card's sessions and Release. The same holds for a check or fix
    claimed before any copy existed (it made its own). The Start session reaches the copy by
    its binding although its claim came first; a task, check or fix run that began at or after
    the link counts."""
    late, early_check, resumed = _id(7), _id(9), _id(8)
    _run(store, late, kind="task", started_at=EARLY)
    _run(store, START, kind="task", started_at=EARLY)
    _run(store, early_check, kind="check", started_at=EARLY)
    worktree_id = _make(store)  # linked at STAMP
    _run(store, resumed, kind="task")
    _run(store, FIX, kind="fix")
    for session_id in (late, early_check):
        assert store.card_copy_for_session(session_id) is None
    for session_id in (START, FIX, resumed):
        assert store.card_copy_for_session(session_id) == _binding(200)
    expected = sorted([START, FIX, resumed])
    assert store.card_sessions(VAULT, KEY) == expected
    assert store.sessions_using_worktree(worktree_id) == expected
    # Their processes idle in their own tabs: the card's copy is still released.
    assert store.release_card(VAULT, KEY, live=lambda s: s in (late, early_check)) == [worktree_id]


def test_a_check_from_an_earlier_cycle_reaches_no_later_copy(
    store: storage.SessionStore,
) -> None:
    """Cycle 1's Verifier reached cycle 1's copy. Once that copy settled and Start made the
    card a new one, the old Verifier's chat neither reaches the new tree nor holds it off."""
    first = _make(store, 200)
    _run(store, CHECK, kind="check", started_at=EARLY)
    with store._connection(write=True) as connection:  # cycle 1's copy was linked before it
        connection.execute(
            "UPDATE worktree_cards SET linked_at=? WHERE worktree_id=?", (EARLY, first)
        )
    assert store.card_copy_for_session(CHECK) == _binding(200)
    _set_state(store, first, "former")
    store.insert_bot_copy(_worktree(201), _binding(201, session=_id(77)), limit=32, card=_card())
    assert store.card_copy_for_session(CHECK) is None
    assert CHECK not in store.card_sessions(VAULT, KEY)
    assert store.release_card(VAULT, KEY, live=lambda s: s == CHECK) == [_id(201)]


def test_card_copy_for_session_refuses_two_copies(store: storage.SessionStore) -> None:
    _make(store)
    store.insert_bot_copy(
        _worktree(201), _binding(201, session=CHECK), limit=32, card=_card(OTHER_KEY)
    )
    _run(store, START, kind="task", key=OTHER_KEY)
    with pytest.raises(storage.StateError) as error:
        store.card_copy_for_session(START)
    assert error.value.code == "conflict"


# --- card_sessions ---


def test_card_sessions_lists_the_bound_session_and_its_task_check_and_fix_runs(
    store: storage.SessionStore,
) -> None:
    _make(store)
    _run(store, CHECK, kind="check")
    _run(store, FIX, kind="fix", state="live")
    _run(store, THREAD, kind="thread")
    _run(store, ROUTINE, kind="routine")
    _run(store, STRANGER, kind="task", key=OTHER_KEY)
    assert store.card_sessions(VAULT, KEY) == sorted([START, CHECK, FIX])
    assert store.card_sessions(OTHER_VAULT, KEY) == []


def test_card_sessions_without_a_copy_lists_none(store: storage.SessionStore) -> None:
    _run(store, CHECK, kind="check")
    assert store.card_sessions(VAULT, KEY) == []


# --- release_card, release_card_copy ---


def test_release_card_releases_the_bound_copy_once(store: storage.SessionStore) -> None:
    worktree_id = _make(store)
    _run(store, CHECK, kind="check")
    assert store.release_card(VAULT, KEY, live=_never) == [worktree_id]
    assert store.card_copy(VAULT, KEY) == {**_binding(200), "state": "released"}
    assert store.released_copies() == [{**_binding(200), "state": "released"}]
    assert store.release_card(VAULT, KEY, live=_never) == []
    assert store.release_card(VAULT, OTHER_KEY, live=_never) == []


def test_release_card_refuses_while_a_run_of_the_card_is_live(
    store: storage.SessionStore,
) -> None:
    _make(store)
    _run(store, CHECK, kind="check", state="live")
    with pytest.raises(storage.StateError) as error:
        store.release_card(VAULT, KEY, live=_never)
    assert error.value.code == "card_busy"
    assert store.card_copy(VAULT, KEY) == _binding(200)


@pytest.mark.parametrize("live_session", [START, CHECK])
def test_release_card_refuses_while_a_card_session_has_a_live_process(
    store: storage.SessionStore, live_session: str
) -> None:
    """A run that ended with its chat still open: the owner typing into it would write in a
    tree the sweep is about to settle."""
    _make(store)
    _run(store, CHECK, kind="check", state="ended")
    seen: list[str] = []

    def live(session_id: str) -> bool:
        seen.append(session_id)
        return session_id == live_session

    with pytest.raises(storage.StateError) as error:
        store.release_card(VAULT, KEY, live=live)
    assert error.value.code == "card_busy"
    assert live_session in seen
    assert store.card_copy(VAULT, KEY) == _binding(200)


def test_release_card_ignores_live_sessions_outside_the_card(
    store: storage.SessionStore,
) -> None:
    worktree_id = _make(store)
    _run(store, THREAD, kind="thread", state="live")
    _run(store, STRANGER, kind="check", key=OTHER_KEY, state="live")
    assert store.release_card(VAULT, KEY, live=lambda s: s in (THREAD, STRANGER)) == [worktree_id]


def test_release_card_copy_releases_by_tree(store: storage.SessionStore) -> None:
    worktree_id = _make(store)
    assert store.release_card_copy(worktree_id, live=_never)
    assert store.card_copy(VAULT, KEY) == {**_binding(200), "state": "released"}
    assert not store.release_card_copy(worktree_id, live=_never)


def test_release_card_copy_refuses_while_live(store: storage.SessionStore) -> None:
    worktree_id = _make(store)
    _run(store, FIX, kind="fix", state="live")
    with pytest.raises(storage.StateError) as error:
        store.release_card_copy(worktree_id, live=_never)
    assert error.value.code == "card_busy"
    with store._connection(write=True) as connection:
        connection.execute("UPDATE card_runs SET state='ended',ended_at=?", (STAMP,))
    with pytest.raises(storage.StateError) as error:
        store.release_card_copy(worktree_id, live=lambda s: s == START)
    assert error.value.code == "card_busy"
    assert store.card_copy(VAULT, KEY) == _binding(200)


def test_release_card_copy_refuses_a_tree_that_is_no_card_copy(
    store: storage.SessionStore,
) -> None:
    store.insert_bot_copy(_worktree(200), _binding(200), limit=32)
    _plain_tree(store, 300, "ui")
    for worktree_id in (_id(200), _id(300), _id(999)):
        with pytest.raises(storage.StateError) as error:
            store.release_card_copy(worktree_id, live=_never)
        assert error.value.code == "not_found"
    assert store.bound_copy(START) == _binding(200)


# --- sessions_using_worktree: the removal and git-action guards see every card session ---


def test_sessions_using_a_card_copy_include_every_session_of_the_card(
    store: storage.SessionStore,
) -> None:
    worktree_id = _make(store)
    _run(store, CHECK, kind="check")
    _run(store, FIX, kind="fix", state="live")
    _run(store, THREAD, kind="thread")
    _run(store, STRANGER, kind="check", key=OTHER_KEY)
    assert store.sessions_using_worktree(worktree_id) == sorted([START, CHECK, FIX])
    _set_state(store, worktree_id, "released")
    assert store.sessions_using_worktree(worktree_id) == sorted([START, CHECK, FIX])
    _set_state(store, worktree_id, "former")
    assert store.sessions_using_worktree(worktree_id) == []


def test_sessions_using_a_plain_copy_or_a_window_tree_are_unchanged(
    store: storage.SessionStore,
) -> None:
    store.insert_bot_copy(_worktree(200), _binding(200), limit=32)
    _plain_tree(store, 300, "ui")
    _run(store, CHECK, kind="check")
    assert store.sessions_using_worktree(_id(200)) == [START]
    assert store.sessions_using_worktree(_id(300)) == []


# --- rebind_card_copy: a reopened card continues in its released tree ---

NEW = _id(10)
LATER = "2026-12-06T00:00:00.000Z"


def _released_ready(store: storage.SessionStore) -> str:
    """The card's copy released after Approve, its tree still `ready` (kept for its open PR)."""
    worktree_id = _make(store)
    store.update_worktree_state(worktree_id, "creating", "ready", STAMP)
    _run(store, CHECK, kind="check")
    assert store.release_card(VAULT, KEY, live=_never) == [worktree_id]
    return worktree_id


def _rebind(
    store: storage.SessionStore,
    worktree_id: str,
    *,
    key: str = KEY,
    bot_id: str = ENGINEER,
    live: Any = _never,
) -> None:
    with store._connection(write=True) as connection:
        store.rebind_card_copy(
            connection, worktree_id=worktree_id, vault_id=VAULT, card_key=key, bot_id=bot_id,
            session_id=NEW, now=LATER, live=live,
        )  # fmt: skip


def test_a_released_ready_card_copy_is_bound_again_to_the_new_start_session(
    store: storage.SessionStore,
) -> None:
    worktree_id = _released_ready(store)
    _rebind(store, worktree_id, bot_id=VERIFIER)
    bound = {**_binding(200), "bot_id": VERIFIER, "session_id": NEW}
    assert store.card_copy(VAULT, KEY) == bound
    assert store.card_copy_for_session(NEW) == bound
    with store._connection() as connection:
        assert connection.execute(
            "SELECT linked_at FROM worktree_cards WHERE worktree_id=?", (worktree_id,)
        ).fetchone() == (LATER,)
    # Re-linked: the earlier cycle's Engineer and Verifier no longer reach it.
    for session_id in (START, CHECK):
        assert store.card_copy_for_session(session_id) is None
    assert store.card_sessions(VAULT, KEY) == [NEW]
    _run(store, FIX, kind="fix", started_at=LATER)  # a check or fix of the new cycle reaches it
    assert store.card_copy_for_session(FIX) == bound
    assert store.released_copies() == []


@pytest.mark.parametrize(
    "case",
    [
        "bound",
        "former",
        "not_ready",
        "other_card",
        "removed",
        "protected",
        "existing_readonly",
        "vault",
        "other_vault_bot",
    ],
)
def test_rebind_refuses_unless_released_ready_of_that_card_in_a_trusted_folder(
    store: storage.SessionStore, case: str
) -> None:
    worktree_id = _released_ready(store)
    key, bot_id = KEY, ENGINEER
    if case in ("bound", "former"):
        _set_state(store, worktree_id, case)
    elif case == "not_ready":
        store.update_worktree_state(worktree_id, "ready", "removing", STAMP)
    elif case == "other_card":
        key = OTHER_KEY
    elif case == "other_vault_bot":
        with store._connection(write=True) as connection:
            connection.execute(
                "UPDATE bots SET workspace_id=? WHERE bot_id=?", (OTHER_VAULT, VERIFIER)
            )
        bot_id = VERIFIER
    else:
        _distrust(store, case)
    before = store.copy_states([worktree_id])
    with pytest.raises(storage.StateError) as error:
        _rebind(store, worktree_id, key=key, bot_id=bot_id)
    assert error.value.code == "conflict"
    assert store.copy_states([worktree_id]) == before


def test_rebind_refuses_while_a_session_of_the_card_is_live(store: storage.SessionStore) -> None:
    worktree_id = _released_ready(store)
    with pytest.raises(storage.StateError) as error:
        _rebind(store, worktree_id, live=lambda s: s == CHECK)
    assert error.value.code == "card_busy"
    assert store.card_copy(VAULT, KEY) == {**_binding(200), "state": "released"}
