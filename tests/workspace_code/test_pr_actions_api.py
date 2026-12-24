"""The pull request write routes (`pr_actions_api`): over a stub service recording each call, over
the real `PullActions` with a stand-in for `gh`, and mounted in the real `create_app`.

The gate (the window's Bearer, a listed Origin, a canonical worktree id, no query, one exact
body) refuses before any service call; each code the service raises answers its status with a
fixed message; a client that leaves does not cancel a write; no `viki-agent` grant opens these
routes. No `gh` ever runs and nothing reaches the network.
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.applications import Starlette
from starlette.routing import Route
from starlette.testclient import TestClient

from tests.test_server import BASE, _p1_app
from tests.test_server import BEARER as WINDOW_BEARER
from tests.test_server import ORIGIN as APP_ORIGIN
from tests.workspace_code.test_code_api import ORIGIN
from tests.workspace_code.test_code_git import needs_git
from tests.workspace_code.test_issues import Done
from tests.workspace_code.test_pr_actions import BRANCH, PULL, REPO, Rig
from tests.workspace_code.test_pulls import _out
from tests.workspace_code.test_roots_api import (
    ALPHA,
    BEARER,
    HANG_GUARD_S,
    JSON,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent import server
from viki_agent.app.agent_grants import AgentGrants
from viki_agent.code import pr_actions_api
from viki_agent.code.code_files import CodeError
from viki_agent.code.pr_actions import Created, Merged, PullActions, Readied
from viki_agent.code.pr_actions_api import (
    MAX_BODY_BYTES,
    MAX_PR_ACTION_REQUESTS,
    OWNER_GATES,
    pr_action_routes,
)
from viki_agent.code.worktree_rules import Decision
from viki_agent.code.worktrees import WorktreeService
from viki_agent.session import SessionManager
from viki_agent.storage import StateError

WT = "22222222-2222-4222-8222-222222222222"
OID = "a" * 40
TITLE = "Fix login redirect"
URL = "https://github.com/octo/repo/pull/41"
SECRETS = (WT, OID, TITLE, URL, BRANCH, "secret")
ADMISSION = {"policy_revision": 7, "root_physical_id": "12:345"}
ROUTES: dict[str, tuple[str, dict[str, Any]]] = {
    "create": (
        f"/api/v2/worktrees/{WT}/pull-request/create",
        {**ADMISSION, "head_oid": OID, "title": TITLE, "base": "main"},
    ),
    "ready": (
        f"/api/v2/worktrees/{WT}/pull-request/ready",
        {**ADMISSION, "number": 41, "head_oid": OID},
    ),
    "merge": (
        f"/api/v2/worktrees/{WT}/pull-request/merge",
        {**ADMISSION, "number": 41, "head_oid": OID, "base": "main"},
    ),
}
CLEANUP = Decision(WT, "remove", "merged", None, None, None)


class Stub:
    """Stands in for `PullActions`: records each call and answers a well-formed result, or raises
    what it was given. With `gate` a call waits there once `entered` has seen `expect` calls."""

    def __init__(self, raises: BaseException | None = None) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.raises = raises
        self.merged = Merged("merged", 41, CLEANUP)
        self.gate: asyncio.Event | None = None
        self.entered: asyncio.Event | None = None
        self.expect = 1
        self.log: list[str] = []

    async def _act(self, name: str, args: tuple[Any, ...]) -> None:
        self.calls.append((name, args))
        if self.entered is not None and len(self.calls) == self.expect:
            self.entered.set()
        self.log.append("started")
        if self.gate is not None:
            await self.gate.wait()
        if self.raises is not None:
            raise self.raises
        self.log.append("finished")

    async def create(self, *args: Any) -> Created:
        await self._act("create", args)
        return Created(41, URL)

    async def ready(self, *args: Any) -> Readied:
        await self._act("ready", args)
        return Readied(41)

    async def merge(self, *args: Any) -> Merged:
        await self._act("merge", args)
        return self.merged


def _app(actions: Any, workers: set[asyncio.Task[Any]] | None = None) -> Starlette:
    return Starlette(
        routes=pr_action_routes(
            actions,
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({ORIGIN}),
            workers=set() if workers is None else workers,
        )
    )


def post(client: TestClient, url: str, fields: Any = None, **kwargs: Any) -> Any:
    headers = kwargs.pop("headers", JSON)
    content = kwargs.pop("content", None)
    return client.post(
        url, content=json.dumps(fields) if content is None else content, headers=headers
    )


def call(client: TestClient, route: str, **headers: str) -> Any:
    """The route's well-formed request, with `headers` replacing the defaults."""
    url, fields = ROUTES[route]
    return post(client, url, fields, headers=headers if headers else JSON)


