"""Window-only GitHub clone control and status."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import asdict
from typing import Any

from anyio.to_thread import run_sync
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import failure, json_response
from viki_agent.code.clone import CloneService
from viki_agent.code.code_files import CodeError
from viki_agent.code.roots_api import _body, _refusal, _uuid

CLONE = "/api/v2/code/clone"
CANCEL = CLONE + "/{clone_id}/cancel"
REPOSITORIES = "/api/v2/code/github/repositories"
OWNER_GATES = frozenset({("GET", CLONE), ("POST", CLONE), ("POST", CANCEL), ("GET", REPOSITORIES)})
_ERRORS = {
    "gh_missing": (409, "Install the GitHub CLI (gh) to list repositories."),
    "gh_signed_out": (409, "Run gh auth login in a terminal to list repositories."),
    "gh_failed": (503, "The GitHub CLI could not list repositories."),
    "gh_timeout": (503, "GitHub did not answer in time."),
    "gh_invalid_output": (503, "The GitHub CLI returned an unreadable repository list."),
    "not_github": (400, "Enter a GitHub repository name or address."),
    "denied_location": (403, "Choose another folder for the project."),
    "clone_busy": (409, "A clone is already running or the app is closing."),
    "command_conflict": (409, "This command was used for a different request."),
    "unknown_clone": (404, "This clone is no longer active."),
    "too_late": (409, "This clone can no longer be cancelled."),
}

_START: dict[str, Callable[[Any], bool]] = {
    "command_id": _uuid,
    "repository": lambda value: isinstance(value, str) and 1 <= len(value) <= 512,
    "parent": lambda value: isinstance(value, str) and 1 <= len(value) <= 1024,
}


def clone_routes(
    service: CloneService, *, authorized: Callable[[Request], bool], origins: frozenset[str]
) -> list[Route]:
    async def endpoint(request: Request) -> Response:
        if not authorized(request):
            return _refusal("unauthorized")
        origin = request.headers.get("origin")
        if (origin is not None or request.method == "POST") and origin not in origins:
            return _refusal("forbidden_origin")
        if request.scope.get("query_string"):
            return _refusal("invalid_query")
        try:
            if request.url.path == REPOSITORIES:
                return json_response(asdict(await run_sync(service.repositories)))
            if request.method != "POST":
                return json_response(await run_sync(service.status))
            if "clone_id" in request.path_params:
                return json_response(
                    await run_sync(service.cancel, request.path_params["clone_id"])
                )
            raw = await _body(request, _START)
            return json_response(
                await run_sync(service.start, raw["command_id"], raw["repository"], raw["parent"]),
                202,
            )
        except CodeError as exc:
            if exc.code in _ERRORS:
                status, message = _ERRORS[exc.code]
                return failure(exc.code, message, status)
            return _refusal(exc.code)
        except Exception:
            return _refusal("unavailable")

    return [
        Route(REPOSITORIES, endpoint, methods=["GET"]),
        Route(CLONE, endpoint, methods=["GET", "POST"]),
        Route(CANCEL, endpoint, methods=["POST"]),
    ]
