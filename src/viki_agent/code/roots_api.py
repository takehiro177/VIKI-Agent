"""Authenticated, admission-bounded routes for session roots and worktrees.

The POST that records a session's root only records: the spawn check decides. The Git-settings
GET answers only the stored baseline's fingerprint; its POST replaces exactly the baseline the
user reviewed with the current settings' fingerprint, and never creates one. A root POST that
names `folders` instead starts a task in one or more projects. It makes a named tree
in each project's work-home folder and records them as one session's root
(`task_roots.start_task`). Every answer carries `Cache-Control:
no-store`, and a refusal holds a fixed message, never a path, a branch name or an exception's
text, and no id but the one a refused task folder names: its `workspace_id`, which the request
itself sent.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Callable, Coroutine, Mapping, Sequence
from dataclasses import asdict
from pathlib import Path
from typing import Any

import anyio
from anyio.to_thread import run_sync
from starlette.requests import ClientDisconnect, Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response, unique_object
from viki_agent.code.code_api import _HASH, _PHYSICAL_ID, GIT_SETTINGS_CHANGED, _canonical
from viki_agent.code.code_checkout import GitSettings
from viki_agent.code.code_files import CodeError
from viki_agent.code.outside_worktrees import OutsideService
from viki_agent.code.projects import ProjectError
from viki_agent.code.session_roots import (
    MAX_ROOT_ROWS,
    FolderError,
    RootError,
    SessionRoot,
    SessionRoots,
)
from viki_agent.code.task_roots import MAX_TASK_FOLDERS, MIN_TASK_FOLDERS, TaskFolder, start_task
from viki_agent.code.worktree_ready import WorktreeReady
from viki_agent.code.worktree_rules import REASONS
from viki_agent.code.worktrees import Worktree, WorktreeError, WorktreeService, named_branch
from viki_agent.storage import StateError
from viki_agent.vaults.vault_mutation import MutationError

MAX_ROOT_REQUESTS = 4
MAX_PLAN_REQUESTS = 2
PLAN_WAIT_S = 30.0  # with the plan itself, still inside the client's 120 s
MAX_BODY_BYTES = 4096
MAX_WORKTREE_ROWS = 256
_LOGGER = logging.getLogger(__name__)

_RENAMED = {
    "ordinary_workspace_required": "trust_required",
    "stale_root": "root_unavailable",
    "git_common_unsafe": "git_common_unavailable",
}
_STATUS = {
    code: status
    for status, codes in {
        400: "invalid_body invalid_query invalid_branch invalid_base invalid_name invalid_purpose "
        "disconnected",
        401: "unauthorized",
        403: "forbidden_origin",
        404: "unknown_workspace unknown_worktree ref_not_found",
        408: "intake_timeout",
        409: "trust_required workspace_changed root_unavailable not_repository "
        "not_repository_root no_commits branch_exists worktree_limit worktree_not_ready "
        "worktree_busy worktree_in_use session_exists unsupported_filesystem "
        "git_common_unavailable no_archive home_changed branch_moved branch_in_use bot_copy_root "
        "git_settings_changed baseline_changed too_many_sessions adopt_changed "
        "name_taken denied_location main_worktree already_managed not_listed holds_base "
        "detached_head not_adopted other_volume has_chats locked submodule embedded_repo "
        "in_progress",
        413: "too_large",
        423: "vault_locked",
        429: "overloaded",
        503: "git_unavailable git_failed git_settings_unavailable unavailable work_home_unusable",
        507: "low_disk",
    }.items()
    for code in codes.split()
}
_GIT = "Git couldn't complete this. Try again in a moment."
_NOT_READY = "This worktree isn't available right now."
_MESSAGES = {
    "invalid_body": "Check what you sent.",
    "invalid_query": "Check your request.",
    "invalid_branch": "Branch names can use letters, numbers, and . _ - / (up to 100 characters).",
    "invalid_base": (
        "VIKI Agent can't start from a branch with this name. It can use names with letters, "
        "numbers, and . _ - / (up to 100 characters)."
    ),
    "disconnected": "The connection was interrupted. Try again.",
    "unauthorized": "Can't authenticate. Open VIKI Agent again.",
    "forbidden_origin": "This window can't do that.",
    "unknown_workspace": "Can't find the project.",
    "unknown_worktree": "Can't find the worktree.",
    "intake_timeout": "The connection timed out. Try again.",
    "trust_required": "Trust this folder, then try again.",
    "workspace_changed": "The folder's state changed. Reopen it, then try again.",
    "root_unavailable": "Can't read the folder. Check its location.",
    "not_repository": "This isn't a Git repository.",
    "not_repository_root": "This isn't the repository's top-level folder.",
    "no_commits": "This folder has no commits yet.",
    "branch_exists": "A branch with this name already exists. Choose a different name.",
    "worktree_limit": "You've reached the worktree limit. Remove one first.",
    "worktree_not_ready": _NOT_READY,
    "worktree_busy": _NOT_READY,
    "worktree_in_use": "A session is running in this worktree. Close it first.",
    "session_exists": "This session's folder is already set.",
    "bot_copy_root": "This worktree belongs to a Bot chat. Open that chat instead.",
    "unsupported_filesystem": "Worktrees aren't supported in this environment.",
    "git_common_unavailable": _GIT,
    "no_archive": "This worktree has no archive to restore.",
    "home_changed": (
        "This worktree was archived from another work home. Set Work home back in "
        "Settings › General, restore it, then change it again."
    ),
    "branch_moved": "Its branch has moved since the archive. Restore it with Git by hand.",
    "branch_in_use": "Its branch is checked out in another worktree.",
    "git_unavailable": _GIT,
    "git_failed": _GIT,
    "git_settings_changed": GIT_SETTINGS_CHANGED,
    "baseline_changed": "These settings changed in another window. Review them again.",
    "git_settings_unavailable": "VIKI Agent can't read this folder's Git settings safely.",
    "too_large": "What you sent is too large.",
    "vault_locked": "The folder is in use. Wait a moment, then try again.",
    "overloaded": "Busy right now. Wait a moment, then try again.",
    "too_many_sessions": "Too many sessions are running. Close one, then try again.",
    "unavailable": "Couldn't complete the operation. Try again.",
    "invalid_name": "Names can use lowercase letters, numbers, and . _ - (up to 64 characters).",
    "name_taken": "A worktree with this name already exists. Choose a different name.",
    "denied_location": "VIKI Agent can't use this worktree's location.",
    "main_worktree": "This is the project's main folder, not a linked worktree.",
    "already_managed": "VIKI Agent already manages this worktree.",
    "not_listed": "Git doesn't list this worktree any more. Refresh the list.",
    "holds_base": "This worktree holds the project's main branch.",
    "detached_head": "This worktree isn't on a branch.",
    "not_adopted": "Only a worktree you adopted can move in.",
    "work_home_unusable": "Can't use the work folder. Check its location in Settings.",
    "low_disk": "There isn't enough free disk space for a new worktree.",
    "other_volume": "The worktree and the work folder are on different drives.",
    "has_chats": "Chats are tied to this folder, so it can't move.",
    "locked": "This worktree is locked. Unlock it first.",
    "submodule": "This worktree has a submodule, which Git can't move.",
    "embedded_repo": "This worktree holds another Git repository, which Git can't move.",
    "in_progress": "Finish the merge, rebase, or similar step in this worktree first.",
    "invalid_purpose": "A purpose can be up to 200 characters on one line.",
    "ref_not_found": "Can't find that branch or commit.",
    "adopt_changed": "The worktree changed since you chose it. Look at it again, then adopt it.",
}
# A restore refused with `branch_exists` has words of its own: the user chooses no name there.
_RESTORE_BRANCH_EXISTS = (
    "Another branch is in the way: it has the same name as this worktree's branch, or the two "
    "names can't both exist (like feat/a and feat/a/b). Rename or delete that branch with Git, "
    "then restore."
)
# `done`'s keep reasons (`worktree_rules.REASONS`) that `_STATUS` does not name: each one a 409
# under its own code, so the window can word it. Only the done route answers these.
_KEPT_WORDS = "VIKI Agent keeps this worktree for now."
_KEPT = {
    **dict.fromkeys((reason for reason in REASONS if reason not in _STATUS), _KEPT_WORDS),
    "adopted": "You adopted this worktree, so VIKI Agent doesn't clean it up. Remove it instead.",
    "in_use": "A program has a file or folder open inside it. Close it, then try again.",
    "pinned": "This worktree is pinned to keep. Unpin it first.",
    "pr_open": "Its pull request is still open. VIKI Agent removes it after the PR merges.",
    "protected_inside": (
        "Kept the worktree: a protected folder, such as a vault, is inside it. "
        "Move that folder out of the worktree, then try again."
    ),
}
# What the window's client reads (`OUTSIDE_*` in `frontend/src/clients/code/outsideApi.ts`): a
# later value goes out as `unknown`, with no action on a row.
_OUTSIDE_CLASSES = frozenset({"outside", "missing"})
_OUTSIDE_VERDICTS = frozenset(
    [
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
    ]
)
_OUTSIDE_OUTCOMES = frozenset({"removed", "archived", "forgotten", "kept"})
_OUTSIDE_REASONS = frozenset(
    {
        "dirty",
        "git_refused",
        "unknown_state",
        "locked",
        "changed",
        "in_use",
        "pr_open",
        "protected_inside",
    }
)
_ACTIONS = ("remove", "adopt", "forget", "unlock_needed")
_OID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
MAX_PATH_CHARS = 1024
MAX_NAME_CHARS = 200
# The origins a tree the window creates or restores can have and still get the include copy: a
# `bot` copy and an `adopted` tree do not. Only a worktree the window creates also gets its setup
# check started at once; a restore copies only.
_COPIED_ORIGINS = frozenset({"ui", "cli"})


def _refusal(code: str, workspace_id: str | None = None) -> Response:
    """`workspace_id` names the refused folder of a task across folders."""
    code = _RENAMED.get(code, code)
    if code not in _STATUS:
        code = "unavailable"
    error = {"code": code, "message": _MESSAGES[code]}
    if workspace_id is not None:
        error["workspace_id"] = workspace_id
    return json_response({"error": error}, _STATUS[code])


def _uuid(value: object) -> bool:
    return isinstance(value, str) and _canonical(value)


def _uuid_or_null(value: object) -> bool:
    return value is None or _uuid(value)


def _revision(value: object) -> bool:
    return type(value) is int and 1 <= value <= 9_007_199_254_740_991


def _physical_id(value: object) -> bool:
    return (
        isinstance(value, str)
        and 3 <= len(value) <= 80
        and _PHYSICAL_ID.fullmatch(value) is not None
    )


def _branch(value: object) -> bool:
    return isinstance(value, str) and 1 <= len(value) <= 100


def _fingerprint(value: object) -> bool:
    return isinstance(value, str) and _HASH.fullmatch(value) is not None


_FOLDER_BODY = {
    "workspace_id": _uuid,
    "policy_revision": _revision,
    "root_physical_id": _physical_id,
}


def _task_folders(value: object) -> bool:
    """1 to 8 distinct folders, each with exactly the admission a worktree create pins."""
    return (
        isinstance(value, list)
        and MIN_TASK_FOLDERS <= len(value) <= MAX_TASK_FOLDERS
        and all(
            isinstance(folder, dict)
            and folder.keys() == _FOLDER_BODY.keys()
            and all(valid(folder[key]) for key, valid in _FOLDER_BODY.items())
            for folder in value
        )
        and len({folder["workspace_id"] for folder in value}) == len(value)
    )


def _projected(root: SessionRoot) -> dict[str, Any]:
    """A root on the wire: the additional lists only when it has them."""
    return {
        key: value
        for key, value in asdict(root).items()
        if key not in {"additional_workspace_ids", "additional_worktree_ids"} or value
    }


def _path(value: object) -> bool:
    """A folder path as text: 1 to `MAX_PATH_CHARS` characters, no control character, and
    encodable (no lone surrogate). Which paths may be used is the service's decision."""
    if not isinstance(value, str) or not 1 <= len(value) <= MAX_PATH_CHARS:
        return False
    if any(ord(char) < 32 for char in value):
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _oid(value: object) -> bool:
    return isinstance(value, str) and _OID.fullmatch(value) is not None


