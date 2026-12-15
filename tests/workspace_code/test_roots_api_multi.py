"""A root POST no longer takes plain extra folders; stored multi-folder rows keep their bounded,
path-free wire projection."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from tests.workspace_code.test_roots_api import (
    ALPHA,
    AUTH,
    BEARER,
    ORIGIN,
    POSTS,
    ROOTS,
    SESSION,
    WS,
    WT,
    Spy,
    _no_store,
    _refused,
    _rig,
    _spied,
    post,
)
from tests.workspace_code.test_workspaces_code import trusted
from viki_agent.code.roots_api import MAX_BODY_BYTES, MAX_ROOT_ROWS
from viki_agent.session import now_iso

_EXTRAS = [str(uuid.UUID(int=index)) for index in range(10, 17)]


def test_continuation_copies_unchanged_pins_but_never_accepts_paths(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    folder = tmp_path / "shared"
    folder.mkdir()
    extra = trusted(rig.workspaces, folder)
    project = rig.workspaces.get(extra, kind="code")
    row = {
        "session_id": SESSION,
        "workspace_id": rig.workspace_id,
        "worktree_id": None,
        "display_root": rig.workspace().root.display,
        "created_at": now_iso(),
        "additional_roots": [
            {
                "workspace_id": extra,
                "display_root": project.root.display,
                "physical_id": project.root.physical_id,
            }
        ],
    }
    rig.store.put_session_root(row)
    target = str(uuid.uuid4())
    with TestClient(rig.app()) as client:
        request = {"session_id": target, "copy_from": SESSION}
        _refused(post(client, ROOTS, {**request, "path": str(folder)}), 400, "invalid_body")
        copied = _no_store(post(client, ROOTS, request), 201)["root"]
        assert copied["additional_workspace_ids"] == [extra]
        assert copied["session_id"] == target
        saved = rig.store.get_session_root(target)
        assert saved is not None and saved["additional_roots"] == row["additional_roots"]
        folder.rename(tmp_path / "old-shared")
        folder.mkdir()
        changed = str(uuid.uuid4())
        _refused(
            post(client, ROOTS, {"session_id": changed, "copy_from": SESSION}),
            409,
            "root_unavailable",
        )
        assert rig.store.get_session_root(changed) is None


def test_a_stored_multi_root_resumes_and_keeps_the_final_wire_budget(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    extras = []
    for index in range(7):
        folder = tmp_path / f"extra-{index}"
        folder.mkdir()
        extras.append(trusted(rig.workspaces, folder))
    extras.reverse()
    fields = rig.root_fields(additional_workspace_ids=extras)
    # A row an earlier version stored: the route can no longer make one.
    rig.store.put_session_root(
        {
            "session_id": SESSION,
            "workspace_id": rig.workspace_id,
            "worktree_id": None,
            "display_root": rig.workspace().root.display,
            "created_at": now_iso(),
            "additional_roots": [
                {
                    "workspace_id": extra,
                    "display_root": rig.workspaces.get(extra, kind="code").root.display,
                    "physical_id": rig.workspaces.get(extra, kind="code").root.physical_id,
                }
                for extra in extras
            ],
        }
    )
    with TestClient(rig.app()) as client:
        listed = client.get(ROOTS, headers=AUTH)
        assert _no_store(listed, 200) == {"roots": [fields], "truncated": False}
        assert listed.content.isascii()

        row = rig.store.get_session_root(SESSION)
        assert row is not None
        assert row["display_root"] == rig.workspace().root.display
        assert [extra["workspace_id"] for extra in row["additional_roots"]] == extras
        assert all(
            set(extra) == {"workspace_id", "display_root", "physical_id"}
            for extra in row["additional_roots"]
        )
        encoded = json.dumps(
            row["additional_roots"], ensure_ascii=True, separators=(",", ":"), sort_keys=True
        )
        assert MAX_ROOT_ROWS == 4096
        with rig.store._connection(write=True) as connection:
            connection.executemany(
                "INSERT INTO session_roots "
                "(session_id,workspace_id,worktree_id,display_root,created_at,additional_roots) "
                "VALUES (?,?,?,?,?,?)",
                (
                    (
                        str(uuid.UUID(int=index)),
                        rig.workspace_id,
                        None,
                        row["display_root"],
                        row["created_at"],
                        encoded,
                    )
                    for index in range(MAX_ROOT_ROWS - 1)
                ),
            )
        maximum = client.get(ROOTS, headers=AUTH)
    body = _no_store(maximum, 200)
    assert body["truncated"] is False and len(body["roots"]) == MAX_ROOT_ROWS
    assert all(
        set(root) == {"session_id", "workspace_id", "worktree_id", "additional_workspace_ids"}
        and root["workspace_id"] == rig.workspace_id
        and root["worktree_id"] is None
        and root["additional_workspace_ids"] == extras
        for root in body["roots"]
    )
    assert maximum.content.isascii()
    assert len(maximum.content) == 1_757_213
    assert len(maximum.content) <= 2 * 1024 * 1024


@pytest.mark.parametrize("worktree_id", [None, WT])
def test_root_requests_keep_three_prepare_arguments_and_exact_wire(
    worktree_id: str | None,
) -> None:
    fields = {"session_id": SESSION, "workspace_id": WS, "worktree_id": worktree_id}
    spy = Spy()
    with TestClient(_spied(spy)) as client:
        response = post(client, ROOTS, fields)
    assert _no_store(response, 201) == {"root": fields}
    assert spy.calls == [("prepare", (SESSION, WS, worktree_id))]


@pytest.mark.parametrize(
    "changes",
    [
        {"additional_workspace_ids": []},
        {"additional_workspace_ids": [ALPHA]},
        {"additional_workspace_ids": _EXTRAS[:1]},
        {"additional_workspace_ids": _EXTRAS},
        {"additional_workspace_ids": None},
        {"additional_workspace_ids": ALPHA},
        {"additional_workspace_ids": {"workspace_id": ALPHA}},
        {"additional_workspace_ids": [1]},
        {"additional_workspace_ids": [True]},
        {"additional_workspace_ids": [None]},
        {"additional_workspace_ids": [[]]},
        {"additional_workspace_ids": [{"workspace_id": ALPHA}]},
        {"additional_workspace_ids": ["<folder>/other"]},
        {"additional_workspace_ids": [ALPHA.upper()]},
        {"additional_workspace_ids": [f"{{{ALPHA}}}"]},
        {"additional_workspace_ids": [ALPHA.replace("-", "")]},
        {"additional_workspace_ids": [f"urn:uuid:{ALPHA}"]},
        {"additional_workspace_ids": [ALPHA, ALPHA]},
        {"additional_workspace_ids": [WS]},
        {"additional_workspace_ids": [*_EXTRAS, ALPHA]},
        {"additional_workspace_ids": [ALPHA], "worktree_id": WT},
        {"additional_workspace_ids": [ALPHA], "additional_roots": []},
        {"additional_workspace_ids": [ALPHA], "display_root": "<folder>"},
    ],
)
def test_plain_additional_selection_is_invalid_body_before_service(
    changes: dict[str, Any],
) -> None:
    fields = {"session_id": SESSION, "workspace_id": WS, "worktree_id": None, **changes}
    spy = Spy()
    with TestClient(_spied(spy)) as client:
        _refused(post(client, ROOTS, fields), 400, "invalid_body")
    assert spy.calls == []


def test_a_refused_plain_selection_records_no_root(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    folder = tmp_path / "extra"
    folder.mkdir()
    extra = trusted(rig.workspaces, folder)
    with TestClient(rig.app()) as client:
        _refused(
            post(client, ROOTS, rig.root_fields(additional_workspace_ids=[extra])),
            400,
            "invalid_body",
        )
    assert rig.store.get_session_root(SESSION) is None


@pytest.mark.parametrize("route", ["create", "remove"])
def test_additional_selection_is_not_admitted_by_worktree_bodies(route: str) -> None:
    url, fields = POSTS[route]
    spy = Spy()
    with TestClient(_spied(spy)) as client:
        _refused(post(client, url, {**fields, "additional_workspace_ids": []}), 400, "invalid_body")
    assert spy.calls == []


@pytest.mark.parametrize(
    ("headers", "status", "code"),
    [
        ({"Origin": ORIGIN}, 401, "unauthorized"),
        ({"Origin": ORIGIN, "Authorization": "Bearer other"}, 401, "unauthorized"),
        (BEARER, 403, "forbidden_origin"),
        ({**BEARER, "Origin": "https://evil.invalid"}, 403, "forbidden_origin"),
    ],
)
def test_root_authentication_precedes_body_and_service(
    headers: dict[str, str], status: int, code: str
) -> None:
    spy = Spy()
    with TestClient(_spied(spy)) as client:
        for extras in (_EXTRAS, None):
            fields = {
                "session_id": SESSION,
                "workspace_id": WS,
                "worktree_id": None,
                "additional_workspace_ids": extras,
            }
            response = client.post(
                ROOTS,
                content=json.dumps(fields),
                headers={**headers, "Content-Type": "application/json"},
            )
            _refused(response, status, code)
    assert spy.calls == []


def test_root_intake_keeps_duplicate_key_and_four_kib_limits() -> None:
    fields = {"session_id": SESSION, "workspace_id": WS, "worktree_id": None}
    raw = json.dumps(fields)
    spy = Spy()
    with TestClient(_spied(spy)) as client:
        duplicate = raw[:-1] + ',"worktree_id":null}'
        for invalid in (duplicate, "{", "[]"):
            _refused(post(client, ROOTS, content=invalid), 400, "invalid_body")
        assert MAX_BODY_BYTES == 4096
        _refused(post(client, ROOTS, content=raw.ljust(MAX_BODY_BYTES + 1)), 413, "too_large")
        assert spy.calls == []
        assert post(client, ROOTS, content=raw.ljust(MAX_BODY_BYTES)).status_code == 201
    assert spy.calls == [("prepare", (SESSION, WS, None))]
