"""`GET /api/v2/code/{workspace_id}/issues`: a code folder's open GitHub issues, or one issue.

Admitted as the review route is: the window token, no Origin but the app's own, a canonical
workspace id, and at most the `worktree` (a canonical id), `q` (a search) and `number` (one
issue) query keys, each once. `IssueReader` resolves trust before any Git call and refuses a
read beyond its `MAX_GH_RUNS` as `overloaded`. Every answer carries `Cache-Control: no-store`,
and a refusal holds a fixed message, never a path, a URL, a token or `gh`'s own error output.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from dataclasses import asdict

from anyio.to_thread import run_sync
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response
from viki_agent.code import integration_api
from viki_agent.code.code_api import _canonical
from viki_agent.code.code_files import CodeError
from viki_agent.code.issues import IssueReader, valid_number, valid_query
from viki_agent.storage import StateError

_LOGGER = logging.getLogger(__name__)
_KEYS = frozenset({b"worktree", b"q", b"number"})
# An issue number as a query or an agent operation names it: digits, no leading zero.
NUMBER = re.compile(r"[1-9][0-9]{0,9}")

STATUS = {
    **integration_api._STATUS,
    "not_github": 409,
    "gh_missing": 409,
    "gh_signed_out": 409,
    "gh_failed": 503,
    "gh_timeout": 503,
    "gh_invalid_output": 503,
}
MESSAGES = {
    **integration_api._MESSAGES,
    "not_github": "This folder's branch doesn't push to a github.com repository.",
    "gh_missing": "Install the GitHub CLI (gh), then sign in with gh auth login in a terminal.",
    "gh_signed_out": "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal.",
    "gh_failed": "The GitHub CLI (gh) couldn't read the issues.",
    "gh_timeout": "GitHub didn't answer in time.",
    "gh_invalid_output": "The GitHub CLI (gh) gave an answer VIKI Agent can't read.",
}


def refusal(code: str) -> Response:
    if code not in STATUS:
        code = "unavailable"
    return json_response({"error": {"code": code, "message": MESSAGES[code]}}, STATUS[code])


def issue_routes(
    reader: IssueReader,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
) -> list[Route]:
    async def answer(request: Request) -> Response:
        origin = request.headers.get("origin")
        if origin is not None and origin not in origins:
            return refusal("forbidden_origin")
        workspace_id = request.path_params["workspace_id"]
        if not _canonical(workspace_id):
            return refusal("unknown_workspace")
        try:
            query = integration_api._query(request, _KEYS, frozenset())
            worktree_id = query.get("worktree")
            if "number" in query:
                number = query["number"]
                if "q" in query or NUMBER.fullmatch(number) is None:
                    return refusal("invalid_query")
                if not valid_number(int(number)):
                    return refusal("invalid_query")
                shown = await run_sync(reader.issue, workspace_id, worktree_id, int(number))
                return json_response({"issue": asdict(shown)})
            search = query.get("q")
            if search is not None and not valid_query(search):
                return refusal("invalid_query")
            found = await run_sync(reader.open_issues, workspace_id, worktree_id, search)
            return json_response({"issues": [asdict(issue) for issue in found]})
        except CodeError as error:
            return refusal(error.code)
        except StateError:
            return refusal("unavailable")
        except ValueError:
            return refusal("invalid_query")
        except Exception as error:
            _LOGGER.warning("issues route failed (%s)", type(error).__name__)
            return refusal("unavailable")

    async def handler(request: Request) -> Response:
        response = await answer(request) if authorized(request) else refusal("unauthorized")
        response.headers["Cache-Control"] = "no-store"
        return response

    return [Route("/api/v2/code/{workspace_id}/issues", handler, methods=["GET"])]
