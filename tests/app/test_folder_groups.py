"""`code.folder_groups` is a retired key: an earlier version stored saved groups of code folders."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.app.test_settings import CID_A, _service, _store, ident, sqlite_connection
from viki_agent.app import settings as settings_module
from viki_agent.app.settings import KEYS, SettingsError

KEY = "code.folder_groups"


def test_folder_groups_is_retired_not_a_spec() -> None:
    assert KEY in settings_module.RETIRED_KEYS
    assert KEY not in KEYS


def test_a_folder_groups_patch_is_refused_as_unknown(tmp_path: Path) -> None:
    service = _service(_store(tmp_path))
    with pytest.raises(SettingsError) as failure:
        service.patch(ident(), 0, {KEY: "[]"})
    assert failure.value.fields == {KEY: "unknown_key"}
    assert service.read().document.revision == 0


def test_a_stored_folder_groups_value_is_ignored_and_dropped(tmp_path: Path) -> None:
    store = _store(tmp_path)
    service = _service(store)
    groups = [{"id": CID_A, "name": "Shop", "workspace_ids": [CID_A, CID_A]}]
    stored = json.dumps({"appearance.theme": "dark", KEY: json.dumps(groups)})
    with sqlite_connection(store) as connection:
        connection.execute(
            "INSERT INTO settings (scope,version,revision,document,updated_at) "
            "VALUES ('app',?,?,?,?)",
            (settings_module.SETTINGS_VERSION, 4, stored, "2026-01-01T00:00:00.000Z"),
        )
        connection.commit()

    current = service.read()
    assert current.document.read_only is False
    assert current.document.values == {"appearance.theme": "dark"}
    assert KEY not in current.effective
    assert KEY not in current.keys
    assert service.export_values() == {"appearance.theme": "dark"}
    assert service.import_snapshot().values == {"appearance.theme": "dark"}
