"""The sync routes (`health`, `fetch`, `update`, `abort`): their gate and fixed refusals over stub
services, then wired through `create_app` against real Git with a bare remote in a short temp
folder (no network): the replies in the shapes the window's sync client parses, a turn running in
the worktree holding an update, and an untrusted project and a vault refused before any Git."""

from __future__ import annotations

import json
import os
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.test_server import BEARER as APP_BEARER
from tests.workspace_code import test_roots_server
from tests.workspace_code.test_code_checkout import STAMP
from tests.workspace_code.test_code_git import _commit, _git, _repo
from tests.workspace_code.test_integration_server import TurnDriver
from tests.workspace_code.test_roots_api import AUTH, BEARER, JSON
from tests.workspace_code.test_roots_server import (
    BRANCH,
    JSON_HEADERS,
    SID,
    VAULT_COMMAND,
    Built,
    Folders,
    _build,
    _create_worktree,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    _open_v2,
    _record,
    authed,
    needs_git,
    running,
)
from viki_agent import winproc
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_update import FetchResult, UpdateResult
from viki_agent.code.integration_api import integration_routes

WS = "11111111-1111-4111-8111-111111111111"
WT = "22222222-2222-4222-8222-222222222222"
OID = "a" * 40
NEW_OID = "b" * 40
ADMISSION = {"policy_revision": 7, "root_physical_id": "12:345"}
HEALTH = f"/api/v2/code/{WS}/health"
POSTS: dict[str, tuple[str, dict[str, Any]]] = {
    "fetch": (f"/api/v2/code/{WS}/fetch", ADMISSION),
    "update": (
        f"/api/v2/worktrees/{WT}/update",
        {**ADMISSION, "head_oid": OID, "source": "base"},
    ),
    "abort": (f"/api/v2/worktrees/{WT}/abort", {**ADMISSION, "head_oid": OID}),
}
SAMPLE_HEALTH: dict[str, Any] = {
    "workspace_id": WS,
    "base": {"name": "origin/main", "oid": OID, "remote": "origin"},
    "main": None,
    "worktrees": [{"worktree_id": WT, "error": "skipped"}],
}
# §4's fixed messages for the codes these routes add.
NEW_REFUSALS = {
    "bot_copy": "A Bot's copy changes only through its Bot.",
    "dirty_worktree": "Commit or discard this worktree's changes first.",
    "source_missing": "There's nothing to update from yet.",
    "update_refused": "Git refused the merge. Nothing changed.",
    "update_failed": (
        "The merge stopped partway. Undo it in a chat or terminal with git reset --merge, "
        "then try again."
    ),
    "update_stopped": "The merge stopped before it finished. Abort it, or finish it in a chat.",
    "merge_committed": "This merge was already committed. Nothing was undone.",
    "no_merge": "No merge is in progress.",
    "other_operation": "A rebase or cherry-pick is in progress. Finish it in a chat or terminal.",
    "abort_failed": "The merge could not be aborted.",
}
EXISTING_REFUSALS = {
    "checkout_busy": (409, "A session is working in this folder."),
    "stale_review": (409, "This changed since you reviewed it. Review it again."),
    "in_progress": (409, "An operation such as a merge is in progress."),
    "detached_head": (409, "No branch is checked out."),
    "detached_target": (409, "No branch is checked out in the folder."),
    "identity_missing": (409, "Git has no name and email address set."),
    "no_remote": (409, "There's no remote."),
    "remote_unsupported": (409, "VIKI can't push to this remote."),
    "trust_required": (409, "Trust this folder, then try again."),
    "worktree_not_ready": (409, None),
    "unknown_worktree": (404, "Can't find the worktree."),
    "vault_locked": (423, None),
    "invalid_body": (400, "Check what you sent."),
    "git_failed": (503, None),
}


class Health:
    def __init__(self, raises: BaseException | None = None) -> None:
        self.calls: list[tuple[str, str | None]] = []
        self.raises = raises

    def read(self, workspace_id: str, worktree_id: str | None = None) -> dict[str, Any]:
        self.calls.append((workspace_id, worktree_id))
        if self.raises is not None:
            raise self.raises
        return SAMPLE_HEALTH


