"""Authenticated, admission-bounded routes for previews.

Start and Open pass the root gate in `PreviewService` before any process or window; stop,
remove, output and the list act by id or folder and start nothing. A start spawns a process, so
each service call runs in a shielded task of its own: a client that leaves does not leave a
process without its supervisor. Every answer carries `Cache-Control: no-store`, and a refusal
holds a fixed message, never a command, a port, a path, an id or an exception's text.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from dataclasses import asdict
from typing import Any

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response
from viki_agent.code import checks_api, previews, roots_api
from viki_agent.code.checks_api import (
    _EMPTY_BODY,
    _OUTPUT_KEYS,
    _integer,
    _offset,
    _string,
    route_factory,
)
from viki_agent.code.integration_api import _query
from viki_agent.code.previews import PreviewService
from viki_agent.code.roots_api import _body, _uuid_or_null

MAX_PREVIEW_REQUESTS = 8
MAX_BODY_BYTES = 65_536
_LOGGER = logging.getLogger(__name__)

# The inert set's file codes are left out: no route here raises them.
_STATUS = {
    code: status
    for status, codes in {
        400: "invalid_body invalid_query invalid_command invalid_port disconnected",
        401: "unauthorized",
        403: "forbidden_origin",
        404: "unknown_workspace unknown_worktree unknown_preview",
        408: "intake_timeout",
        409: "trust_required root_unavailable worktree_not_ready port_reserved port_in_use "
        "port_taken preview_limit window_limit not_listening preview_running "
        "unsupported_platform",
        413: "too_large",
        429: "overloaded",
        503: "start_failed window_failed browser_missing unavailable",
    }.items()
    for code in codes.split()
}
_MESSAGES = {
    **{code: roots_api._MESSAGES[code] for code in _STATUS if code in roots_api._MESSAGES},
    "invalid_command": checks_api._MESSAGES["invalid_command"],
    "invalid_port": "Use a port from 1024 to 65535.",
    "port_reserved": "Port 8765 is VIKI's own. Choose another.",
    "port_in_use": "Another preview, here or in another project, uses this port.",
    "port_taken": "Another program uses this port, so VIKI does not open it.",
    "preview_limit": "Two previews are running in all your projects. Stop one first.",
    "window_limit": "Four preview windows are open. Close one first.",
    "not_listening": "Nothing listens on this port yet. Wait for the server, then try again.",
    "preview_running": "Stop the preview first.",
    "unknown_preview": "This preview no longer exists. Refresh the list.",
    "unsupported_platform": "Previews work on Windows in this version.",
    "window_failed": "The preview window could not open. The command still runs. Try again.",
    "browser_missing": "No browser for preview windows was found.",
    "start_failed": "The command could not start. Check that the folder still exists.",
}

# The port's range and the command's rules are the service's.
_START_BODY = {"worktree_id": _uuid_or_null, "command": _string, "port": _integer}


def _refusal(code: str) -> Response:
    if code not in _STATUS:
        code = "unavailable"
    return json_response({"error": {"code": code, "message": _MESSAGES[code]}}, _STATUS[code])


def preview_routes(
    service: PreviewService,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
) -> list[Route]:
    async def list_previews(request: Request) -> Response:
        _query(request, frozenset(), frozenset())
        views = await service.list(request.path_params["workspace_id"])
        return json_response({"previews": [asdict(view) for view in views]})

    async def start_preview(request: Request) -> Response:
        body = await _body(request, _START_BODY, limit=MAX_BODY_BYTES)
        view = await service.start(
            request.path_params["workspace_id"], body["worktree_id"], body["command"], body["port"]
        )
        return json_response({"preview": asdict(view)}, 201)

    async def stop_preview(request: Request) -> Response:
        await _body(request, _EMPTY_BODY, limit=MAX_BODY_BYTES)
        view = await service.stop(request.path_params["preview_id"])
        return json_response({"preview": asdict(view)})

    async def open_preview(request: Request) -> Response:
        await _body(request, _EMPTY_BODY, limit=MAX_BODY_BYTES)
        await service.open(request.path_params["preview_id"])
        return json_response({"opened": True})

    async def remove_preview(request: Request) -> Response:
        await _body(request, _EMPTY_BODY, limit=MAX_BODY_BYTES)
        await service.remove(request.path_params["preview_id"])
        return json_response({"removed": True})

    async def preview_output(request: Request) -> Response:
        after = _offset(_query(request, _OUTPUT_KEYS, frozenset()))
        view, part, done = await service.output(request.path_params["preview_id"], after)
        return json_response(
            {
                "preview": asdict(view),
                "start": part.start,
                "next": part.next,
                "text": part.text,
                "dropped": part.dropped,
                "done": done,
            }
        )

    route = route_factory(
        "previews",
        _LOGGER,
        supported=lambda: previews.PREVIEWS_SUPPORTED,  # read at call time: tests patch it
        refusal=_refusal,
        limit=MAX_PREVIEW_REQUESTS,
        authorized=authorized,
        origins=origins,
        workers=workers,
    )
    workspace = ("workspace_id", "unknown_workspace")
    preview = ("preview_id", "unknown_preview")
    return [
        route("/api/v2/code/{workspace_id}/previews", list_previews, "GET", workspace),
        route("/api/v2/code/{workspace_id}/previews", start_preview, "POST", workspace),
        route("/api/v2/previews/{preview_id}/stop", stop_preview, "POST", preview),
        route("/api/v2/previews/{preview_id}/open", open_preview, "POST", preview),
        route("/api/v2/previews/{preview_id}/remove", remove_preview, "POST", preview),
        route("/api/v2/previews/{preview_id}/output", preview_output, "GET", preview),
    ]
