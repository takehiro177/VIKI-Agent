"""`GET /api/v2/code/{workspace_id}/pull`: a folder's or worktree's branch pull request, its checks
and, with `comments=1`, its review comments. `GET /api/v2/code/{workspace_id}/pulls`: the pull
request of every ready worktree of the folder, one row each (`PullReader.project`).

Admitted as the review route is, like the issues route: the window token, no Origin but the app's
own, a canonical workspace id, and at most the `worktree` (a canonical id) and `comments` (`1`)
query keys, each once (`pulls`: no query key at all). `PullReader` resolves trust before any Git
call and refuses a read beyond its `MAX_GH_RUNS` as `overloaded`. Every answer carries
`Cache-Control: no-store`, and a refusal holds a fixed message, never a path, a URL, a token or
`gh`'s own error output.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import asdict
from typing import Any

from anyio.to_thread import run_sync
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response
from viki_agent.code import integration_api, issues_api
from viki_agent.code.code_api import _canonical
from viki_agent.code.code_files import CodeError
from viki_agent.code.pulls import ProjectRow, PullReader, PullStatus
from viki_agent.storage import StateError

_LOGGER = logging.getLogger(__name__)
_KEYS = frozenset({b"worktree", b"comments"})

STATUS = issues_api.STATUS
MESSAGES = {
    **issues_api.MESSAGES,
    "gh_failed": "The GitHub CLI (gh) couldn't read the pull request.",
}


def refusal(code: str) -> Response:
    if code not in STATUS:
        code = "unavailable"
    return json_response({"error": {"code": code, "message": MESSAGES[code]}}, STATUS[code])


def answer(status: PullStatus) -> dict[str, Any]:
    """The wire shape of one read: `pull`, `others` and `head_matches`, and with comments
    `reviews`, `comments`, `line_comments` and `cut`."""
    body: dict[str, Any] = {
        "pull": None if status.pull is None else asdict(status.pull),
        "others": list(status.others),
        "head_matches": status.head_matches,
    }
    if status.comments is not None:
        body.update(asdict(status.comments))
    return body


def project_answer(workspace_id: str, rows: Sequence[ProjectRow]) -> dict[str, Any]:
    """The wire shape of a project read: its `workspace_id` and one entry per row, in order. A
    row is its `worktree_id` with `pull`, `others` and `head_matches` (as `answer`), or with an
    `error` code."""
    worktrees: list[dict[str, Any]] = []
    for row in rows:
        if row.status is None:
            worktrees.append({"worktree_id": row.worktree_id, "error": row.error})
        else:
            worktrees.append({"worktree_id": row.worktree_id, **answer(row.status)})
    return {"workspace_id": workspace_id, "worktrees": worktrees}


def pull_routes(
    reader: PullReader,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
) -> list[Route]:
    async def admitted(
        request: Request,
        work: Callable[[str, dict[str, str]], Awaitable[Response]],
        keys: frozenset[bytes],
    ) -> Response:
        origin = request.headers.get("origin")
        if origin is not None and origin not in origins:
            return refusal("forbidden_origin")
        workspace_id = request.path_params["workspace_id"]
        if not _canonical(workspace_id):
            return refusal("unknown_workspace")
        try:
            query = integration_api._query(request, keys, frozenset())
            return await work(workspace_id, query)
        except CodeError as error:
            return refusal(error.code)
        except StateError:
            return refusal("unavailable")
        except Exception as error:
            _LOGGER.warning("pull route failed (%s)", type(error).__name__)
            return refusal("unavailable")

    async def read_one(workspace_id: str, query: dict[str, str]) -> Response:
        if query.get("comments", "1") != "1":
            return refusal("invalid_query")
        found = await run_sync(
            lambda: reader.pull(workspace_id, query.get("worktree"), comments="comments" in query)
        )
        return json_response(answer(found))

    async def read_project(workspace_id: str, _query: dict[str, str]) -> Response:
        rows = await run_sync(reader.project, workspace_id)
        return json_response(project_answer(workspace_id, rows))

    def handler(
        work: Callable[[str, dict[str, str]], Awaitable[Response]], keys: frozenset[bytes]
    ) -> Callable[[Request], Awaitable[Response]]:
        async def serve(request: Request) -> Response:
            if authorized(request):
                response = await admitted(request, work, keys)
            else:
                response = refusal("unauthorized")
            response.headers["Cache-Control"] = "no-store"
            return response

        return serve

    return [
        Route("/api/v2/code/{workspace_id}/pull", handler(read_one, _KEYS), methods=["GET"]),
        Route(
            "/api/v2/code/{workspace_id}/pulls",
            handler(read_project, frozenset()),
            methods=["GET"],
        ),
    ]
