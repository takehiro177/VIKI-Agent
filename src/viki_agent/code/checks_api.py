"""Authenticated, admission-bounded routes for user-written checks and their runs.

List, create and start pass the root gate in their service before any Git call or process;
delete, runs, cancel and output act by id and start nothing. A start spawns a process in a
thread, so each service call runs in a shielded task of its own: a client that leaves does not
leave a process without its supervisor. Every answer carries `Cache-Control: no-store`, and a
refusal holds a fixed message, never a path, a name, a command, an id or an exception's text.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable, Coroutine
from dataclasses import asdict
from typing import Any

import anyio
from anyio.to_thread import run_sync
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response
from viki_agent.code import code_checks, roots_api
from viki_agent.code.check_runs import CheckRunner
from viki_agent.code.code_api import _canonical
from viki_agent.code.code_checks import CheckService, CheckView, CodeRunError
from viki_agent.code.code_files import CodeError
from viki_agent.code.integration_api import _query
from viki_agent.code.roots_api import _body, _uuid_or_null
from viki_agent.storage import CheckRunRow, StateError

MAX_CHECK_REQUESTS = 8
MAX_BODY_BYTES = 65_536
MAX_OFFSET = 9_007_199_254_740_991
_OFFSET = re.compile(r"[0-9]{1,16}")
_LOGGER = logging.getLogger(__name__)

_STATUS = {
    code: status
    for status, codes in {
        400: "invalid_body invalid_query invalid_name invalid_command invalid_timeout disconnected",
        401: "unauthorized",
        403: "forbidden_origin",
        404: "unknown_workspace unknown_worktree unknown_check unknown_run",
        408: "intake_timeout",
        409: "trust_required root_unavailable worktree_not_ready check_limit check_running "
        "run_limit check_unreadable unsupported_platform setup_taken",
        413: "too_large",
        429: "overloaded",
        503: "start_failed unavailable",
    }.items()
    for code in codes.split()
}
_MESSAGES = {
    **{code: roots_api._MESSAGES[code] for code in _STATUS if code in roots_api._MESSAGES},
    "invalid_name": "Use 1 to 100 characters on one line.",
    "invalid_command": "Write the command on one line, up to 8,000 characters.",
    "invalid_timeout": "Set a time limit of 1 to 60 minutes.",
    "unknown_check": "This check no longer exists. Refresh the list.",
    "unknown_run": "This run is no longer kept. Refresh the list.",
    "check_limit": "A folder keeps at most 32 checks. Delete one first.",
    "check_running": "This check is running. Cancel it or wait until it ends.",
    "run_limit": "Four checks are running. Wait until one ends.",
    "setup_taken": "Another check already runs in every new worktree. Delete it first.",
    "check_unreadable": "This check can't be read on this computer. Delete it and add it again.",
    "unsupported_platform": "Checks are unavailable on this platform.",
    "start_failed": "The command could not start. Check that the folder still exists.",
}


def _refusal(code: str) -> Response:
    if code not in _STATUS:
        code = "unavailable"
    return json_response({"error": {"code": code, "message": _MESSAGES[code]}}, _STATUS[code])


def _string(value: object) -> bool:
    return isinstance(value, str)


def _integer(value: object) -> bool:
    return type(value) is int


def _boolean(value: object) -> bool:
    return type(value) is bool


_CREATE_BODY = {"name": _string, "command": _string, "timeout_s": _integer, "setup": _boolean}
_START_BODY = {"worktree_id": _uuid_or_null}
_EMPTY_BODY: dict[str, Callable[[Any], bool]] = {}
_LIST_KEYS = frozenset({b"worktree"})
_OUTPUT_KEYS = frozenset({b"after"})


def _run(row: CheckRunRow) -> dict[str, Any]:
    """R: the run's columns but its sealed tail, with `dirty` as a boolean."""
    return {
        "run_id": row["run_id"],
        "check_id": row["check_id"],
        "workspace_id": row["workspace_id"],
        "worktree_id": row["worktree_id"],
        "head_oid": row["head_oid"],
        "dirty": None if row["dirty"] is None else bool(row["dirty"]),
        "outcome": row["outcome"],
        "exit_code": row["exit_code"],
        "duration_ms": row["duration_ms"],
        "output_bytes": row["output_bytes"],
        "started_at": row["started_at"],
        "ended_at": row["ended_at"],
    }


def _check(view: CheckView, last: CheckRunRow | None, *, waiting: bool = False) -> dict[str, Any]:
    answer = {**asdict(view), "last_run": None if last is None else _run(last)}
    if waiting:  # its setup run in this worktree starts when another run ends
        answer["waiting"] = True
    return answer


def _offset(query: dict[str, str]) -> int:
    raw = query.get("after", "0")
    if _OFFSET.fullmatch(raw) is None or int(raw) > MAX_OFFSET:
        raise CodeError("invalid_query")
    return int(raw)


Perform = Callable[[Request], Coroutine[Any, Any, Response]]


