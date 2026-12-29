"""The agent surface: what an ordinary chat's `viki-agent` command may read and change.

One route, `/api/agent/{grant_id}/{operation}`, answers only the key `AgentGrants` issued for that
chat's Claude process. Admission runs in this order: exactly one `Authorization: Bearer` that
`AgentGrants.find` accepts, else one identical 401 `unauthorized`; any Origin, 403
`forbidden_origin`; a query string, 400 `invalid_input`; an operation outside `OPS`, 404
`not_found`; a JSON object with exactly the operation's keys, at most `MAX_BODY` bytes
(`MAX_PROFILE_BODY` for the two profile writes), read within `BODY_TIMEOUT_S`; at most
`MAX_IN_FLIGHT` operations at once, else 429 `overloaded`. Each operation runs in its own task,
which a client that leaves does not cancel, and its service calls run in worker threads.

`OPS` gives each operation its level. A read changes nothing. A change applies at once and is
journaled with the calling chat's session id (`AgentChanges.record`). A safety change, such as a
setting outside `CHANGE_SETTINGS`, a delete or enabling a routine the chat did not add, waits for
the window's Apply (`AgentChanges.hold`); a held setting applies at the revision current at Apply
unless its own stored value changed since it was held. `settings` and `status` report only the
folder and tag counts for Never send. They leave out every credential key (`is_credential_key`),
and a change to one gets 403 `secret_key`. `status` names a
chat's pending holds without their summaries' values (`_CHAT_VIEW`); only the window's Apply list
shows those, whole: a held setting's current and proposed value, a routine's whole prompt. A
setting value longer than `REVIEW_CHARS` gets 422 `too_long_to_review` and is not held. A 5xx logs
its code only.

A run under a profile carries that profile's MCP servers, its pinned permission mode (a test is a
manual run, which uses the pin) and, with a Bot bound to it in the run's vault, the Bot's identity,
recall, fence and MCP gate, so the routine and Bot operations narrow what the window's own routes
allow, each checked before anything is made. The owner asked that a chat set routines up alone,
with no Apply: a chat adds and tests a routine only for a profile that asks (`profile_asks`: no MCP
servers and no pinned permission mode that skips asking) or for one whose Bot works in the
routine's own vault (`chat_may_use`), else 403 `profile_not_allowed`. A Bot's profile in any other
vault would run as a plain profile, its MCP servers or pin without the Bot's fence and gate, so it
stays refused there. A chat tests at once only a routine its own session added here since launch
(`AgentChanges.made`, so a resumed chat keeps its own), and `chat_may_use` is checked again at
every such test; the test of any other routine waits for the window's Apply, its prompt on the
card. It enables such a routine of its own at once (tested, and ready to run unattended, as
`RoutineService.enable` checks), journaled; the enable of any other routine, or of its own once its
profile no longer passes `chat_may_use` or its notice has fallen off the list, still waits for the
window's Apply, as does the enable of any routine that takes waiting cards (`takes_cards`). The
at-once enable
moves only a `tested` routine, checked inside the write (`RoutineService.enable`'s `sources`), so a
Pause that lands meanwhile is never undone; a held turn-on applies only at the revision whose
prompt the card showed, and one that only replays a turn-on the chat already used, on a routine no
longer on, gets 409 `conflict`. Pause, or Stop on the window's notice for a routine not on yet
(`AgentChanges.stopped`, until the owner turns it on or the app restarts), is a stop only the
owner undoes: a chat can't
test such a routine (409 `routine_paused`), and turning it on waits for the window's Apply. Each
routine a chat adds becomes a notice in the window (`AgentChanges.notice`, its whole prompt
included) with Pause and Remove there, kept until the window dismisses it; the chat never sees a
notice. `made` lives in memory, so after an app restart the test, the enable and most edits of a
routine a chat added earlier fall back to the window's Apply: the safe direction.

A chat shows, edits, pauses and deletes routines, shows, creates and deletes Bots, and lists,
shows, creates and edits profiles. A show returns the prompt or the instructions: the chat needs
them to edit. An edit names its fields (`changes`), merged into the stored document, so no other
field can be reached (`agent_manage`). What acts at once and what waits for Apply:
- a pause acts at once; a routine's or a Bot's delete always waits;
- a routine edit acts at once when it leaves the approved work alone (`agent_manage.light_edit`:
  its name, purpose or schedule, not a start or end date), or on the chat's own routine while a
  test of it would and its notice is still listed or dismissed, unless it is on and takes waiting
  cards; any other waits;
- a profile's text reaches the prompt of every Bot of its vault, and a Bot can run cards without
  asking, so a create or an edit acts at once only while the profile stays `agent_manage.plain`
  and no Bot and no routine that is not archived uses it, and never when the window would fill a
  team seat from it (`bot_team.takes_seat`), since that makes a Bot with no card. A create, and an
  edit made at once, mark the profile as a chat's (`provenance.kind`), which outlives a restart and
  a duplicate; an Applied edit adds no mark;
- a Bot is created at once only on a plain profile no chat wrote and no such routine runs under;
  any other waits, with the instructions on the card, so a chat cannot write a Bot's instructions
  and start it alone. While a project has a proof command, or the settings are read-only, a new Bot
  is refused instead (403 `bot_creation_in_window`), at the request and again at Apply: only the
  window adds one. A replay still answers its Bot.
A change that waits is one kind of hold (`manage`) and one made at once lists a notice (`managed`,
`bot_added`), both with every changed value whole; a summary over `agent_manage.MAX_SUMMARY` is
refused, never cut, at once or held. An Apply is refused once its target moved: a routine edit or
delete, at another revision or state revision; a profile edit, at another revision or with other
Bots or routines using it; a Bot's create, at another profile revision or with other routines under
the profile (by id and name; their prompts are not compared); a Bot's delete, at another state
revision of the Bot. That delete pauses every routine the Bot has at Apply, one added after the
card included. The checks and the write of each take one lock
(`binding`), then for a Bot or a profile's edit the app's `admission_lock`, always in that order,
so two chats cannot slip a routine, a Bot and an edit onto one profile between them.

The dictation operations read the in-app dictation install (`DictationSetup`) and start or cancel
it, at change level, journaled.

The issue operations read a trusted project's open GitHub issues, or one issue, through the
same `IssueReader` and admission as the window's issues route, at the folder itself (not one of
its worktrees) and without a search. The pull operations read the folder's branch pull request
and its checks, and with `/comments` its review comments, through the same `PullReader` and
admission as the window's pull route, at the folder itself.

The project and worktree operations read a project's slug, the work home, and the
worktrees the app tracks (`WorktreeService.views`). A reply never carries `owner_session`: a
worktree has `mine`, true only for the calling chat's own, and a Bot's copy is left out. Reading a
project may record its slug, and creates no folder.

The worktree change operations make, set, finish and restore one. A new worktree's owner is the
calling chat, taken from its grant and never from the body. `done` runs at once only for a
`cli` tree the calling chat owns; for any other tree (another chat's, the window's) it waits for
the window's Apply (`worktree_done`) and applies the same `WorktreeService.done` then. A Bot's copy
is refused everywhere. Every refusal leaves the tree, its scratch and its row as they were.

A new worktree may name the Kanban card it serves (`card`, a ref in the launch's active vault,
`WorkspaceService.resolve_active`). The card is checked after the request's own fields and the
folder's trust and before any folder is made: `routines.card_nameable`, an active workspace that is
a registered vault, then `kanban.card_refusal` (one scan and one card's front matter, never a note
read or a write). A refusal is `card_not_found`, `card_other_project` or `vault_unavailable`. The
tree records the card in its row's own write (`WorktreeService.create_named`), and every worktree
row a chat reads carries `card` (`vault_id` and `ref`, or null).

With the setup service (`ready`), a `cli` or `ui` tree a chat makes or restores gets, once it is
made, the project's `.worktreeinclude` files copied in (`WorktreeReady.include`, which runs
nothing) and then its folder's setup check, a saved check the user flagged in the window. The
chat never starts that check: it always waits for the window's Apply (`worktree_change`, action
`setup`, reason `chat_made` for a new tree, `restored` for a restored one). The reply adds
`included` and `setup`; a hold over its caps is `setup.state` `not_started` with its code, and the
tree stands. Apply starts the run only in the same folder, still `ready`, while
that check is still the folder's setup check. `GET worktrees` rows add `setup`: `held` while such
a hold waits, else the outcome of the check's newest run in that tree, `none` without one.

The outside operations read the worktrees a project's repository lists that the app did not make
(`OutsideService.list`, as the window's route does, whole on one worker thread and one listing at
a time across chats, a second answering `overloaded`; a lock reason, a path and a branch name in
its reply are data) and ask to adopt, move in or remove one, each reading its one tree through
`OutsideService.row` and never the whole listing. None of the
three acts at once: each waits for the window's Apply (`worktree_change`, whose summary is the
`action` `adopt`, `move` or `remove`, as strings, and `ignored`: a removal's ignored entries as
`""` for none, the count, or `unknown`; a forget is a `remove`) and applies the same
`WorktreeService` method the window's route calls. The registration, the listed path, the listed
HEAD and the listed ignored count are taken when the chat asks, so a tree whose HEAD moved or
that gained ignored entries since is kept by the service, which ends the Apply as failed
(`worktree_kept`, with the reason in its message),
and a moved row whose path or state changed is refused. A chat may ask for an unlock only inside
the held removal, whose card then says the tree is locked; a locked tree without it is refused
`locked`. A restore of a removed tree whose origin is `adopted` is held the same way, as an
`adopt`; a `cli` or `ui` tree restores at once.

`projects/{project}/pulls` reads the pull request of each of a project's worktrees, without a
Bot's copy's row, through the same `PullReader.project` and `pulls_api` shape as the window's
`/pulls` route, and refuses with that route's own code and fixed message.

The sync operations read a project's Git health (`projects/{project}/health`, its rows without a
Bot's copy) or one worktree's (`worktrees/{id}/health`), fetch the project's base
(`projects/{project}/fetch`), and update a worktree from its base or its branch's remote copy or
abort its stopped merge (`worktrees/{id}/update`, `worktrees/{id}/abort`), through the same
`CodeHealth` and `CodeUpdate` and at the registration current when the chat asks, as the window's
routes are. An update or an abort names the head the chat read (`head_oid`); it runs at once only
for a `cli` tree the calling chat owns (where that chat's own running turn does not count as
busy), and for any other tree it waits for the window's Apply
(`worktree_change`, action `update` or `abort`), which acts on that same head only while the tree
is still ready in the same folder; an applied update that stops with conflicts ends as failed
(`update_conflict`). A Bot's copy is refused everywhere. A refusal is the window
route's own code, status and fixed message (`integration_api`).

The chat operations start a worker chat in a worktree the calling chat made (`POST chats`, body
`worktree` and `message`), list the calling chat's workers (`GET chats`), read one with its
newest messages (`GET chats/{id}`), send one its next message (`POST chats/{id}/send`) and stop
one (`POST chats/{id}/stop`), each through `WorkerChats` with the calling chat's session id from
its grant as the caller, never from the body: the service decides which chats and trees are
the caller's and the worker's mode (the owner's Worker chats setting). A start, send or stop
applies at once, journaled with the worker's session id. A read checks the worker is the caller's
before its conversation is read, so another chat's worker, like an id that is not one, is 404
`unknown_chat`. A start's reply adds the tree's `setup` as `GET worktrees` gives it, or
`unavailable` when it can't be read (the worker runs either way). A refusal is the service's
code: 403 `not_allowed` and `not_your_worktree`, 400 `invalid_input`, 503 `unavailable`, 409 any
other (`chat_ended` adds `ended_by`).
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections import Counter
from collections.abc import Awaitable, Callable, Collection, Coroutine, Iterator
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Any

import anyio
from anyio.to_thread import run_sync
from starlette.requests import ClientDisconnect, Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response, unique_object
from viki_agent.app import agent_manage, settings_api
from viki_agent.app.agent_changes import AgentChangeError, AgentChanges
from viki_agent.app.agent_grants import AgentGrant, AgentGrants
from viki_agent.app.diagnostics import is_credential_key
from viki_agent.app.settings import (
    KEYS,
    SettingsConflict,
    SettingsError,
    SettingsService,
    _command_id,
    _FieldError,
    _validate_change,
    check_change,
    to_view,
)
from viki_agent.automation import kanban, routines_api
from viki_agent.automation.routines import (
    _TRANSITIONS,
    RoutineError,
    RoutineService,
    _integer,
    _uuid,
    card_nameable,
    parse_document,
)
from viki_agent.automation.scheduler import Scheduler
from viki_agent.automation.tasks import TaskRunner
from viki_agent.catalog import _UUID_RE, HistoryPage
from viki_agent.code import checks_api, integration_api, issues_api, pulls_api, roots_api
from viki_agent.code.code_api import _canonical
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_health import CodeHealth
from viki_agent.code.code_range import OID
from viki_agent.code.code_update import CodeUpdate, Source
from viki_agent.code.issues import IssueReader, valid_number
from viki_agent.code.outside_worktrees import OutsideService
from viki_agent.code.projects import Project, ProjectError, ProjectService
from viki_agent.code.pulls import PullReader
from viki_agent.code.worker_chats import (
    MAX_LIVE_WORKERS,
    MAX_WORKERS_PER_CHAT,
    WorkerChatRow,
    WorkerChats,
    WorkerError,
)
from viki_agent.code.worker_read import history_view, row_view
from viki_agent.code.worktree_ready import Included, WorktreeReady
from viki_agent.code.worktree_rules import REASONS
from viki_agent.code.worktrees import (
    CardLink,
    OutsideReason,
    WorktreeError,
    WorktreeService,
    WorktreeView,
    valid_branch,
    valid_name,
    valid_purpose,
)
from viki_agent.conversations.command_runtime import storage_call
from viki_agent.domain import EffectiveSettings, SettingsDocument
from viki_agent.drivers.roster import provider
from viki_agent.messaging import bot_usage_api, bots_api
from viki_agent.messaging.bot_team import takes_seat
from viki_agent.messaging.bot_usage import BotUsageError
from viki_agent.messaging.bots import BotError, BotService
from viki_agent.messaging.bots import _id as _bot_id
from viki_agent.messaging.bots import _revision as _bot_revision
from viki_agent.profiles import profiles_api
from viki_agent.profiles.profile_document import ProfileDocumentError, parse_profile_document
from viki_agent.profiles.service import ProfileError, ProfileService, _mcp
from viki_agent.profiles.service import _id as _profile_id
from viki_agent.profiles.service import _revision as _profile_revision
from viki_agent.vault_storage import VaultBootstrap
from viki_agent.vaults.starter import STARTER_VERSION
from viki_agent.vaults.vault import VaultService
from viki_agent.voice.dictation_setup import DictationSetup
from viki_agent.voice.voice_api import _in_app_model
from viki_agent.voice.voice_pack_install import PackRefused
from viki_agent.workspaces import WorkspaceError, WorkspaceService

MAX_BODY = 128 << 10
# A profile's instructions take up to 64 KiB of UTF-8, each byte up to 6 in JSON escapes.
MAX_PROFILE_BODY = 512 << 10
BODY_TIMEOUT_S = 5.0
MAX_IN_FLIGHT = 4
# The longest setting value an Apply card shows, in characters; a longer one is refused, never
# held cut. No key a hold can name gets near it (the longest, `layout.panes`, takes 8,192), and a
# routine's prompt is at most 32,768 UTF-8 bytes (`routines._prompt`), so a card shows it whole.
REVIEW_CHARS = 64 << 10
# A hold's kind -> the summary fields its chat sees in `status`. Never a value: a routine's prompt
# is sealed from chats, and a setting's `from` and `to` are for the window's Apply card. A notice
# (a routine a chat added) is the window's alone and never reaches a chat at all.
_CHAT_VIEW = {
    "setting": ("key",),
    "routine_enable": ("routine_id", "name"),
    "worktree_done": ("worktree_id", "name"),
    "worktree_change": ("action", "name"),
    "manage": ("action", "name"),
}
# Names the profile a chat's create makes: the same id for a retry, and never one a chat picks,
# such as a team seat's fixed profile id.
_PROFILE_NAMESPACE = uuid.UUID("5f0c1c5e-6a0b-4c1c-9d6e-0b7d4a3f2e18")
# What a card shows of a routine's schedule.
_SCHEDULE_CARD = ("kind", "times", "days", "timezone", "start_date", "end_date")
_CHANGED = "It changed since the chat asked; ask the chat to look again."
_WORKING = "It is still working. Wait or stop it, then ask the chat again."

logger = logging.getLogger(__name__)

# (method, operation) -> its level. `PATCH settings` is a safety change for every key outside
# CHANGE_SETTINGS; enabling or testing a routine is one unless the calling chat added it and its
# profile passes `chat_may_use`, which applies at once. A routine's or a profile's edit and a Bot's
# creation are one where the module's docstring says they wait.
OPS: dict[tuple[str, str], str] = {
    ("GET", "status"): "read",
    ("GET", "settings"): "read",
    ("PATCH", "settings"): "change",
    ("GET", "routines"): "read",
    ("POST", "routines"): "change",
    ("GET", "routines/{id}"): "read",
    ("PATCH", "routines/{id}"): "change",
    ("POST", "routines/{id}/run"): "change",
    ("POST", "routines/{id}/enable"): "change",
    ("POST", "routines/{id}/pause"): "change",
    ("POST", "routines/{id}/archive"): "safety",
    ("POST", "bots"): "change",
    ("GET", "bots/{id}"): "read",
    ("POST", "bots/{id}/delete"): "safety",
    ("GET", "profiles"): "read",
    ("POST", "profiles"): "change",
    ("GET", "profiles/{id}"): "read",
    ("PATCH", "profiles/{id}"): "change",
    ("GET", "usage/{days}"): "read",
    ("GET", "usage/sessions/{id}"): "read",
    ("GET", "bots/{id}/files"): "read",
    ("GET", "dictation"): "read",
    ("POST", "dictation/install"): "change",
    ("POST", "dictation/cancel"): "change",
    ("GET", "issues/{workspace_id}"): "read",
    ("GET", "issues/{workspace_id}/{number}"): "read",
    ("GET", "pull/{workspace_id}"): "read",
    ("GET", "pull/{workspace_id}/comments"): "read",
    ("GET", "projects"): "read",
    ("GET", "projects/{project}"): "read",
    ("GET", "projects/{project}/outside"): "read",
    ("GET", "worktrees"): "read",
    ("POST", "worktrees"): "change",
    ("POST", "worktrees/{id}/set"): "change",
    ("POST", "worktrees/{id}/done"): "change",
    ("POST", "worktrees/{id}/restore"): "change",
    ("GET", "projects/{project}/health"): "read",
    ("GET", "projects/{project}/pulls"): "read",
    ("GET", "worktrees/{id}/health"): "read",
    # A fetch writes only the base's remote-tracking copy. An update or an abort acts at once on
    # the calling chat's own `cli` tree and waits for Apply on any other, as `done` does.
    ("POST", "projects/{project}/fetch"): "change",
    ("POST", "worktrees/{id}/update"): "change",
    ("POST", "worktrees/{id}/abort"): "change",
    ("GET", "storage"): "read",
    # A tree the app did not make: each waits for Apply, adopt too (it lets chats and terminals
    # run in a folder the owner made).
    ("POST", "worktrees/adopt"): "safety",
    ("POST", "worktrees/{id}/move"): "safety",
    ("POST", "worktrees/outside-remove"): "safety",
    # A worker chat: the op carries no mode (the owner's Worker chats setting gives it).
    ("POST", "chats"): "change",
    ("GET", "chats"): "read",
    ("GET", "chats/{id}"): "read",
    ("POST", "chats/{id}/send"): "change",
    ("POST", "chats/{id}/stop"): "change",
}

# (method, operation) -> the window routes, as (method, route path), whose work it does. A route
# path ending in `{action}` is named per action, with the action in its place.
COVERS: dict[tuple[str, str], frozenset[tuple[str, str]]] = {
    ("GET", "status"): frozenset(
        {
            ("GET", "/api/v2/settings"),
            ("GET", "/api/v2/routines"),
            ("GET", "/api/v2/profiles"),
            ("GET", "/api/v2/workspaces"),
            ("GET", "/api/v2/bots"),
            ("GET", "/api/v2/vaults/{workspace_id}/starter"),
        }
    ),
    ("GET", "settings"): frozenset({("GET", "/api/v2/settings")}),
    ("PATCH", "settings"): frozenset({("PATCH", "/api/v2/settings")}),
    ("GET", "routines"): frozenset({("GET", "/api/v2/routines")}),
    ("POST", "routines"): frozenset({("POST", "/api/v2/routines")}),
    ("POST", "routines/{id}/run"): frozenset({("POST", "/api/v2/routines/{routine_id}/run")}),
    ("POST", "routines/{id}/enable"): frozenset({("POST", "/api/v2/routines/{routine_id}/enable")}),
    ("GET", "routines/{id}"): frozenset({("GET", "/api/v2/routines/{routine_id}")}),
    ("PATCH", "routines/{id}"): frozenset({("PATCH", "/api/v2/routines/{routine_id}")}),
    ("POST", "routines/{id}/pause"): frozenset({("POST", "/api/v2/routines/{routine_id}/pause")}),
    ("POST", "routines/{id}/archive"): frozenset(
        {("POST", "/api/v2/routines/{routine_id}/archive")}
    ),
    ("POST", "bots"): frozenset({("POST", "/api/v2/bots")}),
    ("GET", "bots/{id}"): frozenset({("GET", "/api/v2/bots/{bot_id}")}),
    ("POST", "bots/{id}/delete"): frozenset({("DELETE", "/api/v2/bots/{bot_id}")}),
    ("GET", "profiles"): frozenset({("GET", "/api/v2/profiles")}),
    ("POST", "profiles"): frozenset({("POST", "/api/v2/profiles")}),
    ("GET", "profiles/{id}"): frozenset({("GET", "/api/v2/profiles/{profile_id}")}),
    ("PATCH", "profiles/{id}"): frozenset({("PATCH", "/api/v2/profiles/{profile_id}")}),
    ("GET", "usage/{days}"): frozenset({("GET", "/api/v2/bot-usage/summary/{days}")}),
    ("GET", "usage/sessions/{id}"): frozenset({("GET", "/api/v2/bot-usage/sessions/{session_id}")}),
    ("GET", "bots/{id}/files"): frozenset({("GET", "/api/v2/bots/{bot_id}/files")}),
    ("GET", "dictation"): frozenset({("GET", "/api/v2/voice/setup")}),
    ("POST", "dictation/install"): frozenset({("POST", "/api/v2/voice/setup/install")}),
    ("POST", "dictation/cancel"): frozenset({("POST", "/api/v2/voice/setup/cancel")}),
    ("GET", "issues/{workspace_id}"): frozenset({("GET", "/api/v2/code/{workspace_id}/issues")}),
    ("GET", "issues/{workspace_id}/{number}"): frozenset(
        {("GET", "/api/v2/code/{workspace_id}/issues")}
    ),
    ("GET", "pull/{workspace_id}"): frozenset({("GET", "/api/v2/code/{workspace_id}/pull")}),
    ("GET", "pull/{workspace_id}/comments"): frozenset(
        {("GET", "/api/v2/code/{workspace_id}/pull")}
    ),
    ("GET", "projects"): frozenset({("GET", "/api/v2/workspaces")}),
    ("GET", "projects/{project}"): frozenset(
        {
            ("GET", "/api/v2/workspaces/{workspace_id}"),
            ("GET", "/api/v2/code/{workspace_id}/worktree-archives"),
        }
    ),
    ("GET", "projects/{project}/outside"): frozenset(
        {("GET", "/api/v2/code/{workspace_id}/outside-worktrees")}
    ),
    ("GET", "worktrees"): frozenset({("GET", "/api/v2/worktrees")}),
    ("POST", "worktrees"): frozenset({("POST", "/api/v2/code/{workspace_id}/worktrees")}),
    # The window has no route that sets a purpose or a pin.
    ("POST", "worktrees/{id}/set"): frozenset(),
    ("POST", "worktrees/{id}/done"): frozenset(
        {
            ("POST", "/api/v2/worktrees/{worktree_id}/remove"),
            ("POST", "/api/v2/worktrees/{worktree_id}/done"),
        }
    ),
    ("POST", "worktrees/{id}/restore"): frozenset(
        {("POST", "/api/v2/worktrees/{worktree_id}/restore")}
    ),
    ("POST", "worktrees/adopt"): frozenset(
        {("POST", "/api/v2/code/{workspace_id}/outside-worktrees/adopt")}
    ),
    ("POST", "worktrees/{id}/move"): frozenset({("POST", "/api/v2/worktrees/{worktree_id}/move")}),
    ("POST", "worktrees/outside-remove"): frozenset(
        {("POST", "/api/v2/code/{workspace_id}/outside-worktrees/remove")}
    ),
    ("GET", "projects/{project}/health"): frozenset(
        {("GET", "/api/v2/code/{workspace_id}/health")}
    ),
    ("GET", "projects/{project}/pulls"): frozenset({("GET", "/api/v2/code/{workspace_id}/pulls")}),
    ("GET", "worktrees/{id}/health"): frozenset({("GET", "/api/v2/code/{workspace_id}/health")}),
    ("POST", "projects/{project}/fetch"): frozenset(
        {("POST", "/api/v2/code/{workspace_id}/fetch")}
    ),
    ("POST", "worktrees/{id}/update"): frozenset(
        {("POST", "/api/v2/worktrees/{worktree_id}/update")}
    ),
    ("POST", "worktrees/{id}/abort"): frozenset(
        {("POST", "/api/v2/worktrees/{worktree_id}/abort")}
    ),
    ("GET", "storage"): frozenset({("GET", "/api/v2/storage")}),
    # The window starts, reads and messages no worker chat; it only stops one (Decision).
    ("POST", "chats"): frozenset(),
    ("GET", "chats"): frozenset(),
    ("GET", "chats/{id}"): frozenset(),
    ("POST", "chats/{id}/send"): frozenset(),
    ("POST", "chats/{id}/stop"): frozenset(
        {("POST", "/api/v2/decision/workers/{session_id}/stop")}
    ),
}

# The settings a chat changes without Apply. A key is listed only when no value of it can widen
# what a chat or VIKI may do or touch, what runs unattended or what it costs, where data goes,
# what notices are sent, or what text reaches an instruction file or prompt; only the window acts
# on these. Every other non-credential key, one added to KEYS later included, waits for Apply.
CHANGE_SETTINGS = frozenset(
    {
        "appearance.theme",
        "appearance.density",
        "accessibility.font_scale",
        "accessibility.reduce_motion",
        # The rails' widths and the launcher's place and size, in pixels.
        "layout.left_rail_width",
        "layout.right_rail_width",
        "layout.launcher",
        "layout.launcher_panel",
        "workbench.code_font_size",
        "workbench.line_wrap",
        "bots.hues",
        "bots.icons",
        # Read-aloud speed and voice; the window speaks only with voices installed here.
        "voice.read_aloud_rate",
        "voice.read_aloud_voices",
    }
)
# Settings whose change waits for Apply: every key that is neither change level nor a credential.
SAFETY_SETTINGS = frozenset(
    key for key in KEYS if key not in CHANGE_SETTINGS and not is_credential_key(key)
)

# (method, operation) -> the exact keys of its JSON body; an operation not listed reads none.
_BODIES: dict[tuple[str, str], frozenset[str]] = {
    ("PATCH", "settings"): frozenset({"command_id", "expected_revision", "key", "value"}),
    ("POST", "routines"): frozenset({"command_id", "document"}),
    ("POST", "routines/{id}/run"): frozenset({"command_id", "expected_revision"}),
    ("POST", "routines/{id}/enable"): frozenset({"command_id", "expected_state_revision"}),
    ("PATCH", "routines/{id}"): frozenset({"command_id", "expected_revision", "changes"}),
    ("POST", "routines/{id}/pause"): frozenset({"command_id", "expected_state_revision"}),
    ("POST", "routines/{id}/archive"): frozenset({"command_id", "expected_state_revision"}),
    ("POST", "bots/{id}/delete"): frozenset({"expected_state_revision"}),
    ("POST", "profiles"): frozenset({"command_id", "changes"}),
    ("PATCH", "profiles/{id}"): frozenset({"command_id", "expected_revision", "changes"}),
    ("POST", "bots"): frozenset(
        {"bot_id", "profile_id", "expected_profile_revision", "workspace_id"}
    ),
    ("POST", "dictation/install"): frozenset({"model"}),
    ("POST", "worktrees"): frozenset({"project", "name", "from", "branch", "purpose", "card"}),
    ("POST", "worktrees/{id}/set"): frozenset({"purpose", "pinned"}),
    ("POST", "worktrees/adopt"): frozenset({"project", "path", "name"}),
    ("POST", "worktrees/{id}/move"): frozenset({"name"}),
    ("POST", "worktrees/outside-remove"): frozenset({"project", "path", "unlock"}),
    ("POST", "worktrees/{id}/update"): frozenset({"source", "head_oid"}),
    ("POST", "worktrees/{id}/abort"): frozenset({"head_oid"}),
    ("POST", "chats"): frozenset({"worktree", "message"}),
    ("POST", "chats/{id}/send"): frozenset({"message"}),
}

_BODY_CAPS = {
    ("POST", "profiles"): MAX_PROFILE_BODY,
    ("PATCH", "profiles/{id}"): MAX_PROFILE_BODY,
}

_REFUSALS = {
    "unauthorized": (401, "Can't authenticate. Use a chat opened in the VIKI Agent window."),
    "forbidden_origin": (403, "A browser can't use this."),
    "invalid_input": (400, "Check the request."),
    "not_found": (404, "Unknown operation."),
    "intake_timeout": (408, "The request did not arrive in time."),
    "too_large": (413, "The request is too large."),
    "overloaded": (429, "Busy; try again in a moment."),
    "secret_key": (403, "Credentials change only in the VIKI Agent window."),
    "routine_paused": (
        409,
        "This routine is paused; it stays off until the owner turns it back on.",
    ),
    "profile_not_allowed": (
        403,
        "A chat can add or test a routine only for a profile with no MCP servers and no "
        "permission mode that skips asking (Accept edits or Auto), or for one whose Bot works in "
        "the routine's vault.",
    ),
    "profile_archived": (
        422,
        "This profile is archived. The owner can unarchive it in Bot settings.",
    ),
    "bot_creation_in_window": (
        403,
        "If settings are read-only, follow the recovery instructions in Settings first. "
        "With a saved proof command, add Bots on the Bots page.",
    ),
    "too_long_to_review": (422, "The value is too long to review on the Apply card."),
    "dictation_busy": (
        409,
        "Dictation files are being installed. Check `viki-agent dictation status --json` and try "
        "again when it finishes.",
    ),
    "card_not_found": (404, "That isn't a card on Kanban in this vault."),
    "card_other_project": (409, "That card's project tags name another project."),
    "vault_unavailable": (409, "VIKI Agent can't read the vault's Kanban just now."),
}

CODE_WORK = (
    "Code changes go in a worktree: with the viki-agent command, whose path is in VIKI_AGENT_CLI, "
    "run worktree new --project <project> --name <name>, then work in the folder it prints. "
    "project list names the projects."
)
# A worktree or project refusal's status and fixed message, by code (never a path or Git's
# output): the window's own table (`roots_api`) plus the work home's codes, and every cleanup
# keep reason as a 409 for `done`.
_TREE_STATUS: dict[str, int] = {
    **roots_api._STATUS,
    **{reason: 409 for reason in REASONS if reason not in roots_api._STATUS},
    "work_home_unusable": 409,
    "project_unavailable": 409,
}
_TREE_MESSAGES: dict[str, str] = {
    **roots_api._MESSAGES,
    **roots_api._KEPT,
    "adopted": "The owner adopted this worktree, so VIKI Agent doesn't clean it up.",
    "not_merged": "Its commits aren't proven merged, so VIKI Agent keeps its branch.",
    "invalid_name": "A name uses lowercase letters, numbers and . _ - (up to 64 characters).",
    "invalid_purpose": "A purpose is printable text of at most 200 characters.",
    "name_taken": "This project already has a worktree with that name. Choose another name.",
    "work_home_unusable": "VIKI Agent can't use its work home folder.",
    "project_unavailable": "VIKI Agent couldn't give this folder a project name.",
}
# Why an applied outside removal kept the folder: the sentences the window's own list says
# (`worktrees.outside.reason.*`).
_OUTSIDE_KEPT: dict[OutsideReason, str] = {
    "dirty": "It has uncommitted changes.",
    "git_refused": "Git refused to remove it.",
    "unknown_state": "VIKI couldn't read its state.",
    "locked": "Git has it locked.",
    "changed": "It changed after the list was read; refresh and try again.",
    "in_use": "A program has a file or folder open inside it.",
    "pr_open": "Its pull request is still open.",
    "protected_inside": (
        "A protected folder, such as a vault, is inside it. Move that folder out of the "
        "worktree, then try again."
    ),
    "unknown": "It was kept for a reason this version can't name.",
}
# What a held removal's card adds to the name when Apply will unlock the tree first.
_LOCKED_NOTE = " (locked; Apply unlocks it first)"
# An outside row's verdict -> the code a request for an action it does not offer is refused with.
_NO_ACTION = {
    "holds_base": "holds_base",
    "protected": "denied_location",
    "detached": "detached_head",
    "gone_unique": "detached_head",
    "unreadable": "git_failed",
    "not_checked": "git_failed",
    "submodule": "submodule",
}
# The most worktrees counted for the project list; the cap per folder is far below it.
_COUNTED = 1 << 12
_DONE_OUTCOME = {"remove": "removed", "archive": "archived"}
# The origins whose new or restored tree gets the include copy and the setup check: a chat's own
# and the window's. A Bot's copy and an adopted tree get neither.
_SET_UP_ORIGINS = frozenset({"cli", "ui"})
# A held setup's refused start at Apply: the Checks route's own status and fixed message by code,
# and `not_flagged` for a check no longer flagged since it was held.
_SETUP_STATUS = {**checks_api._STATUS, "not_flagged": 409}
_SETUP_MESSAGES = {
    **checks_api._MESSAGES,
    "not_flagged": "That check no longer runs in every new worktree. Run it from Checks.",
}
# A worker chat refusal's status by code (`WorkerError`): 409 for any other, the root codes
# `SessionRoots.prepare` passes through included; and its fixed message, `_CHAT_REFUSED` for a
# code without one.
_CHAT_STATUS = {
    "not_allowed": 403,
    "not_your_worktree": 403,
    "unknown_chat": 404,
    "invalid_input": 400,
    "unavailable": 503,
}
_CHAT_REFUSED = "The worker chat couldn't start in that worktree."
_CHAT_MESSAGES = {
    "not_allowed": "Only an ordinary Claude Code chat can start workers.",
    "not_your_worktree": "A worker chat starts only in a worktree this chat made.",
    "unknown_chat": "That isn't a worker chat this chat started.",
    "invalid_input": "Check the request.",
    "unavailable": "VIKI Agent couldn't do that just now.",
    "workers_off": "Settings › Chat › Hand work to other agents is off. Tell the owner.",
    "workers_held": "VIKI's starts are held (Stop all or a paused plan), so no worker chat runs.",
    "worktree_not_ready": "That worktree isn't ready.",
    "vault_unavailable": "Worker chats need a vault open in VIKI Agent.",
    "workers_full": f"{MAX_LIVE_WORKERS} worker chats are live. Stop a finished one first.",
    "worktree_taken": "That worktree already had a worker chat. Make a new worktree.",
    "workers_used_up": f"This chat has started its {MAX_WORKERS_PER_CHAT} worker chats.",
    "worker_unsupported": "The selected agent can't start worker chats.",
    "not_sent": "The worker chat didn't get the message.",
    "chat_ended": "That worker chat has ended.",
    "chat_busy": "That worker chat is still working. Send again once it's idle.",
    "chat_missing": "That worker chat's conversation can't be found.",
    "worker_mode_changed": (
        "Worker settings or this chat's mode changed. Nothing was sent. Tell the owner."
    ),
}

_Handler = Callable[[AgentGrant, str | None, dict[str, Any]], Coroutine[Any, Any, Response]]


# Why a held setting's value is refused at Apply, for the codes only the stored state can give.
_VALUE_REFUSALS = {
    "account_folder_taken": (
        "This folder belongs to the default account or to another account here."
    ),
    "avatar_missing": (
        "This picture is not saved in VIKI Agent any more. Ask the chat to add it again."
    ),
}


def _refused(code: str) -> AgentChangeError:
    status, message = _REFUSALS[code]
    return AgentChangeError(code, status, message)


def _restore_refusal(raised: str) -> tuple[str, int, str]:
    """`_tree_refusal` for a restore, which takes no name: the branch in the way has to go."""
    code, status, message = _tree_refusal(raised)
    return code, status, roots_api._RESTORE_BRANCH_EXISTS if code == "branch_exists" else message


def _tree_refusal(raised: str) -> tuple[str, int, str]:
    """The code, status and fixed message a project or worktree refusal `raised` is answered
    with: the window's own renamed codes, and `unavailable` for a code the tables do not know."""
    code = roots_api._RENAMED.get(raised, raised)
    if code not in _TREE_STATUS:
        code = "unavailable"
    return code, _TREE_STATUS[code], _TREE_MESSAGES[code]