def _refused(response: Any, status: int, code: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert list(body) == ["error"]
    error = body["error"]
    assert set(error) == {"code", "message"}
    assert error["code"] == code and error["message"] and error["message"].isascii()
    for secret in SECRETS:
        assert secret not in response.text
    return error


def _answer(response: Any, status: int = 200) -> Any:
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


# --- the routes and their answers ---------------------------------------------------------------


def test_the_routes_are_exactly_the_owner_gates() -> None:
    app = _app(Stub())
    routes = {
        (method, route.path)
        for route in app.routes
        if isinstance(route, Route)
        for method in route.methods or set()
        if method != "HEAD"
    }
    assert routes == OWNER_GATES
    assert {
        ("POST", "/api/v2/worktrees/{worktree_id}/pull-request/create"),
        ("POST", "/api/v2/worktrees/{worktree_id}/pull-request/ready"),
        ("POST", "/api/v2/worktrees/{worktree_id}/pull-request/merge"),
    } == OWNER_GATES


def test_each_route_answers_the_contract_and_passes_the_body_as_sent() -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        created = _answer(call(client, "create"), 201)
        readied = _answer(call(client, "ready"))
        merged = _answer(call(client, "merge"))
        stub.merged = Merged("merged", 41, Decision(WT, "keep", "live", None, None, None))
        kept = _answer(call(client, "merge"))
        stub.merged = Merged("queued", 41, None)
        queued = _answer(call(client, "merge"))
    assert created == {"outcome": "created", "number": 41, "url": URL}
    assert list(created) == ["outcome", "number", "url"]
    assert readied == {"outcome": "ready", "number": 41}
    assert merged == {
        "outcome": "merged",
        "number": 41,
        "cleanup": {
            "worktree_id": WT,
            "action": "remove",
            "reason": "merged",
            "idle_since": None,
            "eligible_at": None,
            "bytes": None,
        },
    }
    assert kept["cleanup"]["action"] == "keep" and kept["cleanup"]["reason"] == "live"
    assert queued == {"outcome": "queued", "number": 41, "cleanup": None}
    assert stub.calls == [
        ("create", (WT, 7, "12:345", OID, TITLE, "main")),
        ("ready", (WT, 7, "12:345", 41, OID)),
        *[("merge", (WT, 7, "12:345", 41, OID, "main"))] * 3,
    ]


def test_a_created_draft_without_a_link_answers_nulls() -> None:
    class NoLink(Stub):
        async def create(self, *args: Any) -> Created:
            await self._act("create", args)
            return Created(None, None)

    with TestClient(_app(NoLink())) as client:
        body = _answer(call(client, "create"), 201)
    assert body == {"outcome": "created", "number": None, "url": None}


# --- the gate: Bearer, Origin, path id, query, method -------------------------------------------


@pytest.mark.parametrize("route", ROUTES)
def test_every_route_needs_the_window_bearer(route: str) -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        for bearer in ({}, {"Authorization": "Bearer other"}, {"Authorization": "secret"}):
            headers = {"Origin": ORIGIN, "Content-Type": "application/json", **bearer}
            _refused(call(client, route, **headers), 401, "unauthorized")
    assert stub.calls == []


@pytest.mark.parametrize("route", ROUTES)
def test_every_route_needs_a_listed_origin(route: str) -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        plain = {**BEARER, "Content-Type": "application/json"}
        _refused(call(client, route, **plain), 403, "forbidden_origin")
        for origin in ("https://evil.invalid", "null", ORIGIN + "/"):
            _refused(call(client, route, **{**JSON, "Origin": origin}), 403, "forbidden_origin")
        assert stub.calls == []
        _answer(call(client, route), 201 if route == "create" else 200)
    assert len(stub.calls) == 1


@pytest.mark.parametrize("route", ROUTES)
def test_a_non_canonical_worktree_id_is_404(route: str) -> None:
    url, fields = ROUTES[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        for raw in (ALPHA.upper(), f"{{{ALPHA}}}", ALPHA.replace("-", ""), f"urn:uuid:{ALPHA}"):
            _refused(post(client, url.replace(WT, raw), fields), 404, "unknown_worktree")
    assert stub.calls == []


@pytest.mark.parametrize("query", ["?x=1", "?number=41", "?a", "?="])
@pytest.mark.parametrize("route", ROUTES)
def test_any_query_is_400_invalid_query(route: str, query: str) -> None:
    url, fields = ROUTES[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        _refused(post(client, url + query, fields), 400, "invalid_query")
    assert stub.calls == []


def test_another_method_is_405() -> None:
    stub = Stub()
    with TestClient(_app(stub)) as client:
        for url, _fields in ROUTES.values():
            assert client.get(url, headers=JSON).status_code == 405
            assert client.put(url, headers=JSON).status_code == 405
    assert stub.calls == []


# --- the body -----------------------------------------------------------------------------------

DROP = object()
OIDS_BAD: list[Any] = ["a" * 39, "a" * 41, "A" * 40, "g" * 40, "a" * 64, "", 5, None]
BAD_VALUES: dict[str, list[Any]] = {
    "policy_revision": [0, -1, 9_007_199_254_740_992, True, "1", 1.0, None],
    "root_physical_id": ["", "1", "1:", "a:1", "1:2\n", 12, None],
    "head_oid": OIDS_BAD,
    "number": [0, -1, 2**31, True, "41", 41.0, None],
    "title": [41, None, ["x"], {"t": "x"}],
    "base": ["", "-main", "a..b", "HEAD", "x" * 101, "main\n", 5, None],
}


def _bad_bodies() -> list[Any]:
    cases = []
    for route, (_url, fields) in ROUTES.items():
        for key in fields:
            for index, value in enumerate([DROP, *BAD_VALUES[key]]):
                cases.append(pytest.param(route, key, value, id=f"{route}-{key}-{index}"))
        cases.append(pytest.param(route, "extra", 1, id=f"{route}-extra"))
    # A title only create takes; a number only ready and merge take; a base only create and merge
    # take.
    cases.append(pytest.param("ready", "title", TITLE, id="ready-title"))
    cases.append(pytest.param("ready", "base", "main", id="ready-base"))
    cases.append(pytest.param("merge", "title", TITLE, id="merge-title"))
    cases.append(pytest.param("create", "number", 41, id="create-number"))
    return cases


@pytest.mark.parametrize(("route", "key", "value"), _bad_bodies())
def test_a_body_of_any_other_shape_is_400_invalid_body(route: str, key: str, value: Any) -> None:
    url, fields = ROUTES[route]
    if value is DROP:
        body = {name: item for name, item in fields.items() if name != key}
    else:
        body = {**fields, key: value}
    stub = Stub()
    with TestClient(_app(stub)) as client:
        _refused(post(client, url, body), 400, "invalid_body")
    assert stub.calls == []


@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize("raw", ["", "{", "[]", "null", '"x"', "5", "NaN", b"\xff\xfe"])
def test_a_body_that_is_not_one_json_object_is_400_invalid_body(
    route: str, raw: str | bytes
) -> None:
    url, _fields = ROUTES[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        _refused(post(client, url, content=raw), 400, "invalid_body")
    assert stub.calls == []


@pytest.mark.parametrize("route", ROUTES)
def test_a_duplicate_key_or_another_content_type_is_400_invalid_body(route: str) -> None:
    url, fields = ROUTES[route]
    first = next(iter(fields))
    duplicate = json.dumps(fields)[:-1] + "," + json.dumps({first: fields[first]})[1:]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        _refused(post(client, url, content=duplicate), 400, "invalid_body")
        for extra in ({"Content-Type": "text/plain"}, {"Content-Encoding": "gzip"}):
            response = post(client, url, fields, headers={**JSON, **extra})
            _refused(response, 400, "invalid_body")
    assert stub.calls == []


@pytest.mark.parametrize("route", ROUTES)
def test_a_body_over_the_limit_is_413_too_large(route: str) -> None:
    url, fields = ROUTES[route]
    stub = Stub()
    with TestClient(_app(stub)) as client:
        too_big = post(client, url, content=json.dumps(fields).ljust(MAX_BODY_BYTES + 1))
        _refused(too_big, 413, "too_large")
        assert stub.calls == []
        _answer(
            post(client, url, content=json.dumps(fields).ljust(MAX_BODY_BYTES)),
            201 if route == "create" else 200,
        )
    assert [name for name, _args in stub.calls] == [route]


# --- every code the service can raise -----------------------------------------------------------

_REFUSED = "GitHub didn't accept it. Open the pull request on GitHub to see why."
# The plan's table: each code's status, and the words it fixes.
STATUS = {
    code: status
    for status, codes in {
        400: "invalid_body",
        404: "unknown_worktree",
        409: "bot_copy pr_busy stale_review not_pushed pr_exists no_base pr_changed "
        "create_refused ready_refused merge_refused gh_missing gh_signed_out not_github "
        "trust_required workspace_changed worktree_not_ready worktree_moved",
        429: "overloaded",
        503: "gh_timeout gh_failed merge_unconfirmed",
    }.items()
    for code in codes.split()
}
MESSAGES = {
    "pr_busy": "This pull request is already being changed.",
    "not_pushed": "Push this branch first.",
    "pr_exists": "This branch already has an open pull request.",
    "no_base": "This project's base branch isn't on the same GitHub repository.",
    "pr_changed": "The pull request changed on GitHub. Refresh and try again.",
    "create_refused": _REFUSED,
    "ready_refused": _REFUSED,
    "merge_refused": _REFUSED,
    "gh_timeout": "GitHub didn't answer in time. Refresh to see whether it went through.",
    "merge_unconfirmed": (
        "The merge was sent, but VIKI couldn't read the result. Refresh to see whether it finished."
    ),
}


def test_the_clients_refusal_list_is_the_routes_table() -> None:
    # frontend/src/clients/code/prActionsApi.ts PR_ACTION_REFUSALS, gate codes included.
    client = set(STATUS) | {"unauthorized", "forbidden_origin"}
    assert {code: pr_actions_api.STATUS[code] for code in client} == {
        **STATUS,
        "unauthorized": 401,
        "forbidden_origin": 403,
    }


@pytest.mark.parametrize("route", ROUTES)
def test_each_service_code_has_its_status_and_a_fixed_message(
    caplog: pytest.LogCaptureFixture, route: str
) -> None:
    stub = Stub()
    seen: dict[str, str] = {}
    with caplog.at_level(logging.WARNING), TestClient(_app(stub)) as client:
        for code, status in STATUS.items():
            stub.raises = CodeError(code)
            seen[code] = _refused(call(client, route), status, code)["message"]
        for code in ("a_code_nobody_mapped", "not_a_directory"):
            stub.raises = CodeError(code)
            _refused(call(client, route), 503, "unavailable")
        stub.raises = StateError("unavailable")
        _refused(call(client, route), 503, "unavailable")
    assert {code: seen[code] for code in MESSAGES} == MESSAGES
    assert len(stub.calls) == len(STATUS) + 3
    assert [r for r in caplog.records if r.name == pr_actions_api.__name__] == []


@pytest.mark.parametrize("route", ROUTES)
def test_a_value_error_is_400_and_anything_else_503_with_one_warning_naming_the_type(
    caplog: pytest.LogCaptureFixture, route: str
) -> None:
    stub = Stub(ValueError(f"bad {TITLE}"))
    with caplog.at_level(logging.WARNING), TestClient(_app(stub)) as client:
        _refused(call(client, route), 400, "invalid_body")
        stub.raises = OSError(f"C:\\code\\repo {URL} {TITLE} token")
        _refused(call(client, route), 503, "unavailable")
    records = [r for r in caplog.records if r.name == pr_actions_api.__name__]
    assert [(r.levelno, r.getMessage()) for r in records] == [
        (logging.WARNING, "pull request route failed (OSError)")
    ]


# --- capacity and cancellation ------------------------------------------------------------------


async def test_a_third_request_is_429_overloaded_and_the_permits_come_back() -> None:
    assert MAX_PR_ACTION_REQUESTS == 2
    stub = Stub()
    stub.gate, stub.entered, stub.expect = asyncio.Event(), asyncio.Event(), 2
    workers: set[asyncio.Task[Any]] = set()
    transport = httpx.ASGITransport(app=_app(stub, workers))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:

        async def send(route: str) -> httpx.Response:
            url, fields = ROUTES[route]
            return await client.post(url, content=json.dumps(fields), headers=JSON)

        calls = [asyncio.create_task(send("merge")), asyncio.create_task(send("ready"))]
        await asyncio.wait_for(stub.entered.wait(), HANG_GUARD_S)
        assert len(workers) == 2
        _refused(await send("create"), 429, "overloaded")
        stub.gate.set()
        assert [r.status_code for r in await asyncio.gather(*calls)] == [200, 200]
        await asyncio.sleep(0)
        assert not workers
        assert (await send("create")).status_code == 201


@pytest.mark.parametrize("route", ROUTES)
async def test_a_client_that_leaves_does_not_cancel_the_write(route: str) -> None:
    stub = Stub()
    stub.gate, stub.entered = asyncio.Event(), asyncio.Event()
    workers: set[asyncio.Task[Any]] = set()
    transport = httpx.ASGITransport(app=_app(stub, workers))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        url, fields = ROUTES[route]
        request = asyncio.create_task(client.post(url, content=json.dumps(fields), headers=JSON))
        await asyncio.wait_for(stub.entered.wait(), HANG_GUARD_S)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        assert stub.log == ["started"] and len(workers) == 1
        stub.gate.set()
        await asyncio.wait_for(asyncio.gather(*workers), HANG_GUARD_S)
        await asyncio.sleep(0)
    assert stub.log == ["started", "finished"] and not workers


# --- over the real service ----------------------------------------------------------------------


def _real(rig: Rig, route: str, **fields: Any) -> tuple[str, dict[str, Any]]:
    revision, physical = rig.admission()
    url = f"/api/v2/worktrees/{rig.worktree_id}/pull-request/{route}"
    body: dict[str, Any] = {"policy_revision": revision, "root_physical_id": physical}
    return url, {**body, **fields}


@needs_git
def test_an_untrusted_project_is_refused_before_any_gh_run(tmp_path: Path) -> None:
    rig = Rig(tmp_path, trust=False)
    with TestClient(_app(rig.actions)) as client:
        for route, fields in (
            ("create", {"head_oid": rig.head, "title": TITLE, "base": "main"}),
            ("ready", {"number": 41, "head_oid": rig.head}),
            ("merge", {"number": 41, "head_oid": rig.head, "base": "main"}),
        ):
            _refused(post(client, *_real(rig, route, **fields)), 409, "trust_required")
    assert rig.run.calls == [] and rig.finish.calls == []


@needs_git
def test_a_real_create_sends_the_title_it_was_given(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.answer(_out([]), Done(stdout=f"{PULL}/41\n"))
    with TestClient(_app(rig.actions)) as client:
        body = _answer(
            post(client, *_real(rig, "create", head_oid=rig.head, title=TITLE, base="main")),
            201,
        )
        stale = post(client, *_real(rig, "merge", number=41, head_oid="c" * 40, base="main"))
    assert body == {"outcome": "created", "number": 41, "url": f"{PULL}/41"}
    assert rig.argvs()[1] == [
        "pr",
        "create",
        f"--repo={REPO}",
        "--draft",
        f"--head={BRANCH}",
        "--base=main",
        f"--title={TITLE}",
        "--body=",
    ]
    _refused(stale, 409, "stale_review")
    assert len(rig.run.calls) == 2


@needs_git
def test_a_real_create_for_another_base_than_the_checkouts_is_409_pr_changed(
    tmp_path: Path,
) -> None:
    rig = Rig(tmp_path)
    rig.answer(_out([]))
    fields = {"head_oid": rig.head, "title": TITLE, "base": "release/2.0"}
    with TestClient(_app(rig.actions)) as client:
        _refused(post(client, *_real(rig, "create", **fields)), 409, "pr_changed")
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]


# --- mounted in the real app --------------------------------------------------------------------


def test_the_real_app_mounts_the_gates_for_the_window_token_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    built: list[PullActions] = []

    def recording(*args: Any, **kwargs: Any) -> PullActions:
        actions = PullActions(*args, **kwargs)
        built.append(actions)
        return actions

    grants: list[AgentGrants] = []
    monkeypatch.setattr(server, "PullActions", recording)
    monkeypatch.setattr(SessionManager, "bind_agent_cli", lambda _self, bound: grants.append(bound))
    app = _p1_app(tmp_path, agent_cli=tmp_path / "viki-agent")
    [actions] = built
    finish = actions._finish  # pyright: ignore[reportPrivateUsage]
    assert getattr(finish, "__func__", None) is WorktreeService.finish_merged
    grant = grants[0].issue(str(uuid.uuid4()))
    assert grant is not None
    url, fields = ROUTES["merge"]
    url = url.replace(WT, str(uuid.uuid4()))
    window = {**WINDOW_BEARER, "Origin": APP_ORIGIN, "Content-Type": "application/json"}
    with TestClient(app, base_url=BASE) as client:
        as_grant = {**window, "authorization": f"Bearer {grant.token}"}
        _refused(post(client, url, fields, headers=as_grant), 401, "unauthorized")
        foreign = {**window, "Origin": "https://evil.invalid"}
        _refused(post(client, url, fields, headers=foreign), 403, "forbidden_origin")
        # The real service answers: no such worktree row.
        _refused(post(client, url, fields, headers=window), 404, "unknown_worktree")


# The bodies exactly as the window sends them: frontend/src/clients/code/prActionsApi.ts posts
# `JSON.stringify(body)` of what WorktreePage builds, `{...prBody(head), number, base}` for a merge
# and `{...prBody(head), title, base}` for a create, `prBody` being
# `{policy_revision, root_physical_id, head_oid}`.
WINDOW_MERGE = (
    '{"policy_revision":7,"root_physical_id":"12:345","head_oid":"' + OID + '",'
    '"number":41,"base":"main"}'
)
WINDOW_CREATE = (
    '{"policy_revision":7,"root_physical_id":"12:345","head_oid":"' + OID + '",'
    '"title":"Fix login redirect","base":"main"}'
)


def test_the_windows_exact_bodies_reach_the_service_in_the_real_app(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, tuple[Any, ...]]] = []

    async def merge(_self: PullActions, *args: Any) -> Merged:
        calls.append(("merge", args))
        return Merged("queued", 41, None)

    async def create(_self: PullActions, *args: Any) -> Created:
        calls.append(("create", args))
        return Created(41, URL)

    monkeypatch.setattr(PullActions, "merge", merge)
    monkeypatch.setattr(PullActions, "create", create)
    app = _p1_app(tmp_path)
    # The headers the window's fetch sets, and the Origin its browser adds.
    window = {**WINDOW_BEARER, "Origin": APP_ORIGIN, "Content-Type": "application/json"}
    with TestClient(app, base_url=BASE) as client:
        merged = client.post(
            f"/api/v2/worktrees/{WT}/pull-request/merge", content=WINDOW_MERGE, headers=window
        )
        created = client.post(
            f"/api/v2/worktrees/{WT}/pull-request/create", content=WINDOW_CREATE, headers=window
        )
    assert _answer(merged) == {"outcome": "queued", "number": 41, "cleanup": None}
    assert _answer(created, 201) == {"outcome": "created", "number": 41, "url": URL}
    assert calls == [
        ("merge", (WT, 7, "12:345", 41, OID, "main")),
        ("create", (WT, 7, "12:345", OID, TITLE, "main")),
    ]