def _flag(value: object) -> bool:
    return type(value) is bool


def _count_or_null(value: object) -> bool:
    """A count the window listed (0 or more, never a bool), or null for one it did not read."""
    return value is None or (type(value) is int and 0 <= value <= 9_007_199_254_740_991)


def _name(value: object) -> bool:
    """A worktree name as text; the service refuses a bad one as `invalid_name`."""
    return isinstance(value, str) and len(value) <= MAX_NAME_CHARS


def _name_or_null(value: object) -> bool:
    return value is None or _name(value)


_ROOT_BODY = {"session_id": _uuid, "workspace_id": _uuid, "worktree_id": _uuid_or_null}
_TASK_BODY = {
    "session_id": _uuid,
    "name": _name,
    "folders": _task_folders,
    "purpose": _name_or_null,
}
_TASK_OPTIONAL = frozenset({"purpose"})
_CREATE_BODY = {"policy_revision": _revision, "root_physical_id": _physical_id, "branch": _branch}
# A create body, either shape: the window's named tree in the work home (`name`, with `branch`,
# `base` and `purpose` left out or null, each checked by `named_branch`), or `_CREATE_BODY`.
_CREATE_EITHER = {
    "policy_revision": _revision,
    "root_physical_id": _physical_id,
    "name": _name,
    "branch": _name_or_null,
    "base": _name_or_null,
    "purpose": _name_or_null,
}
_CREATE_OPTIONAL = frozenset({"name", "branch", "base", "purpose"})
_REMOVE_BODY = {"policy_revision": _revision, "root_physical_id": _physical_id}
_CONFIRM_BODY = {**_REMOVE_BODY, "expected_fingerprint": _fingerprint}
_OUTSIDE_REMOVE_BODY = {
    **_REMOVE_BODY,
    "path": _path,
    "head": _oid,
    "ignored_count": _count_or_null,
    "unlock": _flag,
}
_ADOPT_BODY = {**_REMOVE_BODY, "path": _path, "name": _name_or_null}
_MOVE_BODY = {**_REMOVE_BODY, "name": _name}