class Update:
    def __init__(self, raises: BaseException | None = None, *, conflict: bool = False) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.raises = raises
        self.conflict = conflict

    def _record(self, name: str, args: tuple[Any, ...]) -> None:
        self.calls.append((name, args))
        if self.raises is not None:
            raise self.raises

    async def fetch_base(self, *args: Any) -> FetchResult:
        self._record("fetch", args)
        return FetchResult("offline", "origin/main", None)

    async def update(self, *args: Any) -> UpdateResult:
        self._record("update", args)
        if self.conflict:
            return UpdateResult("conflict", OID, False, "origin/main", 2)
        return UpdateResult("merged", NEW_OID, True, "origin/main")

    async def abort(self, *args: Any) -> str:
        self._record("abort", args)
        return NEW_OID


def _stub_app(health: Any, update: Any, *, sync: bool = True) -> Starlette:
    unused: Any = object()
    return Starlette(
        routes=integration_routes(
            unused,
            unused,
            unused,
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({AUTH["Origin"]}),
            workers=set(),
            sync=(health, update) if sync else None,
        )
    )


def _post(client: TestClient, route: str, body: Any = None, **headers: str) -> Any:
    url, default = POSTS[route]
    content = json.dumps(default if body is None else body)
    return client.post(url, content=content, headers={**JSON, **headers})


def _refusal(response: Any, status: int, code: str) -> str:
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    error = response.json()["error"]
    assert set(response.json()) == {"error"} and set(error) == {"code", "message"}
    assert error["code"] == code
    return error["message"]


# --- the gate, over stubs ------------------------------------------------------------------------


def test_the_routes_answer_through_the_stubs_with_the_window_shapes() -> None:
    health, update = Health(), Update()
    with TestClient(_stub_app(health, update)) as client:
        whole = client.get(HEALTH, headers=BEARER)
        one = client.get(f"{HEALTH}?worktree={WT}", headers=AUTH)
        fetched = _post(client, "fetch")
        merged = _post(client, "update", {**POSTS["update"][1], "source": "remote"})
        aborted = _post(client, "abort")
    for response in (whole, one, fetched, merged, aborted):
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
    assert whole.json() == SAMPLE_HEALTH
    assert health.calls == [(WS, None), (WS, WT)]
    assert fetched.json() == {"outcome": "offline", "base": "origin/main", "oid": None}
    assert merged.json() == {
        "outcome": "merged",
        "head_oid": NEW_OID,
        "fetched": True,
        "source": "origin/main",
    }
    assert aborted.json() == {"outcome": "aborted", "head_oid": NEW_OID}
    assert update.calls == [
        ("fetch", (WS, 7, "12:345")),
        ("update", (WT, 7, "12:345", OID, "remote")),
        ("abort", (WT, 7, "12:345", OID)),
    ]


def test_a_conflict_answers_its_count_and_only_a_conflict_does() -> None:
    with TestClient(_stub_app(Health(), Update(conflict=True))) as client:
        answered = _post(client, "update")
    assert answered.json() == {
        "outcome": "conflict",
        "head_oid": OID,
        "fetched": False,
        "source": "origin/main",
        "conflicts": 2,
    }


