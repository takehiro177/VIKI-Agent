"""The window's named worktree in the work home and its done route (`root_routes(place=...)`):
New worktree makes `<home>/<slug>/<name>` on `viki/<name>` as a `ui` row with no owner, refuses
each request New worktree words before any row, folder or branch, and rows carry `name`,
`purpose`, `pinned` and `card`; Clean up and Remove from list call `done`, which answers its
decision or a kept reason under its own code. Real repositories in `tmp_path`; the work home is
the `place` the routes are given."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.workspace_code.test_code_api import ORIGIN
from tests.workspace_code.test_code_git import _git
from tests.workspace_code.test_roots_api import AUTH, _no_store, _refused, post
from tests.workspace_code.test_worktree_home_cleanup import OWNER, Home, _home, _insert
from tests.workspace_code.test_worktree_sweep import baseline, change_settings
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.code import worktree_archive, worktrees
from viki_agent.code.projects import ProjectError
from viki_agent.code.roots_api import root_routes
from viki_agent.session import now_iso

WORKTREES = "/api/v2/worktrees"
Place = Callable[[str], tuple[Path, Path] | None]


class Places:
    """The work home the routes are given: `answer` (the project folder and its scratch root, or
    None for a refusal), with every workspace id it was asked for."""

    def __init__(self, answer: tuple[Path, Path] | None) -> None:
        self.answer = answer
        self.asked: list[str] = []

    def __call__(self, workspace_id: str) -> tuple[Path, Path] | None:
        self.asked.append(workspace_id)
        return self.answer


def _places(home: Home) -> Places:
    return Places((home.folder, home.scratch_root))


def _app(
    home: Home, place: Place | None, require_space: Callable[[Path], None] | None = None
) -> Starlette:
    return Starlette(
        routes=root_routes(
            home.rig.roots,
            home.rig.service,
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({ORIGIN}),
            workers=set(),
            card_of=lambda _ids: {},
            place=place,
            require_space=require_space,
        )
    )


def _url(home: Home) -> str:
    return f"/api/v2/code/{home.rig.workspace_id}/worktrees"


def _fields(home: Home, **fields: Any) -> dict[str, Any]:
    workspace = home.rig.workspaces.get(home.rig.workspace_id, kind="code")
    return {
        "policy_revision": workspace.policy_revision,
        "root_physical_id": workspace.root.physical_id,
        **fields,
    }


def _rows(home: Home) -> list[str]:
    states = ("creating", "ready", "removing", "kept", "removed")
    return [row["worktree_id"] for row in home.rig.store.worktrees_in_states(states)]


def _branches(home: Home) -> list[str]:
    return sorted(_git(home.rig.repo, "for-each-ref", "--format=%(refname)", "refs/heads").split())


def _untouched(home: Home, *, rows: int = 0) -> None:
    """No row past `rows`, nothing in the project folder but `.scratch`, no scratch folder, no
    branch but the repository's own."""
    assert len(_rows(home)) == rows
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []
    assert _branches(home) == ["refs/heads/main"]


def _create(client: TestClient, home: Home, **fields: Any) -> dict[str, Any]:
    return _no_store(post(client, _url(home), _fields(home, **fields)), 201)["worktree"]


def _done(client: TestClient, worktree_id: str, fields: dict[str, Any] | None = None) -> Any:
    return post(client, f"{WORKTREES}/{worktree_id}/done", {} if fields is None else fields)


