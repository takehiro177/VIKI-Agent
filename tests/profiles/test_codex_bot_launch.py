"""Bot chat agent choice belongs to the new session, independent of Claude launch settings."""

from __future__ import annotations

import json
from dataclasses import replace

import pytest

from tests.messaging.test_bot_thread_groups import group
from tests.profiles.test_bot_code_preview import Bot
from tests.profiles.test_bot_code_preview import granted as granted
from tests.profiles.test_bot_code_preview import rig as rig
from tests.profiles.test_bot_code_preview import setup as setup
from tests.profiles.test_profile_connection_launch import claim, restart
from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch import _server, ident, native_started, with_servers
from tests.profiles.test_profile_launch_auto import settings
from tests.profiles.test_profile_launch_auto_vault import claim_plain
from viki_agent.messaging import card_runs
from viki_agent.messaging.bot_threads import BotThreadService
from viki_agent.profiles.service import ProfileError
from viki_agent.session import now_iso
from viki_agent.state import CODEX_BOT_PREFS, Prefs
from viki_agent.storage import StateError


@pytest.fixture
def selected(granted: Bot) -> Bot:
    settings(granted, **{"bots.codex": json.dumps([granted.bot_id])})
    return granted


def test_codex_chat_uses_full_access_and_pinned_prompt(
    selected: Bot, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = selected.service
    sid = selected.chat
    settings(selected, **{"chat.codex_mode": "ask"})
    profile = with_servers(_server())
    profile["identity"]["name"] = "Chief"
    profile["runtime"].update(model="viki-llm/" + ident(), permission_mode="plan")
    service.profiles.revise(selected.pid, ident(), 1, profile)
    service.bind_mcp_directory(selected.tmp_path / "mcp")
    service.bind_recall(lambda *_: pytest.fail("Vault file used in developer instructions"))
    monkeypatch.setattr(service, "readiness", lambda: pytest.fail("Claude readiness"))
    monkeypatch.setattr(service.connections, "resolve", lambda _: pytest.fail("Claude route"))
    assert service.launch_check(selected.bot_id) is None
    command = ident()
    preview = service.prepare(
        selected.pid, command, sid, 2, selected.wid, selected.bot_id, launch_origin="interactive"
    )
    assert preview["launchable"] and preview["runtime"] == "codex"
    assert preview["prefs"] == {"mode": "full_access", "effort": "default", "model": None}
    assert preview["draft"]["text"] == ""
    assert preview["bot_memory"]["bot_id"] == selected.bot_id
    assert preview["mcp_config"] is None and service.mcp_config_path(sid) is None
    assert not service.app_server_names(sid) and service.bot_memory_settings_path(sid) is None
    assert service.store.codex_preferences(sid) == (None, None)
    assert service.store.session_origin(sid) == "profile"
    record = service.store.codex_session(sid)
    assert record and record["scope"] == service.scope and not record["rooted"]
    assert record["thread_id"] is None
    service.validate_launch(sid, CODEX_BOT_PREFS)
    service.native_initialized(sid)
    assert native_started(selected.state, sid) == 0
    service.store.bind_codex_thread(sid, ident())
    assert native_started(selected.state, sid) == 1
    service.profiles.revise(selected.pid, ident(), 2, {**document(), "instructions": "New text"})
    prompt = service.bot_system_prompt(sid)
    assert prompt and profile["instructions"] in prompt and "New text" not in prompt
    assert "powered by Codex" in prompt and "Claude Code" not in prompt
    assert service.prepare(
        selected.pid, command, sid, 2, selected.wid, selected.bot_id, launch_origin="interactive"
    ) == {**preview, "started": True}


def test_switching_agent_only_affects_new_bot_chats(granted: Bot) -> None:
    old = granted.prepare(granted.chat)
    settings(granted, **{"bots.codex": json.dumps([granted.bot_id])})
    codex = granted.prepare()
    assert granted.review(old)["runtime"] == "claude"
    assert granted.service.store.codex_session(old) is None
    settings(granted, **{"bots.codex": "[]"})
    assert granted.review(granted.prepare())["runtime"] == "claude"
    service = restart(granted.service, granted.vault)
    assert service.inspect_session(codex)["runtime"] == "codex"
    service.validate_launch(codex, CODEX_BOT_PREFS)
    service.reopenable(codex, False)
    with pytest.raises(ProfileError, match="session_exists"):
        service.reopenable(codex, True)
    service.store.bind_codex_thread(codex, ident())
    service.reopenable(codex, False)
    service.validate_launch(codex, CODEX_BOT_PREFS)
    granted.sql("UPDATE codex_sessions SET thread_id=NULL WHERE session_id=?", codex)
    with pytest.raises(ProfileError, match="transcript_missing"):
        service.reopenable(codex, False)


@pytest.mark.parametrize("policy", ["protected", "existing_readonly"])
def test_codex_bot_permissions_are_independent_of_vault_write_policy(
    selected: Bot, policy: str
) -> None:
    selected.sql("UPDATE workspaces SET policy=? WHERE workspace_id=?", policy, selected.wid)
    sid = selected.prepare()
    preview = selected.review(sid)
    assert preview["policy"] == policy and preview["prefs"]["mode"] == "full_access"
    assert preview["launchable"]
    selected.sql("UPDATE workspaces SET policy='ordinary' WHERE workspace_id=?", selected.wid)
    with pytest.raises(ProfileError, match="launch_changed"):
        selected.service.validate_launch(sid, CODEX_BOT_PREFS)


def test_selection_does_not_change_profile_chats_routines_or_card_runs(selected: Bot) -> None:
    service = selected.service
    profile = service.prepare(selected.pid, ident(), ident(), 1, selected.wid)
    assert profile["runtime"] == "claude"
    _, attempt = claim(service, selected.pid, selected.wid)
    routine = selected.prepare(attempt.session_id, origin="routine")
    card = selected.prepare(claim_plain(selected, "task"))
    for sid in (routine, card):
        assert selected.review(sid)["runtime"] == "claude"
        assert service.store.codex_session(sid) is None
    assert selected.review(card)["prefs"]["mode"] == "auto"
    profile_with_pin = document()
    profile_with_pin["runtime"]["model"] = "unknown-model"
    service.profiles.revise(selected.pid, ident(), 1, profile_with_pin)
    assert service.launch_check(selected.bot_id) is None
    refusal = service.launch_check(selected.bot_id, card=True)
    assert refusal and refusal["field"] == "runtime.model"


@pytest.mark.parametrize("kind", ["task", "thread"])
def test_a_later_card_link_preserves_the_chat_and_its_full_access_policy(
    selected: Bot, kind: str
) -> None:
    service = selected.service
    sid = selected.prepare()
    thread_id = None
    if kind == "thread":
        thread_id = ident()
        thread = group({"bot_id": selected.bot_id, "profile_id": selected.pid})
        thread["members"][0]["session_id"] = sid
        BotThreadService(service.store, service.workspaces).save(selected.wid, thread_id, 0, thread)
    with service.store._connection(write=True) as connection:
        card_runs.bind_run(
            connection,
            bot_id=selected.bot_id,
            session_id=sid,
            ref="kanban/card.md",
            kind=kind,
            thread_id=thread_id,
            now=now_iso(),
        )
    preview = selected.review(sid)
    assert preview["runtime"] == "codex" and preview["prefs"]["mode"] == "full_access"
    service.validate_launch(sid, CODEX_BOT_PREFS)
    selected.copy(sid)
    with pytest.raises(ProfileError, match="launch_changed"):
        service.validate_launch(sid, CODEX_BOT_PREFS)


def test_codex_preparation_preserves_shared_profile_restrictions(selected: Bot) -> None:
    service = selected.service
    profile = document()
    profile["workspace"]["allowed_workspace_ids"] = [ident()]
    profile["tools"]["denied"] = ["Bash"]
    service.profiles.revise(selected.pid, ident(), 1, profile)
    preview = service.prepare(
        selected.pid,
        ident(),
        selected.chat,
        2,
        selected.wid,
        selected.bot_id,
        launch_origin="interactive",
    )
    assert not preview["launchable"]
    assert preview["blockers"] == ["workspace.allowed_workspace_ids", "tools.denied"]
    block = service.launch_check(selected.bot_id)
    assert block and block["reason"] == "workspace_not_allowed"
    assert service.store.session_origin(selected.chat) is None


def test_codex_bot_permissions_follow_each_chat_across_restarts(selected: Bot) -> None:
    sid = selected.prepare()
    service = selected.service
    thread_id = ident()
    service.store.bind_codex_thread(sid, thread_id)
    previous = CODEX_BOT_PREFS
    for mode in ("ask", "auto_review", "full_access"):
        service.store.save_codex_mode(sid, mode)
        service = restart(service, selected.vault)
        preview = service.inspect_session(sid)
        assert preview["launchable"] and preview["prefs"]["mode"] == mode
        with pytest.raises(ProfileError, match="launch_changed"):
            service.validate_launch(sid, previous)
        previous = replace(CODEX_BOT_PREFS, mode=mode)
        service.validate_launch(sid, previous)
        service.native_initialized(sid)
        binding = service.store.codex_session(sid)
        assert binding and binding["thread_id"] == thread_id
        assert selected.review(selected.prepare())["prefs"]["mode"] == "full_access"


@pytest.mark.parametrize("change", ["mode='auto'", "model='other'", "effort='codex:high'"])
def test_codex_bot_refuses_unknown_permissions_and_profile_drift(
    selected: Bot, change: str
) -> None:
    sid = selected.prepare()
    selected.sql(f"UPDATE sessions SET {change} WHERE session_id=?", sid)
    assert not selected.review(sid)["launchable"]
    with pytest.raises(ProfileError, match="launch_changed"):
        selected.service.native_initialized(sid)


def test_codex_must_keep_its_owner_policy_scope_and_prefs(selected: Bot) -> None:
    sid = selected.prepare()
    service = selected.service
    with pytest.raises(ProfileError, match="launch_changed"):
        service.validate_launch(sid, Prefs())
    selected.sql("UPDATE codex_sessions SET scope=? WHERE session_id=?", "a" * 64, sid)
    with pytest.raises(ProfileError, match="launch_changed"):
        service.validate_launch(sid, CODEX_BOT_PREFS)
    selected.sql("UPDATE codex_sessions SET scope=? WHERE session_id=?", service.scope, sid)
    selected.sql("DELETE FROM bots WHERE bot_id=?", selected.bot_id)
    with pytest.raises(ProfileError, match="launch_changed"):
        service.native_initialized(sid)


def test_codex_and_profile_rows_commit_atomically(selected: Bot) -> None:
    # Collide on the title row, after both bindings have been inserted.
    selected.sql(
        "INSERT INTO session_metadata(scope,session_id,revision,title,pinned,archived) "
        "VALUES (?,?,1,'old',0,0)",
        selected.service.scope,
        selected.chat,
    )
    with pytest.raises(StateError):
        selected.prepare(selected.chat)
    assert selected.service.store.codex_session(selected.chat) is None
    assert selected.service.store.session_origin(selected.chat) is None