def route_factory(
    name: str,
    logger: logging.Logger,
    *,
    supported: Callable[[], bool],
    refusal: Callable[[str], Response],
    limit: int,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
) -> Callable[[str, Perform, str, tuple[str, str]], Route]:
    """The maker of the `name` routes, shared by checks and previews; at most `limit` of their
    requests run at once."""
    capacity = anyio.CapacityLimiter(limit)

    def route(path: str, perform: Perform, method: str, path_id: tuple[str, str]) -> Route:
        """`path_id` names the path parameter that must be a canonical UUID, and the code
        answered when it is not. A GET reads its own query; a POST takes none."""
        post = method == "POST"

        async def admitted(request: Request) -> Response:
            origin = request.headers.get("origin")
            if origin not in origins and (post or origin is not None):
                return refusal("forbidden_origin")
            if not supported():
                return refusal("unsupported_platform")
            if not _canonical(request.path_params[path_id[0]]):
                return refusal(path_id[1])
            if post and request.scope.get("query_string"):
                return refusal("invalid_query")
            permit = object()
            try:
                capacity.acquire_on_behalf_of_nowait(permit)
            except anyio.WouldBlock:
                return refusal("overloaded")
            # A task of its own, shielded: a client that leaves does not cancel a start between
            # its spawn and its supervisor, nor a delete or a window's start partway.
            worker = asyncio.create_task(perform(request))
            workers.add(worker)

            def done(task: asyncio.Task[Response]) -> None:
                workers.discard(task)
                capacity.release_on_behalf_of(permit)
                if not task.cancelled():
                    task.exception()

            worker.add_done_callback(done)
            try:
                return await asyncio.shield(worker)
            except (CodeRunError, CodeError) as error:
                return refusal(error.code)
            except StateError:
                return refusal("unavailable")
            except Exception as error:
                logger.warning("%s route failed (%s)", name, type(error).__name__)
                return refusal("unavailable")

        async def handler(request: Request) -> Response:
            response = await admitted(request) if authorized(request) else refusal("unauthorized")
            response.headers["Cache-Control"] = "no-store"
            return response

        return Route(path, handler, methods=[method])

    return route


def check_routes(
    service: CheckService,
    runner: CheckRunner,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
) -> list[Route]:
    async def list_checks(request: Request) -> Response:
        query = _query(request, _LIST_KEYS, frozenset())
        worktree_id = query.get("worktree")
        await runner.save_finished()
        found = await run_sync(service.list, request.path_params["workspace_id"], worktree_id)
        return json_response(
            {
                "checks": [
                    _check(
                        view,
                        None if last is None else runner.known(last),
                        waiting=runner.waiting(view.check_id, worktree_id),
                    )
                    for view, last in found
                ]
            }
        )

    async def create_check(request: Request) -> Response:
        body = await _body(request, _CREATE_BODY, limit=MAX_BODY_BYTES)
        view = await run_sync(
            service.add_check,
            request.path_params["workspace_id"],
            body["name"],
            body["command"],
            body["timeout_s"],
            body["setup"],
        )
        return json_response({"check": _check(view, None)}, 201)

    async def delete_check(request: Request) -> Response:
        await _body(request, _EMPTY_BODY, limit=MAX_BODY_BYTES)
        await runner.delete(request.path_params["check_id"])
        return json_response({"deleted": True})

    async def start_run(request: Request) -> Response:
        body = await _body(request, _START_BODY, limit=MAX_BODY_BYTES)
        row = await runner.start(request.path_params["check_id"], body["worktree_id"])
        return json_response({"run": _run(row)}, 201)

    async def list_runs(request: Request) -> Response:
        _query(request, frozenset(), frozenset())
        rows = await runner.runs(request.path_params["check_id"])
        return json_response({"runs": [_run(row) for row in rows]})

    async def cancel_run(request: Request) -> Response:
        await _body(request, _EMPTY_BODY, limit=MAX_BODY_BYTES)
        row = await runner.cancel(request.path_params["run_id"])
        return json_response({"run": _run(row)})

    async def run_output(request: Request) -> Response:
        after = _offset(_query(request, _OUTPUT_KEYS, frozenset()))
        row, part, done = await runner.output(request.path_params["run_id"], after)
        return json_response(
            {
                "run": _run(row),
                "start": part.start,
                "next": part.next,
                "text": part.text,
                "dropped": part.dropped,
                "done": done,
            }
        )

    route = route_factory(
        "checks",
        _LOGGER,
        supported=lambda: code_checks.CHECKS_SUPPORTED,  # read at call time: tests patch it
        refusal=_refusal,
        limit=MAX_CHECK_REQUESTS,
        authorized=authorized,
        origins=origins,
        workers=workers,
    )
    workspace = ("workspace_id", "unknown_workspace")
    check = ("check_id", "unknown_check")
    run = ("run_id", "unknown_run")
    return [
        route("/api/v2/code/{workspace_id}/checks", list_checks, "GET", workspace),
        route("/api/v2/code/{workspace_id}/checks", create_check, "POST", workspace),
        route("/api/v2/checks/{check_id}/delete", delete_check, "POST", check),
        route("/api/v2/checks/{check_id}/runs", start_run, "POST", check),
        route("/api/v2/checks/{check_id}/runs", list_runs, "GET", check),
        route("/api/v2/check-runs/{run_id}/cancel", cancel_run, "POST", run),
        route("/api/v2/check-runs/{run_id}/output", run_output, "GET", run),
    ]