@needs_git
def test_new_worktree_is_made_in_the_work_home_as_the_windows_own(tmp_path: Path) -> None:
    home = _home(tmp_path)
    places = _places(home)
    with TestClient(_app(home, places)) as client:
        made = _create(client, home, name="fix-login", purpose="Fix the login")
        listed = _no_store(client.get(WORKTREES, headers=AUTH), 200)["worktrees"]

    tree = home.folder / "fix-login"
    assert (made["path"], made["branch"], made["state"]) == (str(tree), "viki/fix-login", "ready")
    assert (made["name"], made["purpose"], made["pinned"], made["card"]) == (
        "fix-login",
        "Fix the login",
        False,
        None,
    )
    assert made["owner_session"] is None
    assert listed == [made]
    assert places.asked == [home.rig.workspace_id]
    view = home.rig.service.view(made["worktree_id"])
    assert view is not None
    assert (view.origin, view.owner_session) == ("ui", None)
    assert view.scratch == str(home.scratch("fix-login")) and home.scratch("fix-login").is_dir()
    assert tree.is_dir() and "refs/heads/viki/fix-login" in _branches(home)


@needs_git
def test_new_worktree_keeps_a_branch_and_a_start_it_is_given(tmp_path: Path) -> None:
    home = _home(tmp_path)
    main = _git(home.rig.repo, "rev-parse", "main").strip()
    with TestClient(_app(home, _places(home))) as client:
        made = _create(
            client, home, name="issue-7", branch="fix/issue-7", base="main", purpose=None
        )

    assert (made["branch"], made["base_oid"], made["purpose"]) == ("fix/issue-7", main, "")
    assert made["path"] == str(home.folder / "issue-7")


@needs_git
def test_a_branch_only_body_is_invalid_once_the_work_home_is_wired(tmp_path: Path) -> None:
    home = _home(tmp_path)
    places = _places(home)
    with TestClient(_app(home, places)) as client:
        response = post(client, _url(home), _fields(home, branch="viki/20261204-ab12"))

    _refused(response, 400, "invalid_body")
    assert places.asked == []
    _untouched(home)
    assert not home.rig.area.exists()


@needs_git
@pytest.mark.parametrize("wired", ["no-place", "place-refuses"])
def test_without_a_usable_work_home_a_named_create_is_work_home_unusable(
    tmp_path: Path, wired: str
) -> None:
    home = _home(tmp_path)
    places = Places(None)
    with TestClient(_app(home, None if wired == "no-place" else places)) as client:
        response = post(client, _url(home), _fields(home, name="fix-login"))

    _refused(response, 503, "work_home_unusable")
    assert places.asked == ([] if wired == "no-place" else [home.rig.workspace_id])
    _untouched(home)


@needs_git
@pytest.mark.parametrize(
    ("code", "status"), [("low_disk", 507), ("work_home_unusable", 503)], ids=["low", "unreadable"]
)
def test_a_refused_space_check_makes_no_tree_and_no_row(
    tmp_path: Path, code: str, status: int
) -> None:
    home = _home(tmp_path)
    places = _places(home)
    asked: list[Path] = []

    def space(folder: Path) -> None:
        asked.append(folder)
        raise ProjectError(code)

    with TestClient(_app(home, places, space)) as client:
        response = post(client, _url(home), _fields(home, name="fix-login"))

    _refused(response, status, code, None)
    assert asked == [home.folder]
    _untouched(home)


@needs_git
def test_the_space_check_runs_after_the_request_is_checked(tmp_path: Path) -> None:
    home = _home(tmp_path)
    asked: list[Path] = []
    with TestClient(_app(home, _places(home), asked.append)) as client:
        _refused(post(client, _url(home), _fields(home, name="Bad Name")), 400, "invalid_name")
        made = _create(client, home, name="fix-login")

    assert asked == [home.folder]
    assert made["name"] == "fix-login"


