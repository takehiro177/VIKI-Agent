"""Several Claude accounts: the `chat.claude_accounts` and `chat.claude_account_picks` settings,
`accounts.ClaudeAccounts`' resolution order, and each account folder as a protected location
that exports label on their own."""

from __future__ import annotations

import json
import logging
import os
import sys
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
from viki_agent.accounts import MSG_ACCOUNT_GONE, MSG_PICKS_UNREAD, ClaudeAccounts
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
    assert accounts.for_new(None, None, FOLDER) == side
    assert accounts.for_new(SIDE, BOT, FOLDER) == side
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


def test_picks_that_cannot_be_read_refuse_only_where_there_is_a_choice(tmp_path: Path) -> None:
    default, work = tmp_path / "home", tmp_path / "claude-work"

    def unread() -> dict[str, str]:
        raise SettingsError("busy")

    accounts = ClaudeAccounts(default, [_entry(WORK, work)], picks=unread)
    with pytest.raises(StartError) as refused:
        accounts.for_new(None, BOT, FOLDER)
    assert (refused.value.code, refused.value.message) == ("internal", MSG_PICKS_UNREAD)
    assert accounts.for_new(WORK, BOT, FOLDER) == work
    skipped = ClaudeAccounts(default, [_entry(WORK, default)], picks=unread)  # no folder of its own
    with pytest.raises(StartError):
        skipped.for_new(None, BOT, FOLDER)
    assert ClaudeAccounts(default, picks=unread).for_new(None, BOT, FOLDER) == default


def test_views_list_the_default_first_and_name_no_path(tmp_path: Path) -> None:
    default, work = tmp_path / "home", tmp_path / "claude-work"
    default.mkdir()
    views = ClaudeAccounts(default, [_entry(WORK, work, "Work")]).views()
    assert views == [
        {"id": "default", "label": None, "folder_exists": True},
        {"id": WORK, "label": "Work", "folder_exists": False},
    ]
    assert str(tmp_path) not in json.dumps(views)


def test_an_account_may_not_take_the_default_or_another_accounts_folder(tmp_path: Path) -> None:
    store = _store(tmp_path)
    home, work, side = tmp_path / "home", tmp_path / "claude-work", tmp_path / "side"
    service = SettingsService(
        store, provider_defaults=Prefs, on_chat_defaults=lambda _prefs: None, claude_home=home
    )
    # Rows an earlier version stored: the next launch skips both.
    stored = [_entry(WORK, home), _entry(SIDE, f"{home}{os.sep}")]
    _service(store).patch(ident(), 0, {ACCOUNTS: json.dumps(stored)})

    for folder in (home, work):
        entries = [*stored, _entry(GONE, folder), _entry(BOT, work)]
        value = json.dumps(entries)
        assert _refused(service, ACCOUNTS, value) == "account_folder_taken"
    moved = json.dumps([_entry(WORK, home, "Renamed"), stored[1]])
    assert _refused(service, ACCOUNTS, moved) == "account_folder_taken"

    # The stored rows never block a save that leaves them as they are, or removes one.
    revision = service.read().document.revision
    service.patch(ident(), revision, {ACCOUNTS: json.dumps([*stored, _entry(GONE, side)])})
    service.patch(ident(), revision + 1, {ACCOUNTS: json.dumps(stored[:1])})


def test_views_name_the_stored_entries_this_launch_skipped(tmp_path: Path) -> None:
    default, work = tmp_path / "home", tmp_path / "claude-work"
    accounts = ClaudeAccounts(default, [_entry(WORK, default), _entry(SIDE, work)])
    views = accounts.views()
    assert views[0]["skipped"] == [WORK]
    assert [view["id"] for view in views] == ["default", SIDE]
    assert str(tmp_path) not in json.dumps(views)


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
    spaces = cast(Any, SimpleNamespace(list=lambda kind="vault": [], protected_places=lambda: []))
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


def _tree(root: Path) -> list[tuple[str, bytes | None]]:
    return sorted(
        (path.relative_to(root).as_posix(), None if path.is_dir() else path.read_bytes())
        for path in root.rglob("*")
    )


def _moved_protected(tmp_path: Path) -> tuple[Any, WorkspaceService, Any, str, Path]:
    """The launch's deny list inputs, an ordinary vault `Source` with one note, and a protected
    vault moved into a folder the app does not know, with no junction left behind."""
    cfg = _cfg(tmp_path)
    spaces = WorkspaceService(
        AppState(cfg.state_file, Prefs()).store,
        env={},
        data_dir=cfg.data_dir,
        home=tmp_path / "profile",
        install_dir=tmp_path / "install",
        git_available=lambda: False,
        hide_previews=lambda: False,
    )
    source = tmp_path / "Source"
    source.mkdir()
    (source / "n.md").write_text("hello\n", encoding="utf-8")
    registered, _ = spaces.register_existing(ident(), str(source))
    private = tmp_path / "Private"
    private.mkdir()
    (private / "secret.md").write_bytes(b"mine\n")
    vault, _ = spaces.register_existing(ident(), str(private))
    spaces.set_policy(ident(), vault.workspace_id, 1, "protected", [])
    (tmp_path / "Archive").mkdir()
    moved = tmp_path / "Archive" / "Private"
    private.rename(moved)
    return cfg, spaces, spaces.resolve_active(), registered.workspace_id, moved


