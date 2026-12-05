"""The window's storage routes: `GET /api/v2/storage` (`StorageReport.answer`), and the reclaim
of idle work-home trees' ignored folders, `POST /api/v2/storage/reclaim/preview` (body exactly
`{}`) and `POST /api/v2/storage/reclaim` (body exactly `{"token": ...}`, the preview's token).

The two POSTs are owner gates (`OWNER_GATES`): they answer only the window's own token and a
request from a listed Origin, no `viki-agent` operation reaches them, and the coverage ratchet
leaves them out by name. The GET answers the window's token too, and refuses an Origin that is
not listed. No route takes a query. Each `Reclaimer` call runs in a shielded task of its own, at
most `MAX_STORAGE_REQUESTS` at a time: a client that leaves does not cancel a preview or a
deletion partway, so the tree's guard and lease are held until the deletion thread ends. Every
answer carries `Cache-Control: no-store`, and a refusal holds a fixed message, never a path.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable, Coroutine
from typing import Any

import anyio
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response
from viki_agent.code import roots_api
from viki_agent.code.code_files import CodeError
from viki_agent.code.roots_api import _body
from viki_agent.code.storage_sizes import StorageReport
from viki_agent.code.worktree_reclaim import Reclaimer
from viki_agent.code.worktrees import WorktreeError
from viki_agent.storage import StateError

STORAGE = "/api/v2/storage"
PREVIEW = "/api/v2/storage/reclaim/preview"
RECLAIM = "/api/v2/storage/reclaim"
# The routes only the window's own token opens, never a chat's `viki-agent` grant
# (`tests/test_agent_cli_coverage.py` subtracts exactly these, beside the pull request writes).
OWNER_GATES: frozenset[tuple[str, str]] = frozenset(
    {
        ("POST", "/api/v2/storage/reclaim/preview"),
        ("POST", "/api/v2/storage/reclaim"),
    }
)
MAX_STORAGE_REQUESTS = 2
MAX_BODY_BYTES = 16_384
_LOGGER = logging.getLogger(__name__)
# `Reclaimer`'s default token, `secrets.token_urlsafe(32)`: 43 URL-safe characters.
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")

_SHARED = (
    "invalid_body",
    "invalid_query",
    "disconnected",
    "unauthorized",
    "forbidden_origin",
    "intake_timeout",
    "too_large",
    "overloaded",
    "unavailable",
)
STATUS = {
    **{code: roots_api._STATUS[code] for code in _SHARED},
    "reclaim_busy": 409,
    "reclaim_expired": 409,
}
MESSAGES = {
    **{code: roots_api._MESSAGES[code] for code in _SHARED},
    "reclaim_busy": "Storage is already being checked or reclaimed.",
    "reclaim_expired": "This preview has expired. Preview again.",
}


def refusal(code: str) -> Response:
    if code not in STATUS:
        code = "unavailable"
    return json_response({"error": {"code": code, "message": MESSAGES[code]}}, STATUS[code])


def _token(value: object) -> bool:
    return isinstance(value, str) and _TOKEN.fullmatch(value) is not None


_PREVIEW_BODY: dict[str, Callable[[Any], bool]] = {}
_RECLAIM_BODY: dict[str, Callable[[Any], bool]] = {"token": _token}


def storage_routes(
    report: StorageReport,
    reclaimer: Reclaimer,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
) -> list[Route]:
    capacity = anyio.CapacityLimiter(MAX_STORAGE_REQUESTS)

    async def read(request: Request) -> Response:
        origin = request.headers.get("origin")
        if origin is not None and origin not in origins:
            return refusal("forbidden_origin")
        if request.scope.get("query_string"):
            return refusal("invalid_query")
        try:
            return json_response(await report.answer())
        except StateError:
            return refusal("unavailable")
        except Exception as error:
            _LOGGER.warning("storage route failed (%s)", type(error).__name__)
            return refusal("unavailable")

    async def preview(request: Request) -> Response:
        await _body(request, _PREVIEW_BODY, limit=MAX_BODY_BYTES)
        return json_response(await reclaimer.preview())

    async def reclaim(request: Request) -> Response:
        body = await _body(request, _RECLAIM_BODY, limit=MAX_BODY_BYTES)
        return json_response(await reclaimer.reclaim(body["token"]))

    def gate(
        perform: Callable[[Request], Coroutine[Any, Any, Response]],
    ) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        async def admitted(request: Request) -> Response:
            if request.headers.get("origin") not in origins:
                return refusal("forbidden_origin")
            if request.scope.get("query_string"):
                return refusal("invalid_query")
            permit = object()
            try:
                capacity.acquire_on_behalf_of_nowait(permit)
            except anyio.WouldBlock:
                return refusal("overloaded")
            # A task of its own, shielded: a client that leaves does not cancel a deletion while
            # its thread still runs, which would release the tree's guard and lease early.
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
            except (CodeError, WorktreeError) as error:
                return refusal(error.code)
            except StateError:
                return refusal("unavailable")
            except Exception as error:
                _LOGGER.warning("storage route failed (%s)", type(error).__name__)
                return refusal("unavailable")

        return admitted

    def handler(
        serve: Callable[[Request], Coroutine[Any, Any, Response]],
    ) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        async def answer(request: Request) -> Response:
            response = await serve(request) if authorized(request) else refusal("unauthorized")
            response.headers["Cache-Control"] = "no-store"
            return response

        return answer

    return [
        Route(STORAGE, handler(read), methods=["GET"]),
        Route(PREVIEW, handler(gate(preview)), methods=["POST"]),
        Route(RECLAIM, handler(gate(reclaim)), methods=["POST"]),
    ]
