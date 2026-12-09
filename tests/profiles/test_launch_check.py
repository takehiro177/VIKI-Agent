"""`launch_check` answers what `prepare` would for a Bot's fresh task chat, and writes nothing."""

from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest

from tests.profiles.test_bot_memory import bot
from tests.profiles.test_profile_connections import _pin
from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch import FIXTURE_VERSION, ident, ready
from tests.profiles.test_profile_launch import setup as setup
from viki_agent.profiles.profile_capabilities import ADAPTER_VERSION, baseline, evidence_version
from viki_agent.profiles.profile_launch import closest_model

TABLES = ("provider_catalogs", "sessions", "session_profile_bindings", "session_metadata", "drafts")


def counts(service: Any) -> dict[str, int]:
    with service.store._connection() as connection:
        return {
            table: connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            for table in TABLES
        }


def menu(service: Any, *values: str, version: str = FIXTURE_VERSION) -> None:
    """What an ordinary chat records: these model values under the version's label."""
    service.catalogs.observe(
        "claude",
        ADAPTER_VERSION,
        evidence_version(version),
        baseline(version, models_observed=True),
        [{"value": value, "label": value, "description": ""} for value in values],
    )


def revise(service: Any, pid: str, revision: int, **runtime: Any) -> None:
    raw = document()
    raw["runtime"].update(runtime)
    service.profiles.revise(pid, ident(), revision, raw)


def answer(code: str, field: str | None, reason: str | None, model=None, closest=None) -> dict:
    return {"code": code, "field": field, "reason": reason, "model": model, "closest": closest}


def checked(service: Any, owner: str) -> dict[str, str | None] | None:
    """`launch_check`, which must change nothing in the store."""
    before = counts(service)
    result = service.launch_check(owner)
    assert counts(service) == before
    return result


@pytest.mark.parametrize(
    ("pinned", "observed", "expected"),
    [
        ("opus[1m]", ["opus", "sonnet"], "opus"),
        ("claude-fable-5-1[1m]", ["claude-fable-5-1"], "claude-fable-5-1"),
        ("claude-opus-4-1-20250805", ["opus", "sonnet"], "opus"),
        ("opus", ["opus"], "opus"),
        ("claude-mystery-9", ["opus", "sonnet"], None),
        ("default", ["opus", "sonnet"], None),
        ("opus[1m", ["opus"], None),
        ("opus[1m]", [], None),
    ],
)
def test_closest_model_table(pinned: str, observed: list[str], expected: str | None) -> None:
    assert closest_model(pinned, observed) == expected


