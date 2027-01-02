"""A Reset may clear chat preferences without removing the owner's limits."""

import json
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_settings import CID_A, CID_B, CID_C, _service, _store
from viki_agent.app import settings
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.state import Prefs
from viki_agent.storage import SessionStore, StateError

EXPECTED = frozenset(
    {
        *(record.defaults.mode for record in PROVIDERS),
        *(key for record in PROVIDERS if (key := record.defaults.unchecked) is not None),
        "chat.worker_mode",
        "privacy.hide_previews",
        "chat.other_sign_in",
        "chat.claude_accounts",
        "chat.claude_account_picks",
        "workbench.worktree_cleanup",
        "decision.never_send",
        "decision.send_level",
        "decision.daily_cap_usd",
        "decision.plan_brake",
        "decision.ideas",
        "decision.learning",
        "decision.team.handoffs",
        "routines.paused",
        "bots.manual_vaults",
        "bots.mcp_off",
        "bots.agents",
        "bots.agent_models",
        "bots.max_tasks",
        "bots.daily_runs",
        "bots.auto_reflect",
        "bots.auto_dream",
        "bots.auto_projects",
        "chat.worker_agent",
    }
) | frozenset(
    k
    for k in settings.KEYS
    if k.startswith(("decision.grant.", "decision.limit.", "decision.watch."))
)


def _seed(store: SessionStore, document: str, version: int = 1) -> None:
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO settings (scope,version,revision,document,updated_at) "
            "VALUES ('app',?,1,?,?)",
            (version, document, "2026-01-01T00:00:00.000Z"),
        )


def test_reset_keeps_only_the_stored_limits_and_removes_connections(tmp_path: Path) -> None:
    store = _store(tmp_path)
    kept = {key: settings.KEYS[key].default for key in EXPECTED}
    kept.update(
        {
            "chat.codex_mode": "ask",
            "chat.copilot_mode": "accept_edits",
            "chat.copilot_unchecked": True,
            "routines.paused": True,
            "bots.manual_vaults": json.dumps([CID_B]),
            "decision.never_send": '["#private"]',
            "privacy.hide_previews": True,
            "chat.other_sign_in": False,
            "chat.claude_account_picks": json.dumps({f"bot:{CID_B}": "default"}),
            "workbench.worktree_cleanup": False,
            "bots.agents": json.dumps({CID_B: "codex"}),
            "chat.worker_agent": "codex",
            "decision.watch.chats": False,
        }
    )
    _seed(
        store,
        json.dumps(
            {
                **kept,
                "chat.llm_connections": "synthetic unreadable bundle",
                "appearance.theme": "dark",
                "identity.assistant_name": "other",
            }
        ),
    )
    service = _service(store)
    after = service.reset(CID_A).document
    assert after.values == kept
    assert service.chat_mode("codex") == "ask"
    assert service.chat_mode("copilot") == "accept_edits"
    assert service.flag("chat.copilot_unchecked") is True
    assert service.flag("workbench.worktree_cleanup") is False
    assert service.claude_account_picks() == {f"bot:{CID_B}": "default"}
    assert service.reset(CID_A).document == after
    assert service.reset(CID_C).document == after
    assert settings.SAFETY_KEYS == EXPECTED and settings.KEYS.keys() >= EXPECTED


def test_reset_keeps_both_choices_from_an_old_document(tmp_path: Path) -> None:
    store = _store(tmp_path)
    pick = {"model": "example", "effort": "high"}
    _seed(
        store,
        json.dumps(
            {
                "bots.codex": json.dumps([CID_A]),
                "bots.codex_models": json.dumps({CID_A: pick}),
            }
        ),
    )
    after = _service(store).reset(CID_B)
    assert after.document.revision == 2
    assert settings.bot_agents(after.effective["bots.agents"]) == {CID_A: "codex"}
    assert settings.bot_agent_models(after.effective["bots.agent_models"]) == {
        CID_A: {"codex": pick}
    }
    row = store.get_settings()
    assert row is not None and json.loads(row["document"]) == after.document.values


def test_a_store_busy_after_the_commit_does_not_lose_the_new_chat_defaults(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = _store(tmp_path)
    seen: list[str | None] = []
    service = settings.SettingsService(
        store, provider_defaults=Prefs, on_chat_defaults=lambda prefs: seen.append(prefs.model)
    )

    def busy() -> object:
        raise StateError("busy")

    write = store.update_settings

    def then_busy(*args: Any) -> Any:
        written = write(*args)
        monkeypatch.setattr(store, "get_settings", busy)
        return written

    monkeypatch.setattr(store, "update_settings", then_busy)
    saved, _replayed = service.patch(CID_A, 0, {"chat.default_model": "sonnet"})
    assert saved.effective["chat.default_model"] == "sonnet" and seen == ["sonnet"]
    service.reset(CID_B)
    assert seen == ["sonnet", None]


@pytest.mark.parametrize("entry", ["none", "other", "selected", "unreadable"])
def test_forgetting_a_bot_ignores_only_unrelated_newer_settings(tmp_path: Path, entry: str) -> None:
    store = _store(tmp_path)
    keys = (
        {}
        if entry == "none"
        else {"bots.agents": json.dumps({CID_A if entry == "selected" else CID_B: "codex"})}
    )
    _seed(
        store,
        "not json" if entry == "unreadable" else json.dumps(keys),
        settings.SETTINGS_VERSION + 1,
    )
    before = store.get_settings()
    with store._connection(write=True) as connection:
        if entry in {"unreadable", "selected"}:
            with pytest.raises(settings.SettingsError) as caught:
                settings.forget_bot_agents(connection, {CID_A}, "2026-01-01T01:00:00.000Z")
            assert caught.value.code == "read_only"
        else:
            settings.forget_bot_agents(connection, {CID_A}, "2026-01-01T01:00:00.000Z")
    assert store.get_settings() == before