def _wire_listing(listing: dict[str, Any]) -> dict[str, Any]:
    """The listing with only the values the window's client lists: a class or verdict it does
    not know goes out `unknown`, and its row offers no action."""
    rows = []
    for row in listing["rows"]:
        if row["class"] in _OUTSIDE_CLASSES and row["verdict"] in _OUTSIDE_VERDICTS:
            rows.append(row)
            continue
        rows.append(
            {
                **row,
                "class": row["class"] if row["class"] in _OUTSIDE_CLASSES else "unknown",
                "verdict": "unknown",
                **dict.fromkeys(_ACTIONS, False),
            }
        )
    return {**listing, "rows": rows}


async def _body(
    request: Request,
    shape: dict[str, Callable[[Any], bool]],
    *,
    limit: int = MAX_BODY_BYTES,
    optional: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """The request's one JSON object, at most `limit` bytes, with the keys of `shape`, those in
    `optional` only when sent. A root request naming `folders` is a task across folders, with
    `_TASK_BODY`'s keys instead. A continuation names only its source and target ids.
    Any other root request uses `_ROOT_BODY`. Clients cannot supply paths or extra folders."""
    if request.headers.get("content-type", "").split(";", 1)[
        0
    ].strip().lower() != "application/json" or any(
        value.strip().lower() != "identity" for value in request.headers.getlist("content-encoding")
    ):
        raise CodeError("invalid_body")
    encoded = bytearray()
    try:
        with anyio.fail_after(5):
            async for chunk in request.stream():
                if len(chunk) > limit - len(encoded):
                    raise CodeError("too_large")
                encoded.extend(chunk)
    except TimeoutError:
        raise CodeError("intake_timeout") from None
    except ClientDisconnect:
        raise CodeError("disconnected") from None
    try:
        value = json.loads(encoded.decode("utf-8"), object_pairs_hook=unique_object)
    except ValueError, RecursionError:
        raise CodeError("invalid_body") from None
    if shape is _ROOT_BODY and isinstance(value, dict) and "copy_from" in value:
        shape = {"session_id": _uuid, "copy_from": _uuid}
    elif shape is _ROOT_BODY and isinstance(value, dict) and "folders" in value:
        shape, optional = _TASK_BODY, _TASK_OPTIONAL
    if not isinstance(value, dict):
        raise CodeError("invalid_body")
    if not shape.keys() - optional <= value.keys() <= shape.keys() or not all(
        valid(value[key]) for key, valid in shape.items() if key in value
    ):
        raise CodeError("invalid_body")
    return value


def root_routes(
    roots: SessionRoots,
    worktrees: WorktreeService,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
    describe: Callable[[Sequence[str]], Mapping[str, Mapping[str, object]]] | None = None,
    git_settings: GitSettings | None = None,
    can_start: Callable[[], bool] = lambda: True,
    outside: OutsideService | None = None,
    origin_of: Callable[[Sequence[str]], Mapping[str, str]] | None = None,
    ready: WorktreeReady | None = None,
    card_of: Callable[[Sequence[str]], Mapping[str, Mapping[str, str]]] | None = None,
    place: Callable[[str], tuple[Path, Path] | None] | None = None,
    require_space: Callable[[Path], None] | None = None,
) -> list[Route]:
    """`git_settings`, when given, adds the folder's Git-settings baseline read and confirm.
    `can_start`, asked on the loop, says whether the live-session limit admits one more session
    now, so a task across folders refuses before it makes any worktree. `outside`, when given,
    adds the list of worktrees the app did not make; its remove, adopt and move-in routes are
    the worktree service's. `origin_of`, asked off the loop, says each worktree id's origin
    (`ui`, `cli`, `bot` or `adopted`): a worktree on the wire then carries it as `origin`, so
    the window can tell an adopted one, and without it the row has no `origin`. `ready`, when
    given, sets up a worktree the window creates or restores once it is made: for a `ui` or `cli`
    tree the project's `.worktreeinclude` files are copied in, and a tree the window creates then
    has the folder's setup check (a command the user typed in Checks) started at once. A restore
    gets the copy only, since it holds content read from a ref a chat could have moved, and a tree
    of another origin gets neither. A failure after the tree is made never changes the answer and
    logs only its type or code. `card_of`, asked off the loop beside `origin_of`, says each
    worktree id's Kanban card link (`vault_id` and `ref`): when given, a worktree on the wire
    carries `card` as that pair, or null for a tree with none. `place`, asked off the loop, says
    a folder's project folder and scratch root in the work home, making them (None on any
    refusal). When given, the window's create takes a `name` and makes the named tree there as a
    `ui` row with no owner (`WorktreeService.create_named`; a branch-only body is
    `invalid_body`), a task across folders makes its named trees there the same way and sets
    each one up as a window create (`ready`), a worktree on the wire that `WorktreeService.views`
    lists carries its `name`, `purpose`, `pinned` and `owner_session` (the chat that made a `cli`
    tree, else null), and
    `POST /api/v2/worktrees/{worktree_id}/done` finishes a tree (`WorktreeService.done`). Without
    it a create takes the branch-only body, and a named one or a task is `work_home_unusable`, as
    is a refusal of `place`. `require_space`, asked off the loop on the
    placed folder after the request's checks and before any tree is made, refuses a window create
    with its `ProjectError` code (`low_disk`, a 507, or `work_home_unusable`)."""
    capacity = anyio.CapacityLimiter(MAX_ROOT_REQUESTS)
    # A cleanup plan can run for most of a minute: it gets places of its own, and one more waits.
    plans = anyio.CapacityLimiter(MAX_PLAN_REQUESTS)

    async def list_roots(_: Request) -> Response:
        found, truncated = await run_sync(roots.list, MAX_ROOT_ROWS)
        return json_response(
            {"roots": [_projected(root) for root in found], "truncated": truncated}
        )

    async def record_root(request: Request) -> Response:
        body = await _body(request, _ROOT_BODY)
        if "folders" in body:
            return await start_task_root(body)
        if "copy_from" in body:
            root, created = await roots.continue_in(body["copy_from"], body["session_id"])
        else:
            root, created = await roots.prepare(
                body["session_id"], body["workspace_id"], body["worktree_id"]
            )
        return json_response({"root": _projected(root)}, 201 if created else 200)

    async def start_task_root(body: dict[str, Any]) -> Response:
        """Create the named trees in the work home and register their session root."""
        if place is None:
            raise WorktreeError("work_home_unusable")
        folders = [TaskFolder(**folder) for folder in body["folders"]]
        root, made = await start_task(
            roots,
            worktrees,
            body["session_id"],
            body["name"],
            folders,
            purpose=body.get("purpose") or "",
            can_start=can_start,
            place=place,
            require_space=require_space,
        )
        for worktree in made:
            await made_ready(worktree, start=True)
        return json_response({"root": _projected(root), "worktrees": await wired(*made)}, 201)

    def with_origins(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """`rows` with each one's `origin` when `origin_of` knows it, its `card` when `card_of`
        is given, and its `name`, `purpose`, `pinned` and `owner_session` when `place` is given
        and `views` lists it. A `kept` one whose work is in an archive (a restore or a cleanup cut
        short) has `has_archive`. Blocking: off the loop."""
        if rows:
            ids = [row["worktree_id"] for row in rows]
            kept = [row for row in rows if row["state"] == "kept"]
            if kept:
                archived = worktrees.archived_ids({row["workspace_id"] for row in kept})
                for row in kept:
                    if row["worktree_id"] in archived:
                        row["has_archive"] = True
            if place is not None:
                listed, _ = worktrees.views(limit=MAX_WORKTREE_ROWS)
                views = {view.worktree_id: view for view in listed}
                for row in rows:
                    if (view := views.get(row["worktree_id"])) is not None:
                        row.update(
                            name=view.name,
                            purpose=view.purpose,
                            pinned=view.pinned,
                            owner_session=view.owner_session,
                        )
            if origin_of is not None:
                known = origin_of(ids)
                for row in rows:
                    if (origin := known.get(row["worktree_id"])) is not None:
                        row["origin"] = origin
            if card_of is not None:
                cards = card_of(ids)
                for row in rows:
                    link = cards.get(row["worktree_id"])
                    row["card"] = None if link is None else dict(link)
        return rows

    async def wired(*found: Worktree) -> list[dict[str, Any]]:
        rows = [asdict(worktree) for worktree in found]
        if origin_of is None and card_of is None and place is None:
            return rows
        return await run_sync(with_origins, rows)

    async def made_ready(worktree: Worktree, *, start: bool) -> None:
        """Copy the include files into the window's new or restored tree, then, when `start` (a
        create, not a restore), start the folder's setup check there when it has one, or leave
        it waiting for a run to end. Nothing
        here is the route's answer."""
        if ready is None:
            return
        try:
            view = await run_sync(worktrees.view, worktree.worktree_id)
            if view is None or view.state != "ready" or view.origin not in _COPIED_ORIGINS:
                return
            await ready.include(view.workspace_id, view.worktree_id)
            if not start:
                return
            found = await run_sync(ready.setup_check, view.workspace_id)
            if found is None:
                return
            started = await ready.start(view.workspace_id, view.worktree_id, found[0], wait=True)
            if started != "running":
                _LOGGER.warning("worktree setup not started (%s)", started)
        except Exception as error:
            _LOGGER.warning("worktree setup failed (%s)", type(error).__name__)

    def project_worktrees() -> dict[str, Any]:
        found, truncated = worktrees.list(MAX_WORKTREE_ROWS)
        descriptions = describe([worktree.worktree_id for worktree in found]) if describe else {}
        projected = []
        for worktree in found:
            row = asdict(worktree)
            if (description := descriptions.get(worktree.worktree_id)) is not None:
                row["bot_copy"] = dict(description)
            projected.append(row)
        return {"worktrees": with_origins(projected), "truncated": truncated}

    async def list_worktrees(_: Request) -> Response:
        return json_response(await run_sync(project_worktrees))

    async def create_worktree(request: Request) -> Response:
        body = await _body(request, _CREATE_EITHER, optional=_CREATE_OPTIONAL)
        workspace_id = request.path_params["workspace_id"]
        if "name" in body:
            worktree = await create_in_home(workspace_id, body)
        elif place is not None or body.keys() != _CREATE_BODY.keys() or not _branch(body["branch"]):
            raise CodeError("invalid_body")
        else:
            worktree = await worktrees.create(
                workspace_id, body["policy_revision"], body["root_physical_id"], body["branch"]
            )
        await made_ready(worktree, start=True)
        return json_response({"worktree": (await wired(worktree))[0]}, 201)

    async def create_in_home(workspace_id: str, body: dict[str, Any]) -> Worktree:
        """The window's named tree in the work home. The request's own fields and the folder's
        admission are checked before `place` makes any folder."""
        if place is None:
            raise WorktreeError("work_home_unusable")
        name, branch, base = body["name"], body.get("branch"), body.get("base")
        purpose = body.get("purpose") or ""
        revision, physical_id = body["policy_revision"], body["root_physical_id"]
        named_branch(name, branch, base, purpose)
        await run_sync(worktrees.admit, workspace_id, revision, physical_id)
        found = await run_sync(place, workspace_id)
        if found is None:
            raise WorktreeError("work_home_unusable")
        folder, scratch_root = found
        if require_space is not None:
            try:
                await run_sync(require_space, folder)
            except ProjectError as refused:
                raise WorktreeError(refused.code) from None
        return await worktrees.create_named(
            workspace_id,
            revision,
            physical_id,
            folder,
            scratch_root,
            name,
            base=base,
            branch=branch,
            purpose=purpose,
            origin="ui",
            owner_session=None,
        )

    async def finish_worktree(request: Request) -> Response:
        """Clean up or Remove from list: `done` as the window, the owner of every tree it
        shows. A kept reason `_STATUS` does not name is a 409 under its own code (`_KEPT`)."""
        await _body(request, {})
        try:
            decision = await worktrees.done(request.path_params["worktree_id"])
        except WorktreeError as error:
            if error.code not in _KEPT:
                raise
            error_body = {"code": error.code, "message": _KEPT[error.code]}
            return json_response({"error": error_body}, 409)
        return json_response({"decision": asdict(decision)})

    async def remove_worktree(request: Request) -> Response:
        body = await _body(request, _REMOVE_BODY)
        removal = await worktrees.remove(
            request.path_params["worktree_id"], body["policy_revision"], body["root_physical_id"]
        )
        answer: dict[str, Any] = {
            "worktree": (await wired(removal.worktree))[0],
            "outcome": removal.outcome,
            "reason": removal.reason,
            "changes": removal.changes,
        }
        if removal.repository is not None:
            answer["repository"] = removal.repository
        return json_response(answer)

    async def list_cleanup(request: Request) -> Response:
        decisions = await worktrees.plan(
            request.path_params["workspace_id"], abandoned=request.is_disconnected
        )
        return json_response({"decisions": [asdict(decision) for decision in decisions]})

    async def list_archives(request: Request) -> Response:
        workspace_id = request.path_params["workspace_id"]
        enabled = await run_sync(worktrees.cleanup_enabled)
        found = await run_sync(worktrees.archives, workspace_id)
        return json_response(
            {"enabled": enabled, "archives": [asdict(archive) for archive in found]}
        )

    async def restore_worktree(request: Request) -> Response:
        body = await _body(request, _REMOVE_BODY)
        worktree_id = request.path_params["worktree_id"]
        if require_space is not None:
            # Room first, as a new tree's. An unknown tree is left to `restore`'s own refusal.
            view = await run_sync(worktrees.view, worktree_id)
            if view is not None:
                try:
                    await run_sync(require_space, Path(view.path))
                except ProjectError as refused:
                    raise WorktreeError(refused.code) from None
        try:
            worktree = await worktrees.restore(
                worktree_id, body["policy_revision"], body["root_physical_id"]
            )
        except WorktreeError as error:
            if error.code != "branch_exists":
                raise
            error_body = {"code": "branch_exists", "message": _RESTORE_BRANCH_EXISTS}
            return json_response({"error": error_body}, 409)
        await made_ready(worktree, start=False)
        return json_response({"worktree": (await wired(worktree))[0]})

    async def list_outside(request: Request) -> Response:
        assert outside is not None
        # One unit on one worker thread: a Git pin binds the thread that opened it.
        listing = await asyncio.to_thread(outside.list, request.path_params["workspace_id"])
        return json_response(_wire_listing(listing.as_json()))

    async def remove_outside(request: Request) -> Response:
        body = await _body(request, _OUTSIDE_REMOVE_BODY)
        removal = await worktrees.remove_outside(
            request.path_params["workspace_id"],
            body["policy_revision"],
            body["root_physical_id"],
            body["path"],
            head=body["head"],
            ignored_count=body["ignored_count"],
            unlock=body["unlock"],
        )
        answer = removal.as_json()
        if answer["outcome"] not in _OUTSIDE_OUTCOMES:
            raise CodeError("unavailable")
        if answer["reason"] is not None and answer["reason"] not in _OUTSIDE_REASONS:
            answer["reason"] = "unknown"
        return json_response(answer)

    async def adopt_outside(request: Request) -> Response:
        body = await _body(request, _ADOPT_BODY)
        worktree = await worktrees.adopt(
            request.path_params["workspace_id"],
            body["policy_revision"],
            body["root_physical_id"],
            body["path"],
            body["name"],
        )
        return json_response({"worktree": (await wired(worktree))[0]})

    async def move_worktree(request: Request) -> Response:
        body = await _body(request, _MOVE_BODY)
        worktree = await worktrees.move(
            request.path_params["worktree_id"],
            body["name"],
            body["policy_revision"],
            body["root_physical_id"],
        )
        return json_response({"worktree": (await wired(worktree))[0]})

    async def read_git_settings(request: Request) -> Response:
        assert git_settings is not None
        saved = await run_sync(git_settings.saved, request.path_params["workspace_id"])
        return json_response({"fingerprint": saved})

    async def confirm_git_settings(request: Request) -> Response:
        assert git_settings is not None
        body = await _body(request, _CONFIRM_BODY)
        confirmed = await git_settings.confirm(
            request.path_params["workspace_id"],
            body["policy_revision"],
            body["root_physical_id"],
            body["expected_fingerprint"],
        )
        return json_response({"fingerprint": confirmed})

    def endpoint(
        perform: Callable[[Request], Coroutine[Any, Any, Response]],
        *,
        post: bool,
        path_id: tuple[str, str] | None = None,
        limiter: anyio.CapacityLimiter = capacity,
        wait_s: float = 0,
    ) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        """`path_id` names the path parameter that must be a canonical UUID, and the code
        answered when it is not. With `wait_s`, a request waits that long for a place of `limiter`
        before it is refused."""

        async def admitted(request: Request) -> Response:
            origin = request.headers.get("origin")
            if origin not in origins and (post or origin is not None):
                return _refusal("forbidden_origin")
            if path_id is not None and not _canonical(request.path_params[path_id[0]]):
                return _refusal(path_id[1])
            if request.scope.get("query_string"):
                return _refusal("invalid_query")
            permit = object()
            try:
                if wait_s:
                    with anyio.fail_after(wait_s):
                        await limiter.acquire_on_behalf_of(permit)
                else:
                    limiter.acquire_on_behalf_of_nowait(permit)
            except anyio.WouldBlock, TimeoutError:
                return _refusal("overloaded")
            # A task of its own, shielded: a client that leaves does not cancel a create or a
            # remove partway.
            worker = asyncio.create_task(perform(request))
            workers.add(worker)

            def done(task: asyncio.Task[Response]) -> None:
                workers.discard(task)
                limiter.release_on_behalf_of(permit)
                if not task.cancelled():
                    task.exception()

            worker.add_done_callback(done)
            try:
                return await asyncio.shield(worker)
            except FolderError as error:
                return _refusal(error.code, error.workspace_id)
            except (RootError, WorktreeError, CodeError, MutationError) as error:
                return _refusal(error.code)
            except StateError:
                return _refusal("unavailable")
            except Exception as error:
                _LOGGER.warning("roots route failed (%s)", type(error).__name__)
                return _refusal("unavailable")

        async def handler(request: Request) -> Response:
            response = await admitted(request) if authorized(request) else _refusal("unauthorized")
            response.headers["Cache-Control"] = "no-store"
            return response

        return handler

    workspace = ("workspace_id", "unknown_workspace")
    settings_routes = (
        []
        if git_settings is None
        else [
            Route(
                "/api/v2/code/{workspace_id}/git-settings",
                endpoint(read_git_settings, post=False, path_id=workspace),
                methods=["GET"],
            ),
            Route(
                "/api/v2/code/{workspace_id}/git-settings",
                endpoint(confirm_git_settings, post=True, path_id=workspace),
                methods=["POST"],
            ),
        ]
    )
    outside_routes = (
        []
        if outside is None
        else [
            Route(
                "/api/v2/code/{workspace_id}/outside-worktrees",
                endpoint(list_outside, post=False, path_id=workspace),
                methods=["GET"],
            )
        ]
    )
    home_routes = (
        []
        if place is None
        else [
            Route(
                "/api/v2/worktrees/{worktree_id}/done",
                endpoint(finish_worktree, post=True, path_id=("worktree_id", "unknown_worktree")),
                methods=["POST"],
            )
        ]
    )
    return [
        *settings_routes,
        *outside_routes,
        *home_routes,
        Route("/api/v2/session-roots", endpoint(list_roots, post=False), methods=["GET"]),
        Route("/api/v2/session-roots", endpoint(record_root, post=True), methods=["POST"]),
        Route("/api/v2/worktrees", endpoint(list_worktrees, post=False), methods=["GET"]),
        Route(
            "/api/v2/code/{workspace_id}/worktrees",
            endpoint(create_worktree, post=True, path_id=("workspace_id", "unknown_workspace")),
            methods=["POST"],
        ),
        Route(
            "/api/v2/code/{workspace_id}/worktree-cleanup",
            endpoint(
                list_cleanup,
                post=False,
                path_id=("workspace_id", "unknown_workspace"),
                limiter=plans,
                wait_s=PLAN_WAIT_S,
            ),
            methods=["GET"],
        ),
        Route(
            "/api/v2/code/{workspace_id}/worktree-archives",
            endpoint(list_archives, post=False, path_id=("workspace_id", "unknown_workspace")),
            methods=["GET"],
        ),
        Route(
            "/api/v2/worktrees/{worktree_id}/remove",
            endpoint(remove_worktree, post=True, path_id=("worktree_id", "unknown_worktree")),
            methods=["POST"],
        ),
        Route(
            "/api/v2/worktrees/{worktree_id}/restore",
            endpoint(restore_worktree, post=True, path_id=("worktree_id", "unknown_worktree")),
            methods=["POST"],
        ),
        Route(
            "/api/v2/worktrees/{worktree_id}/move",
            endpoint(move_worktree, post=True, path_id=("worktree_id", "unknown_worktree")),
            methods=["POST"],
        ),
        Route(
            "/api/v2/code/{workspace_id}/outside-worktrees/remove",
            endpoint(remove_outside, post=True, path_id=workspace),
            methods=["POST"],
        ),
        Route(
            "/api/v2/code/{workspace_id}/outside-worktrees/adopt",
            endpoint(adopt_outside, post=True, path_id=workspace),
            methods=["POST"],
        ),
    ]
