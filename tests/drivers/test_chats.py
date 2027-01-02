"""Provider reads use synthetic histories and the app's own binding store."""

from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest

from viki_agent.catalog import Catalog, HistoryPage
from viki_agent.conversations.chat_reader import ChatReader
from viki_agent.conversations.codex import CodexConversations
from viki_agent.conversations.continuation import MAX_QUOTE_BYTES
from viki_agent.conversations.inventory_api import SkillQuery
from viki_agent.domain import CanonicalRoot
from viki_agent.drivers.base import SessionTargetUnavailable, StartError
from viki_agent.drivers.claude.chats import ClaudeChats
from viki_agent.drivers.codex import chats as codex
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.own_chats import OwnServices
from viki_agent.events import SessionRow, SessionsResult, UserMessage
from viki_agent.server import _joined
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore, StateError

SCOPE = "a" * 64
SINCE = "2026-01-01T00:00:00Z"
ROW = SessionRow(
    session_id="shared",
    title="Original",
    first_prompt="",
    entrypoint="cli",
    modified=SINCE,
    cli_version="",
    other=False,
)


def CodexChats(store: SessionStore, history: CodexConversations, scope: str) -> codex.CodexChats:
    """Build the adapter for reads with a real store and stand-ins for launch services."""
    manager = Mock()
    manager.app_state.store = store
    services = OwnServices(
        manager=manager,
        scope=scope,
        data_dir=Path("."),
        login=Mock(),
        workspaces=Mock(),
        settings=None,
        launch_root=Mock(),
        roots=lambda: None,
        projects=lambda: None,
        workers=lambda: Mock(),
        profiles=lambda: None,
    )
    return codex.CodexChats(history, services)


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


async def test_the_shared_chats_follow_the_record(store: SessionStore) -> None:
    record = replace(
        CODEX,
        name="Example",
        modes={"ask": "ask", "auto_review": "auto"},
        defaults=replace(CODEX.defaults, mode_unset="ask", mode_unread="auto_review"),
        worker_modes={"ask": "ask"},
    )
    parent, worker = str(uuid4()), str(uuid4())
    stamp = "2026-01-01T00:00:00.000Z"
    binding = store.create_provider_session("codex", parent, SCOPE, None, stamp, mode="full_access")
    with patch.object(codex, "CODEX", record), patch.object(codex, "open_codex") as opened:
        chats = CodexChats(store, Mock(), SCOPE)
        chats.attach_row({**binding, "rooted": True})
        assert opened.call_args.kwargs["mode"] == "auto_review"
        with pytest.raises(StartError) as refused:
            await opened.call_args.kwargs["root"](parent)
        assert refused.value.message == "Example needs this chat's trusted project or worktree."

        store.create_provider_session("codex", worker, SCOPE, None, stamp, mode="auto_review")
        with store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO worker_chats (session_id,parent_session,vault_id,created_at,role) "
                "VALUES (?,?,?,?,'work')",
                (worker, parent, str(uuid4()), stamp),
            )
        with pytest.raises(SessionTargetUnavailable):
            chats.attach(worker)
        opened.assert_called_once()


def test_review_workers_use_only_the_reader_mode(store: SessionStore) -> None:
    record = replace(CODEX, modes={**CODEX.modes, "inspect": "read"}, reader_mode="inspect")
    sid, stamp = str(uuid4()), "2026-01-01T00:00:00.000Z"
    store.create_provider_session(record.id, sid, SCOPE, None, stamp, mode="inspect")
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO worker_chats (session_id,parent_session,vault_id,created_at,role) "
            "VALUES (?,?,?,?,'review')",
            (sid, str(uuid4()), str(uuid4()), stamp),
        )
    with patch.object(codex, "CODEX", record), patch.object(codex, "open_codex") as opened:
        chats = CodexChats(store, Mock(), SCOPE)
        chats.attach(sid)
        assert opened.call_args.kwargs["reader"] is True
        assert opened.call_args.kwargs["mode"] == "inspect"
        store.save_provider_mode(record.id, sid, "ask")
        with pytest.raises(SessionTargetUnavailable):
            chats.attach(sid)
        opened.assert_called_once()


def test_a_chat_is_found_only_for_its_own_agent(store: SessionStore) -> None:
    binding = store.create_provider_session(
        "codex", "stored", SCOPE, "example", SINCE, mode="ask", effort="high"
    )
    assert binding["provider"] == "codex"
    assert store.provider_session("stored") == store.provider_session("stored", "codex") == binding
    assert store.provider_session("stored", "claude") is None
    for operation in (
        lambda: store.provider_preferences("claude", "stored"),
        lambda: store.save_provider_preferences("claude", "stored", "other", "low"),
        lambda: store.save_provider_mode("claude", "stored", "plan"),
        lambda: store.bind_provider_thread("claude", "stored", "wrong"),
    ):
        with pytest.raises(StateError) as failure:
            operation()
        assert failure.value.code == "conflict"
    assert store.get("stored") == {"mode": "ask", "model": "example", "effort": "codex:high"}
    assert store.provider_preferences("codex", "stored") == ("example", "high")
    assert store.provider_session("stored") == binding
    store.bind_provider_thread("codex", "stored", "thread")
    assert store.provider_sessions("claude", SCOPE, 1) == []
    assert store.provider_sessions("codex", SCOPE, 1) == [{**binding, "thread_id": "thread"}]