def test_authentication_origin_and_path_ids_refuse_before_any_service_call() -> None:
    health, update = Health(), Update()
    with TestClient(_stub_app(health, update)) as client:
        assert _refusal(client.get(HEALTH), 401, "unauthorized")
        foreign = {**BEARER, "Origin": "http://evil.example"}
        assert _refusal(client.get(HEALTH, headers=foreign), 403, "forbidden_origin")
        for route in POSTS:
            assert _refusal(_post(client, route, Authorization="Bearer wrong"), 401, "unauthorized")
            url, body = POSTS[route]
            # A POST without an Origin is refused: only the window's own origin may act.
            bare = client.post(url, content=json.dumps(body), headers={**BEARER})
            assert _refusal(bare, 403, "forbidden_origin")
        assert _refusal(
            client.get("/api/v2/code/not-a-uuid/health", headers=BEARER), 404, "unknown_workspace"
        )
        # A UUID in another spelling than the canonical one.
        plain = WS.replace("-", "")
        assert _refusal(
            client.get(f"/api/v2/code/{plain}/health", headers=BEARER), 404, "unknown_workspace"
        )
        for name, code in (("fetch", "unknown_workspace"), ("update", "unknown_worktree")):
            url, body = POSTS[name]
            odd = url.replace(WS, "x").replace(WT, "x")
            assert _refusal(client.post(odd, content=json.dumps(body), headers=JSON), 404, code)
        odd_abort = POSTS["abort"][0].replace(WT, WT.replace("-", ""))
        assert _refusal(
            client.post(odd_abort, content=json.dumps(POSTS["abort"][1]), headers=JSON),
            404,
            "unknown_worktree",
        )
    assert (health.calls, update.calls) == ([], [])


@pytest.mark.parametrize(
    "query",
    [
        "other=1",
        f"worktree={WT}&worktree={WT}",
        "worktree=not-a-uuid",
        "worktree",
        "range=integration",
    ],
)
def test_a_health_query_names_only_one_worktree(query: str) -> None:
    health = Health()
    with TestClient(_stub_app(health, Update())) as client:
        assert _refusal(client.get(f"{HEALTH}?{query}", headers=BEARER), 400, "invalid_query")
    assert health.calls == []


def _bodies() -> list[tuple[str, Any]]:
    cases: list[tuple[str, Any]] = []
    for route, (_url, body) in POSTS.items():
        cases.append((route, {**body, "extra": 1}))
        cases.append((route, []))
        for key in body:
            cases.append((route, {name: value for name, value in body.items() if name != key}))
        cases.append((route, {**body, "policy_revision": "7"}))
        cases.append((route, {**body, "root_physical_id": ""}))
    for route in ("update", "abort"):
        body = POSTS[route][1]
        cases.append((route, {**body, "head_oid": "A" * 40}))
        cases.append((route, {**body, "head_oid": "a" * 39}))
    update = POSTS["update"][1]
    for source in ("Base", "origin/main", None, ["base"], 1):
        cases.append(("update", {**update, "source": source}))
    cases.append(("fetch", {**ADMISSION, "head_oid": OID}))
    cases.append(("abort", {**POSTS["abort"][1], "source": "base"}))
    return cases


@pytest.mark.parametrize(("route", "body"), _bodies())
def test_a_body_with_any_other_shape_is_invalid_with_no_service_call(route: str, body: Any) -> None:
    update = Update()
    with TestClient(_stub_app(Health(), update)) as client:
        assert _refusal(_post(client, route, body), 400, "invalid_body")
    assert update.calls == []


def test_a_post_with_a_query_or_another_content_type_is_refused() -> None:
    update = Update()
    with TestClient(_stub_app(Health(), update)) as client:
        for route, (url, body) in POSTS.items():
            queried = client.post(f"{url}?worktree={WT}", content=json.dumps(body), headers=JSON)
            assert _refusal(queried, 400, "invalid_query"), route
            text = client.post(url, content=json.dumps(body), headers={**AUTH})
            assert _refusal(text, 400, "invalid_body"), route
    assert update.calls == []


@pytest.mark.parametrize("code", sorted(NEW_REFUSALS))
def test_each_new_refusal_answers_409_with_its_fixed_message(code: str) -> None:
    with TestClient(_stub_app(Health(), Update(CodeError(code)))) as client:
        for route in ("update", "abort"):
            assert _refusal(_post(client, route), 409, code) == NEW_REFUSALS[code]


@pytest.mark.parametrize("code", sorted(EXISTING_REFUSALS))
def test_each_existing_refusal_keeps_its_status_and_message(code: str) -> None:
    status, message = EXISTING_REFUSALS[code]
    health, update = Health(CodeError(code)), Update(CodeError(code))
    with TestClient(_stub_app(health, update)) as client:
        answers = [_refusal(client.get(HEALTH, headers=BEARER), status, code)]
        answers += [_refusal(_post(client, route), status, code) for route in POSTS]
    assert len(set(answers)) == 1
    if message is not None:
        assert answers[0] == message


