"""Several Claude accounts: the `chat.claude_accounts` and `chat.claude_account_picks` settings,
`accounts.ClaudeAccounts`' resolution order, and each account folder as a protected location
that exports label on their own."""

from __future__ import annotations

import json
import logging
import uuid
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from tests.test_main import (  # noqa: F401 - the autouse fixtures guard every main() call here
    _cfg,
    _preserve_os_environ,
    _private_instance_names,
    _reaching_the_server,
    alerts,
    nofile_raises,
)
from viki_agent import __main__ as launcher
from viki_agent.accounts import MSG_ACCOUNT_GONE, ClaudeAccounts
from viki_agent.app import diagnostics
from viki_agent.app.imports import ImportService
from viki_agent.app.settings import (
    KEYS,
    SettingsError,
    SettingsService,
    stored_claude_accounts,
)
from viki_agent.drivers.base import StartError
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore
from viki_agent.workspaces import WorkspaceError, WorkspaceService, canonical_root

ACCOUNTS = "chat.claude_accounts"
PICKS = "chat.claude_account_picks"
WORK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
SIDE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
GONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
BOT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
FOLDER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"


def ident() -> str:
    return str(uuid.uuid4())


def _store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


def _service(store: SessionStore) -> SettingsService:
    return SettingsService(store, provider_defaults=Prefs, on_chat_defaults=lambda _prefs: None)


def _entry(account_id: str, folder: Path | str, label: str = "Work") -> dict[str, str]:
    return {"id": account_id, "label": label, "folder": str(folder)}


def _refused(service: SettingsService, key: str, value: object) -> str:
    with pytest.raises(SettingsError) as failure:
        service.patch(ident(), service.read().document.revision, {key: value})
    return failure.value.fields[key]


# --- settings ------------------------------------------------------------------------------------


def test_both_keys_are_personal_and_apply_as_their_readers_read_them() -> None:
    accounts, picks = KEYS[ACCOUNTS], KEYS[PICKS]
    assert (accounts.kind, accounts.default, accounts.applies, accounts.personal) == (
        "string",
        "[]",
        "next_launch",
        True,
    )
    assert (picks.kind, picks.default, picks.applies, picks.personal) == (
        "string",
        "{}",
        "now",
        True,
    )