async def test_a_backup_into_a_protected_vault_that_moved_is_denied(tmp_path: Path) -> None:
    from tests.vaults.test_vault_backup import _Lease
    from viki_agent.vaults.vault_backup import BackupError, VaultBackupService

    cfg, spaces, active, source, moved = _moved_protected(tmp_path)
    before = _tree(moved)
    denied = launcher._denied_roots(cfg, spaces, active)
    backup = VaultBackupService(spaces, lease=_Lease(), denied_roots=denied, app_version="t")

    with pytest.raises(BackupError) as refused:
        await backup.run(ident(), source, str(moved))
    assert refused.value.code == "denied_destination"
    assert _tree(moved) == before


async def test_a_restore_into_a_protected_vault_that_moved_is_denied(tmp_path: Path) -> None:
    from tests.vaults.test_vault_backup import _Lease
    from viki_agent.vaults.vault_backup import VaultBackupService
    from viki_agent.vaults.vault_restore import BackupRestoreError, BackupRestoreService

    cfg, spaces, active, source, moved = _moved_protected(tmp_path)
    denied = launcher._denied_roots(cfg, spaces, active)
    elsewhere = tmp_path / "backups"
    elsewhere.mkdir()
    await VaultBackupService(spaces, lease=_Lease(), denied_roots=denied, app_version="t").run(
        ident(), source, str(elsewhere)
    )
    backup = next(elsewhere.iterdir())
    before = _tree(moved)

    with pytest.raises(BackupRestoreError) as refused:
        await BackupRestoreService(spaces, denied_roots=denied).apply(
            ident(), str(backup), str(moved), "Restored"
        )
    assert refused.value.code == "denied_destination"
    assert _tree(moved) == before


def test_an_export_into_a_protected_vault_that_moved_is_denied(tmp_path: Path) -> None:
    import threading

    from viki_agent.app.exports import ExportError, ExportService

    cfg, spaces, active, _source, moved = _moved_protected(tmp_path)
    before = _tree(moved)
    exports = ExportService(
        diagnostics_document=lambda paths, identity: {"app": {"version": "t"}},
        redact=lambda text, roots: (text, 0),
        roots=lambda: (),
        settings_export=dict,
        settings_specs={},
        workspaces_export=list,
        denied_roots=launcher._denied_roots(cfg, spaces, active),
        destination_guard=threading.RLock(),
        log_path=tmp_path / "app.log",
        app_version="t",
        launch_id="launch",
    )
    preview = exports.preview("diagnostics", None)

    with pytest.raises(ExportError) as refused:
        exports.write(command_id=ident(), preview_id=preview.preview_id, destination=str(moved))
    assert refused.value.code == "denied_destination"
    assert _tree(moved) == before


async def test_a_moved_protected_vault_whose_place_is_unknown_is_denied_by_its_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Where the file system cannot say where the vault went, its folder id still refuses it."""
    from tests.vaults.test_vault_backup import _Lease
    from viki_agent.app.exports import denied_destination
    from viki_agent.vaults.vault_backup import BackupError, VaultBackupService

    cfg, spaces, active, source, moved = _moved_protected(tmp_path)
    places = spaces.protected_places
    monkeypatch.setattr(
        spaces,
        "protected_places",
        lambda: [
            p._replace(current_key=None, current_display=None, located="unknown") for p in places()
        ],
    )
    denied = launcher._denied_roots(cfg, spaces, active)
    assert Path(moved) not in denied()
    before = _tree(moved)

    with pytest.raises(BackupError) as refused:
        await VaultBackupService(spaces, lease=_Lease(), denied_roots=denied, app_version="t").run(
            ident(), source, str(moved)
        )
    assert refused.value.code == "denied_destination"
    assert _tree(moved) == before
    assert denied_destination(moved / "Notes", denied())
    assert not denied_destination(tmp_path / "Archive", denied())


def test_a_folder_whose_id_cannot_be_read_is_denied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import os

    from viki_agent.app import exports

    cfg, spaces, active, _source, _moved = _moved_protected(tmp_path)
    denied = launcher._denied_roots(cfg, spaces, active)()
    elsewhere = tmp_path / "Elsewhere"
    elsewhere.mkdir()
    assert not exports.denied_destination(elsewhere, denied)
    assert not exports.denied_destination(elsewhere / "New", denied)  # not made yet: no id
    real_stat = os.stat

    def stat(path: Any, *args: Any, **kwargs: Any) -> os.stat_result:
        if Path(path) == elsewhere:
            raise PermissionError(13, "denied", str(path))
        return real_stat(path, *args, **kwargs)

    monkeypatch.setattr(exports.os, "stat", stat)
    assert exports.denied_destination(elsewhere, denied)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows folder spellings")
@pytest.mark.parametrize("suffix", [".", " "])
def test_a_missing_account_alias_is_skipped_before_sign_in(tmp_path: Path, suffix: str) -> None:
    default = tmp_path / "home" / "profile"
    alias = tmp_path / ("home" + suffix) / ("profile" + suffix)
    assert ClaudeAccounts(default, [_entry(str(uuid.uuid4()), alias)]).extra == ()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows junctions")
def test_an_account_cannot_name_another_home_through_a_junction(tmp_path: Path) -> None:
    from tests.app.test_workspaces import make_junction

    default = tmp_path / "default"
    other = tmp_path / "other"
    default.mkdir()
    other.mkdir()
    make_junction(tmp_path / "alias", default)
    make_junction(tmp_path / "extra", other)
    entries = [_entry(str(uuid.uuid4()), tmp_path / name) for name in ("alias", "other", "extra")]
    accounts = ClaudeAccounts(default, entries)
    assert accounts.homes == (default, other)
    assert [accounts.id_at(home) for home in (None, str(other), str(default / "gone"))] == [
        "default",
        accounts.extra[0].account_id,
        "default",
    ]