def test_an_unexpected_failure_answers_unavailable_without_its_text() -> None:
    secret = RuntimeError("C:/home/someone/repo https://token@example.com")
    with TestClient(_stub_app(Health(secret), Update(secret))) as client:
        for response in (client.get(HEALTH, headers=BEARER), _post(client, "update")):
            _refusal(response, 503, "unavailable")
            assert "token" not in response.text and "someone" not in response.text


def test_health_reads_have_two_slots_of_their_own_and_leave_update_its_slots() -> None:
    """Four health reads at once (one per project on a window focus): two run, two answer
    `overloaded`, and an update still gets a slot of the limiter it shares with review, commit
    and push."""
    gate, entered = threading.Event(), threading.Semaphore(0)

    class SlowHealth(Health):
        def read(self, workspace_id: str, worktree_id: str | None = None) -> dict[str, Any]:
            entered.release()
            gate.wait(10)
            return super().read(workspace_id, worktree_id)

    health, update = SlowHealth(), Update()
    statuses: list[int] = []
    with TestClient(_stub_app(health, update)) as client:

        def read() -> None:
            statuses.append(client.get(HEALTH, headers=BEARER).status_code)

        threads = [threading.Thread(target=read) for _ in range(4)]
        try:
            for thread in threads:
                thread.start()
            assert entered.acquire(timeout=10) and entered.acquire(timeout=10)
            updated = _post(client, "update")
        finally:
            gate.set()
            for thread in threads:
                thread.join()
    assert updated.status_code == 200, updated.text
    assert sorted(statuses) == [200, 200, 429, 429]
    assert len(health.calls) == 2


def test_without_sync_services_the_routes_do_not_exist() -> None:
    with TestClient(_stub_app(Health(), Update(), sync=False)) as client:
        assert client.get(HEALTH, headers=BEARER).status_code == 404
        for route in POSTS:
            assert _post(client, route).status_code == 404


# --- through the app ------------------------------------------------------------------------------


def _head(cwd: Path) -> str:
    return _git(cwd, "rev-parse", "HEAD").strip()


def _ok(response: Any) -> Any:
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def _admission(built: Built, workspace_id: str) -> dict[str, Any]:
    workspace = built.spaces.get(workspace_id, kind=None)
    return {
        "policy_revision": workspace.policy_revision,
        "root_physical_id": workspace.root.physical_id,
    }


def _app_post(client: TestClient, url: str, body: dict[str, Any]) -> Any:
    return client.post(url, content=json.dumps(body), headers=JSON_HEADERS)


def _remote(folder: Path) -> Path:
    """A bare `origin` holding the folder's `main`, its tracking copy written by the push."""
    bare = Path(tempfile.mkdtemp(dir=folder.parent, prefix="b")) / "b"
    bare.mkdir()
    _git(bare, "init", "-q", "--bare", "-b", "main")
    _git(folder, "remote", "add", "origin", str(bare))
    _git(folder, "push", "-q", "origin", "main")
    return bare


def _upstream(bare: Path, text: str) -> str:
    """Someone else's commit on the remote's `main`, changing `a.txt`."""
    clone = Path(tempfile.mkdtemp(dir=bare.parent, prefix="k")) / "k"
    _git(bare.parent, "clone", "-q", str(bare), str(clone))
    for key, value in (("user.email", "u@example.com"), ("user.name", "u")):
        _git(clone, "config", key, value)
    _git(clone, "config", "commit.gpgsign", "false")
    (clone / "a.txt").write_text(text, encoding="utf-8")
    _commit(clone, "upstream")
    _git(clone, "push", "-q", "origin", "HEAD:refs/heads/main")
    return _head(clone)


