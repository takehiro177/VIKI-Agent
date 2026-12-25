"""A Reset may clear chat preferences without removing the owner's limits."""

import json
from pathlib import Path

import pytest

from tests.app.test_settings import CID_A, CID_B, CID_C, _service, _store
from viki_agent.app import settings
from viki_agent.storage import SessionStore

EXPECTED = frozenset(
    {
        "chat.default_mode",
        "chat.codex_mode",
        "chat.worker_mode",
        "privacy.hide_previews",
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
        "bots.max_tasks",
        "bots.daily_runs",
        "bots.auto_reflect",
        "bots.auto_dream",
        "bots.auto_projects",
    }
) | frozenset(k for k in settings.KEYS if k.startswith(("decision.grant.", "decision.limit.")))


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
            "routines.paused": True,
            "bots.manual_vaults": json.dumps([CID_B]),
            "decision.never_send": '["#private"]',
            "privacy.hide_previews": True,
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
    assert service.codex_mode() == "ask"
    assert service.reset(CID_A).document == after
    assert service.reset(CID_C).document == after
    assert settings.SAFETY_KEYS == EXPECTED and settings.KEYS.keys() >= EXPECTED


@pytest.mark.parametrize("entry", ["none", "other", "selected", "unreadable"])
def test_forgetting_a_bot_ignores_only_unrelated_newer_settings(tmp_path: Path, entry: str) -> None:
    store = _store(tmp_path)
    keys = (
        {}
        if entry == "none"
        else {"bots.codex": json.dumps([CID_A if entry == "selected" else CID_B])}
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
                settings.forget_codex_bots(connection, {CID_A}, "2026-01-01T01:00:00.000Z")
            assert caught.value.code == "read_only"
        else:
            settings.forget_codex_bots(connection, {CID_A}, "2026-01-01T01:00:00.000Z")
    assert store.get_settings() == before
