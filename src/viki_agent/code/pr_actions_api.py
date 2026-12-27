"""The window's pull request writes (`PullActions`), each the owner's click:
`POST /api/v2/worktrees/{worktree_id}/pull-request/create`, `.../ready` and `.../merge`.

These are owner gates (`OWNER_GATES`): they answer only the window's own token and a request
from the app's own Origin, no `viki-agent` operation reaches them, and the coverage ratchet
leaves them out by name. Each takes one exact JSON body (a missing or extra key is
`invalid_body`), a canonical worktree id and no query. Each service call runs in a shielded task
of its own, at most `MAX_PR_ACTION_REQUESTS` at a time: a client that leaves does not cancel a
`gh` run partway or a merge's cleanup. Every answer carries `Cache-Control: no-store`, and a
refusal holds a fixed message, never a path, a branch, a title, a URL, a token or `gh`'s output.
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
from viki_agent.code import pulls_api
from viki_agent.code.code_api import _canonical
from viki_agent.code.code_files import CodeError
from viki_agent.code.issues import valid_number
from viki_agent.code.pr_actions import PullActions
from viki_agent.code.roots_api import _body, _physical_id, _revision
from viki_agent.code.worktrees import WorktreeError, valid_branch
from viki_agent.storage import StateError

CREATE = "/api/v2/worktrees/{worktree_id}/pull-request/create"
READY = "/api/v2/worktrees/{worktree_id}/pull-request/ready"
MERGE = "/api/v2/worktrees/{worktree_id}/pull-request/merge"
# The routes only the window's own token opens, never a chat's `viki-agent` grant
# (`tests/test_agent_cli_coverage.py` subtracts exactly these).
OWNER_GATES: frozenset[tuple[str, str]] = frozenset(
    {
        ("POST", "/api/v2/worktrees/{worktree_id}/pull-request/create"),
        ("POST", "/api/v2/worktrees/{worktree_id}/pull-request/ready"),
        ("POST", "/api/v2/worktrees/{worktree_id}/pull-request/merge"),
    }
)
MAX_PR_ACTION_REQUESTS = 2
MAX_BODY_BYTES = 16_384
_LOGGER = logging.getLogger(__name__)
_OID = re.compile(r"[0-9a-f]{40}")

_REFUSED = "GitHub didn't accept it. Open the pull request on GitHub to see why."
STATUS = {
    **pulls_api.STATUS,
    **dict.fromkeys(
        (
            "pr_busy",
            "not_pushed",
            "pr_exists",
            "no_base",
            "pr_changed",
            "create_refused",
            "ready_refused",
            "merge_refused",
        ),
        409,
    ),
    # The merge was sent; the read after it failed, like `gh_failed`.
    "merge_unconfirmed": 503,
}
MESSAGES = {
    **pulls_api.MESSAGES,
    "pr_busy": "This pull request is already being changed.",
    "not_pushed": "Push this branch first.",
    "pr_exists": "This branch already has an open pull request.",
    "no_base": "This project's base branch isn't on the same GitHub repository.",
    "pr_changed": "The pull request changed on GitHub. Refresh and try again.",
    "create_refused": (
        "The draft pull request wasn't opened. The branch is on GitHub: open the pull request "
        "there, or run gh pr create in a terminal to see why."
    ),
    "ready_refused": _REFUSED,
    "merge_refused": _REFUSED,
    "gh_timeout": "GitHub didn't answer in time. Refresh to see whether it went through.",
    "gh_failed": "The GitHub CLI (gh) didn't finish. Refresh to see whether it went through.",
    "merge_unconfirmed": (
        "The merge was sent, but VIKI couldn't read the result. Refresh to see whether it finished."
    ),
}


def refusal(code: str) -> Response:
    if code not in STATUS:
        code = "unavailable"
    return json_response({"error": {"code": code, "message": MESSAGES[code]}}, STATUS[code])


def _oid(value: object) -> bool:
    return isinstance(value, str) and _OID.fullmatch(value) is not None


def _title(value: object) -> bool:
    """Text; `PullActions.create` removes hidden characters, strips it and bounds its length."""
    return isinstance(value, str)


def _base(value: object) -> bool:
    """The base branch the confirm showed."""
    return isinstance(value, str) and valid_branch(value)


_ADMISSION = {"policy_revision": _revision, "root_physical_id": _physical_id}
_CREATE_BODY = {**_ADMISSION, "head_oid": _oid, "title": _title, "base": _base}
_NUMBERED_BODY = {**_ADMISSION, "number": valid_number, "head_oid": _oid}
_MERGE_BODY = {**_NUMBERED_BODY, "base": _base}


def pr_action_routes(
    actions: PullActions,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
) -> list[Route]:
    capacity = anyio.CapacityLimiter(MAX_PR_ACTION_REQUESTS)

    async def create(request: Request, worktree_id: str) -> Response:
        body = await _body(request, _CREATE_BODY, limit=MAX_BODY_BYTES)
        created = await actions.create(
            worktree_id,
            body["policy_revision"],
            body["root_physical_id"],
            body["head_oid"],
            body["title"],
            body["base"],
        )
        return json_response(created.as_json(), 201)

    async def ready(request: Request, worktree_id: str) -> Response:
        body = await _body(request, _NUMBERED_BODY, limit=MAX_BODY_BYTES)
        readied = await actions.ready(
            worktree_id,
            body["policy_revision"],
            body["root_physical_id"],
            body["number"],
            body["head_oid"],
        )
        return json_response(readied.as_json())

    async def merge(request: Request, worktree_id: str) -> Response:
        body = await _body(request, _MERGE_BODY, limit=MAX_BODY_BYTES)
        merged = await actions.merge(
            worktree_id,
            body["policy_revision"],
            body["root_physical_id"],
            body["number"],
            body["head_oid"],
            body["base"],
        )
        return json_response(merged.as_json())

    def endpoint(
        perform: Callable[[Request, str], Coroutine[Any, Any, Response]],
    ) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        async def admitted(request: Request) -> Response:
            if request.headers.get("origin") not in origins:
                return refusal("forbidden_origin")
            worktree_id = request.path_params["worktree_id"]
            if not _canonical(worktree_id):
                return refusal("unknown_worktree")
            if request.scope.get("query_string"):
                return refusal("invalid_query")
            permit = object()
            try:
                capacity.acquire_on_behalf_of_nowait(permit)
            except anyio.WouldBlock:
                return refusal("overloaded")
            # A task of its own, shielded: a client that leaves does not cancel a `gh` run or a
            # merge's cleanup partway.
            worker = asyncio.create_task(perform(request, worktree_id))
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
            except ValueError:
                return refusal("invalid_body")
            except Exception as error:
                _LOGGER.warning("pull request route failed (%s)", type(error).__name__)
                return refusal("unavailable")

        async def handler(request: Request) -> Response:
            response = await admitted(request) if authorized(request) else refusal("unauthorized")
            response.headers["Cache-Control"] = "no-store"
            return response

        return handler

    return [
        Route(CREATE, endpoint(create), methods=["POST"]),
        Route(READY, endpoint(ready), methods=["POST"]),
        Route(MERGE, endpoint(merge), methods=["POST"]),
    ]