@needs_git
@pytest.mark.parametrize(
    ("code", "status", "fields", "placed"),
    [
        ("invalid_name", 400, {"name": "Bad Name"}, False),
        ("invalid_branch", 400, {"name": "ok", "branch": "bad branch"}, False),
        ("invalid_purpose", 400, {"name": "ok", "purpose": "two\nlines"}, False),
        ("invalid_base", 400, {"name": "ok", "base": "fix/#12"}, False),
        ("ref_not_found", 404, {"name": "ok", "base": "no-such-branch"}, True),
    ],
    ids=["name", "branch", "purpose", "base-name", "base"],
)
def test_a_refused_field_makes_nothing_and_says_its_own_code(
    tmp_path: Path, code: str, status: int, fields: dict[str, Any], placed: bool
) -> None:
    home = _home(tmp_path)
    places = _places(home)
    with TestClient(_app(home, places)) as client:
        response = post(client, _url(home), _fields(home, **fields))

    _refused(response, status, code, None)
    assert places.asked == ([home.rig.workspace_id] if placed else [])
    _untouched(home)


@needs_git
def test_an_untrusted_project_is_trust_required_before_any_folder(tmp_path: Path) -> None:
    home = _home(tmp_path, trust=False)
    places = _places(home)
    with TestClient(_app(home, places)) as client:
        response = post(client, _url(home), _fields(home, name="fix-login"))

    _refused(response, 409, "trust_required")
    assert places.asked == []
    _untouched(home)


