"""The window's routes for worktrees the app did not make (AC-10): list, remove or forget, adopt,
and move in. The routes answer the shapes `frontend/src/clients/code/outsideApi.ts` parses, over
spy services, and refuse with `roots_api` codes: a fixed message, never a path.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.routing import Route
from starlette.testclient import TestClient

from tests.app.test_workspaces import store_at
from tests.test_server import BASE, TOKEN, _p1_app
from tests.workspace_code.test_code_api import ORIGIN
from viki_agent import server
from viki_agent.code import roots_api, worktrees
from viki_agent.code.code_files import CodeError
from viki_agent.code.outside_worktrees import OutsideListing, OutsideRow
from viki_agent.code.projects import ProjectError
from viki_agent.code.roots_api import root_routes
from viki_agent.code.worktrees import OutsideRemoval, Worktree, WorktreeError
from viki_agent.storage import StateError
from viki_agent.vaults.vault_mutation import MutationError

WS = "11111111-1111-4111-8111-111111111111"
WT = "22222222-2222-4222-8222-222222222222"
OID = "a" * 40
EARLY = "2026-10-01T00:00:00.000Z"
TREE = "C:\\work\\someone\\src\\private-marker-tree"
LIST_URL = f"/api/v2/code/{WS}/outside-worktrees"
REMOVE_URL = f"/api/v2/code/{WS}/outside-worktrees/remove"
ADOPT_URL = f"/api/v2/code/{WS}/outside-worktrees/adopt"
MOVE_URL = f"/api/v2/worktrees/{WT}/move"

ADMISSION = {"policy_revision": 7, "root_physical_id": "12:345"}
BODIES: dict[str, dict[str, Any]] = {
    "remove": {**ADMISSION, "path": TREE, "head": OID, "ignored_count": 2, "unlock": False},
    "adopt": {**ADMISSION, "path": TREE, "name": "feature-x"},
    "move": {**ADMISSION, "name": "feature-x"},
}
URLS = {"list": LIST_URL, "remove": REMOVE_URL, "adopt": ADOPT_URL, "move": MOVE_URL}
POST_ROUTES = ["remove", "adopt", "move"]
SERVICE_CALL = {"list": "list", "remove": "remove_outside", "adopt": "adopt", "move": "move"}

BEARER = {"Authorization": "Bearer secret"}
AUTH = {**BEARER, "Origin": ORIGIN}
JSON = {**AUTH, "Content-Type": "application/json"}

# The values of the client's OUTSIDE_* lists (frontend/src/clients/code/outsideApi.ts).
CLIENT_CLASSES = {"outside", "missing", "unknown"}
CLIENT_VERDICTS = {
    "holds_base",
    "protected",
    "detached",
    "locked",
    "gone",
    "gone_unique",
    "has_changes",
    "only_here",
    "clean",
    "unreadable",
    "not_checked",
    "merged",
    "submodule",
    "unknown",
}
CLIENT_OUTCOMES = {"removed", "archived", "forgotten", "kept"}
CLIENT_REASONS = {
    "dirty",
    "git_refused",
    "unknown_state",
    "locked",
    "changed",
    "in_use",
    "pr_open",
    "unknown",
}


class Spy:
    """Both services in one: records each call and answers a well-formed result, or raises."""

    def __init__(self, raises: BaseException | None = None) -> None:
        self.calls: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []
        self.raises = raises
        self.listing = OutsideListing(
            (_row(ignored_count=6, ignored=(".env", "docs/work/")),), 2, ("main", "master")
        )
        self.removal = OutsideRemoval("removed")

    def _enter(self, name: str, args: tuple[Any, ...], kwargs: dict[str, Any]) -> None:
        self.calls.append((name, args, kwargs))
        if self.raises is not None:
            raise self.raises

    def list(self, workspace_id: str) -> OutsideListing:
        self._enter("list", (workspace_id,), {})
        return self.listing

    async def remove_outside(self, *args: Any, **kwargs: Any) -> OutsideRemoval:
        self._enter("remove_outside", args, kwargs)
        return self.removal

    async def adopt(self, *args: Any, **kwargs: Any) -> Worktree:
        self._enter("adopt", args, kwargs)
        return Worktree(WT, WS, "<folder>", "feature/x", OID, "ready", EARLY, EARLY)

    async def move(self, *args: Any, **kwargs: Any) -> Worktree:
        self._enter("move", args, kwargs)
        return Worktree(WT, WS, "<moved>", "feature/x", OID, "ready", EARLY, EARLY)


def _row(**changes: Any) -> OutsideRow:
    fields: dict[str, Any] = {
        "path": TREE,
        "branch": "feature/x",
        "head": OID,
        "kind": "outside",
        "verdict": "clean",
        "count": None,
        "lock_reason": "",
        "remove": True,
        "adopt": True,
        "forget": False,
        "unlock_needed": False,
    }
    return OutsideRow(**{**fields, **changes})


def _app(
    spy: Spy, *, origin_of: Callable[[Sequence[str]], Mapping[str, str]] | None = None
) -> Starlette:
    extra: dict[str, Any] = {} if origin_of is None else {"origin_of": origin_of}
    return Starlette(
        routes=root_routes(
            object(),  # type: ignore[arg-type]  # the session roots, never called here
            spy,  # type: ignore[arg-type]
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({ORIGIN}),
            workers=set(),
            outside=spy,  # type: ignore[arg-type]
            **extra,
        )
    )


def _call(client: TestClient, route: str, body: object = None, *, headers: Any = None) -> Any:
    headers = JSON if headers is None else headers
    if route == "list":
        return client.get(URLS[route], headers=headers)
    content = json.dumps(BODIES[route] if body is None else body)
    return client.post(URLS[route], content=content, headers=headers)


def _refused(response: Any, status: int, code: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert list(body) == ["error"]
    error = body["error"]
    assert set(error) == {"code", "message"}
    assert error["code"] == code and error["message"] and error["message"].isascii()
    assert "private-marker" not in response.text and "someone" not in response.text
    return error


# --- the answers --------------------------------------------------------------------------------


def test_list_answers_the_listing_as_the_client_reads_it() -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        response = _call(client, "list")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "rows": [
            {
                "path": TREE,
                "branch": "feature/x",
                "head": OID,
                "class": "outside",
                "verdict": "clean",
                "count": None,
                "lock_reason": "",
                "remove": True,
                "adopt": True,
                "forget": False,
                "unlock_needed": False,
                "ignored_count": 6,
                "ignored": [".env", "docs/work/"],
                "merge": None,
                "pr_number": None,
                "pr_open": False,
            }
        ],
        "claude_count": 2,
        "base": ["main", "master"],
    }
    assert spy.calls == [("list", (WS,), {})]


def test_list_sends_a_merged_row_with_its_proof_and_a_locked_row_keeps_its_verdict() -> None:
    spy = Spy()
    spy.listing = OutsideListing(
        (
            _row(verdict="merged", merge="pr", pr_number=9),
            _row(path="/outside/git", verdict="merged", merge="git"),
            _row(path="/outside/held", verdict="locked", merge="git", unlock_needed=True),
            _row(path="/outside/open", verdict="has_changes", count=2, pr_number=4, pr_open=True),
        ),
        0,
        ("main",),
    )
    with TestClient(_app(spy)) as client:
        rows = _call(client, "list").json()["rows"]
    assert [row["verdict"] for row in rows] == ["merged", "merged", "locked", "has_changes"]
    assert {row["verdict"] for row in rows} <= CLIENT_VERDICTS
    assert [(row["merge"], row["pr_number"], row["pr_open"]) for row in rows] == [
        ("pr", 9, False),
        ("git", None, False),
        ("git", None, False),
        (None, 4, True),
    ]
    assert rows[0]["remove"] is True and rows[2]["unlock_needed"] is True


def test_list_sends_a_null_ignored_count_when_the_probe_did_not_read_it() -> None:
    spy = Spy()
    spy.listing = OutsideListing((_row(verdict="not_checked"),), 0, ("main",))
    with TestClient(_app(spy)) as client:
        [row] = _call(client, "list").json()["rows"]
    assert (row["verdict"], row["remove"]) == ("not_checked", True)
    assert (row["ignored_count"], row["ignored"]) == (None, [])


def test_list_sends_a_submodule_row_as_submodule_with_no_action() -> None:
    spy = Spy()
    spy.listing = OutsideListing(
        (_row(verdict="submodule", remove=False, adopt=False),), 0, ("main",)
    )
    with TestClient(_app(spy)) as client:
        [row] = _call(client, "list").json()["rows"]
    assert row["verdict"] == "submodule" and row["verdict"] in CLIENT_VERDICTS
    assert not any(row[key] for key in ("remove", "adopt", "forget", "unlock_needed"))


def test_list_runs_the_whole_service_call_on_one_worker_thread() -> None:
    """A Git pin binds its thread, so the listing is one unit: one call, off the loop."""
    import threading

    seen: list[int] = []

    class Threaded(Spy):
        def list(self, workspace_id: str) -> OutsideListing:
            seen.append(threading.get_ident())
            return super().list(workspace_id)

    with TestClient(_app(Threaded())) as client:
        assert _call(client, "list").status_code == 200
    assert len(seen) == 1 and seen[0] != threading.main_thread().ident


@pytest.mark.parametrize(
    ("verdict", "kind"),
    [
        pytest.param("none", "outside", id="verdict-none"),
        pytest.param("a_later_verdict", "outside", id="verdict-unlisted"),
        pytest.param("clean", "main", id="class-unlisted"),
    ],
)
def test_list_sends_only_values_the_client_lists_and_strips_actions_of_others(
    verdict: str, kind: str
) -> None:
    spy = Spy()
    spy.listing = OutsideListing(
        (_row(verdict=verdict, kind=kind), _row(path="D:\\other", verdict="has_changes", count=3)),
        0,
        ("main",),
    )
    with TestClient(_app(spy)) as client:
        rows = _call(client, "list").json()["rows"]
    odd, fine = rows
    assert odd["class"] in CLIENT_CLASSES and odd["verdict"] in CLIENT_VERDICTS
    assert not any(odd[key] for key in ("remove", "adopt", "forget", "unlock_needed"))
    assert (fine["class"], fine["verdict"], fine["count"]) == ("outside", "has_changes", 3)
    assert fine["remove"] is True


@pytest.mark.parametrize("outcome", sorted(CLIENT_OUTCOMES))
def test_remove_answers_outcome_and_reason(outcome: str) -> None:
    spy = Spy()
    went = 3 if outcome in ("removed", "archived") else None
    spy.removal = OutsideRemoval(outcome, "locked" if outcome == "kept" else None, went)  # type: ignore[arg-type]
    with TestClient(_app(spy)) as client:
        response = _call(client, "remove")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "outcome": outcome,
        "reason": "locked" if outcome == "kept" else None,
        "ignored_count": went,
    }


@pytest.mark.parametrize("reason", sorted(CLIENT_REASONS - {"unknown"}))
def test_remove_keeps_every_reason_the_client_lists_as_it_is(reason: str) -> None:
    spy = Spy()
    spy.removal = OutsideRemoval("kept", reason)  # type: ignore[arg-type]
    with TestClient(_app(spy)) as client:
        answered = _call(client, "remove").json()
    assert answered == {"outcome": "kept", "reason": reason, "ignored_count": None}


def test_remove_maps_a_reason_the_client_lacks_to_unknown() -> None:
    spy = Spy()
    spy.removal = OutsideRemoval("kept", "a_later_reason")  # type: ignore[arg-type]
    with TestClient(_app(spy)) as client:
        answered = _call(client, "remove").json()
    assert answered == {"outcome": "kept", "reason": "unknown", "ignored_count": None}
    assert answered["reason"] in CLIENT_REASONS


def test_the_bodies_reach_the_services_as_the_client_sent_them() -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        assert _call(client, "remove", {**BODIES["remove"], "unlock": True}).status_code == 200
        unread = {**BODIES["remove"], "ignored_count": None}
        assert _call(client, "remove", unread).status_code == 200
        assert _call(client, "adopt").status_code == 200
        assert _call(client, "adopt", {**BODIES["adopt"], "name": None}).status_code == 200
        assert _call(client, "move").status_code == 200
    assert spy.calls == [
        (
            "remove_outside",
            (WS, 7, "12:345", TREE),
            {"head": OID, "ignored_count": 2, "unlock": True},
        ),
        (
            "remove_outside",
            (WS, 7, "12:345", TREE),
            {"head": OID, "ignored_count": None, "unlock": False},
        ),
        ("adopt", (WS, 7, "12:345", TREE, "feature-x"), {}),
        ("adopt", (WS, 7, "12:345", TREE, None), {}),
        ("move", (WT, "feature-x", 7, "12:345"), {}),
    ]


@pytest.mark.parametrize("route", ["adopt", "move"])
def test_adopt_and_move_answer_the_worktree(route: str) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        response = _call(client, route)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "worktree": {
            "worktree_id": WT,
            "workspace_id": WS,
            "path": "<folder>" if route == "adopt" else "<moved>",
            "branch": "feature/x",
            "base_oid": OID,
            "state": "ready",
            "created_at": EARLY,
            "updated_at": EARLY,
        }
    }


@pytest.mark.parametrize("route", ["adopt", "move"])
def test_adopt_and_move_carry_the_origin_when_the_app_gives_one(route: str) -> None:
    asked: list[Sequence[str]] = []

    def origins(ids: Sequence[str]) -> Mapping[str, str]:
        asked.append(list(ids))
        return {WT: "adopted"}

    with TestClient(_app(Spy(), origin_of=origins)) as client:
        answered = _call(client, route).json()
    assert answered["worktree"]["origin"] == "adopted"
    assert asked == [[WT]]


def test_the_managed_list_carries_each_rows_origin() -> None:
    class Listing(Spy):
        def list(self, limit: int) -> tuple[list[Worktree], bool]:  # type: ignore[override]
            other = "33333333-3333-4333-8333-333333333333"
            return [
                Worktree(WT, WS, "a", "b1", OID, "ready", EARLY, EARLY),
                Worktree(other, WS, "c", "b2", OID, "ready", EARLY, EARLY),
            ], False

    with TestClient(_app(Listing(), origin_of=lambda ids: {WT: "adopted"})) as client:
        rows = client.get("/api/v2/worktrees", headers=AUTH).json()["worktrees"]
    assert [(row["worktree_id"] == WT, row.get("origin")) for row in rows] == [
        (True, "adopted"),
        (False, None),
    ]


# --- the gate: origin, token, id, query, body ---------------------------------------------------

ALL_ROUTES = ["list", *POST_ROUTES]


@pytest.mark.parametrize("route", ALL_ROUTES)
def test_a_wrong_origin_is_403_and_reaches_no_service(route: str) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        headers = {**BEARER, "Origin": "https://evil.invalid", "Content-Type": "application/json"}
        response = _call(client, route, headers=headers)
    _refused(response, 403, "forbidden_origin")
    assert spy.calls == []


@pytest.mark.parametrize("route", POST_ROUTES)
def test_a_post_without_an_origin_is_403(route: str) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        response = _call(client, route, headers={**BEARER, "Content-Type": "application/json"})
    _refused(response, 403, "forbidden_origin")
    assert spy.calls == []


@pytest.mark.parametrize("route", ALL_ROUTES)
def test_a_missing_or_wrong_token_is_401_and_reaches_no_service(route: str) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        for headers in (
            {"Origin": ORIGIN, "Content-Type": "application/json"},
            {"Authorization": "Bearer nope", "Origin": ORIGIN, "Content-Type": "application/json"},
        ):
            _refused(_call(client, route, headers=headers), 401, "unauthorized")
    assert spy.calls == []


@pytest.mark.parametrize(
    ("route", "url", "code"),
    [
        pytest.param("list", "/api/v2/code/not-a-uuid/outside-worktrees", "unknown_workspace"),
        pytest.param(
            "remove", "/api/v2/code/not-a-uuid/outside-worktrees/remove", "unknown_workspace"
        ),
        pytest.param(
            "adopt", "/api/v2/code/not-a-uuid/outside-worktrees/adopt", "unknown_workspace"
        ),
        pytest.param("move", "/api/v2/worktrees/not-a-uuid/move", "unknown_worktree"),
    ],
    ids=lambda value: value if isinstance(value, str) and "/" not in value else None,
)
def test_a_path_id_that_is_not_a_uuid_is_404(route: str, url: str, code: str) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        if route == "list":
            response = client.get(url, headers=AUTH)
        else:
            response = client.post(url, content=json.dumps(BODIES[route]), headers=JSON)
    _refused(response, 404, code)
    assert spy.calls == []


@pytest.mark.parametrize("route", ALL_ROUTES)
def test_a_query_string_is_400_invalid_query(route: str) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        if route == "list":
            response = client.get(URLS[route] + "?x=1", headers=AUTH)
        else:
            response = client.post(
                URLS[route] + "?x=1", content=json.dumps(BODIES[route]), headers=JSON
            )
    _refused(response, 400, "invalid_query")
    assert spy.calls == []


def _bad_bodies() -> list[Any]:
    cases: list[Any] = []
    for route in POST_ROUTES:
        good = BODIES[route]
        cases.append(pytest.param(route, {**good, "extra": 1}, id=f"{route}-unknown-key"))
        for key in good:
            cases.append(
                pytest.param(
                    route,
                    {k: v for k, v in good.items() if k != key},
                    id=f"{route}-without-{key}",
                )
            )
        cases.append(pytest.param(route, {**good, "policy_revision": 0}, id=f"{route}-revision-0"))
        cases.append(
            pytest.param(route, {**good, "root_physical_id": 5}, id=f"{route}-physical-int")
        )
        cases.append(pytest.param(route, ["list"], id=f"{route}-not-an-object"))
        if "name" in good:
            cases.append(pytest.param(route, {**good, "name": 5}, id=f"{route}-name-int"))
            cases.append(pytest.param(route, {**good, "name": "n" * 201}, id=f"{route}-name-long"))
    for key, value, label in (
        ("path", "", "path-empty"),
        ("path", 5, "path-int"),
        ("path", "a\u0000b", "path-nul"),
        ("path", "a\nb", "path-newline"),
        ("path", "p" * 1025, "path-long"),
        ("path", "\ud800", "path-surrogate"),
    ):
        cases.append(pytest.param("remove", {**BODIES["remove"], key: value}, id=f"remove-{label}"))
        cases.append(pytest.param("adopt", {**BODIES["adopt"], key: value}, id=f"adopt-{label}"))
    for value, label in (
        ("A" * 40, "upper"),
        (OID[:39], "short"),
        (None, "null"),
        (5, "int"),
        ("g" * 40, "not-hex"),
    ):
        cases.append(
            pytest.param("remove", {**BODIES["remove"], "head": value}, id=f"head-{label}")
        )
    for value, label in (("yes", "string"), (1, "int"), (None, "null")):
        cases.append(
            pytest.param("remove", {**BODIES["remove"], "unlock": value}, id=f"unlock-{label}")
        )
    for value, label in ((-1, "negative"), ("2", "string"), (True, "bool"), (2.0, "float")):
        cases.append(
            pytest.param(
                "remove", {**BODIES["remove"], "ignored_count": value}, id=f"ignored-{label}"
            )
        )
    cases.append(pytest.param("move", {**BODIES["move"], "name": None}, id="move-name-null"))
    return cases


@pytest.mark.parametrize(("route", "body"), _bad_bodies())
def test_a_body_that_is_not_exactly_the_shape_is_400_invalid_body(route: str, body: Any) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        response = client.post(URLS[route], content=json.dumps(body), headers=JSON)
    _refused(response, 400, "invalid_body")
    assert spy.calls == []


@pytest.mark.parametrize("route", POST_ROUTES)
def test_a_body_that_is_not_json_is_400_and_one_over_the_limit_is_413(route: str) -> None:
    spy = Spy()
    with TestClient(_app(spy)) as client:
        _refused(client.post(URLS[route], content="{", headers=JSON), 400, "invalid_body")
        _refused(
            client.post(URLS[route], content="{}", headers={**AUTH, "Content-Type": "text/plain"}),
            400,
            "invalid_body",
        )
        big = json.dumps(BODIES[route]).ljust(roots_api.MAX_BODY_BYTES + 1)
        _refused(client.post(URLS[route], content=big, headers=JSON), 413, "too_large")
    assert spy.calls == []


# --- every code a service can raise -------------------------------------------------------------

# code -> (status, fixed message), for each code the new services add.
NEW_CODES: dict[str, tuple[int, str]] = {
    "invalid_name": (
        400,
        "Names can use lowercase letters, numbers, and . _ - (up to 64 characters).",
    ),
    "name_taken": (409, "A worktree with this name already exists. Choose a different name."),
    "denied_location": (409, "VIKI Agent can't use this worktree's location."),
    "main_worktree": (409, "This is the project's main folder, not a linked worktree."),
    "already_managed": (409, "VIKI Agent already manages this worktree."),
    "not_listed": (409, "Git doesn't list this worktree any more. Refresh the list."),
    "holds_base": (409, "This worktree holds the project's main branch."),
    "detached_head": (409, "This worktree isn't on a branch."),
    "not_adopted": (409, "Only a worktree you adopted can move in."),
    "work_home_unusable": (503, "Can't use the work folder. Check its location in Settings."),
    "other_volume": (409, "The worktree and the work folder are on different drives."),
    "has_chats": (409, "Chats are tied to this folder, so it can't move."),
    "locked": (409, "This worktree is locked. Unlock it first."),
    "submodule": (409, "This worktree has a submodule, which Git can't move."),
    "embedded_repo": (409, "This worktree holds another Git repository, which Git can't move."),
    "in_progress": (409, "Finish the merge, rebase, or similar step in this worktree first."),
}
# The codes the services raise that the routes already mapped.
OLD_CODES: dict[str, int] = {
    "unknown_workspace": 404,
    "unknown_worktree": 404,
    "trust_required": 409,
    "workspace_changed": 409,
    "root_unavailable": 409,
    "not_repository": 409,
    "worktree_not_ready": 409,
    "worktree_busy": 409,
    "worktree_in_use": 409,
    "bot_copy_root": 409,
    "invalid_branch": 400,
    "vault_locked": 423,
    "git_unavailable": 503,
    "git_failed": 503,
    "unavailable": 503,
}
# What each service call can raise: the codes the plan's service text lists.
ADOPT_CODES = [
    "invalid_name",
    "name_taken",
    "denied_location",
    "main_worktree",
    "already_managed",
    "not_listed",
    "holds_base",
    "detached_head",
    "invalid_branch",
    "git_failed",
    "unavailable",
    "unknown_workspace",
    "trust_required",
    "not_repository",
    "workspace_changed",
    "vault_locked",
]
REMOVE_CODES = [
    "worktree_busy",
    "not_listed",
    "main_worktree",
    "denied_location",
    "already_managed",
    "holds_base",
    "detached_head",
    "invalid_branch",
    "git_failed",
    "unavailable",
    "unknown_workspace",
    "trust_required",
    "not_repository",
    "workspace_changed",
    "vault_locked",
]
MOVE_CODES = [
    "invalid_name",
    "unknown_worktree",
    "worktree_not_ready",
    "bot_copy_root",
    "not_adopted",
    "worktree_busy",
    "work_home_unusable",
    "name_taken",
    "other_volume",
    "worktree_in_use",
    "has_chats",
    "not_listed",
    "locked",
    "submodule",
    "embedded_repo",
    "in_progress",
    "git_failed",
    "unavailable",
    "trust_required",
    "workspace_changed",
]
LIST_CODES = [
    "unknown_workspace",
    "trust_required",
    "git_unavailable",
    "not_repository",
    "git_failed",
]


def _expected(code: str) -> tuple[int, str]:
    if code in NEW_CODES:
        return NEW_CODES[code]
    return OLD_CODES[code], roots_api._MESSAGES[code]


def test_every_new_code_has_a_status_and_a_fixed_message() -> None:
    for code, (status, message) in NEW_CODES.items():
        assert roots_api._STATUS[code] == status, code
        assert roots_api._MESSAGES[code] == message, code
        assert message.isascii() and "private" not in message
    for code, status in OLD_CODES.items():
        assert roots_api._STATUS[code] == status, code
    # every raised code is mapped: an unmapped one would answer `unavailable`
    for code in {*ADOPT_CODES, *REMOVE_CODES, *MOVE_CODES, *LIST_CODES}:
        assert code in roots_api._STATUS and code in roots_api._MESSAGES, code
    assert set(roots_api._STATUS) == set(roots_api._MESSAGES)


CASES = [
    pytest.param(route, code, id=f"{route}-{code}")
    for route, codes in (
        ("adopt", ADOPT_CODES),
        ("remove", REMOVE_CODES),
        ("move", MOVE_CODES),
        ("list", LIST_CODES),
    )
    for code in codes
]


@pytest.mark.parametrize(("route", "code"), CASES)
def test_each_service_refusal_has_its_status_and_a_fixed_message(
    caplog: pytest.LogCaptureFixture, route: str, code: str
) -> None:
    error_type = CodeError if route == "list" else WorktreeError
    raised = error_type(code)
    raised.args = (TREE,)
    spy = Spy(raised)
    status, message = _expected(code)
    with caplog.at_level(logging.WARNING), TestClient(_app(spy)) as client:
        response = _call(client, route)
    error = _refused(response, status, code)
    assert error["message"] == message
    assert [r for r in caplog.records if r.name == roots_api.__name__] == []
    assert [name for name, _, _ in spy.calls] == [SERVICE_CALL[route]]


@pytest.mark.parametrize("route", ALL_ROUTES)
@pytest.mark.parametrize(
    ("raised", "status", "code"),
    [
        pytest.param(MutationError("stale_root"), 409, "root_unavailable", id="mutation-stale"),
        pytest.param(MutationError("vault_locked"), 423, "vault_locked", id="mutation-locked"),
        pytest.param(StateError("unavailable"), 503, "unavailable", id="state"),
        pytest.param(WorktreeError("a_code_nobody_mapped"), 503, "unavailable", id="unmapped"),
    ],
)
def test_other_exception_classes_map_as_the_neighbouring_routes_do(
    route: str, raised: Exception, status: int, code: str
) -> None:
    with TestClient(_app(Spy(raised))) as client:
        response = _call(client, route)
    _refused(response, status, code)


@pytest.mark.parametrize("route", ALL_ROUTES)
def test_anything_else_is_503_unavailable_with_one_warning_naming_the_type(
    caplog: pytest.LogCaptureFixture, route: str
) -> None:
    with caplog.at_level(logging.WARNING), TestClient(_app(Spy(OSError(TREE)))) as client:
        response = _call(client, route)
    _refused(response, 503, "unavailable")
    records = [r for r in caplog.records if r.name == roots_api.__name__]
    assert [(r.levelno, r.getMessage()) for r in records] == [
        (logging.WARNING, "roots route failed (OSError)")
    ]


# --- the app's wiring ---------------------------------------------------------------------------


def test_the_app_registers_the_four_routes(tmp_path: Path) -> None:
    app = _p1_app(tmp_path)
    found = {
        (method, route.path)
        for route in app.routes
        if isinstance(route, Route)
        and ("outside-worktrees" in route.path or route.path.endswith("/move"))
        for method in route.methods or ()
        if method != "HEAD"
    }
    assert found == {
        ("GET", "/api/v2/code/{workspace_id}/outside-worktrees"),
        ("POST", "/api/v2/code/{workspace_id}/outside-worktrees/remove"),
        ("POST", "/api/v2/code/{workspace_id}/outside-worktrees/adopt"),
        ("POST", "/api/v2/worktrees/{worktree_id}/move"),
    }


def test_the_wired_list_route_reaches_the_real_service(tmp_path: Path) -> None:
    """An unknown folder is the repository gate's `unknown_workspace`, not a missing route."""
    app = _p1_app(tmp_path)
    with TestClient(app, base_url=BASE) as client:
        response = client.get(LIST_URL, headers={"authorization": f"Bearer {TOKEN}"})
    _refused(response, 404, "unknown_workspace")