def _row(oid: str, worktree_id: str, *, conflicts: int = 0, changes: int = 0) -> dict[str, Any]:
    return {
        "worktree_id": worktree_id,
        "branch": BRANCH,
        "head_oid": oid,
        "changes": changes,
        "truncated": False,
        "conflicts": conflicts,
        "operation": "merge" if conflicts else None,
        "base_ahead": 1 if conflicts else 0,
        "base_behind": 1 if conflicts else 0,
        # An app-made branch has never been pushed: its remote is ready, its counts null.
        "remote": {
            "name": "origin",
            "state": "ready",
            "ahead": None,
            "behind": None,
            "compare_url": None,
        },
    }


@needs_git
def test_health_fetch_update_and_abort_answer_through_the_app(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    bare = _remote(folders.display)
    base = _head(folders.display)
    built = _build(folders)
    code = f"/api/v2/code/{folders.code_id}"
    admission = _admission(built, folders.code_id)
    with running(built) as client:
        worktree = _create_worktree(client, built, folders)
        worktree_id, path = worktree["worktree_id"], Path(worktree["path"])
        health = f"{code}/health?worktree={worktree_id}"

        whole = _ok(client.get(f"{code}/health", headers=APP_BEARER))
        assert whole == {
            "workspace_id": folders.code_id,
            "base": {"name": "origin/main", "oid": base, "remote": "origin"},
            "main": {"branch": "main", "changes": 0, "truncated": False},
            "worktrees": [_row(base, worktree_id)],
        }

        theirs = _upstream(bare, "theirs\n")
        fetched = _ok(_app_post(client, f"{code}/fetch", admission))
        assert fetched == {"outcome": "fetched", "base": "origin/main", "oid": theirs}
        one = _ok(client.get(health, headers=APP_BEARER))
        assert one["main"] is None and one["base"]["oid"] == theirs
        assert (one["worktrees"][0]["base_ahead"], one["worktrees"][0]["base_behind"]) == (0, 1)

        update = f"/api/v2/worktrees/{worktree_id}/update"
        body = {**admission, "head_oid": base, "source": "base"}
        merged = _ok(_app_post(client, update, body))
        assert merged == {
            "outcome": "merged",
            "head_oid": theirs,
            "fetched": True,
            "source": "origin/main",
        }
        assert _head(path) == theirs

        (path / "a.txt").write_text("mine\n", encoding="utf-8")
        _commit(path, "mine")
        mine = _head(path)
        _upstream(bare, "again\n")
        stopped = _ok(_app_post(client, update, {**body, "head_oid": mine}))
        assert stopped == {
            "outcome": "conflict",
            "head_oid": mine,
            "fetched": True,
            "source": "origin/main",
            "conflicts": 1,
        }
        conflicted = _ok(client.get(health, headers=APP_BEARER))
        assert conflicted["worktrees"] == [_row(mine, worktree_id, conflicts=1, changes=1)]

        abort = f"/api/v2/worktrees/{worktree_id}/abort"
        aborted = _ok(_app_post(client, abort, {**admission, "head_oid": mine}))
        assert aborted == {"outcome": "aborted", "head_oid": mine}
        again = _app_post(client, abort, {**admission, "head_oid": mine})
        assert _refusal(again, 409, "no_merge") == NEW_REFUSALS["no_merge"]
    assert _head(path) == mine
    assert _git(path, "status", "--porcelain") == ""


@needs_git
def test_a_turn_running_in_the_worktree_holds_an_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folders = _folders(tmp_path, git=True)
    monkeypatch.setattr(test_roots_server, "EchoDriver", TurnDriver)
    built = _build(folders)
    with running(built) as client, authed(client) as ws:
        worktree = _create_worktree(client, built, folders)
        worktree_id, path = worktree["worktree_id"], Path(worktree["path"])
        _record(client, folders, worktree_id=worktree_id)
        _open_v2(ws, SID)
        url = f"/api/v2/worktrees/{worktree_id}/update"
        head = _head(path)
        body = {**_admission(built, folders.code_id), "head_oid": head, "source": "base"}

        monkeypatch.setattr(TurnDriver, "busy", True)
        refused = _app_post(client, url, body)
        assert _refusal(refused, 409, "checkout_busy") == EXISTING_REFUSALS["checkout_busy"][1]

        monkeypatch.setattr(TurnDriver, "busy", False)
        settled = _ok(_app_post(client, url, body))
    # No remote: the base is the local `main`, which the worktree already holds.
    assert settled == {"outcome": "up_to_date", "head_oid": head, "fetched": True, "source": "main"}
    assert [launch.cwd for launch in built.launches] == [path]


def _untrusted(folders: Folders, built: Built) -> str:
    folder = Path(tempfile.mkdtemp(dir=folders.display.parent, prefix="u")) / "u"
    _repo(folder)
    (folder / "a.txt").write_text("alpha\n", encoding="utf-8")
    _commit(folder, "first")
    workspace, _ = built.spaces.register_existing(str(uuid.uuid4()), str(folder), kind="code")
    assert workspace.policy == "existing_readonly"
    return workspace.workspace_id


def _worktree_row(built: Built, workspace_id: str, parent: Path) -> str:
    path = Path(tempfile.mkdtemp(dir=parent, prefix="w"))
    worktree_id = str(uuid.uuid4())
    store = built.state.store
    stamp = STAMP
    store.insert_worktree(
        {
            "worktree_id": worktree_id,
            "workspace_id": workspace_id,
            "path": str(path),
            "branch": BRANCH,
            "base_oid": OID,
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        },
        limit=32,
    )
    store.update_worktree_state(worktree_id, "creating", "ready", stamp)
    return worktree_id


def _spy_git(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, ...]]:
    calls: list[tuple[str, ...]] = []
    real = winproc.git

    def spy(cwd: str | os.PathLike[str], *args: str, timeout: float = 15.0) -> str:
        calls.append(args)
        return real(cwd, *args, timeout=timeout)

    monkeypatch.setattr(winproc, "git", spy)
    return calls