@needs_git
def test_a_name_used_before_in_the_project_is_name_taken_even_once_removed(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    with TestClient(_app(home, _places(home))) as client:
        made = _create(client, home, name="fix-login")
        again = post(client, _url(home), _fields(home, name="fix-login"))
        _no_store(_done(client, made["worktree_id"]), 200)
        after = post(client, _url(home), _fields(home, name="fix-login"))

    _refused(again, 409, "name_taken")
    _refused(after, 409, "name_taken")
    assert _rows(home) == [made["worktree_id"]]


@needs_git
def test_the_worktree_limit_is_worktree_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    with TestClient(_app(home, _places(home))) as client:
        made = _create(client, home, name="first")
        monkeypatch.setattr(worktrees, "MAX_WORKTREES", 1)
        response = post(client, _url(home), _fields(home, name="second"))

    _refused(response, 409, "worktree_limit")
    assert _rows(home) == [made["worktree_id"]]
    assert home.names() == [".scratch", "first"]


@needs_git
def test_a_branch_that_exists_is_branch_exists(tmp_path: Path) -> None:
    home = _home(tmp_path)
    _git(home.rig.repo, "branch", "viki/taken")
    with TestClient(_app(home, _places(home))) as client:
        response = post(client, _url(home), _fields(home, name="taken"))

    _refused(response, 409, "branch_exists")
    assert _rows(home) == []
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []


@needs_git
@pytest.mark.parametrize(
    ("origin", "owner"), [("ui", OWNER), ("cli", None)], ids=["ui-owned", "cli-unowned"]
)
async def test_create_named_refuses_an_origin_and_owner_that_do_not_match(
    tmp_path: Path, origin: str, owner: str | None
) -> None:
    home = _home(tmp_path)
    workspace = home.rig.workspaces.get(home.rig.workspace_id, kind="code")
    with pytest.raises(ValueError):
        await home.rig.service.create_named(
            home.rig.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            home.folder,
            home.scratch_root,
            "proof-1",
            base=None,
            branch=None,
            purpose="",
            origin=origin,  # type: ignore[arg-type]
            owner_session=owner,
        )
    _untouched(home)


@needs_git
def test_done_removes_a_finished_tree_and_answers_its_decision(tmp_path: Path) -> None:
    home = _home(tmp_path)
    with TestClient(_app(home, _places(home))) as client:
        made = _create(client, home, name="fix-login")
        body = _no_store(_done(client, made["worktree_id"]), 200)

    assert list(body) == ["decision"]
    decision = body["decision"]
    assert (decision["worktree_id"], decision["action"], decision["reason"]) == (
        made["worktree_id"],
        "remove",
        "merged",
    )
    assert not Path(made["path"]).exists()
    assert home.rig.state(made["worktree_id"]) == "removed"


@needs_git
@pytest.mark.parametrize("kept", ["pinned", "adopted"])
def test_done_answers_a_kept_reason_under_its_own_code(tmp_path: Path, kept: str) -> None:
    home = _home(tmp_path)
    with TestClient(_app(home, _places(home))) as client:
        if kept == "pinned":
            worktree_id = _create(client, home, name="fix-login")["worktree_id"]
            home.rig.store.set_worktree_detail(worktree_id, pinned=True)
            tree = home.folder / "fix-login"
        else:
            tree = tmp_path / "adopted" / "tree"
            tree.mkdir(parents=True)
            worktree_id = _insert(home.rig, tree, "tree", "adopted")
        response = _done(client, worktree_id)

    error = _refused(response, 409, kept, None)
    assert (
        error["message"]
        == {
            "pinned": "This worktree is pinned to keep. Unpin it first.",
            "adopted": (
                "You adopted this worktree, so VIKI Agent doesn't clean it up. Remove it instead."
            ),
        }[kept]
    )
    assert tree.is_dir() and home.rig.state(worktree_id) == "ready"


@needs_git
def test_done_after_a_git_settings_change_answers_the_code_the_window_confirms(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    with TestClient(_app(home, _places(home))) as client:
        worktree_id = _create(client, home, name="fix-login")["worktree_id"]
        baseline(home.rig)
        change_settings(home.rig.repo)
        response = _done(client, worktree_id)

    _refused(response, 409, "git_settings_changed")
    assert home.rig.state(worktree_id) == "ready"


@needs_git
def test_the_list_marks_a_kept_worktree_whose_work_is_in_an_archive(tmp_path: Path) -> None:
    home = _home(tmp_path)
    with TestClient(_app(home, _places(home))) as client:
        ids = [_create(client, home, name=name)["worktree_id"] for name in ("a", "b", "c")]
        for worktree_id in ids[:2]:
            home.rig.store.update_worktree_state(worktree_id, "ready", "kept", now_iso())
        for worktree_id in (ids[0], ids[2]):
            _git(home.rig.repo, "update-ref", worktree_archive.PREFIX + worktree_id, "HEAD")
        rows = _no_store(client.get(WORKTREES, headers=AUTH), 200)["worktrees"]

    assert {row["worktree_id"]: row.get("has_archive") for row in rows} == {
        ids[0]: True,
        ids[1]: None,
        ids[2]: None,
    }


@needs_git
def test_done_refuses_an_unknown_worktree_and_a_body_with_fields(tmp_path: Path) -> None:
    home = _home(tmp_path)
    with TestClient(_app(home, _places(home))) as client:
        made = _create(client, home, name="fix-login")
        unknown = _done(client, str(uuid.uuid4()))
        filled = _done(client, made["worktree_id"], {"force": True})

    _refused(unknown, 404, "unknown_worktree")
    _refused(filled, 400, "invalid_body")
    assert home.rig.state(made["worktree_id"]) == "ready"


@needs_git
def test_without_the_work_home_there_is_no_done_route_and_rows_stay_as_they_were(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree_id = _insert(home.rig, home.folder / "tree", "tree", "cli")
    with TestClient(_app(home, None)) as client:
        response = _done(client, worktree_id)
        listed = _no_store(client.get(WORKTREES, headers=AUTH), 200)["worktrees"]

    assert response.status_code == 404
    assert home.rig.state(worktree_id) == "ready"
    assert [set(row) & {"name", "purpose", "pinned", "owner_session"} for row in listed] == [set()]


@needs_git
def test_a_row_carries_the_chat_that_made_a_cli_tree_and_none_for_a_window_tree(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    cli_id = _insert(home.rig, home.folder / "tree", "tree", "cli")
    with TestClient(_app(home, _places(home))) as client:
        made = _create(client, home, name="fix-login")
        listed = _no_store(client.get(WORKTREES, headers=AUTH), 200)["worktrees"]

    owners = {row["worktree_id"]: row["owner_session"] for row in listed}
    assert owners == {cli_id: OWNER, made["worktree_id"]: None}