def _sync_refusal(error: CodeError) -> AgentChangeError:
    """A health, fetch, update or abort refusal as the window's sync routes answer it: their own
    status and fixed message, and `unavailable` for a code their table does not know."""
    code = error.code if error.code in integration_api._STATUS else "unavailable"
    return AgentChangeError(code, integration_api._STATUS[code], integration_api._MESSAGES[code])


def _setup_refusal(raised: str) -> tuple[str, int, str]:
    """The code, status and fixed message a held setup's refused start is answered with at
    Apply; `unavailable` for a code the table does not know."""
    code = raised if raised in _SETUP_STATUS else "unavailable"
    return code, _SETUP_STATUS[code], _SETUP_MESSAGES[code]


def _setup(
    state: str, check: str | None = None, reason: str | None = None, pending: object = None
) -> dict[str, Any]:
    """A reply's `setup`: its state, the check's name, why it waits or did not start, and the
    held change (`change_id`, `expires_in_s`) while it waits."""
    return {"state": state, "check": check, "reason": reason, "pending": pending}


def _refusal(error: Exception) -> tuple[str, int, str, dict[str, Any]]:
    """The code, status, fixed message and any further fields `error` is answered with, by the
    service's own table for its code."""
    extra: dict[str, Any] = {}
    if isinstance(error, AgentChangeError):
        code, status, message = error.code, error.status, error.message
    elif isinstance(error, SettingsError):
        code, status, message = error.code, settings_api._STATUS.get(error.code, 503), error.message
        if error.fields:
            extra["fields"] = error.fields
    elif isinstance(error, RoutineError):
        code, status = error.code, routines_api._STATUS.get(error.code, 400)
        message = "The routine operation could not be completed."
        if error.code == "not_ready":
            extra["blockers"] = list(error.blockers)
    elif isinstance(error, BotError) and error.code == "bot_creation_in_window":
        code = error.code
        status, message = _REFUSALS[code]
    elif isinstance(error, BotError) and error.code in bots_api._STATUS:
        code, status = error.code, bots_api._STATUS[error.code]
        message = "The Bot operation could not be completed."
    elif isinstance(error, ProfileError):
        code, status = profiles_api.refusal(error)
        message = "The profile operation could not be completed."
    elif isinstance(error, ProfileDocumentError):
        code, status, message = "invalid_document", 400, "The profile document is invalid."
        extra["fields"] = {agent_manage.field_name(error.field): error.code}
    elif isinstance(error, BotUsageError) and error.code in bot_usage_api._STATUS:
        code, status = error.code, bot_usage_api._STATUS[error.code]
        message = "The Bot usage request could not be completed."
    elif isinstance(error, CodeError) and error.code in issues_api.STATUS:
        # The issues route's own refusal: a fixed message, never `gh`'s output.
        code, status = error.code, issues_api.STATUS[error.code]
        message = issues_api.MESSAGES[error.code]
    elif isinstance(error, ProjectError | WorktreeError):
        code, status, message = _tree_refusal(error.code)
    elif isinstance(error, WorkerError):
        code, status = error.code, _CHAT_STATUS.get(error.code, 409)
        if code == "agent_unavailable" and error.agent is not None:
            name = provider(error.agent).name
            message = f"{name} workers are unavailable. Check Settings › Providers."
        else:
            message = _CHAT_MESSAGES.get(error.code, _CHAT_REFUSED)
        if error.ended_by is not None:  # `chat_ended`: `chat`, `owner` or `failed`
            extra["ended_by"] = error.ended_by
    else:
        code, status, message = "unavailable", 503, "VIKI Agent couldn't do that just now."
    return code, status, message, extra