@needs_git
def test_the_app_refuses_unauthorized_foreign_untrusted_and_vault_requests_before_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folders = _folders(tmp_path, git=True)
    built = _build(folders)
    untrusted = _untrusted(folders, built)
    [vault] = [
        row["workspace_id"]
        for row in built.state.store.list_workspaces()
        if row["command_id"] == VAULT_COMMAND
    ]
    cases = {
        untrusted: (409, "trust_required"),
        vault: (404, "unknown_workspace"),
    }
    rows = {ws: _worktree_row(built, ws, folders.display.parent) for ws in cases}
    with running(built) as client:
        calls = _spy_git(monkeypatch)
        health = f"/api/v2/code/{folders.code_id}/health"
        assert _refusal(client.get(health), 401, "unauthorized")
        foreign = {**APP_BEARER, "origin": "http://evil.example"}
        assert _refusal(client.get(health, headers=foreign), 403, "forbidden_origin")
        fetch = f"/api/v2/code/{folders.code_id}/fetch"
        no_origin = client.post(
            fetch,
            content=json.dumps(_admission(built, folders.code_id)),
            headers={**APP_BEARER, "content-type": "application/json"},
        )
        assert _refusal(no_origin, 403, "forbidden_origin")

        for workspace_id, (status, code) in cases.items():
            admission = _admission(built, workspace_id)
            worktree = rows[workspace_id]
            head = {**admission, "head_oid": OID}
            answers = {
                "health": client.get(f"/api/v2/code/{workspace_id}/health", headers=APP_BEARER),
                "health_one": client.get(
                    f"/api/v2/code/{workspace_id}/health?worktree={worktree}", headers=APP_BEARER
                ),
                "fetch": _app_post(client, f"/api/v2/code/{workspace_id}/fetch", admission),
                "update": _app_post(
                    client, f"/api/v2/worktrees/{worktree}/update", {**head, "source": "base"}
                ),
                "abort": _app_post(client, f"/api/v2/worktrees/{worktree}/abort", head),
            }
            for name, answer in answers.items():
                assert _refusal(answer, status, code), (workspace_id, name)
        assert calls == []

        # A route these do not add still answers the untyped 404 an older server gives.
        older = _app_post(client, f"/api/v2/worktrees/{rows[untrusted]}/rebase", {})
        assert older.status_code == 404
        assert '"code"' not in older.text  # no typed code: the window reads an older server