async def test_window_page_stops_at_the_start_of_this_launch(store: SessionStore) -> None:
    catalog = Mock(spec=Catalog)
    history = Mock(spec=CodexConversations)
    chat = Mock(
        session_id="chat", history_source="parent", since=SINCE, native_id="thread", generation="g"
    )
    claude = ClaudeChats(
        Mock(),
        catalog,
        Mock(),
        accounts=None,
        workspaces=None,
        inspector=lambda: None,
        personal=lambda: None,
    )
    await claude.page(chat, "cursor")
    catalog.history.assert_called_once_with("parent", before_uuid="cursor", until=SINCE)
    await CodexChats(store, history, SCOPE).page(chat, "cursor")
    history.page.assert_awaited_once_with("chat", "thread", "g", before_uuid="cursor", until=SINCE)


async def test_whole_stops_at_the_cumulative_quote_byte_budget(store: SessionStore) -> None:
    history = Mock(spec=CodexConversations)
    chats = CodexChats(store, history, SCOPE)
    chat = Mock(provider="codex", session_id="chat", native_id="thread")
    await ChatReader(lambda _: chats)._stored(chat, 7.5)
    history.whole_history.assert_awaited_once()
    session_id, thread, enough, seconds = history.whole_history.await_args.args
    assert (session_id, thread, seconds) == ("chat", "thread", 7.5)
    assert not enough([UserMessage(text="x" * MAX_QUOTE_BYTES)])
    assert enough([UserMessage(text="y")])


def test_joined_replaces_a_shared_id_and_keeps_the_first_failure() -> None:
    other = replace(ROW, session_id="other")
    newer = replace(ROW, provider="codex", title="Replacement", modified="2026-02-01")
    listing = SessionsResult(
        sessions=[ROW, other], state="partial", reason="time_budget", omitted=3
    )
    more = SessionsResult(sessions=[newer], state="error", reason="read_failed")
    assert _joined(listing, more) == replace(listing, sessions=[newer, other])


async def test_worker_last_page_refuses_another_scope(store: SessionStore) -> None:
    store.create_provider_session("codex", "worker", SCOPE, None, SINCE, mode="full_access")
    store.bind_provider_thread("codex", "worker", "thread")
    history = Mock(spec=CodexConversations)
    assert store.provider_of("worker") == "codex"
    assert store.provider_of("unknown") is None
    assert await CodexChats(store, history, "b" * 64).last_page("worker") == HistoryPage(
        [], None, "unreadable"
    )
    history.page.assert_not_awaited()
    await CodexChats(store, history, SCOPE).last_page("worker")
    history.page.assert_awaited_once_with(
        "worker", "thread", "worker", before_uuid=None, until=None
    )


async def test_rows_report_the_cut_after_4096_bindings(store: SessionStore) -> None:
    # Seed the real query in one transaction instead of 8,194 separate commits.
    ids = [f"{n:04}" for n in range(4097)]
    with store._connection(write=True) as connection:
        connection.executemany(
            "INSERT INTO sessions(session_id, mode, effort) VALUES (?, 'ask', '')",
            [(sid,) for sid in ids],
        )
        connection.executemany(
            "INSERT INTO provider_sessions "
            "(session_id, provider, scope, rooted, created_at, thread_id) "
            "VALUES (?, 'codex', ?, 0, ?, ?)",
            [(sid, SCOPE, sid, sid) for sid in ids],
        )
    history = Mock(spec=CodexConversations)
    history.listing.return_value = [replace(ROW, provider="codex", session_id=ids[-1])]
    result = await CodexChats(store, history, SCOPE).rows()
    history.listing.assert_awaited_once()
    assert [row["session_id"] for row in history.listing.await_args.args[0]] == ids[:0:-1]
    assert result == SessionsResult(
        sessions=history.listing.return_value, state="partial", reason="scan_budget", omitted=1
    )


async def test_whole_without_a_thread_never_asks_codex(store: SessionStore) -> None:
    history = Mock(spec=CodexConversations)
    chat = Mock(native_id=None)
    page = await CodexChats(store, history, SCOPE).whole(chat, lambda _: False, 7.5)
    assert page == HistoryPage([], None, "missing")
    history.whole_history.assert_not_awaited()


async def test_stored_codex_preview_requires_matching_rooted(store: SessionStore) -> None:
    history = Mock(spec=CodexConversations)
    binding = store.create_provider_session(
        "codex", "stored", SCOPE, None, SINCE, mode="full_access"
    )
    assert not binding["rooted"]
    chats = CodexChats(store, history, SCOPE)
    query = SkillQuery("codex", None, None)
    folder = CanonicalRoot("project", "project", "1:2", False)
    assert await chats.skills("stored", query, folder, rooted=True, chat=None) is None
    history.preview_skills.assert_not_awaited()
    await chats.skills("stored", query, folder, rooted=False, chat=None)
    history.preview_skills.assert_awaited_once_with(Path(folder.display))