def _answer(error: Exception) -> Response:
    """The refusal `error` stands for."""
    code, status, message, extra = _refusal(error)
    if status >= 500:
        # Hard rule 8: the code is the whole record, never a key or the request's values.
        logger.warning("agent operation refused: %s", code)
    return json_response({"error": {"code": code, "message": message, **extra}}, status)


@contextmanager
def _applying(failed: str) -> Iterator[None]:
    """Inside a held change's Apply: a routine, Bot or profile service's refusal becomes the
    window's, with its own code and status and why, or the message `failed`."""
    try:
        yield
    except (RoutineError, BotError, ProfileError, ProfileDocumentError) as error:
        code, status, _message, _extra = _refusal(error)
        if code in ("conflict", "profile_changed", "invalid_transition"):
            failed = _CHANGED
        elif code == "run_active" or (code == "busy" and isinstance(error, BotError)):
            failed = _WORKING
        raise AgentChangeError(code, status, failed) from None


def _edits(changes: object, fields: Collection[str]) -> dict[str, Any]:
    """An edit's `changes`: a non-empty object whose every key is one of `fields`."""
    if not isinstance(changes, dict) or not changes or not changes.keys() <= set(fields):
        raise _refused("invalid_input")
    return changes


def _unchanged() -> AgentChangeError:
    """An edit to what is saved already: a new revision would only ask for a new test."""
    return AgentChangeError("unchanged", 400, "That is saved already; nothing would change.")


def _reviewable(shown: dict[str, Any]) -> dict[str, Any]:
    if not agent_manage.reviewable(shown):
        raise _refused("too_long_to_review")
    return shown


def _operation(method: str, path: str) -> tuple[tuple[str, str] | None, str | None]:
    """The `OPS` key a request names, with the id a routine, Bot or profile operation, the day
    count or session id a usage operation, the workspace id (and `/<number>`)
    an issue operation, or the workspace id a pull operation carries, or the slug or id a project
    operation names, or the worker's session id a chat operation names."""
    parts = path.split("/")
    if len(parts) in (2, 3) and parts[0] == "issues":
        name = "issues/{workspace_id}" + ("/{number}" if len(parts) == 3 else "")
        operation, target = (method, name), "/".join(parts[1:])
    elif len(parts) in (2, 3) and parts[0] == "pull":
        operation, target = (method, "/".join(["pull/{workspace_id}", *parts[2:]])), parts[1]
    elif len(parts) == 2 and parts[0] == "projects":
        operation, target = (method, "projects/{project}"), parts[1]
    elif (
        len(parts) == 3
        and parts[0] == "projects"
        and parts[2]
        in (
            "outside",
            "health",
            "pulls",
            "fetch",
        )
    ):
        operation, target = (method, f"projects/{{project}}/{parts[2]}"), parts[1]
    elif len(parts) == 3 and parts[0] in ("routines", "worktrees", "chats"):
        operation, target = (method, f"{parts[0]}/{{id}}/{parts[2]}"), parts[1]
    elif len(parts) == 2 and parts[0] in ("routines", "bots", "profiles", "chats"):
        operation, target = (method, f"{parts[0]}/{{id}}"), parts[1]
    elif len(parts) == 3 and parts[0] == "usage" and parts[1] == "sessions":
        operation, target = (method, "usage/sessions/{id}"), parts[2]
    elif len(parts) == 2 and parts[0] == "usage":
        operation, target = (method, "usage/{days}"), parts[1]
    elif len(parts) == 3 and parts[0] == "bots" and parts[2] in ("files", "delete"):
        operation, target = (method, f"bots/{{id}}/{parts[2]}"), parts[1]
    else:
        operation, target = (method, path), None
    return (operation, target) if operation in OPS else (None, None)


async def _body(request: Request, keys: frozenset[str], cap: int) -> dict[str, Any]:
    """The request's JSON object, at most `cap` bytes, which must hold exactly `keys`."""
    data = bytearray()
    try:
        with anyio.fail_after(BODY_TIMEOUT_S):
            async for chunk in request.stream():
                if len(chunk) > cap - len(data):
                    raise _refused("too_large")
                data.extend(chunk)
    except TimeoutError:
        raise _refused("intake_timeout") from None
    except ClientDisconnect:
        raise _refused("invalid_input") from None
    try:
        value = json.loads(data.decode("utf-8"), object_pairs_hook=unique_object)
    except ValueError, RecursionError:
        raise _refused("invalid_input") from None
    if not isinstance(value, dict) or set(value) != keys:
        raise _refused("invalid_input")
    return value


def takes_cards(document: dict[str, Any]) -> bool:
    """Whether the routine starts waiting Kanban cards. Its run counts as a card's first start,
    which is the owner's, so a chat never turns one on by itself, and of one that is on it changes
    only what `agent_manage.light_edit` allows."""
    return cards_seat(document) is not None


def cards_seat(document: dict[str, Any]) -> str | None:
    """The seat whose waiting cards the routine starts, or None for a routine that takes none."""
    condition = document.get("run_only_if", {})
    return condition["seat"] if condition.get("kind") == "card" else None


def _never_send_counts(document: SettingsDocument) -> dict[str, int] | None:
    """Count the stored rules as Decision does. An unreadable list has no known counts."""
    if document.values is None:
        return None
    try:
        value = _validate_change(
            "decision.never_send", document.values.get("decision.never_send", "[]")
        )
    except _FieldError:
        return None
    if not isinstance(value, str):
        return None
    entries = json.loads(value)
    return {
        "folders": sum(entry.endswith("/") for entry in entries),
        "tags": sum(entry.startswith("#") for entry in entries),
    }


def _settings_view(effective: EffectiveSettings) -> dict[str, object]:
    """Keep Never send's key metadata for the CLI, with counts in place of the list."""
    view = to_view(effective)
    for field in ("values", "effective", "sources", "keys"):
        section = view[field]
        if isinstance(section, dict):
            if field in ("values", "effective"):
                section.pop("decision.never_send", None)
            view[field] = {key: item for key, item in section.items() if not is_credential_key(key)}
    view["never_send"] = _never_send_counts(effective.document)
    return view


def _starter_view(plan: dict[str, object]) -> dict[str, object] | None:
    """`bootstrap.starter_plan`'s plan, with every file name, diff, text and proposal left out:
    the vault's starter state and versions, whether an update is available, and how many of its
    `items` each action covers. `None` once the plan itself has nothing to report."""
    if plan["state"] == "none":
        return None
    items = plan["items"]
    counts: dict[str, int] = {}
    if isinstance(items, list):
        for item in items:
            counts[item["action"]] = counts.get(item["action"], 0) + 1
    return {
        "state": plan["state"],
        "from_version": plan["from_version"],
        "to_version": plan["to_version"],
        "notify": plan["notify"],
        "counts": dict(sorted(counts.items())),
    }


