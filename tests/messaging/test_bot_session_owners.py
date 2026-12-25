"""One owner rule: `session_owners` names each Bot chat's owner and role, and `threads` agrees."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, get_args
from uuid import UUID

from tests.messaging.test_bots import (
    _STAMP,
    _attempt,
    _bind_chat,
    _bot,
    _group_member,
    _id,
    _owned_chat,
    _routine,
    _vault,
)
from tests.messaging.test_bots import service as service
from viki_agent.automation.kanban import card_key
from viki_agent.events import BotRole
from viki_agent.messaging import bots

# The rule as `chat_session_ids` wrote it before `session_owners` existed. It stays here as the
# oracle, so the key set keeps being proved against it once `chat_session_ids` is rebuilt.
_UNION_ORACLE = (
    "SELECT chat_session_id FROM bots "
    "UNION SELECT m.session_id FROM session_bot_memory m "
    "JOIN bots bot ON bot.bot_id=m.bot_id "
    "UNION SELECT b.session_id FROM session_profile_bindings b "
    "JOIN bots bot ON bot.profile_id=b.profile_id AND bot.workspace_id=b.workspace_id "
    "WHERE NOT EXISTS (SELECT 1 FROM session_bot_memory owner "
    "WHERE owner.session_id=b.session_id AND owner.bot_id!=bot.bot_id)"
)


@dataclass
class Store:
    service: bots.BotService
    live: list[dict[str, Any]] = field(default_factory=list)
    removed_chats: set[str] = field(default_factory=set)
    mains: dict[str, str] = field(default_factory=dict)  # bot_id -> main chat id
    unbound_main: str = ""
    chats: set[str] = field(default_factory=set)  # interactive, not shared
    members: set[str] = field(default_factory=set)  # shared-thread members
    # routine runs (by origin and by attempt), a memory-only binding, a non-profile session
    runs: set[str] = field(default_factory=set)
    card_task: str = ""  # a task thread of a Kanban card: a chat like any other
    card_member: str = ""  # a card's shared-thread member: a run
    app_session: str = ""  # bound on a live pair, but not a profile session


def _set_launch_origin(service: bots.BotService, session_id: str, origin: str) -> None:
    with service.store._connection(write=True) as connection:
        connection.execute(
            "UPDATE session_profile_bindings SET launch_origin=? WHERE session_id=?",
            (origin, session_id),
        )


def _card_run(
    service: bots.BotService,
    bot: dict[str, Any],
    session_id: str,
    *,
    kind: str,
    thread_id: str | None = None,
) -> None:
    ref = f"kanban/{session_id}.md"
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                _id(),
                bot["workspace_id"],
                bot["bot_id"],
                session_id,
                thread_id,
                card_key(bot["workspace_id"], ref),
                ref,
                kind,
                None,
                "live",
                _STAMP,
                None,
            ),
        )


def _store(service: bots.BotService) -> Store:
    """Mains (bound and never bound), task threads with and without memory, task threads and
    shared-thread members of a Kanban card, a routine run, a routine attempt, a memory-only
    binding, a non-profile session, a removed Bot's chats and a stray."""
    store = Store(service)
    first = _bot(service)
    second = _bot(service, workspace_id=first["workspace_id"])  # same vault, other profile
    third = _bot(service)  # its main chat is never bound
    store.live = [first, second, third]
    _bind_chat(service, first)
    _bind_chat(service, second)
    store.mains = {bot["bot_id"]: bot["chat_session_id"] for bot in store.live}
    store.unbound_main = third["chat_session_id"]

    store.chats |= {
        _owned_chat(service, first),  # a task thread with memory
        _owned_chat(service, first, memory=False),  # a legacy pair chat
        _owned_chat(service, second),
        _owned_chat(service, third),
        _owned_chat(service, third, memory=False),
    }
    member = _owned_chat(service, first)
    _group_member(service, first, member)
    store.members.add(member)
    # Bound to another vault but owned by memory: still the Bot's, never one of its chats.
    memory_only = _id()
    _bind_chat(service, {**first, "chat_session_id": memory_only, "workspace_id": _vault(service)})
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO session_bot_memory VALUES (?,?)", (memory_only, first["bot_id"])
        )
    store.runs.add(memory_only)

    routine_run = _id()
    _bind_chat(service, {**first, "chat_session_id": routine_run})
    _set_launch_origin(service, routine_run, "routine")
    routine_attempt = _attempt(service, _routine(service, first))
    _bind_chat(service, {**first, "chat_session_id": routine_attempt.session_id})
    store.runs |= {routine_run, routine_attempt.session_id}

    store.card_task = _owned_chat(service, second)
    _card_run(service, second, store.card_task, kind="task")
    store.chats.add(store.card_task)
    store.card_member = _owned_chat(service, second)
    thread_id = _group_member(service, second, store.card_member)
    _card_run(service, second, store.card_member, kind="thread", thread_id=thread_id)
    store.members.add(store.card_member)

    store.app_session = _id()
    _bind_chat(service, {**first, "chat_session_id": store.app_session})
    with service.store._connection(write=True) as connection:
        connection.execute(
            "UPDATE sessions SET origin='app' WHERE session_id=?", (store.app_session,)
        )
    store.runs.add(store.app_session)

    removed = _bot(service)
    _bind_chat(service, removed)
    removed_task = _owned_chat(service, removed)
    live_on_pair = _bot(service, profile_id=removed["profile_id"], workspace_id=_vault(service))
    stray = _owned_chat(service, {**live_on_pair, "bot_id": removed["bot_id"]})
    store.live.append(live_on_pair)
    _bind_chat(service, live_on_pair)
    store.mains[live_on_pair["bot_id"]] = live_on_pair["chat_session_id"]
    service.remove(removed["bot_id"], removed["state_revision"])
    store.removed_chats = {removed["chat_session_id"], removed_task, stray}
    return store


