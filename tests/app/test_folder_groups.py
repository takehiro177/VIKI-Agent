"""`code.folder_groups`: saved groups of code folders for a task across folders."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_exports import content_text, service
from tests.app.test_settings import CID_A, CID_B, CID_C, _service, _store, ident
from viki_agent.app.settings import KEYS, SettingsError

KEY = "code.folder_groups"
GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"


def _group(group_id: str = GROUP, name: Any = "Shop", ids: Any = None) -> dict[str, Any]:
    return {"id": group_id, "name": name, "workspace_ids": [CID_A, CID_B] if ids is None else ids}


def test_folder_groups_spec_is_personal_and_applies_now(tmp_path: Path) -> None:
    spec = KEYS[KEY]
    assert (spec.kind, spec.allowed, spec.default, spec.applies) == ("string", None, "[]", "now")
    assert spec.personal is True and spec.max_len == 7457
    assert _service(_store(tmp_path)).read().effective[KEY] == "[]"


def test_folder_groups_round_trip_canonical_in_order_and_reset(tmp_path: Path) -> None:
    service = _service(_store(tmp_path))
    second = str(uuid.UUID(int=2))
    sent = [
        {"workspace_ids": [CID_C, CID_A, CID_B], "name": 'Café "web"', "id": GROUP},
        _group(second, "Shop"),
    ]
    saved, _replayed = service.patch(ident(), 0, {KEY: json.dumps(sent)})
    stored = saved.effective[KEY]
    assert isinstance(stored, str)
    assert json.loads(stored) == sent  # order of groups and of folders kept: the first is primary
    assert stored == json.dumps(sent, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    again = _service(_store(tmp_path)).read()
    assert again.effective[KEY] == stored
    reset, _replayed = service.patch(ident(), saved.document.revision, {KEY: None})
    assert reset.effective[KEY] == "[]"


def test_folder_groups_admit_the_exact_worst_case(tmp_path: Path) -> None:
    groups = [
        _group(
            str(uuid.UUID(int=index)),
            '"' * 40,
            [str(uuid.UUID(int=100 * index + n)) for n in range(8)],
        )
        for index in range(1, 17)
    ]
    text = json.dumps(groups, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    assert len(text) == KEYS[KEY].max_len
    saved, _replayed = _service(_store(tmp_path)).patch(ident(), 0, {KEY: text})
    assert saved.effective[KEY] == text


def _over_long(groups: list[dict[str, Any]]) -> str:
    return json.dumps(groups, separators=(",", ":"))


@pytest.mark.parametrize(
    ("value", "code"),
    [
        ("not json", "not_allowed"),
        ("{}", "not_allowed"),
        (_over_long([_group(str(uuid.UUID(int=n)), "g") for n in range(17)]), "not_allowed"),
        (json.dumps([_group(ids=[CID_A])]), "not_allowed"),  # one folder
        (json.dumps([_group(ids=[str(uuid.UUID(int=n)) for n in range(9)])]), "not_allowed"),
        (json.dumps([_group(ids=[CID_A, CID_A])]), "not_allowed"),  # a folder twice
        (json.dumps([_group(ids=[CID_A, CID_B.upper()])]), "not_allowed"),  # not canonical
        (json.dumps([_group(ids=[CID_A, 1])]), "not_allowed"),
        (json.dumps([_group(ids="x")]), "not_allowed"),
        (json.dumps([_group(), _group(name="Other")]), "not_allowed"),  # a group id twice
        (json.dumps([_group(GROUP.replace("-", ""))]), "not_allowed"),  # id not canonical
        (json.dumps([{**_group(), "extra": 1}]), "not_allowed"),
        (json.dumps([{"id": GROUP, "name": "Shop"}]), "not_allowed"),
        (f'[{{"id":"{GROUP}","id":"{GROUP}","name":"a","workspace_ids":[]}}]', "not_allowed"),
        (json.dumps([_group(name=7)]), "invalid_type"),
        (json.dumps([_group(name="")]), "too_long"),
        (json.dumps([_group(name="n" * 41)]), "too_long"),
        (json.dumps([_group(name="a\u0007b")]), "control_characters"),
        (json.dumps([_group(ids=[CID_A, CID_B])])[:-1] + "x" * 7500 + "]", "too_long"),
    ],
)
def test_folder_groups_refusals_carry_a_field_code(tmp_path: Path, value: str, code: str) -> None:
    service = _service(_store(tmp_path))
    before = service.read()
    with pytest.raises(SettingsError) as failure:
        service.patch(ident(), 0, {KEY: value})
    assert failure.value.fields == {KEY: code}
    assert service.read() == before


def test_folder_groups_name_of_forty_characters_is_admitted(tmp_path: Path) -> None:
    saved, _replayed = _service(_store(tmp_path)).patch(
        ident(), 0, {KEY: json.dumps([_group(name="n" * 40)])}
    )
    assert json.loads(str(saved.effective[KEY]))[0]["name"] == "n" * 40


@pytest.mark.parametrize("identity", [False, True])
def test_a_settings_export_keeps_groups_only_with_identity(tmp_path: Path, identity: bool) -> None:
    groups = json.dumps([_group()], separators=(",", ":"))
    exporter = service(tmp_path, settings_values={KEY: groups, "appearance.theme": "dark"})
    exporter._settings_specs = KEYS  # the shipped specs: the key is personal
    preview = exporter.preview("settings", {"identity": identity})
    values = json.loads(content_text(preview))["settings"]["values"]
    assert values["appearance.theme"] == "dark"
    assert values.get(KEY) == (groups if identity else None)
