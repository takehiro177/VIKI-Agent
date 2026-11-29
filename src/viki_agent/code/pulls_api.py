"""`GET /api/v2/code/{workspace_id}/pull`: a folder's or worktree's branch pull request, its checks
and, with `comments=1`, its review comments.

Admitted as the review route is, like the issues route: the window token, no Origin but the app's
own, a canonical workspace id, and at most the `worktree` (a canonical id) and `comments` (`1`)
query keys, each once. `PullReader` resolves trust before any Git call and refuses a read beyond
its `MAX_GH_RUNS` as `overloaded`. Every answer carries `Cache-Control: no-store`, and a refusal
holds a fixed message, never a path, a URL, a token or `gh`'s own error output.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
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
from viki_agent.code.pulls import PullReader, PullStatus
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


def pull_routes(
    reader: PullReader,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
) -> list[Route]:
    async def read(request: Request) -> Response:
        origin = request.headers.get("origin")
        if origin is not None and origin not in origins:
            return refusal("forbidden_origin")
        workspace_id = request.path_params["workspace_id"]
        if not _canonical(workspace_id):
            return refusal("unknown_workspace")
        try:
            query = integration_api._query(request, _KEYS, frozenset())
            if query.get("comments", "1") != "1":
                return refusal("invalid_query")
            found = await run_sync(
                lambda: reader.pull(
                    workspace_id, query.get("worktree"), comments="comments" in query
                )
            )
            return json_response(answer(found))
        except CodeError as error:
            return refusal(error.code)
        except StateError:
            return refusal("unavailable")
        except Exception as error:
            _LOGGER.warning("pull route failed (%s)", type(error).__name__)
            return refusal("unavailable")

    async def handler(request: Request) -> Response:
        response = await read(request) if authorized(request) else refusal("unauthorized")
        response.headers["Cache-Control"] = "no-store"
        return response

    return [Route("/api/v2/code/{workspace_id}/pull", handler, methods=["GET"])]