def _oracle(service: bots.BotService) -> set[str]:
    with service.store._connection() as connection:
        return {row[0] for row in connection.execute(_UNION_ORACLE).fetchall()}


def test_owner_keys_equal_the_union_rule(service: bots.BotService) -> None:
    store = _store(service)
    expected = _oracle(service)
    assert set(service.session_owners()) == expected
    assert service.chat_session_ids() == expected
    assert expected >= {*store.mains.values(), store.unbound_main, *store.chats, *store.members}
    assert expected >= store.runs
    assert not store.removed_chats & expected


def test_chat_role_matches_threads_for_every_bot(service: bots.BotService) -> None:
    store = _store(service)
    owners = service.session_owners()
    for bot in store.live:
        chats = {
            session_id
            for session_id, (bot_id, role) in owners.items()
            if bot_id == bot["bot_id"] and role == "chat"
        }
        listed = {row["session_id"] for row in service.threads(bot["bot_id"])["threads"]}
        assert chats == listed
    assert any(role == "chat" for _bot_id, role in owners.values())
    assert {role for _bot_id, role in owners.values()} <= set(get_args(BotRole))


def test_shared_thread_member_is_a_run_and_not_a_thread(service: bots.BotService) -> None:
    store = _store(service)
    owners = service.session_owners()
    assert store.members
    for member in store.members:
        assert owners[member][1] == "run"
        assert all(
            member not in {row["session_id"] for row in service.threads(bot["bot_id"])["threads"]}
            for bot in store.live
        )


def test_main_and_run_roles(service: bots.BotService) -> None:
    store = _store(service)
    owners = service.session_owners()
    for bot_id, session_id in store.mains.items():
        assert owners[session_id] == (bot_id, "main")
    unbound_owner = next(
        bot["bot_id"] for bot in store.live if bot["chat_session_id"] == store.unbound_main
    )
    assert owners[store.unbound_main] == (unbound_owner, "main")
    for session_id in store.runs:
        assert owners[session_id][1] == "run"
    for session_id in store.chats:
        assert owners[session_id][1] == "chat"


def _listed(service: bots.BotService, store: Store) -> set[str]:
    return {
        row["session_id"] for bot in store.live for row in service.threads(bot["bot_id"])["threads"]
    }


def test_a_card_task_thread_is_a_chat_and_only_a_card_thread_member_is_a_run(
    service: bots.BotService,
) -> None:
    store = _store(service)
    owners = service.session_owners()
    listed = _listed(service, store)
    assert owners[store.card_task][1] == "chat"
    assert store.card_task in listed
    assert owners[store.card_member][1] == "run"
    assert store.card_member not in listed


def test_a_session_that_is_not_a_profile_session_is_a_run_and_not_a_thread(
    service: bots.BotService,
) -> None:
    store = _store(service)
    assert store.app_session in service.session_owners()
    assert service.session_owners()[store.app_session][1] == "run"
    assert store.app_session not in _listed(service, store)


def test_a_bots_own_chat_stays_its_main_when_another_bots_memory_names_it(
    service: bots.BotService,
) -> None:
    # The lower id would also win a plain order by Bot id, so only the main-first rule picks it.
    first = _bot(service, bot_id=str(UUID(int=1)))
    second = _bot(service, bot_id=str(UUID(int=2**127)))
    _bind_chat(service, first)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO session_bot_memory VALUES (?,?)",
            (first["chat_session_id"], second["bot_id"]),
        )
    assert service.session_owners()[first["chat_session_id"]] == (first["bot_id"], "main")


def _per_row_scans(
    service: bots.BotService, sql: str, params: tuple[Any, ...]
) -> tuple[list[str], list[str]]:
    """The plan's full scans whose nearest enclosing subquery is CORRELATED (read again for every
    outer row), and the member-list scans found under an uncorrelated LIST SUBQUERY.

    The scan under a correlated subquery is named by its alias (`SCAN r`), so the check looks at
    every scan rather than at the table's name."""
    with service.store._connection() as connection:
        plan = connection.execute("EXPLAIN QUERY PLAN " + sql, params).fetchall()
    parent = {row[0]: row[1] for row in plan}
    detail = {row[0]: row[3] for row in plan}
    per_row, once = [], []
    for node, text in detail.items():
        if not text.startswith("SCAN"):
            continue
        ancestor = parent[node]
        while ancestor in detail and "SUBQUERY" not in detail[ancestor]:
            ancestor = parent[ancestor]
        owner = detail.get(ancestor, "")
        if owner.startswith("CORRELATED"):
            per_row.append(text)
        elif owner.startswith("LIST SUBQUERY") and "bot_thread_sessions" in text:
            once.append(text)
    return per_row, once


def test_the_member_check_is_read_once_per_statement_and_not_per_owned_session(
    service: bots.BotService,
) -> None:
    for sql, params in (
        (bots._OWNERS_SQL, ()),
        (bots._THREADS_SQL, ("s", _id(), 1)),
    ):
        per_row, once = _per_row_scans(service, sql, params)
        assert per_row == []
        assert once, "the member list is no longer an uncorrelated list"