def test_a_launchable_bot_answers_none_as_prepare_does(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    assert checked(service, owner) is None
    assert service.prepare(pid, ident(), ident(), 1, wid, owner)["launchable"]


def test_a_pinned_model_the_menu_lacks_is_unlisted_with_its_closest(setup: Any) -> None:
    # Claude Code 2.1.332 lists opus but not opus[1m].
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    menu(service, "opus", "sonnet")
    revise(service, pid, 1, model="opus[1m]")
    assert checked(service, owner) == answer(
        "model_unlisted", "runtime.model", "model_unobserved", "opus[1m]", "opus"
    )
    prepared = service.prepare(pid, ident(), ident(), 2, wid, owner)
    assert prepared["blockers"] == ["runtime.model"] and not prepared["launchable"]


def test_an_unlisted_model_with_no_close_match_has_no_closest(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    menu(service, "opus", "sonnet")
    revise(service, pid, 1, model="claude-mystery-9")
    assert checked(service, owner) == answer(
        "model_unlisted", "runtime.model", "model_unobserved", "claude-mystery-9", None
    )


def test_a_long_unlisted_model_is_clipped_to_what_the_window_accepts(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    menu(service, "opus", "sonnet")
    long = "x" * 300
    revise(service, pid, 1, model=long)
    result = checked(service, owner)
    assert result is not None and result["code"] == "model_unlisted"
    assert result["model"] == long[:256]
    assert result["closest"] is None or len(result["closest"]) <= 256


def test_a_listed_pinned_model_is_launchable(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    menu(service, "opus", "sonnet")
    revise(service, pid, 1, model="opus")
    assert checked(service, owner) is None
    assert service.prepare(pid, ident(), ident(), 2, wid, owner)["launchable"]


def test_a_label_with_no_stored_menu_is_unread_and_stores_no_catalog(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    revise(service, pid, 1, model="opus")
    assert checked(service, owner) == answer(
        "models_unread", "runtime.model", "evidence_unavailable"
    )
    assert counts(service)["provider_catalogs"] == 0
    # prepare agrees, and stores the catalog the check only previewed.
    assert not service.prepare(pid, ident(), ident(), 2, wid, owner)["launchable"]
    assert counts(service)["provider_catalogs"] == 1


def test_a_provider_that_cannot_start_is_unavailable(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    service.readiness = lambda: replace(ready(FIXTURE_VERSION), can_start=False)
    assert checked(service, owner) == answer("provider_unavailable", None, "provider_unavailable")
    with pytest.raises(Exception, match="provider_unavailable"):
        service.prepare(pid, ident(), ident(), 1, wid, owner)


def test_denied_tools_block_with_the_field_and_its_reason(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    raw = document()
    raw["tools"]["denied"] = ["Bash"]
    service.profiles.revise(pid, ident(), 1, raw)
    prepared = service.prepare(pid, ident(), ident(), 2, wid, owner)
    row = next(field for field in prepared["fields"] if field["field"] == "tools.denied")
    assert prepared["blockers"] == ["tools.denied"]
    assert checked(service, owner) == answer("launch_blocked", "tools.denied", row["reason"])


def test_read_only_settings_block(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO settings (scope,version,revision,document,updated_at) "
            "VALUES ('app',2,1,?,'2026-01-01T00:00:00.000Z')",
            ('{"appearance.theme": "dark"}',),
        )
    assert checked(service, owner) == answer("launch_blocked", None, "settings_unavailable")
    with pytest.raises(Exception, match="settings_unavailable"):
        service.prepare(pid, ident(), ident(), 1, wid, owner)


def test_a_bot_of_another_vault_needs_a_restart(setup: Any) -> None:
    service, _state, _vault, pid, _wid = setup
    owner = bot(service, pid, ident())
    assert checked(service, owner) == answer("launch_blocked", None, "workspace_restart_required")


def test_an_archived_profile_blocks(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    service.profiles.archive(pid, ident(), 1, True)
    assert checked(service, owner) == answer("launch_blocked", None, "profile_archived")


@pytest.mark.parametrize("bot_id", [None, "not-an-id"])
def test_an_unknown_or_malformed_bot_blocks(setup: Any, bot_id: str | None) -> None:
    service, _state, _vault, _pid, _wid = setup
    reason = "invalid_id" if bot_id else "not_found"
    assert checked(service, bot_id or ident()) == answer("launch_blocked", None, reason)


def test_a_pinned_connection_matches_prepare(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)
    _pin(service, pid)
    assert checked(service, owner) is None
    assert service.prepare(pid, ident(), ident(), 2, wid, owner)["launchable"]
    revise(service, pid, 2, model=f"viki-llm/{ident()}/gone")
    result = checked(service, owner)
    assert result is not None and result["code"] == "launch_blocked"
    prepared = service.prepare(pid, ident(), ident(), 3, wid, owner)
    assert prepared["blockers"] == [result["field"]] and not prepared["launchable"]


def test_preview_returns_what_observe_stores_without_storing(setup: Any) -> None:
    service, _state, _vault, _pid, _wid = setup
    rows = baseline(FIXTURE_VERSION, models_observed=True)
    models = [{"value": "opus", "label": "opus", "description": ""}]
    args = ("claude", ADAPTER_VERSION, FIXTURE_VERSION, rows, models)
    previewed = service.catalogs.preview(*args)
    assert counts(service)["provider_catalogs"] == 0
    observed = service.catalogs.observe(*args)
    assert (previewed["catalog_key"], previewed["models"]) == (
        observed["catalog_key"],
        observed["models"],
    )
    assert service.catalogs.get(observed["catalog_key"]) == observed


def test_a_failure_that_is_not_a_refusal_propagates(setup: Any) -> None:
    service, _state, _vault, pid, wid = setup
    owner = bot(service, pid, wid)

    def broken() -> None:
        raise RuntimeError("probe failed")

    service.readiness = broken
    with pytest.raises(RuntimeError, match="probe failed"):
        service.launch_check(owner)