def agent_routes(
    grants: AgentGrants,
    changes: AgentChanges,
    *,
    settings: SettingsService,
    routines: RoutineService,
    runner: TaskRunner,
    scheduler: Scheduler,
    bots: BotService | None,
    profiles: ProfileService,
    workspaces: WorkspaceService,
    admission_lock: asyncio.Lock,
    app_version: str,
    workers: set[asyncio.Task[Any]],
    usage: bot_usage_api.UsageViews | None = None,
    bootstrap: VaultBootstrap | None = None,
    dictation: DictationSetup | None = None,
    issues: Callable[[], IssueReader | None] = lambda: None,
    pulls: Callable[[], PullReader | None] = lambda: None,
    projects: Callable[[], ProjectService | None] = lambda: None,
    worktrees: Callable[[], WorktreeService | None] = lambda: None,
    outside: Callable[[], OutsideService | None] = lambda: None,
    ready: Callable[[], WorktreeReady | None] = lambda: None,
    bot_files: Callable[[str, Callable[[], bool]], dict[str, Any]] | None = None,
    code_health: Callable[[], CodeHealth | None] = lambda: None,
    code_update: Callable[[], CodeUpdate | None] = lambda: None,
    storage: Callable[[], Awaitable[dict[str, Any]]] | None = None,
    chats: Callable[[], WorkerChats | None] = lambda: None,
    history: Callable[[str], Awaitable[HistoryPage]] | None = None,
    chat_busy: Callable[[str], bool] = lambda _session_id: False,
    revoke_bot: Callable[[str], None] | None = None,
    copies_released: Callable[[], None] | None = None,
) -> list[Route]:
    """The agent surface's one route; `bots` and `usage` are None when the app has no Bots,
    `status` reports no vault's starter state when `bootstrap` is None, and the dictation
    operations answer 503 `unavailable` when `dictation` is None. `issues` gives the issue
    reader when an operation runs (the app makes it after these routes); without one, the issue
    operations answer 503 `unavailable`. `pulls` gives the pull request reader the same way, and
    `projects` and `worktrees` the project and worktree services for the project operations
    (`worktrees` for `GET worktrees`). `outside` gives the outside-worktree service the same way;
    without one, the outside operations answer 503 `unavailable`. `ready` gives the setup of a
    new or restored worktree the same way; without one, no tree is copied into or set up and
    every worktree reply is as it was before setup existed. `bot_files` reads the files a Bot
    wrote (`GET bots/{id}/files`); without it that operation answers 503 `unavailable`.
    `code_health` and `code_update` give the sync operations' services the same way as
    `projects`; without one, its operations answer 503 `unavailable`. `storage` answers
    `GET storage` (the window's storage reply); without it that operation answers 503
    `unavailable`. `chats` gives the worker chat service the same way as `projects`, and
    `history` reads one page of a session's native conversation for `GET
    chats/{id}`; without the service every chat operation, and without `history` that read,
    answers 503 `unavailable`. `chat_busy` says whether a chat is working, which keeps its Bot from
    being deleted. `revoke_bot` ends a Bot's delivery consent and `copies_released`
    settles the code copies it held, as `bots_api.bot_routes` takes them; without `revoke_bot`,
    deleting a Bot answers 503 `unavailable`."""
    capacity = anyio.CapacityLimiter(MAX_IN_FLIGHT)
    vault = VaultService(workspaces)
    # Held from the check to the write of every change to a routine, a Bot or a profile that
    # another chat's change could slip under; taken before `admission_lock`, never after.
    binding = asyncio.Lock()

    def profile_asks(profile_id: str) -> bool:
        """Whether `profile_id` names no MCP servers (`tools.mcp_configuration`) and pins no
        permission mode outside `ASKING_MODES` (`runtime.permission_mode`, which a manual run
        such as a test uses as pinned). A profile that is not there names and pins nothing, so it
        passes. An unpinned profile runs in the app's default chat mode (`chat.default_mode`), as
        a new chat does; that is left as is here (an open item)."""
        try:
            profile = profiles.get(profile_id)
        except ProfileError as error:
            # A malformed id names nothing either; the caller's own validation refuses it.
            if error.code not in ("not_found", "invalid_id"):
                raise
            return True
        return agent_manage.asks(profile["document"])

    def bot_in(profile_id: str, workspace_id: str) -> bool:
        """Whether a Bot is bound to `profile_id` in the vault `workspace_id`."""
        return bots is not None and any(
            bot["profile_id"] == profile_id and bot["workspace_id"] == workspace_id
            for bot in bots.list()
        )

    def chat_may_use(profile_id: str, workspace_id: str) -> bool:
        """Whether a chat may add, test or enable a routine under `profile_id` in
        `workspace_id`: the profile asks (`profile_asks`), or a Bot is bound to it in that very
        vault. The vault must match: only there does a run get the Bot's fence and MCP gate;
        anywhere else it runs as a plain profile with the profile's MCP servers and pin."""
        return profile_asks(profile_id) or bot_in(profile_id, workspace_id)

    def profile_name(profile_id: str) -> str:
        """The profile's name, `""` for one that is not there."""
        try:
            return profiles.get(profile_id)["document"]["identity"]["name"]
        except ProfileError as error:
            if error.code not in ("not_found", "invalid_id"):
                raise
            return ""

    def vault_name(workspace_id: str) -> str:
        """The vault's name, `""` for one that is not there."""
        try:
            return workspaces.get(workspace_id).name
        except WorkspaceError as error:
            if error.code != "unknown_workspace":
                raise
            return ""

    def bot_name(bot: dict[str, Any]) -> str:
        """A Bot's name is its profile's; `""` once that is gone."""
        return "" if bot["profile"] is None else bot["profile"]["identity"]["name"]

    def card(document: dict[str, Any]) -> dict[str, Any]:
        """A routine's card for the window, without its id: schedule, profile and vault by
        name (`""` for one that is not there), whether it runs as a Bot, the seat whose waiting
        cards it takes, and its whole prompt."""
        profile_id, workspace_id = document["profile_id"], document["workspace_id"]
        schedule = document["schedule"]
        return {
            "name": document["name"],
            "schedule": {key: schedule[key] for key in _SCHEDULE_CARD},
            "profile": {"profile_id": profile_id, "name": profile_name(profile_id)},
            "workspace": {"workspace_id": workspace_id, "name": vault_name(workspace_id)},
            "runs_as_bot": bot_in(profile_id, workspace_id),
            "cards_seat": cards_seat(document),
            "prompt": document["prompt"],  # whole: the chat wrote it, so the owner reads it all
        }

    def routine_summary(
        action: str,
        routine: dict[str, Any],
        state: str,
        rows: list[dict[str, Any]],
        seat: str | None = None,
    ) -> dict[str, Any]:
        """The card or notice of a change to `routine`, `state` being the one it is in, and
        `seat` the one whose waiting cards it takes once changed."""
        document = routine["document"]
        facts = [
            ("profile", profile_name(document["profile_id"])),
            ("vault", vault_name(document["workspace_id"])),
            ("state", state),
            ("cards", seat or ""),
        ]
        return _reviewable(
            agent_manage.summary(action, document["name"], facts, rows, routine["routine_id"])
        )

    def profile_routines(profile_id: str) -> list[dict[str, str]]:
        """The routines that are not archived and run under `profile_id`, in any vault."""
        return [
            {"routine_id": row["routine_id"], "name": row["name"]}
            for row in routines.list()
            if row["state"] != "archived"
            and routines.get(row["routine_id"])["document"]["profile_id"] == profile_id
        ]

    def profile_users(profile_id: str) -> dict[str, list[dict[str, str]]]:
        """The Bots, one per vault, and the routines a change to `profile_id` reaches."""
        return {
            "bots": [
                {
                    "bot_id": bot["bot_id"],
                    "name": bot_name(bot),
                    "vault": vault_name(bot["workspace_id"]),
                }
                for bot in ([] if bots is None else bots.list())
                if bot["profile_id"] == profile_id
            ],
            "routines": profile_routines(profile_id),
        }

    def hold_manage(
        grant: AgentGrant,
        operation: str,
        target: str,
        summary: dict[str, Any],
        apply: Callable[[], Coroutine[Any, Any, dict[str, Any]]],
    ) -> Response:
        pending = changes.hold(
            grant.id, grant.session_id, operation, target, "manage", summary, apply
        )
        return json_response({"pending": pending}, 202)

    def managed(grant: AgentGrant, operation: str, target: str, summary: dict[str, Any]) -> None:
        """Journal a change made at once and tell the window what it was."""
        changes.record(grant.id, grant.session_id, operation, target)
        changes.notice(grant.session_id, summary, "managed")

    def status(grant: AgentGrant) -> dict[str, Any]:
        active = workspaces.resolve_active().workspace.workspace_id
        mine = changes.for_session(grant.session_id)
        runs = runner.store.summaries()
        snapshot = settings.import_snapshot()

        def starter(workspace_id: str) -> dict[str, object] | None:
            if bootstrap is None:
                return None
            try:
                plan = bootstrap.starter_plan(workspace_id)
            except WorkspaceError, OSError:
                return None
            return _starter_view(plan)

        return {
            "chat": {"session_id": grant.session_id},
            "app": {"version": app_version, "starter_version": STARTER_VERSION},
            "code_work": CODE_WORK,
            "settings_revision": snapshot.revision,
            "never_send": _never_send_counts(snapshot),
            "workspaces": [
                {
                    "workspace_id": workspace.workspace_id,
                    "name": workspace.name,
                    "policy": workspace.policy,
                    "active": workspace.workspace_id == active,
                    "starter": starter(workspace.workspace_id),
                }
                for workspace in workspaces.list()
            ],
            "profiles": [
                {
                    "profile_id": profile["profile_id"],
                    "name": profile["identity"]["name"],
                    "current_revision": profile["current_revision"],
                }
                for profile in profiles.list()
            ],
            "routines": [
                {
                    **{
                        key: row[key]
                        for key in (
                            "routine_id",
                            "name",
                            "state",
                            "current_revision",
                            "state_revision",
                        )
                    },
                    "running": runs.get(row["routine_id"], {}).get("active_run") is not None,
                }
                for row in routines.list()
            ],
            "bots": []
            if bots is None
            else [
                {
                    **{key: bot[key] for key in ("bot_id", "profile_id", "workspace_id")},
                    "name": bot_name(bot),
                }
                for bot in bots.list()
            ],
            "changes": {
                "pending": [
                    {
                        "change_id": hold["change_id"],
                        "kind": hold["kind"],
                        **{field: hold["summary"][field] for field in _CHAT_VIEW[hold["kind"]]},
                        "expires_in_s": hold["expires_in_s"],
                    }
                    for hold in mine["pending"]
                ],
                "recent": mine["recent"],
            },
        }

    def routine_list() -> dict[str, Any]:
        runs = runner.store.summaries()
        return {
            "routines": [
                {
                    **{
                        key: row[key]
                        for key in (
                            "routine_id",
                            "name",
                            "state",
                            "current_revision",
                            "state_revision",
                            "schedule",
                        )
                    },
                    "last_run": runs.get(row["routine_id"], {}).get("last_run"),
                    "running": runs.get(row["routine_id"], {}).get("active_run") is not None,
                }
                for row in routines.list()
            ]
        }

    def enabling(routine_id: str) -> dict[str, Any]:
        """The Apply card's summary of the routine, once it may be enabled: tested or paused,
        and ready to run unattended."""
        routine = routines.get(routine_id)
        if routine["state"] not in _TRANSITIONS["enable"][0]:
            raise RoutineError("invalid_transition")
        document = routine["document"]
        blockers = routines.readiness(document, scheduled=True)
        if blockers:
            raise RoutineError("not_ready", tuple(blockers))
        profile = profiles.get(document["profile_id"])
        workspace = workspaces.get(document["workspace_id"])
        schedule = document["schedule"]
        return {
            "routine_id": routine_id,
            "name": document["name"],
            "revision": routine["current_revision"],
            "schedule": {key: schedule[key] for key in _SCHEDULE_CARD},
            "profile": {
                "profile_id": document["profile_id"],
                "name": profile["document"]["identity"]["name"],
            },
            "workspace": {"workspace_id": document["workspace_id"], "name": workspace.name},
            "cards_seat": cards_seat(document),
            "prompt": document["prompt"],  # whole: the chat wrote it, so the owner reads it all
        }

    async def get_status(grant: AgentGrant, _target: str | None, _body: dict[str, Any]) -> Response:
        return json_response(await run_sync(lambda: status(grant)))

    async def get_settings(
        _grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        return json_response(_settings_view(await run_sync(settings.read)))

    async def set_setting(grant: AgentGrant, _target: str | None, body: dict[str, Any]) -> Response:
        command_id, expected, key, value = (
            body["command_id"],
            body["expected_revision"],
            body["key"],
            body["value"],
        )
        if not isinstance(key, str):
            raise _refused("invalid_input")
        if is_credential_key(key):
            raise _refused("secret_key")
        code = check_change(key, value)
        if code is not None:
            raise SettingsError("invalid_settings", fields={key: code})
        if key in CHANGE_SETTINGS:
            result, replayed = await run_sync(
                lambda: settings.patch(command_id, expected, {key: value})
            )
            if not replayed:
                changes.record(grant.id, grant.session_id, "settings.set", key)
            return json_response({"applied": True, "revision": result.document.revision})
        # Checked as `patch` checks them, so a held change takes the body an applied one does.
        _command_id(command_id)
        if type(expected) is not int or expected < 0:
            raise SettingsError("invalid_settings", fields={"expected_revision": "invalid_type"})
        current = await run_sync(settings.read)
        stored = (current.document.values or {}).get(key)  # None while the key is unset

        async def attempt() -> dict[str, Any]:
            document = await run_sync(settings.import_snapshot)
            if (document.values or {}).get(key) != stored:
                raise AgentChangeError(
                    "stale_revision",
                    409,
                    "The setting changed since the chat asked; review its current value.",
                )
            result, _replayed = await run_sync(
                settings.patch, command_id, document.revision, {key: value}
            )
            return {"revision": result.document.revision}

        async def apply() -> dict[str, Any]:
            # At the revision current at Apply, so a write to another key since the hold does
            # not void it; a write that lands between the read and the patch gets one retry.
            try:
                try:
                    return await attempt()
                except SettingsConflict:
                    return await attempt()
            except SettingsError as error:
                status = settings_api._STATUS.get(error.code, 503)
                # The card has no form to mark, so a refused value names its reason.
                message = _VALUE_REFUSALS.get(error.fields.get(key, ""), error.message)
                raise AgentChangeError(error.code, status, message) from None

        # Both whole: `from` the current value (a reset discards it), `to` as the store will keep
        # it (NFC, a re-spaced JSON list normalised), so the card shows what Apply writes.
        summary = {
            "key": key,
            "from": current.effective[key],
            "to": _validate_change(key, value),
            "reset": value is None,
        }
        if any(
            isinstance(text, str) and len(text) > REVIEW_CHARS
            for text in (summary["from"], summary["to"])
        ):
            raise _refused("too_long_to_review")
        pending = changes.hold(
            grant.id, grant.session_id, "settings.set", key, "setting", summary, apply
        )
        return json_response({"pending": pending}, 202)

    async def get_routines(
        _grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        return json_response(await run_sync(routine_list))

    async def add_routine(grant: AgentGrant, _target: str | None, body: dict[str, Any]) -> Response:
        command_id, raw = body["command_id"], body["document"]

        def create() -> tuple[dict[str, Any], bool, dict[str, Any]]:
            # Checked as `create` checks them, so a malformed request is refused as before.
            _uuid(command_id)
            document = parse_document(raw)[0]
            if not chat_may_use(document["profile_id"], document["workspace_id"]):
                raise _refused("profile_not_allowed")
            summary = card(document)  # read first, so a failed read makes nothing
            return *routines.create(command_id, raw), summary

        async with binding:
            result, created, summary = await run_sync(create)
        if created:
            scheduler.wake()
            changes.record(grant.id, grant.session_id, "routines.add", result["routine_id"])
            changes.notice(grant.session_id, {"routine_id": result["routine_id"], **summary})
        return json_response({"routine": result}, 201 if created else 200)

    def routine_detail(routine_id: str) -> dict[str, Any]:
        routine = routines.get(routine_id)
        runs = runner.store.summaries().get(routine_id, {})
        view = (
            "routine_id",
            "state",
            "current_revision",
            "state_revision",
            "tested_revision",
            "document",
        )
        return {
            **{key: routine[key] for key in view},
            "blockers": routines.readiness(routine["document"], scheduled=True),
            "last_run": runs.get("last_run"),
            "running": runs.get("active_run") is not None,
        }

    async def get_routine(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        routine_id = _uuid(target)
        return json_response({"routine": await run_sync(routine_detail, routine_id)})

    async def edit_routine(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        routine_id, command_id = _uuid(target), _uuid(body["command_id"])
        expected = body["expected_revision"]
        if not _integer(expected):
            raise RoutineError("invalid_revision")
        edits = _edits(body["changes"], agent_manage.ROUTINE_FIELDS)

        def save(document: dict[str, Any]) -> tuple[dict[str, Any], bool]:
            return routines.revise(routine_id, command_id, expected, document)

        def edit() -> tuple[
            dict[str, Any], dict[str, Any], int, tuple[dict[str, Any], bool] | None
        ]:
            """The card, the edited document, the state revision the card shows, and the saved
            result when it acts at once."""
            routine = routines.get(routine_id)
            state, current = routine["state"], routine["current_revision"]
            if expected < current:
                # Only a retry of a saved edit still answers; `revise` refuses any other, since a
                # routine never goes back to an old revision.
                before = routines.frozen(routine_id, expected)
                return {}, {}, 0, save(parse_document({**before, **edits})[0])
            if state == "archived":
                raise RoutineError("invalid_transition")
            if expected != current:
                raise RoutineError("conflict")
            before = routine["document"]
            after = parse_document({**before, **edits})[0]
            rows = agent_manage.routine_rows(before, after)
            if not rows:
                raise _unchanged()
            summary = routine_summary("routine_edit", routine, state, rows, cards_seat(after))
            # The chat could add, test and enable the same words by itself.
            own = (
                changes.made(grant.session_id, "routines.add", routine_id)
                and state != "paused"
                and not changes.stopped(routine_id)
                and not changes.dropped(routine_id)
                and not (state == "enabled" and (takes_cards(before) or takes_cards(after)))
                and chat_may_use(before["profile_id"], before["workspace_id"])
            )
            at_once = own or agent_manage.light_edit(before, rows)
            return summary, after, routine["state_revision"], save(after) if at_once else None

        async with binding:
            summary, document, state_revision, saved = await run_sync(edit)
        if saved is not None:
            result, created = saved
            if created:
                scheduler.wake()
                managed(grant, "routines.edit", routine_id, summary)
            tested = (await run_sync(routines.get, routine_id))["tested_revision"]
            return json_response({"routine": result, "needs_test": tested != result["revision"]})

        def save_held() -> tuple[dict[str, Any], bool]:
            # Turning a routine on or off leaves its revision alone, and the card named its state.
            if routines.get(routine_id)["state_revision"] != state_revision:
                raise RoutineError("conflict")
            return save(document)

        async def apply() -> dict[str, Any]:
            with _applying("Couldn't change the routine."):
                async with binding:
                    result, created = await run_sync(save_held)
                if not created:
                    raise RoutineError("conflict")
            scheduler.wake()
            return result

        return hold_manage(grant, "routines.edit", routine_id, summary, apply)

    async def pause_routine(
        grant: AgentGrant, target: str | None, body: dict[str, Any]
    ) -> Response:
        routine_id = _uuid(target)

        def pause() -> tuple[dict[str, Any], dict[str, Any], bool]:
            # The notice is read first, so a failed read pauses nothing.
            summary = routine_summary("routine_pause", routines.get(routine_id), "paused", [])
            return summary, *routines.pause(
                routine_id, body["command_id"], body["expected_state_revision"]
            )

        summary, result, created = await run_sync(pause)
        if created:
            scheduler.wake()
            managed(grant, "routines.pause", routine_id, summary)
        return json_response({"routine": result})

    async def delete_routine(
        grant: AgentGrant, target: str | None, body: dict[str, Any]
    ) -> Response:
        routine_id, command_id = _uuid(target), _uuid(body["command_id"])
        expected = body["expected_state_revision"]
        if not _integer(expected):
            raise RoutineError("invalid_revision")

        def review() -> tuple[dict[str, Any], int]:
            routine = routines.get(routine_id)
            if routine["state"] == "archived":
                raise RoutineError("invalid_transition")
            if routine["state_revision"] != expected:
                raise RoutineError("conflict")
            summary = routine_summary("routine_delete", routine, routine["state"], [])
            return summary, routine["current_revision"]

        summary, revision = await run_sync(review)

        def archive() -> dict[str, Any]:
            # An edit leaves the state revision alone, so the card's name is checked by this one.
            if routines.get(routine_id)["current_revision"] != revision:
                raise RoutineError("conflict")
            result, created = routines.archive(routine_id, command_id, expected)
            if not created:
                raise RoutineError("conflict")
            return result

        async def apply() -> dict[str, Any]:
            with _applying("Couldn't delete the routine."):
                async with binding:
                    result = await run_sync(archive)
            scheduler.wake()
            return result

        return hold_manage(grant, "routines.delete", routine_id, summary, apply)

    async def run_routine(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        routine_id = _uuid(target)
        command_id, expected = body["command_id"], body["expected_revision"]
        mine = changes.made(grant.session_id, "routines.add", routine_id)

        def check() -> dict[str, Any]:
            routine = routines.get(routine_id)
            # Pause, or Stop on the window's notice, is the owner's way to stop a routine a chat
            # added, so it stops this too.
            if routine["state"] == "paused" or changes.stopped(routine_id):
                raise _refused("routine_paused")
            # Again at each test: the owner may since have given its profile MCP servers or a
            # pinned mode that skips asking, or removed its Bot.
            document = routine["document"]
            if mine and not chat_may_use(document["profile_id"], document["workspace_id"]):
                raise _refused("profile_not_allowed")
            return routine

        async def run() -> tuple[dict[str, Any], bool]:
            # Claiming a run registers it for Stop and shutdown. Do not let it prepare
            # a chat before we know whether the owner paused it during the claim.
            start_allowed = asyncio.get_running_loop().create_future()
            try:
                try:
                    attempt, created = await runner.run_now(
                        routine_id,
                        command_id,
                        expected,
                        start_allowed=start_allowed,
                        scheduler_ready=lambda: (
                            scheduler.state == "running" and not changes.stopped(routine_id)
                        ),
                    )
                except RoutineError as error:
                    if error.code == "unavailable" and changes.stopped(routine_id):
                        raise _refused("routine_paused") from None
                    raise
                if created:
                    # Stop can land during the claim. Mark the attempt before yielding if it did,
                    # and check again after reading the owner's Pause from the store.
                    stopped = changes.stopped(routine_id)
                    if not stopped:
                        current = await run_sync(routines.get, routine_id)
                        stopped = current["state"] == "paused" or changes.stopped(routine_id)
                    if stopped:
                        runner.request_stop([attempt.attempt_id])
                        raise _refused("routine_paused")
                    start_allowed.set_result(True)
                    scheduler.wake()
            finally:
                # A failed read or a cancelled request also releases the registered attempt.
                if not start_allowed.done():
                    start_allowed.set_result(False)
            view = {
                "occurrence_id": attempt.occurrence_id,
                "attempt_id": attempt.attempt_id,
                "session_id": attempt.session_id,
            }
            return view, created

        routine = await run_sync(check)
        if mine:
            view, created = await run()
            if created:
                changes.record(grant.id, grant.session_id, "routines.test", routine_id)
            return json_response({"run": view}, 202 if created else 200)

        # Checked as the runner checks them, so a run that could not start is not held.
        _uuid(command_id)
        if not _integer(expected):
            raise RoutineError("invalid_revision")
        if routine["state"] == "archived":
            raise RoutineError("invalid_transition")
        if routine["current_revision"] != expected:
            raise RoutineError("conflict")
        rows = [{"field": "prompt", "from": None, "to": routine["document"]["prompt"]}]
        summary = await run_sync(routine_summary, "routine_test", routine, routine["state"], rows)

        async def apply() -> dict[str, Any]:
            with _applying("Couldn't test the routine."):
                await run_sync(check)
                view, created = await run()  # at the card's revision only
                if not created:
                    raise RoutineError("conflict")
            return view

        return hold_manage(grant, "routines.test", routine_id, summary, apply)

    async def enable_routine(
        grant: AgentGrant, target: str | None, body: dict[str, Any]
    ) -> Response:
        routine_id = _uuid(target)
        command_id, expected = _uuid(body["command_id"]), body["expected_state_revision"]
        if not _integer(expected):
            raise RoutineError("invalid_revision")
        if changes.made(grant.session_id, "routines.add", routine_id):

            def enable_own() -> tuple[dict[str, Any], bool] | None:
                routine = routines.get(routine_id)
                document = routine["document"]
                # A routine the owner paused or stopped stays off until the owner's Apply
                # turns it on.
                if (
                    routine["state"] == "paused"
                    or changes.stopped(routine_id)
                    or changes.dropped(routine_id)
                    or takes_cards(document)
                    or not chat_may_use(document["profile_id"], document["workspace_id"])
                ):
                    return None
                if routine["state"] == "enabled":
                    # Already on: answer as an at-once enable would, so the chat isn't told to
                    # test it again; nothing is written, journaled or woken.
                    view = ("routine_id", "state", "state_revision")
                    return {
                        **{key: routine[key] for key in view},
                        "revision": routine["current_revision"],
                    }, False
                # Only from `tested`, checked inside the write, so a Pause that lands after the
                # read above is never undone. `enable` checks readiness itself; its refusal
                # reaches the chat as the window's route answers it, blockers included.
                result, created = routines.enable(
                    routine_id, command_id, expected, sources=("tested",)
                )
                # The window sends Stop before it reads the routine to pause it. Either this
                # recheck sees that Stop, or the write above committed first and the window's
                # later read finds the routine enabled and pauses it; without the recheck a Stop
                # landing between the pre-check and the write would leave it on.
                if created and changes.stopped(routine_id):
                    try:
                        routines.pause(routine_id, str(uuid.uuid4()), result["state_revision"])
                    except RoutineError:
                        if routines.get(routine_id)["state"] != "paused":
                            raise
                    raise _refused("routine_paused")
                return result, created

            async with binding:
                enabled = await run_sync(enable_own)
            if enabled is not None:
                result, created = enabled
                if created:
                    changes.record(grant.id, grant.session_id, "routines.enable", routine_id)
                    scheduler.wake()
                return json_response({"routine": result})
        summary = await run_sync(lambda: enabling(routine_id))

        async def apply() -> dict[str, Any]:
            def enable_held() -> tuple[dict[str, Any], bool, str]:
                # An edit of a paused routine leaves its state revision alone, so the prompt the
                # card showed is checked by this one.
                if routines.get(routine_id)["current_revision"] != summary["revision"]:
                    raise RoutineError("conflict")
                result, created = routines.enable(routine_id, command_id, expected)
                return result, created, routines.get(routine_id)["state"]

            with _applying("Couldn't enable the routine."):
                async with binding:
                    result, created, state = await run_sync(enable_held)
            # A replay of a turn-on the chat already used (the owner paused it since) returns
            # the old receipt; showing it applied would hide that the routine stays off.
            if not created and state != "enabled":
                raise AgentChangeError(
                    "conflict",
                    409,
                    "This turn-on was already used; ask the chat to turn it on again.",
                )
            changes.resume(routine_id)
            scheduler.wake()
            return result

        pending = changes.hold(
            grant.id,
            grant.session_id,
            "routines.enable",
            routine_id,
            "routine_enable",
            summary,
            apply,
        )
        return json_response({"pending": pending}, 202)

    async def get_bot(_grant: AgentGrant, target: str | None, _body: dict[str, Any]) -> Response:
        if bots is None:
            raise AgentChangeError("unavailable", 503, "Bots aren't available.")
        service, bot_id = bots, _bot_id(target)

        def show() -> dict[str, Any]:
            bot = service.get(bot_id)
            view = (
                "bot_id",
                "profile_id",
                "workspace_id",
                "state_revision",
                "routine_ids",
                "chat",
            )
            return {
                **{key: bot[key] for key in view},
                "name": bot_name(bot),
                "profile_revision": None if bot["profile"] is None else bot["profile"]["revision"],
                "vault": vault_name(bot["workspace_id"]),
            }

        return json_response({"bot": await run_sync(show)})

    def bot_review(
        service: BotService, bot_id: str, profile_id: str, expected: int, workspace_id: str
    ) -> tuple[dict[str, Any], list[dict[str, str]]] | None:
        """The card of a Bot that waits for Apply, with its profile's routines, or None for one
        `BotService.create` may answer at once. What `create` would refuse is refused here in its
        order and with its codes, so nothing that could not be made is held."""
        try:
            service.record(bot_id)
        except BotError as error:
            if error.code != "not_found":
                raise
        else:
            return None  # `create` only replays or refuses an id that is taken
        try:
            profile = profiles.get(profile_id)
        except ProfileError as error:
            raise BotError("profile_missing" if error.code == "not_found" else error.code) from None
        if profile["archived"]:
            raise BotError("profile_archived")
        if profile["current_revision"] != expected:
            raise BotError("profile_changed")
        try:
            workspace = workspaces.get(workspace_id)
        except WorkspaceError as error:
            missing = error.code == "unknown_workspace"
            raise BotError("workspace_missing" if missing else "workspace_unavailable") from None
        if not workspace.persistent or workspace.kind != "vault":
            raise BotError("workspace_unavailable")
        service.require_chat_creation()
        if service.find(profile_id, workspace_id) is not None:
            raise BotError("conflict")
        document = profile["document"]
        # A Bot turns its profile's routines, the owner's enabled ones too, into Bot runs.
        runs = profile_routines(profile_id)
        if (
            agent_manage.plain(document)
            and document["provenance"]["kind"] != agent_manage.CHAT
            and not runs
        ):
            return None
        runtime = document["runtime"]
        facts = [
            ("vault", workspace.name),
            ("mode", runtime["permission_mode"] or ""),
            ("model", runtime["model"] or ""),
            ("routines", ", ".join(run["name"] for run in runs)),
        ]
        # The instructions always, even empty; the purpose and the servers when there are any.
        rows = [
            row
            for row in agent_manage.new_rows(document, ("purpose", "instructions", "mcp"))
            if row["to"] or row["field"] == "instructions"
        ]
        name = document["identity"]["name"]
        return _reviewable(agent_manage.summary("bot_create", name, facts, rows)), runs

    async def create_bot(grant: AgentGrant, _target: str | None, body: dict[str, Any]) -> Response:
        if bots is None:
            raise AgentChangeError("unavailable", 503, "Bots aren't available.")
        service = bots
        bot_id, profile_id = _bot_id(body["bot_id"]), _bot_id(body["profile_id"])
        workspace_id = _bot_id(body["workspace_id"])
        expected = _bot_revision(body["expected_profile_revision"])

        def make() -> tuple[dict[str, Any], bool]:
            return service.create(bot_id, profile_id, expected, workspace_id, from_chat=True)

        def view(bot: dict[str, Any]) -> dict[str, Any]:
            return {key: bot[key] for key in ("bot_id", "profile_id", "workspace_id")}

        async with binding, admission_lock:
            waits = await storage_call(
                lambda: bot_review(service, bot_id, profile_id, expected, workspace_id)
            )
            if waits is None:
                bot, replayed = await storage_call(make)
                if not replayed:
                    changes.record(grant.id, grant.session_id, "bots.create", bot_id)
                    changes.notice(
                        grant.session_id, {**view(bot), "name": bot_name(bot)}, "bot_added"
                    )
                return json_response({"bot": view(bot)}, 200 if replayed else 201)
        summary, runs = waits

        async def apply() -> dict[str, Any]:
            with _applying("Couldn't create the Bot."):
                async with binding, admission_lock:
                    # The profile's text is checked by its revision, inside `create`.
                    if await storage_call(lambda: profile_routines(profile_id)) != runs:
                        raise BotError("conflict")
                    bot, replayed = await storage_call(make)
                if replayed:
                    raise BotError("conflict")
            return {"bot": view(bot)}

        return hold_manage(grant, "bots.create", bot_id, summary, apply)

    async def delete_bot(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        if bots is None or revoke_bot is None:
            raise AgentChangeError("unavailable", 503, "Bots aren't available.")
        service, revoke, bot_id = bots, revoke_bot, _bot_id(target)
        expected = _bot_revision(body["expected_state_revision"])

        def review() -> dict[str, Any]:
            bot = service.get(bot_id)
            if bot["state_revision"] != expected:
                raise BotError("conflict")
            runs = [routines.get(routine_id) for routine_id in bot["routine_ids"]]
            names = [run["document"]["name"] for run in runs if run["state"] != "archived"]
            facts = [("vault", vault_name(bot["workspace_id"])), ("routines", ", ".join(names))]
            return _reviewable(agent_manage.summary("bot_delete", bot_name(bot), facts, []))

        summary = await run_sync(review)

        async def apply() -> dict[str, Any]:
            with _applying("Couldn't delete the Bot."):
                async with binding, admission_lock:
                    # First: the steps revoke the Bot's delivery even on a stale revision.
                    bot = await storage_call(lambda: service.record(bot_id))
                    if bot["state_revision"] != expected:
                        raise BotError("conflict")
                    return await bots_api.delete_bot(
                        service,
                        bot_id,
                        expected,
                        busy=chat_busy,
                        revoke=revoke,
                        wake=scheduler.wake,
                        released=copies_released or (lambda: None),
                    )

        return hold_manage(grant, "bots.delete", bot_id, summary, apply)

    async def get_profiles(
        _grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        found = await run_sync(profiles.list)
        rows = [
            {
                "profile_id": profile["profile_id"],
                "name": profile["identity"]["name"],
                "purpose": profile["identity"]["purpose"],
                "current_revision": profile["current_revision"],
                "runtime": profile["runtime"],
            }
            for profile in found
        ]
        return json_response({"profiles": rows})

    async def get_profile(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        profile_id = _profile_id(target)

        def show() -> dict[str, Any]:
            profile = profiles.get(profile_id)
            view = ("profile_id", "current_revision", "archived", "document")
            return {
                **{key: profile[key] for key in view},
                "used_by": profile_users(profile_id),
            }

        return json_response({"profile": await run_sync(show)})

    async def create_profile(
        grant: AgentGrant, _target: str | None, body: dict[str, Any]
    ) -> Response:
        command_id = _profile_id(body["command_id"])
        edits = _edits(body["changes"], agent_manage.PROFILE_FIELDS)
        if "name" not in edits:
            raise _refused("invalid_input")
        profile_id = str(uuid.uuid5(_PROFILE_NAMESPACE, command_id))
        document = agent_manage.edit_profile(agent_manage.blank_profile(), edits)
        _mcp(parse_profile_document(document))
        summary = _reviewable(
            agent_manage.summary(
                "profile_create", edits["name"], [], agent_manage.new_rows(document, edits)
            )
        )

        def make() -> tuple[dict[str, Any], bool]:
            """The saved profile, and whether this call made it: a profile is never deleted, so
            one that is there makes this a retry."""
            try:
                profiles.get(profile_id)
                created = False
            except ProfileError as error:
                if error.code != "not_found":
                    raise
                created = True
            return profiles.create(profile_id, command_id, document), created

        # The window would make a team seat's Bot from a profile of that name without a card.
        if agent_manage.plain(document) and not takes_seat(profile_id, edits["name"]):
            async with binding:
                result, created = await storage_call(make)
            if created:
                managed(grant, "profiles.create", profile_id, summary)
            return json_response({"profile": result}, 201 if created else 200)

        async def apply() -> dict[str, Any]:
            with _applying("Couldn't create the profile."):
                async with binding:
                    result, created = await storage_call(make)
                if not created:
                    raise ProfileError("conflict")
            return result

        return hold_manage(grant, "profiles.create", profile_id, summary, apply)

    async def edit_profile(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        profile_id, command_id = _profile_id(target), _profile_id(body["command_id"])
        expected = _profile_revision(body["expected_revision"])
        edits = _edits(body["changes"], agent_manage.PROFILE_FIELDS)

        def save(document: dict[str, Any]) -> dict[str, Any]:
            return profiles.revise(profile_id, command_id, expected, document)

        def edit() -> tuple[
            dict[str, Any],
            dict[str, Any],
            dict[str, list[dict[str, str]]],
            dict[str, Any] | None,
        ]:
            """The card (empty for a retry), the edited document, what uses the profile, and the
            saved result when it acts at once."""
            profile = profiles.get(profile_id)
            if expected < profile["current_revision"]:
                # Only a retry of a saved edit still answers; `revise` refuses any other, since a
                # profile never goes back to an old revision.
                before = profiles.get(profile_id, expected)["document"]
                after = agent_manage.written_by_chat(agent_manage.edit_profile(before, edits))
                return {}, {}, {}, save(after)
            if profile["archived"]:
                raise _refused("profile_archived")
            if expected != profile["current_revision"]:
                raise ProfileError("conflict")
            before = profile["document"]
            after = agent_manage.edit_profile(before, edits)
            _mcp(parse_profile_document(after))
            rows = agent_manage.profile_rows(before, after)
            if not rows:
                raise _unchanged()
            users = profile_users(profile_id)
            facts = [
                ("bots", ", ".join(f"{bot['name']} ({bot['vault']})" for bot in users["bots"])),
                ("routines", ", ".join(routine["name"] for routine in users["routines"])),
            ]
            seat = takes_seat(profile_id, after["identity"]["name"])
            if seat and before["provenance"]["kind"] == agent_manage.CHAT:
                # No card follows before the window makes the seat's Bot, so this one shows the
                # text no owner has approved yet, too.
                unseen = {"purpose", "instructions"} - {row["field"] for row in rows}
                rows += [row for row in agent_manage.new_rows(after, unseen) if row["to"]]
            name = before["identity"]["name"]
            summary = _reviewable(agent_manage.summary("profile_edit", name, facts, rows))
            at_once = (
                not seat
                and agent_manage.plain(before)
                and agent_manage.plain(after)
                and not users["bots"]
                and not users["routines"]
            )
            saved = save(agent_manage.written_by_chat(after)) if at_once else None
            return summary, after, users, saved

        async with binding, admission_lock:
            summary, document, users, saved = await storage_call(edit)
        if saved is not None:
            if summary:
                managed(grant, "profiles.edit", profile_id, summary)
            return json_response({"profile": saved})

        def save_held() -> dict[str, Any]:
            # `revise` would answer a used command with its old receipt, so the revision is
            # checked here too, and the card must still name every Bot and routine this reaches.
            if (
                profiles.get(profile_id)["current_revision"] != expected
                or profile_users(profile_id) != users
            ):
                raise ProfileError("conflict")
            return save(document)

        async def apply() -> dict[str, Any]:
            with _applying("Couldn't change the profile."):
                async with binding, admission_lock:
                    return await storage_call(save_held)

        return hold_manage(grant, "profiles.edit", profile_id, summary, apply)

    async def get_usage_summary(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        if target is None or target not in bot_usage_api._DAYS:
            raise _refused("invalid_input")
        if usage is None:
            raise AgentChangeError("unavailable", 503, "Bot usage isn't available.")
        return json_response(await run_sync(usage.summary, bot_usage_api._DAYS[target]))

    async def get_usage_trace(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        if target is None or not _UUID_RE.match(target):
            raise _refused("invalid_input")
        if usage is None:
            raise AgentChangeError("unavailable", 503, "Bot usage isn't available.")
        return json_response(await run_sync(usage.trace, target))

    async def get_bot_files(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        if target is None or not _UUID_RE.match(target):
            raise _refused("invalid_input")
        if bot_files is None:
            raise AgentChangeError("unavailable", 503, "Bots aren't available.")
        read = bot_files
        # No client waits on this read, so nothing can cancel it.
        return json_response(await run_sync(lambda: read(target, lambda: False)))

    async def get_dictation(
        _grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        if dictation is None:
            raise AgentChangeError("unavailable", 503, "Dictation setup isn't available.")
        return json_response({"setup": await dictation.status()})

    async def get_storage(
        _grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        if storage is None:
            raise AgentChangeError("unavailable", 503, "Storage isn't available.")
        return json_response(await storage())

    async def install_dictation(
        grant: AgentGrant, _target: str | None, body: dict[str, Any]
    ) -> Response:
        if dictation is None:
            raise AgentChangeError("unavailable", 503, "Dictation setup isn't available.")
        model = body["model"]
        if not _in_app_model(model):
            raise _refused("invalid_input")
        try:
            status = await dictation.install(model)
        except PackRefused:
            raise _refused("dictation_busy") from None
        changes.record(grant.id, grant.session_id, "dictation.install", model)
        return json_response({"setup": status})

    async def cancel_dictation(
        grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        if dictation is None:
            raise AgentChangeError("unavailable", 503, "Dictation setup isn't available.")
        status = await dictation.cancel()
        # No one target: the cancel ends whichever model's install is running.
        changes.record(grant.id, grant.session_id, "dictation.cancel", "")
        return json_response({"setup": status})

    def issue_target(target: str | None, *, numbered: bool) -> tuple[str, int | None]:
        """The workspace id and, for a view, the issue number an issue operation names."""
        workspace_id, _, number = (target or "").partition("/")
        if not _canonical(workspace_id) or (numbered and not issues_api.NUMBER.fullmatch(number)):
            raise _refused("invalid_input")
        if not numbered:
            return workspace_id, None
        if not valid_number(int(number)):
            raise _refused("invalid_input")
        return workspace_id, int(number)

    def issue_reader() -> IssueReader:
        reader = issues()
        if reader is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        return reader

    async def get_issues(_grant: AgentGrant, target: str | None, _body: dict[str, Any]) -> Response:
        workspace_id, _ = issue_target(target, numbered=False)
        found = await run_sync(issue_reader().open_issues, workspace_id, None)
        return json_response({"issues": [asdict(issue) for issue in found]})

    async def get_issue(_grant: AgentGrant, target: str | None, _body: dict[str, Any]) -> Response:
        workspace_id, number = issue_target(target, numbered=True)
        assert number is not None
        shown = await run_sync(issue_reader().issue, workspace_id, None, number)
        return json_response({"issue": asdict(shown)})

    def pull_refusal(error: CodeError) -> CodeError | AgentChangeError:
        """The pull routes' own refusal: a fixed message, never `gh`'s output; a code their table
        does not know stays the error it was."""
        if error.code not in pulls_api.STATUS:
            return error
        code = error.code
        return AgentChangeError(code, pulls_api.STATUS[code], pulls_api.MESSAGES[code])

    async def get_pull(target: str | None, *, comments: bool) -> Response:
        workspace_id = target or ""
        if not _canonical(workspace_id):
            raise _refused("invalid_input")
        reader = pulls()
        if reader is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        try:
            found = await run_sync(lambda: reader.pull(workspace_id, None, comments=comments))
        except CodeError as error:
            raise pull_refusal(error) from None
        return json_response(pulls_api.answer(found))

    async def get_pull_status(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        return await get_pull(target, comments=False)

    async def get_pull_comments(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        return await get_pull(target, comments=True)

    def project_service() -> ProjectService:
        service = projects()
        if service is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        return service

    def worktree_service() -> WorktreeService:
        service = worktrees()
        if service is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        return service

    def tree_view(view: WorktreeView, session_id: str) -> dict[str, Any]:
        """`view` for a chat: never the owner's session id, only whether it is this chat's."""
        row = asdict(view)
        owner = row.pop("owner_session")
        return {**row, "mine": owner == session_id}

    def project_list() -> dict[str, Any]:
        service, trees = project_service(), worktree_service()
        try:
            home, home_error = str(service.work_home()), None
        except ProjectError as refused:
            home, home_error = None, refused.code
        found = service.list()
        counted = Counter(view.workspace_id for view in trees.views(limit=_COUNTED)[0])
        return {
            "work_home": home,
            "work_home_error": home_error,
            "projects": [
                {
                    "slug": project.slug,
                    "workspace_id": project.workspace_id,
                    "name": project.name,
                    "trusted": project.trusted,
                    "worktrees": counted[project.workspace_id],
                }
                for project in found
            ],
        }

    def resolved(service: ProjectService, ref: str) -> Project:
        """The project `ref` names; a slug is recorded when its folder is first listed, so an
        unknown one records every folder's, once, and looks again."""
        try:
            return service.resolve(ref)
        except ProjectError as refused:
            if refused.code != "unknown_workspace":
                raise
            service.list()
            return service.resolve(ref)

    def project_detail(grant: AgentGrant, ref: str) -> dict[str, Any]:
        service, trees = project_service(), worktree_service()
        project = resolved(service, ref)
        try:
            folder: str | None = str(service.work_home() / project.slug)
        except ProjectError:
            folder = None
        found, _more = trees.views(workspace_id=project.workspace_id)
        archives = []
        for archive in trees.archives(project.workspace_id):
            view = trees.view(archive.worktree_id)
            if view is None or view.origin == "bot":  # a Bot's copy is never shown to a chat
                continue
            archives.append(
                {
                    "worktree_id": view.worktree_id,
                    "name": view.name,
                    "branch": view.branch,
                    "archived_at": archive.archived_at,
                }
            )
        return {
            "project": {
                "slug": project.slug,
                "workspace_id": project.workspace_id,
                "name": project.name,
                "trusted": project.trusted,
                "worktrees": len(found),
                "root": project.root,
                "folder": folder,
            },
            "worktrees": [tree_view(view, grant.session_id) for view in found],
            "archives": archives,
        }

    async def get_projects(
        _grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        return json_response(await run_sync(project_list))

    async def get_project(grant: AgentGrant, target: str | None, _body: dict[str, Any]) -> Response:
        return json_response(await run_sync(lambda: project_detail(grant, target or "")))

    async def get_worktrees(
        grant: AgentGrant, _target: str | None, _body: dict[str, Any]
    ) -> Response:
        return json_response(await run_sync(tree_list, grant.session_id))

    def tree_list(session_id: str) -> dict[str, Any]:
        """The trees a chat sees; with the setup service, each row's `setup`: `held` while a
        setup waits for Apply on it, else its setup check's newest run there
        (`WorktreeReady.state`)."""
        found, truncated = worktree_service().views()
        rows = [tree_view(view, session_id) for view in found]
        service = ready()
        if service is not None:
            held = changes.pending_targets("worktrees.setup")
            for row, view in zip(rows, found, strict=True):
                row["setup"] = setup_state(service, held, view)
        return {"worktrees": rows, "truncated": truncated}

    def setup_state(service: WorktreeReady, held: set[str], view: WorktreeView) -> str:
        """A tree's `setup`: `held` while a setup of it waits for Apply (`held`), else its
        setup check's newest run there."""
        if view.worktree_id in held:
            return "held"
        return service.state(view.workspace_id, view.worktree_id)

    def tree_id(target: str | None) -> str:
        """The worktree id a change operation names; anything but a canonical id names none."""
        if target is None or not _canonical(target):
            raise WorktreeError("unknown_worktree")
        return target

    def code_registration(workspace_id: str) -> tuple[int, str]:
        """The policy revision and physical id the folder's registration has now, which the
        mutation resolver pins a worktree operation to."""
        try:
            workspace = workspaces.get(workspace_id, kind="code")
        except WorkspaceError:
            raise WorktreeError("unknown_workspace") from None
        return workspace.policy_revision, workspace.root.physical_id

    def not_a_bot_copy(view: WorktreeView | None) -> WorktreeView:
        """`view` for a chat to act on: a Bot's copy is never one, and an unknown id names none."""
        if view is None:
            raise WorktreeError("unknown_worktree")
        if view.origin == "bot":
            raise WorktreeError("bot_copy_root")
        return view

    def card_link(card: str, project: Project) -> CardLink:
        """The link to the Kanban card `card` (chat data) names in the active vault, once
        `card_nameable` and `kanban.card_refusal` pass it for `project`."""
        if not card_nameable(card):
            raise _refused("card_not_found")
        active = workspaces.resolve_active()
        if active.chat_only or active.workspace.kind != "vault":
            raise _refused("vault_unavailable")
        vault_id = active.workspace.workspace_id
        refusal = kanban.card_refusal(vault, vault_id, card, project.slug)
        if refusal is not None:
            raise _refused(refusal)
        return CardLink(vault_id, card)

    def placed(
        ref: str, name: str, branch: str | None, purpose: str, card: str | None
    ) -> tuple[Project, Path, Path, CardLink | None]:
        """The project, its work-home folder, the scratch root and the card link for a new
        worktree, with the folders made private. The request's own fields are checked first, in
        `create_named`'s order, then the folder's trust and the card, so a refused request makes
        no folder."""
        service = project_service()
        if not valid_name(name):
            raise WorktreeError("invalid_name")
        if not valid_branch(f"viki/{name}" if branch is None else branch):
            raise WorktreeError("invalid_branch")
        if not valid_purpose(purpose):
            raise WorktreeError("invalid_purpose")
        project = resolved(service, ref)
        if not project.trusted:
            raise WorktreeError("trust_required")
        link = None if card is None else card_link(card, project)
        folder, scratch = service.place(project)
        service.require_space(folder)
        return project, folder, scratch, link

    async def new_worktree(
        grant: AgentGrant, _target: str | None, body: dict[str, Any]
    ) -> Response:
        ref, name = body["project"], body["name"]
        base, branch, purpose = body["from"], body["branch"], body["purpose"]
        card = body["card"]
        if (
            not isinstance(ref, str)
            or not isinstance(name, str)
            or not all(
                value is None or isinstance(value, str) for value in (base, branch, purpose, card)
            )
        ):
            raise _refused("invalid_input")
        trees = worktree_service()
        text = purpose or ""
        project, folder, scratch, link = await run_sync(placed, ref, name, branch, text, card)
        revision, physical_id = await run_sync(code_registration, project.workspace_id)
        # The owner is this chat's own session, never a field of the request.
        made = await trees.create_named(
            project.workspace_id,
            revision,
            physical_id,
            folder,
            scratch,
            name,
            base=base,
            branch=branch,
            purpose=text,
            owner_session=grant.session_id,
            card=link,
        )
        changes.record(grant.id, grant.session_id, "worktrees.new", made.worktree_id)
        found = await run_sync(trees.view, made.worktree_id)
        if found is None:
            raise AgentChangeError("unavailable", 503, "VIKI Agent couldn't do that just now.")
        extra = await setup_for(grant, found, restored=False)
        return json_response({"worktree": tree_view(found, grant.session_id), **extra}, 201)

    async def setup_for(grant: AgentGrant, view: WorktreeView, *, restored: bool) -> dict[str, Any]:
        """What a chat's new or restored `cli` or `ui` tree gets once it is made: `included`, the
        include copy's counts (`Included`), and `setup` (`_setup`). Empty without the setup
        service, so the reply is as before. The tree stands whatever happens here: a failure is
        the code `unavailable` in the reply, never the reply's status."""
        service = ready()
        if service is None or view.origin not in _SET_UP_ORIGINS:
            return {}
        try:
            included = await service.include(view.workspace_id, view.worktree_id)
        except Exception as error:  # the copy's own refusals are already its `refused` code
            logger.warning("worktree setup: copy failed (%s)", type(error).__name__)
            included = Included(0, 0, "unavailable")
        try:
            found = await run_sync(service.setup_check, view.workspace_id)
        except Exception as error:
            logger.warning("worktree setup: check unreadable (%s)", type(error).__name__)
            setup = _setup("not_started", None, "unavailable")
        else:
            if found is None:
                setup = _setup("none")
            else:
                setup = set_up(grant, service, view, *found, restored=restored)
        return {"included": asdict(included), "setup": setup}

    def set_up(
        grant: AgentGrant,
        service: WorktreeReady,
        view: WorktreeView,
        check_id: str,
        check: str,
        *,
        restored: bool,
    ) -> dict[str, Any]:
        """Hold the folder's setup check `check_id` (named `check`) for `view`'s tree until the
        window's Apply; nothing starts here. The reason is `restored` for a restored tree (it
        brings back uncommitted changes) and `chat_made` for a new one. A hold over its caps is
        `not_started` with its code."""
        reason = "restored" if restored else "chat_made"
        try:
            pending = hold_setup(grant, service, view, check_id, check, reason)
        except AgentChangeError as refused:
            return _setup("not_started", check, refused.code)
        except Exception as error:
            logger.warning("worktree setup: hold failed (%s)", type(error).__name__)
            return _setup("not_started", check, "unavailable")
        return _setup("held", check, reason, pending)

    def hold_setup(
        grant: AgentGrant,
        service: WorktreeReady,
        view: WorktreeView,
        check_id: str,
        check: str,
        reason: str,
    ) -> dict[str, Any]:
        """Hold the setup run for the window's Apply (`worktree_change`, action `setup`). Apply
        starts it only in the same folder, still `ready`, and only while `check_id` is still the
        folder's setup check (`WorktreeReady.start`'s `not_flagged`); a refused start is a 4xx
        with the Checks route's fixed message."""
        trees = worktree_service()

        async def apply() -> dict[str, Any]:
            now = await run_sync(trees.view, view.worktree_id)
            if now is None or now.state != "ready" or now.path != view.path:
                raise AgentChangeError(*_tree_refusal("worktree_not_ready"))
            started = await service.start(view.workspace_id, view.worktree_id, check_id)
            if started != "running":
                raise AgentChangeError(*_setup_refusal(started))
            return {"worktree_id": view.worktree_id, "setup": "running"}

        summary = {
            **change_summary("setup", view.name, view.project or "", view.branch, view.path),
            "check": check,
            "start": view.base_oid,
            "reason": reason,
        }
        return changes.hold(
            grant.id,
            grant.session_id,
            "worktrees.setup",
            view.worktree_id,
            "worktree_change",
            summary,
            apply,
        )

    async def set_worktree(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        purpose, pinned = body["purpose"], body["pinned"]
        if (
            not (purpose is None or isinstance(purpose, str))
            or not (pinned is None or isinstance(pinned, bool))
            or (purpose is None and pinned is None)
        ):
            raise _refused("invalid_input")
        worktree_id = tree_id(target)
        found = await worktree_service().set_detail(worktree_id, purpose=purpose, pinned=pinned)
        changes.record(grant.id, grant.session_id, "worktrees.set", worktree_id)
        return json_response({"worktree": tree_view(found, grant.session_id)})

    async def finish_worktree(
        grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        worktree_id = tree_id(target)
        trees = worktree_service()
        found = not_a_bot_copy(await run_sync(trees.view, worktree_id))
        if found.state != "ready":
            raise WorktreeError("worktree_not_ready")
        if found.origin == "adopted":  # refused at any Apply too, so the owner is not asked
            raise WorktreeError("adopted")
        if found.origin == "cli" and found.owner_session == grant.session_id:
            decision = await trees.done(worktree_id)
            changes.record(grant.id, grant.session_id, "worktrees.done", worktree_id)
            after = await run_sync(trees.view, worktree_id) or found
            return json_response(
                {
                    "worktree": tree_view(after, grant.session_id),
                    "outcome": _DONE_OUTCOME[decision.action],
                    "reason": decision.reason,
                }
            )

        async def apply() -> dict[str, Any]:
            try:
                decision = await trees.done(worktree_id)
            except WorktreeError as refused:
                code, status, message = _tree_refusal(refused.code)
                raise AgentChangeError(code, status, message) from None
            return {
                "worktree_id": worktree_id,
                "outcome": _DONE_OUTCOME[decision.action],
                "reason": decision.reason,
            }

        # Another chat's tree or the window's: the owner decides. Every field a string, as the
        # Apply card reads it.
        summary = {
            "worktree_id": found.worktree_id,
            "name": found.name,
            "project": found.project or "",
            "branch": found.branch,
            "path": found.path,
        }
        pending = changes.hold(
            grant.id,
            grant.session_id,
            "worktrees.done",
            worktree_id,
            "worktree_done",
            summary,
            apply,
        )
        return json_response({"pending": pending}, 202)

    async def restore_worktree(
        grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        worktree_id = tree_id(target)
        trees = worktree_service()
        found = not_a_bot_copy(await run_sync(trees.view, worktree_id))
        revision, physical_id = await run_sync(code_registration, found.workspace_id)
        # Room first, as a new tree's: a restore checks the tree out again.
        space = project_service().require_space
        if found.origin == "adopted":
            # Restoring an adopted tree puts a folder the app did not make back to work, which
            # adopting holds for Apply: so does this, calling the same restore when applied.
            if found.state != "removed":
                raise WorktreeError("worktree_not_ready")
            await run_sync(space, Path(found.path))

            async def apply() -> dict[str, Any]:
                now = await run_sync(trees.view, worktree_id)
                if (
                    now is None
                    or now.origin != "adopted"
                    or now.state != "removed"
                    or now.path != found.path
                ):
                    raise AgentChangeError(*_tree_refusal("worktree_not_ready"))
                try:
                    await run_sync(project_service().require_space, Path(now.path))
                    await trees.restore(worktree_id, revision, physical_id)
                except (ProjectError, WorktreeError) as refused:
                    raise AgentChangeError(*_restore_refusal(refused.code)) from None
                return {"worktree_id": worktree_id}

            summary = change_summary(
                "adopt", found.name, found.project or "", found.branch, found.path
            )
            return hold_change(grant, "worktrees.restore", worktree_id, summary, apply)
        await run_sync(space, Path(found.path))
        try:
            await trees.restore(worktree_id, revision, physical_id)
        except WorktreeError as refused:
            raise AgentChangeError(*_restore_refusal(refused.code)) from None
        changes.record(grant.id, grant.session_id, "worktrees.restore", worktree_id)
        after = await run_sync(trees.view, worktree_id) or found
        extra = await setup_for(grant, after, restored=True)
        return json_response({"worktree": tree_view(after, grant.session_id), **extra})

    def outside_service() -> OutsideService:
        service = outside()
        if service is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        return service

    listing_running = False  # the one outside listing in flight, across every chat

    def release_listing(_work: asyncio.Future[Any]) -> None:
        nonlocal listing_running
        listing_running = False
        if not _work.cancelled():
            _work.exception()  # read, so a cancelled request's failure is not logged unretrieved

    async def outside_listing(ref: str) -> tuple[Project, dict[str, Any]]:
        """The project `ref` names and its outside list as the window reads it, listed whole on
        one worker thread (a Git pin binds the thread that opened it). It probes every tree, so
        one listing runs at a time across all chats: another answers `overloaded` at once."""
        nonlocal listing_running
        finder = outside_service()
        project = await run_sync(resolved, project_service(), ref)
        if listing_running:
            raise _refused("overloaded")
        listing_running = True
        work = asyncio.ensure_future(asyncio.to_thread(finder.list, project.workspace_id))
        # The slot is the worker thread's, not the request's: a request cancelled while the
        # thread still lists leaves it held until the thread is done.
        work.add_done_callback(release_listing)
        try:
            listing = await asyncio.shield(work)
        except CodeError as refused:
            raise WorktreeError(refused.code) from None
        return project, roots_api._wire_listing(listing.as_json())

    async def outside_row(
        ref: object, path: object
    ) -> tuple[Project, tuple[int, str], dict[str, Any]]:
        """The project, its registration now and the one outside row `OutsideService.row` reads
        at `path`, probing that one tree alone, as it is now; the request's own text is never
        sent on, only the row's. The registration is read first, so a change after it refuses at
        Apply."""
        if not isinstance(ref, str) or not isinstance(path, str) or not roots_api._path(path):
            raise _refused("invalid_input")
        found = await run_sync(resolved, project_service(), ref)
        registration = await run_sync(code_registration, found.workspace_id)
        finder = outside_service()
        try:
            row = await asyncio.to_thread(finder.row, found.workspace_id, path)
        except CodeError as refused:
            raise WorktreeError(refused.code) from None
        if row is None:
            raise WorktreeError("not_listed")
        [wired] = roots_api._wire_listing({"rows": [row.as_json()]})["rows"]
        return found, registration, wired

    def folder_name(path: str) -> str:
        return path.replace(chr(92), "/").rstrip("/").rsplit("/", 1)[-1]

    def change_summary(
        action: str, name: str, project: str, branch: str | None, path: str, ignored: str = ""
    ) -> dict[str, str]:
        """An Apply card's summary: every field a string, as the card reads it. `ignored` is what
        a removal's card says about the ignored entries that go with the folder: empty for
        none, the count, or `unknown` when it was not read."""
        return {
            "action": action,
            "name": name,
            "project": project,
            "branch": branch or "",
            "path": path,
            "ignored": ignored,
        }

    def hold_change(
        grant: AgentGrant,
        operation: str,
        target: str,
        summary: dict[str, str],
        apply: Callable[[], Coroutine[Any, Any, dict[str, Any]]],
    ) -> Response:
        pending = changes.hold(
            grant.id, grant.session_id, operation, target, "worktree_change", summary, apply
        )
        return json_response({"pending": pending}, 202)

    async def get_outside(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        _project, listing = await outside_listing(target or "")
        return json_response(listing)

    async def adopt_outside(
        grant: AgentGrant, _target: str | None, body: dict[str, Any]
    ) -> Response:
        name = body["name"]
        if not (name is None or isinstance(name, str)):
            raise _refused("invalid_input")
        if name is not None and not valid_name(name):
            raise WorktreeError("invalid_name")
        trees = worktree_service()
        project, (revision, physical_id), row = await outside_row(body["project"], body["path"])
        if not row["adopt"]:
            refusal = _NO_ACTION.get(row["verdict"])
            raise WorktreeError(refusal or ("denied_location" if row["remove"] else "not_listed"))
        path, branch, head = row["path"], row["branch"], row["head"]

        async def apply() -> dict[str, Any]:
            try:
                made = await trees.adopt(
                    project.workspace_id,
                    revision,
                    physical_id,
                    path,
                    name,
                    expect_branch=branch,
                    expect_head=head or None,
                )
            except WorktreeError as refused:
                raise AgentChangeError(*_tree_refusal(refused.code)) from None
            return {"worktree_id": made.worktree_id}

        shown = name or (branch.rsplit("/", 1)[-1] if branch else folder_name(path))
        summary = change_summary("adopt", shown, project.slug, branch, path)
        return hold_change(grant, "worktrees.adopt", path, summary, apply)

    async def remove_outside(
        grant: AgentGrant, _target: str | None, body: dict[str, Any]
    ) -> Response:
        unlock = body["unlock"]
        if type(unlock) is not bool:
            raise _refused("invalid_input")
        trees = worktree_service()
        project, (revision, physical_id), row = await outside_row(body["project"], body["path"])
        if not (row["remove"] or row["forget"]):
            raise WorktreeError(_NO_ACTION.get(row["verdict"], "not_listed"))
        if row["unlock_needed"] and not unlock:
            raise WorktreeError("locked")
        # Sent as asked only for a tree that is locked, and the card says so.
        unlocking = unlock and row["unlock_needed"]
        path, head, listed = row["path"], row["head"], row["ignored_count"]

        async def apply() -> dict[str, Any]:
            try:
                removal = await trees.remove_outside(
                    project.workspace_id,
                    revision,
                    physical_id,
                    path,
                    head=head,
                    ignored_count=listed,
                    unlock=unlocking,
                )
            except WorktreeError as refused:
                raise AgentChangeError(*_tree_refusal(refused.code)) from None
            if removal.outcome == "kept":  # Apply must not end as done with the folder there
                words = _OUTSIDE_KEPT[removal.reason or "unknown"]
                raise AgentChangeError("worktree_kept", 409, f"Kept. {words}")
            return removal.as_json()

        shown = folder_name(path) + (_LOCKED_NOTE if unlocking else "")
        if row["class"] == "missing" or listed == 0:  # a forget deletes no folder
            said = ""
        else:
            said = "unknown" if listed is None else str(listed)
        summary = change_summary("remove", shown, project.slug, row["branch"], path, said)
        return hold_change(grant, "worktrees.outside_remove", path, summary, apply)

    async def move_worktree(
        grant: AgentGrant, target: str | None, body: dict[str, Any]
    ) -> Response:
        name = body["name"]
        if not isinstance(name, str):
            raise _refused("invalid_input")
        if not valid_name(name):
            raise WorktreeError("invalid_name")
        worktree_id = tree_id(target)
        trees = worktree_service()
        found = not_a_bot_copy(await run_sync(trees.view, worktree_id))
        if found.origin != "adopted":
            raise WorktreeError("not_adopted")
        if found.state != "ready":
            raise WorktreeError("worktree_not_ready")
        revision, physical_id = await run_sync(code_registration, found.workspace_id)

        async def apply() -> dict[str, Any]:
            # The row the owner approved: the same folder, still adopted and ready.
            now = await run_sync(trees.view, worktree_id)
            if (
                now is None
                or now.origin != "adopted"
                or now.state != "ready"
                or now.path != found.path
            ):
                raise AgentChangeError(*_tree_refusal("worktree_not_ready"))
            try:
                moved = await trees.move(worktree_id, name, revision, physical_id)
            except WorktreeError as refused:
                raise AgentChangeError(*_tree_refusal(refused.code)) from None
            return {"worktree_id": moved.worktree_id}

        summary = change_summary("move", name, found.project or "", found.branch, found.path)
        return hold_change(grant, "worktrees.move", worktree_id, summary, apply)

    def health_service() -> CodeHealth:
        service = code_health()
        if service is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        return service

    def update_service() -> CodeUpdate:
        service = code_update()
        if service is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        return service

    def project_health(ref: str) -> dict[str, Any]:
        """The project's health as the window reads it, without a Bot's copy's row."""
        project = resolved(project_service(), ref)
        trees, _more = worktree_service().views(workspace_id=project.workspace_id)
        shown = {view.worktree_id for view in trees}
        try:
            found = health_service().read(project.workspace_id)
        except CodeError as refused:
            raise _sync_refusal(refused) from None
        found["worktrees"] = [row for row in found["worktrees"] if row["worktree_id"] in shown]
        return found

    def tree_health(target: str | None) -> dict[str, Any]:
        found = not_a_bot_copy(worktree_service().view(tree_id(target)))
        try:
            return health_service().read(found.workspace_id, found.worktree_id)
        except CodeError as refused:
            raise _sync_refusal(refused) from None

    async def get_project_health(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        return json_response(await run_sync(project_health, target or ""))

    def project_pulls(ref: str) -> dict[str, Any]:
        """The project's pull requests as the window reads them, without a Bot's copy's row."""
        project = resolved(project_service(), ref)
        reader = pulls()
        if reader is None:
            raise AgentChangeError("unavailable", 503, "Projects aren't available.")
        trees, _more = worktree_service().views(workspace_id=project.workspace_id)
        shown = {view.worktree_id for view in trees}
        try:
            rows = reader.project(project.workspace_id)
        except CodeError as error:
            raise pull_refusal(error) from None
        return pulls_api.project_answer(
            project.workspace_id, [row for row in rows if row.worktree_id in shown]
        )

    async def get_project_pulls(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        return json_response(await run_sync(project_pulls, target or ""))

    async def get_tree_health(
        _grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        return json_response(await run_sync(tree_health, target))

    async def fetch_project(
        grant: AgentGrant, target: str | None, _body: dict[str, Any]
    ) -> Response:
        service = update_service()
        project = await run_sync(resolved, project_service(), target or "")
        revision, physical_id = await run_sync(code_registration, project.workspace_id)
        try:
            fetched = await service.fetch_base(project.workspace_id, revision, physical_id)
        except CodeError as refused:
            raise _sync_refusal(refused) from None
        changes.record(grant.id, grant.session_id, "projects.fetch", project.workspace_id)
        return json_response(fetched.as_json())

    async def sync_tree(
        grant: AgentGrant, target: str | None, action: str, head: object, source: Source | None
    ) -> Response:
        """Update (`source` set) or abort on the tree `target` at the head the chat read: at
        once on the chat's own `cli` tree, else held for the window's Apply."""
        if not (isinstance(head, str) and OID.fullmatch(head)):
            raise _refused("invalid_input")
        worktree_id = tree_id(target)
        service, trees = update_service(), worktree_service()
        found = not_a_bot_copy(await run_sync(trees.view, worktree_id))
        if found.state != "ready":
            raise WorktreeError("worktree_not_ready")
        revision, physical_id = await run_sync(code_registration, found.workspace_id)

        async def act(except_session: str | None = None) -> dict[str, Any]:
            try:
                if source is None:
                    after = await service.abort(
                        worktree_id, revision, physical_id, head, except_session=except_session
                    )
                    return {"outcome": "aborted", "head_oid": after}
                updated = await service.update(
                    worktree_id, revision, physical_id, head, source, except_session=except_session
                )
                return updated.as_json()
            except CodeError as refused:
                raise _sync_refusal(refused) from None

        operation = f"worktrees.{action}"
        if found.origin == "cli" and found.owner_session == grant.session_id:
            # The turn that ran the command is the owner's own, so it does not hold the tree.
            result = await act(grant.session_id)
            changes.record(grant.id, grant.session_id, operation, worktree_id)
            return json_response(result)

        async def apply() -> dict[str, Any]:
            # The tree the owner approved: the same folder, still ready and not a Bot's copy.
            now = await run_sync(trees.view, worktree_id)
            if now is None or now.origin == "bot" or now.state != "ready" or now.path != found.path:
                raise AgentChangeError(*_tree_refusal("worktree_not_ready"))
            result = await act()
            if result["outcome"] == "conflict":  # merged in part: neither side may read "applied"
                count = result["conflicts"]
                stopped = "1 conflict. Fix it" if count == 1 else f"{count} conflicts. Fix them"
                raise AgentChangeError(
                    "update_conflict", 409, f"The merge stopped with {stopped} in a chat."
                )
            return {"worktree_id": worktree_id, **result}

        summary: dict[str, str] = change_summary(
            action, found.name, found.project or "", found.branch, found.path
        )
        if source is not None:
            summary["source"] = source
        return hold_change(grant, operation, worktree_id, summary, apply)

    async def update_tree(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        source = body["source"]
        if source not in ("base", "remote"):
            raise _refused("invalid_input")
        return await sync_tree(grant, target, "update", body["head_oid"], source)

    async def abort_tree(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        return await sync_tree(grant, target, "abort", body["head_oid"], None)

    def chat_service() -> WorkerChats:
        service = chats()
        if service is None:
            raise AgentChangeError("unavailable", 503, "Worker chats aren't available.")
        return service

    def chat_id(target: str | None) -> str:
        """The worker's session id a chat operation names; anything but a canonical id names
        none of the caller's."""
        if target is None or not _canonical(target):
            raise WorkerError("unknown_chat")
        return target

    def chat_trees(found: list[WorkerChatRow]) -> dict[str, WorktreeView | None]:
        """Each row's worktree view: None for a tree gone, or without the worktree service."""
        service = worktrees()
        return {
            row.worktree_id: None if service is None else service.view(row.worktree_id)
            for row in found
            if row.worktree_id is not None
        }

    def chat_view(
        service: WorkerChats, row: WorkerChatRow, trees: dict[str, WorktreeView | None]
    ) -> dict[str, Any]:
        """`row` for its parent chat, with its live actor's state (`worker_read.row_view`)."""
        tree = None if row.worktree_id is None else trees[row.worktree_id]
        sending = service.sending(row.session_id)
        return dict(row_view(row, service.session(row.session_id), tree, sending=sending))

    def tree_setup(worktree_id: str) -> str | None:
        """The tree's `setup` as `tree_list` gives it; None without the setup service or the
        tree."""
        service, trees = ready(), worktrees()
        if service is None or trees is None:
            return None
        view = trees.view(worktree_id)
        if view is None:
            return None
        return setup_state(service, changes.pending_targets("worktrees.setup"), view)

    async def start_chat(grant: AgentGrant, _target: str | None, body: dict[str, Any]) -> Response:
        worktree, message = body["worktree"], body["message"]
        if (
            not isinstance(worktree, str)
            or not _canonical(worktree)
            or not isinstance(message, str)
        ):
            raise _refused("invalid_input")
        # The caller is this chat's own session, never a field of the request.
        started = await chat_service().start(grant.session_id, worktree, message)
        changes.record(grant.id, grant.session_id, "chats.start", started.session_id)
        reply: dict[str, Any] = {"chat": asdict(started)}
        try:
            setup = await run_sync(tree_setup, worktree)
        except Exception as error:  # the worker runs: its reply must still reach the chat
            logger.warning("worker chat: setup unreadable (%s)", type(error).__name__)
            setup = "unavailable"
        if setup is not None:
            reply["setup"] = setup
        return json_response(reply, 201)

    async def list_chats(grant: AgentGrant, _target: str | None, _body: dict[str, Any]) -> Response:
        service = chat_service()
        found = await run_sync(service.rows, grant.session_id)
        trees = await run_sync(chat_trees, found)
        return json_response({"chats": [chat_view(service, row, trees) for row in found]})

    async def read_chat(grant: AgentGrant, target: str | None, _body: dict[str, Any]) -> Response:
        session_id = chat_id(target)
        service = chat_service()
        if history is None:
            raise AgentChangeError("unavailable", 503, "Worker chats aren't available.")
        # The caller's own row first: another chat's worker is `unknown_chat`, its text unread.
        row = await run_sync(service.row, grant.session_id, session_id)
        trees = await run_sync(chat_trees, [row])
        page = await history(session_id)
        return json_response(
            {"chat": chat_view(service, row, trees), "history": history_view(page)}
        )

    async def send_chat(grant: AgentGrant, target: str | None, body: dict[str, Any]) -> Response:
        message = body["message"]
        if not isinstance(message, str):
            raise _refused("invalid_input")
        session_id = chat_id(target)
        delivery = await chat_service().send(grant.session_id, session_id, message)
        changes.record(grant.id, grant.session_id, "chats.send", session_id)
        return json_response({"chat": {"session_id": session_id, "delivery": delivery}})

    async def stop_chat(grant: AgentGrant, target: str | None, _body: dict[str, Any]) -> Response:
        session_id = chat_id(target)
        service = chat_service()
        row = await service.stop(grant.session_id, session_id)
        changes.record(grant.id, grant.session_id, "chats.stop", session_id)
        trees = await run_sync(chat_trees, [row])
        return json_response({"chat": chat_view(service, row, trees)})

    handlers: dict[tuple[str, str], _Handler] = {
        ("GET", "status"): get_status,
        ("GET", "settings"): get_settings,
        ("PATCH", "settings"): set_setting,
        ("GET", "routines"): get_routines,
        ("POST", "routines"): add_routine,
        ("POST", "routines/{id}/run"): run_routine,
        ("POST", "routines/{id}/enable"): enable_routine,
        ("GET", "routines/{id}"): get_routine,
        ("PATCH", "routines/{id}"): edit_routine,
        ("POST", "routines/{id}/pause"): pause_routine,
        ("POST", "routines/{id}/archive"): delete_routine,
        ("POST", "bots"): create_bot,
        ("GET", "bots/{id}"): get_bot,
        ("POST", "bots/{id}/delete"): delete_bot,
        ("GET", "profiles"): get_profiles,
        ("POST", "profiles"): create_profile,
        ("GET", "profiles/{id}"): get_profile,
        ("PATCH", "profiles/{id}"): edit_profile,
        ("GET", "usage/{days}"): get_usage_summary,
        ("GET", "usage/sessions/{id}"): get_usage_trace,
        ("GET", "bots/{id}/files"): get_bot_files,
        ("GET", "dictation"): get_dictation,
        ("POST", "dictation/install"): install_dictation,
        ("POST", "dictation/cancel"): cancel_dictation,
        ("GET", "issues/{workspace_id}"): get_issues,
        ("GET", "issues/{workspace_id}/{number}"): get_issue,
        ("GET", "pull/{workspace_id}"): get_pull_status,
        ("GET", "pull/{workspace_id}/comments"): get_pull_comments,
        ("GET", "projects"): get_projects,
        ("GET", "projects/{project}"): get_project,
        ("GET", "worktrees"): get_worktrees,
        ("POST", "worktrees"): new_worktree,
        ("POST", "worktrees/{id}/set"): set_worktree,
        ("POST", "worktrees/{id}/done"): finish_worktree,
        ("POST", "worktrees/{id}/restore"): restore_worktree,
        ("GET", "projects/{project}/outside"): get_outside,
        ("POST", "worktrees/adopt"): adopt_outside,
        ("POST", "worktrees/{id}/move"): move_worktree,
        ("POST", "worktrees/outside-remove"): remove_outside,
        ("GET", "projects/{project}/health"): get_project_health,
        ("GET", "projects/{project}/pulls"): get_project_pulls,
        ("GET", "worktrees/{id}/health"): get_tree_health,
        ("POST", "projects/{project}/fetch"): fetch_project,
        ("POST", "worktrees/{id}/update"): update_tree,
        ("POST", "worktrees/{id}/abort"): abort_tree,
        ("GET", "storage"): get_storage,
        ("POST", "chats"): start_chat,
        ("GET", "chats"): list_chats,
        ("GET", "chats/{id}"): read_chat,
        ("POST", "chats/{id}/send"): send_chat,
        ("POST", "chats/{id}/stop"): stop_chat,
    }

    async def admitted(request: Request) -> Response:
        authorization = request.headers.getlist("authorization")
        grant = None
        if len(authorization) == 1 and authorization[0].startswith("Bearer "):
            grant = grants.find(request.path_params["grant_id"], authorization[0][7:])
        if grant is None:
            raise _refused("unauthorized")
        if request.headers.getlist("origin"):
            raise _refused("forbidden_origin")
        if request.scope.get("query_string"):
            raise _refused("invalid_input")
        operation, target = _operation(request.method, request.path_params["operation"])
        if operation is None:
            raise _refused("not_found")
        keys = _BODIES.get(operation)
        cap = _BODY_CAPS.get(operation, MAX_BODY)
        body = {} if keys is None else await _body(request, keys, cap)
        permit = object()
        try:
            capacity.acquire_on_behalf_of_nowait(permit)
        except anyio.WouldBlock:
            raise _refused("overloaded") from None
        task = asyncio.create_task(handlers[operation](grant, target, body))
        workers.add(task)

        def done(future: asyncio.Task[Response]) -> None:
            workers.discard(future)
            capacity.release_on_behalf_of(permit)
            # A client that left cannot observe the outcome; retrieve it so asyncio reports
            # nothing.
            if not future.cancelled():
                future.exception()

        task.add_done_callback(done)
        return await asyncio.shield(task)

    async def endpoint(request: Request) -> Response:
        try:
            response = await admitted(request)
        except Exception as error:
            response = _answer(error)
        response.headers["Cache-Control"] = "no-store"
        return response

    return [
        Route("/api/agent/{grant_id}/{operation:path}", endpoint, methods=["GET", "POST", "PATCH"])
    ]