def test_has_transcripts_asks_each_account_home_for_the_folders_transcript_folder(
    tmp_path: Path,
) -> None:
    from viki_agent.catalog import project_dir

    first, second = tmp_path / "one", tmp_path / "two"
    folder = tmp_path / "tree"
    ask = server.transcripts_in(lambda: (first, second))
    assert ask(folder) is False
    project_dir(second, folder).mkdir(parents=True)
    assert ask(folder) is True
    assert ask(tmp_path / "other") is False


def test_has_transcripts_never_raises_and_reads_a_failure_as_a_transcript(tmp_path: Path) -> None:
    def broken() -> Sequence[Path]:
        raise OSError("private-marker")

    assert server.transcripts_in(broken)(tmp_path / "tree") is True


def test_the_outside_service_admits_adoption_only_when_the_project_service_does(
    tmp_path: Path,
) -> None:
    seen: list[str] = []

    def admit(raw: str, present: bool = True) -> Path:
        seen.append(raw)
        if "no" in raw:
            raise ProjectError("denied_location")
        if "boom" in raw:
            raise RuntimeError("private-marker")
        return Path(raw)

    asks = server.admitting(admit)
    assert asks(Path("yes")) is True
    assert asks(Path("no")) is False
    assert asks(Path("boom")) is False
    assert len(seen) == 3


def test_origins_are_read_from_the_store_in_one_call(tmp_path: Path) -> None:
    store = store_at(tmp_path)
    adopted = {
        "name": "adopted-one",
        "origin": "adopted",
        "owner_session": None,
        "purpose": "",
        "pinned": False,
    }
    for worktree_id, detail in ((WT, adopted), ("33333333-3333-4333-8333-333333333333", None)):
        store.insert_worktree(
            {
                "worktree_id": worktree_id,
                "workspace_id": WS,
                "path": str(tmp_path / worktree_id),
                "branch": "b",
                "base_oid": OID,
                "state": "creating",
                "created_at": EARLY,
                "updated_at": EARLY,
            },
            limit=worktrees.MAX_WORKTREES,
            detail=detail,  # type: ignore[arg-type]
        )
    origins = server.worktree_origins(store)
    assert origins([WT, "33333333-3333-4333-8333-333333333333", "unknown"]) == {
        WT: "adopted",
        "33333333-3333-4333-8333-333333333333": "ui",
    }