def test_an_accounts_list_round_trips_in_its_order(tmp_path: Path) -> None:
    store = _store(tmp_path)
    service = _service(store)
    entries = [_entry(WORK, tmp_path / "claude-work", "Work"), _entry(SIDE, tmp_path / "side", "Ö")]
    service.patch(ident(), 0, {ACCOUNTS: json.dumps(entries, separators=(", ", ": "))})
    stored = service.read().effective[ACCOUNTS]
    assert isinstance(stored, str) and json.loads(stored) == entries
    assert stored == json.dumps(entries, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    assert stored_claude_accounts(store) == entries


@pytest.mark.parametrize(
    ("value", "code"),
    [
        pytest.param([_entry(WORK, "claude-work")], "not_allowed", id="relative-folder"),
        pytest.param([_entry(WORK, "/a"), _entry(WORK, "/b")], "not_allowed", id="duplicate-id"),
        pytest.param([_entry(ident(), f"/a{n}") for n in range(9)], "not_allowed", id="nine"),
        pytest.param([_entry(WORK, "/a", "x" * 41)], "too_long", id="long-label"),
        pytest.param([_entry(WORK, "/a", "")], "too_long", id="empty-label"),
        pytest.param([_entry(WORK, "/" + "a" * 512)], "too_long", id="long-folder"),
        pytest.param([_entry(WORK, "/a", "a\u0007b")], "control_characters", id="control"),
        pytest.param([_entry(WORK.upper(), "/a")], "not_allowed", id="id-not-canonical"),
        pytest.param([{**_entry(WORK, "/a"), "colour": "red"}], "not_allowed", id="extra-key"),
        pytest.param([{"id": WORK, "label": "Work", "folder": 3}], "invalid_type", id="number"),
        pytest.param({"id": WORK}, "not_allowed", id="not-a-list"),
    ],
)
def test_an_invalid_accounts_list_is_refused_with_a_field_code(
    tmp_path: Path, value: object, code: str
) -> None:
    if isinstance(value, list):
        # An absolute folder on this OS: a drive on Windows, the root elsewhere.
        anchor = str(Path(tmp_path.anchor))
        for entry in cast(list[dict[str, Any]], value):
            if isinstance(entry.get("folder"), str) and entry["folder"].startswith("/"):
                entry["folder"] = anchor + entry["folder"][1:]
    service = _service(_store(tmp_path))
    assert _refused(service, ACCOUNTS, json.dumps(value)) == code
    assert service.read().document.revision == 0


def test_picks_round_trip_and_refuse_a_bad_key_or_value(tmp_path: Path) -> None:
    store = _store(tmp_path)
    service = _service(store)
    picks = {f"bot:{BOT}": WORK, f"workspace:{FOLDER}": "default"}
    service.patch(ident(), 0, {PICKS: json.dumps(picks)})
    assert service.claude_account_picks() == picks
    for bad in (
        {f"folder:{FOLDER}": WORK},
        {f"bot:{BOT.upper()}": WORK},
        {f"bot:{BOT}": "Default"},
        {f"bot:{BOT}": 3},
        {f"bot:{ident()}": WORK for _ in range(129)},  # within the length cap, past the count
        [WORK],
    ):
        text = json.dumps(bad, separators=(",", ":"))
        assert _refused(service, PICKS, text) == "not_allowed", bad
    assert service.claude_account_picks() == picks


def test_unset_or_unreadable_values_read_as_none(tmp_path: Path) -> None:
    store = _store(tmp_path)
    assert stored_claude_accounts(store) == [] and _service(store).claude_account_picks() == {}


def test_a_settings_import_skips_both_keys(tmp_path: Path) -> None:
    """They name this machine's folders and decide which account bills a chat: an import file,
    even this app's own export with Identity, shows each as a row that cannot be applied."""
    service = _service(_store(tmp_path))
    imports = ImportService(
        settings_specs=KEYS, current_settings=service.import_snapshot, patch=service.patch
    )
    accounts = json.dumps([_entry(WORK, Path(tmp_path.anchor) / "claude-work")])
    document = {
        "viki_export": {"kind": "settings", "format_version": 1},
        "settings": {
            "values": {ACCOUNTS: accounts, PICKS: json.dumps({f"bot:{BOT}": WORK})},
        },
    }
    preview = imports.preview("settings", json.dumps(document))
    assert {change.key: change.action for change in preview.changes} == {
        ACCOUNTS: "invalid_value",
        PICKS: "invalid_value",
    }


# --- resolution ----------------------------------------------------------------------------------


def test_entries_that_name_no_usable_folder_are_dropped_with_one_pathless_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    default, work, side = tmp_path / "home", tmp_path / "claude-work", tmp_path / "side"
    afile = tmp_path / "a-file"
    afile.write_text("x", encoding="utf-8")
    caplog.set_level(logging.WARNING)
    accounts = ClaudeAccounts(
        default,
        [
            _entry(WORK, work),
            _entry(ident(), "relative"),
            _entry(ident(), afile),
            _entry(ident(), default),
            _entry(ident(), work),  # the same folder again
            _entry(SIDE, side),
        ],
    )
    assert accounts.homes == (default, work, side)
    assert accounts.extra_homes == (work, side)
    assert [r.getMessage() for r in caplog.records] == ["claude accounts skipped: 4"]
    assert str(tmp_path) not in caplog.text


def test_a_new_chat_takes_its_choice_then_its_bot_then_its_folder_then_the_default(
    tmp_path: Path,
) -> None:
    default, work, side = tmp_path / "home", tmp_path / "claude-work", tmp_path / "side"
    picks: dict[str, str] = {}
    accounts = ClaudeAccounts(
        default, [_entry(WORK, work), _entry(SIDE, side)], picks=lambda: picks
    )
    assert accounts.for_new(None, BOT, FOLDER) == default
    picks[f"workspace:{FOLDER}"] = SIDE
    assert accounts.for_new(None, BOT, FOLDER) == side
    picks[f"bot:{BOT}"] = WORK
    assert accounts.for_new(None, BOT, FOLDER) == work
    assert accounts.for_new(None, None, FOLDER) == side  # a chat with no Bot
    assert accounts.for_new(SIDE, BOT, FOLDER) == side  # the chat's own choice comes first
    assert accounts.for_new("default", BOT, FOLDER) == default
    picks[f"bot:{BOT}"] = "default"  # an explicit default for the Bot beats the folder's pick
    assert accounts.for_new(None, BOT, FOLDER) == default
    assert accounts.home_for(WORK) == work and accounts.home_for(GONE) is None


@pytest.mark.parametrize("where", ["choice", "bot", "folder"])
def test_an_account_that_is_gone_refuses_rather_than_falling_back(
    tmp_path: Path, where: str
) -> None:
    picks = {"bot": {f"bot:{BOT}": GONE}, "folder": {f"workspace:{FOLDER}": GONE}}.get(where, {})
    accounts = ClaudeAccounts(
        tmp_path / "home", [_entry(WORK, tmp_path / "w")], picks=lambda: picks
    )
    with pytest.raises(StartError) as refused:
        accounts.for_new(GONE if where == "choice" else None, BOT, FOLDER)
    assert (refused.value.code, refused.value.message) == ("bad_request", MSG_ACCOUNT_GONE)


def test_views_list_the_default_first_and_name_no_path(tmp_path: Path) -> None:
    default, work = tmp_path / "home", tmp_path / "claude-work"
    default.mkdir()
    views = ClaudeAccounts(default, [_entry(WORK, work, "Work")]).views()
    assert views == [
        {"id": "default", "label": None, "folder_exists": True},
        {"id": WORK, "label": "Work", "folder_exists": False},
    ]
    assert str(tmp_path) not in json.dumps(views)


# --- safety --------------------------------------------------------------------------------------


def test_a_vault_or_code_folder_inside_an_account_folder_is_denied(tmp_path: Path) -> None:
    data_dir, home, install = tmp_path / "data", tmp_path / "home", tmp_path / "install"
    work = tmp_path / "claude-work"
    inside = work / "notes"
    for path in (data_dir, home, install, inside):
        path.mkdir(parents=True)
    spaces = WorkspaceService(
        _store(tmp_path),
        env={},
        data_dir=data_dir,
        home=home,
        install_dir=install,
        git_available=lambda: False,
        hide_previews=lambda: False,
        claude_homes=(work,),
    )
    with pytest.raises(WorkspaceError) as refused:
        spaces.register_existing(ident(), str(inside))
    assert refused.value.code == "denied_location"
    assert refused.value.extra["denied"] == "claude_home"
    with pytest.raises(WorkspaceError):
        canonical_root(str(work), deny=spaces.deny())


def test_exports_backups_and_restores_deny_and_label_each_account_folder(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    work, side = tmp_path / "claude-work", tmp_path / "side"
    spaces = cast(Any, SimpleNamespace(list=lambda kind="vault": []))
    active = cast(Any, SimpleNamespace(cwd=tmp_path / "vault"))
    assert {work, side} <= set(launcher._denied_roots(cfg, spaces, active, (work, side))())
    # Moving the app's Claude home with CLAUDE_CONFIG_DIR keeps `~/.claude` denied as well.
    moved = replace(cfg, claude_home=tmp_path / "claude-moved")
    denied = set(launcher._denied_roots(moved, spaces, active)())
    assert {Path.home() / ".claude", tmp_path / "claude-moved"} <= denied
    labels = dict(launcher._redaction_roots(cfg, spaces, active, (work, side)))
    assert (labels[str(cfg.claude_home)], labels[str(work)], labels[str(side)]) == (
        "<claude>",
        "<claude-2>",
        "<claude-3>",
    )
    # A log line or an exported value naming a file in an account folder shows its label.
    redacted, _count = diagnostics.redact(
        f"read {work / 'projects'}", roots=launcher._redaction_roots(cfg, spaces, active, (work,))
    )
    # The root match leaves a POSIX path's leading separator in place, as for `<claude>`.
    assert redacted.removeprefix("read ").lstrip("/").startswith("<claude-2>")
    assert str(work) not in redacted


def test_the_launch_reads_the_accounts_before_the_workspaces_and_picks_live(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    work = tmp_path / "claude-work"
    service = _service(AppState(cfg.state_file, Prefs()).store)
    service.patch(ident(), 0, {ACCOUNTS: json.dumps([_entry(WORK, work)])})
    calls = _reaching_the_server(monkeypatch, cfg)

    assert launcher.main([]) == 0

    accounts = calls["create_app"]["accounts"]
    assert accounts.extra_homes == (work,)
    assert calls["create_app"]["catalog"].homes == (cfg.claude_home, work)
    (work / "notes").mkdir(parents=True)
    with pytest.raises(WorkspaceError) as refused:
        canonical_root(str(work / "notes"), deny=calls["create_app"]["workspaces"].deny())
    assert refused.value.code == "denied_location"
    # The picks are read when a chat starts, not at the launch.
    settings = calls["create_app"]["settings"]
    settings.patch(
        ident(), settings.read().document.revision, {PICKS: json.dumps({f"bot:{BOT}": WORK})}
    )
    assert accounts.for_new(None, BOT, None) == work
