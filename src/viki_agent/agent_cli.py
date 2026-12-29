"""The viki-agent CLI: a chat's own loopback client to VIKI Agent's agent surface (ADR-086).

Stdlib only. Reads `VIKI_AGENT_URL`/`VIKI_AGENT_KEY` from the chat's own environment, sends its
requests to `127.0.0.1` alone, and never prompts or reads stdin.
"""

from __future__ import annotations

import argparse
import http.client  # noqa: TID251 -- loopback-only agent surface (ADR-086)
import json
import os
import re
import sys
import uuid
from collections.abc import Callable, Mapping
from typing import Any, TextIO
from urllib.parse import quote

EXIT_OK = 0
EXIT_REFUSED = 1
EXIT_USAGE = 2
EXIT_PENDING = 3
EXIT_UNREACHABLE = 4
EXIT_NO_KEY = 5

MAX_REPLY_BYTES = 2 * 1024 * 1024  # above the longest `chat read`, every character escaped
# What --instructions-file and --mcp-file may hold, and --instructions too.
MAX_FILE_BYTES = 64 * 1024

# The connect phase stays short: a refused or unroutable address should fail fast, and nothing
# has been sent yet. Once connected, the request is on its way, so the reply gets more room
# before the CLI gives up waiting for it.
CONNECT_TIMEOUT_S = 10
REPLY_TIMEOUT_S = 60
# Making, finishing, restoring or updating a worktree and starting a chat can take minutes on a
# slow disk, and so can reading every outside tree or pull request: wait as long as fits under the
# two minutes a chat's shell tool gives a command.
SLOW_REPLY_TIMEOUT_S = 110
_SLOW_RE = re.compile(
    r"POST /api/agent/[^/]+/(worktrees|worktrees/[^/]+/(done|restore|update|abort)|chats)"
    r"|GET /api/agent/[^/]+/projects/[^/]+/(outside|pulls)"
)

_URL_RE = re.compile(r"http://127\.0\.0\.1:([1-9]\d{0,4})/api/agent/([0-9a-f-]{36})")
_KEY_RE = re.compile(r"[A-Za-z0-9_-]{16,128}")
_TIME_RE = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")

_NO_CHAT_FIX = "Use a chat opened in the VIKI Agent window."
_UNREACHABLE_FIX = "Open VIKI Agent, then run the command again."
_NO_REPLY_FIX = "Run `viki-agent status --json` to check before running it again."
# (command, action) -> fix, where the change shows in a list of its own and not in `status`.
_NO_REPLY_FIXES: dict[tuple[str, str | None], str] = {
    **dict.fromkeys(
        (("worktree", name) for name in ("new", "done", "restore", "set")),
        "Run `viki-agent worktree list` to check before running it again.",
    ),
    **dict.fromkeys(
        (("worktree", "update"), ("worktree", "abort")),
        "Run `viki-agent worktree health <id>` to check before running it again.",
    ),
    ("project", "fetch"): (
        "Run `viki-agent project health <id>` to check before running it again."
    ),
    **dict.fromkeys(
        (("chat", "start"), ("chat", "send"), ("chat", "stop")),
        "Run `viki-agent chat list` to check before running it again.",
    ),
}
# A `chat_ended` refusal whose `ended_by` is "owner": the owner's Stop is a decision, so the
# generic "start a new worker" fix does not apply.
_OWNER_ENDED_FIX = (
    "The owner stopped this worker. Tell the owner and don't start another for this work."
)
# Shared by _cmd_routines_test (the server's own 409 run_active, an attempt already open) and
# _cmd_routines_enable (the local test_running refusal, read from the routine list before any
# request): a run still shown "running": true may yet end tested or draft, so the fix must cover
# both, not claim "tested" is the only outcome.
_WAIT_FIX = (
    'Check `viki-agent status --json` until the routine shows "running": false. Then '
    "tested: enable it. Still draft: the test failed, tell the owner."
)

# code -> fix, for a server-refused request (status not 2xx/202/401); an unlisted code falls
# back to _DEFAULT_FIX. A command may override a code's fix (see _cmd_routines_enable).
_FIX_BY_CODE = {
    "stale_revision": "Run the command again.",
    "conflict": "Run the command again.",
    "profile_changed": "Run the command again.",
    "invalid_input": (
        "VIKI Agent does not take one of these values; change it. A routine's deadline is 5 to 240 "
        "minutes; names, texts and IDs have limits too."
    ),
    "invalid_schedule": "Use 1 to 4 times as HH:MM, --weekly days 1 to 7, --monthly days 1 to 31.",
    "invalid_timezone": "Use an IANA time zone name, such as Asia/Tokyo or UTC.",
    "unchanged": "Nothing to change: it is saved already.",
    "secret_key": "Change it in Settings.",
    "read_only": "Open Settings.",
    "too_many_pending": "Ask the owner to decide the waiting changes.",
    "profile_not_allowed": (
        "A chat can add a routine only for a profile with no MCP servers and no permission "
        "mode that skips asking (Accept edits or Auto), or for one whose Bot works in the "
        "routine's vault. Ask the owner to add it in Routines."
    ),
    "routine_paused": (
        "This routine is paused. Leave it off until the owner turns it back on, and don't "
        "run it again."
    ),
    "invalid_document": (
        "Change what the fields name. --accent blue, green, orange, purple, red or slate; "
        "--shape circle, rounded or square; --effort low, medium, high, xhigh or max; "
        "--permission-mode default, manual, acceptEdits, auto, plan or inherit; a name up to "
        "128 bytes, a purpose up to 2048."
    ),
    "bot_creation_in_window": (
        "For read-only settings, the owner needs the recovery instructions in Settings first. "
        "Ask the owner to choose New Bot on the Bots page."
    ),
    "needs_key": (
        "A chat can give no keys: remove them from the MCP servers. Keys stay in Claude Code."
    ),
    "profile_archived": "That profile is archived. Ask the owner to unarchive it in Bot settings.",
    "profile_missing": "Check the ID with viki-agent profiles list.",
    "too_long_to_review": "Too long to review here; change it in Settings.",
    "unknown_workspace": (
        "Pass the ID of a vault (routines, Bots) or a project (issues, pull) as --workspace; "
        "vault IDs are in `viki-agent status --json`, project IDs in `viki-agent project list`."
    ),
    "workspace_missing": "Check --workspace: vault IDs are in `viki-agent status --json`.",
    "workspace_unavailable": "Ask the owner to check that vault's folder; it can't be reached.",
    "gh_missing": "Ask the owner to install the GitHub CLI (gh) and sign in with gh auth login.",
    "gh_signed_out": "Ask the owner to run gh auth login in a terminal.",
    "name_taken": "Choose another --name.",
    "invalid_name": "Use lowercase letters, numbers and . _ - (up to 64 characters).",
    "work_home_unusable": "Ask the owner to set a work home in Settings › General.",
    "low_disk": "Free some disk space, or ask the owner to, then run it again.",
    "trust_required": "Ask the owner to trust this project in VIKI Agent.",
    "ref_not_found": "Check --from with git branch or git log, then run it again.",
    "invalid_base": (
        "Pass --from a commit ID instead: git rev-parse <branch> prints it. Or use a branch whose "
        "name has only letters, numbers and . _ - /"
    ),
    "adopted": "Ask the owner to remove it in the VIKI Agent window: Projects, Remove worktree.",
    "git_settings_changed": (
        "The project's Git settings changed; ask the owner to review them in the window."
    ),
    "pinned": "Unpin it first: viki-agent worktree set <id> --unpin",
    "in_use": "A program has a file or folder open inside it. Close it, then try again.",
    "worktree_in_use": "A chat or task is using this worktree. Finish that first, then try again.",
    "bot_copy_root": "This is an agent's private copy; it can't be changed from a chat.",
    "locked": "It is locked; add --unlock and the owner still decides in the window.",
    "not_listed": "List the folders again with viki-agent worktree outside.",
    "holds_base": "That folder holds the base branch; it cannot be removed or adopted.",
    "denied_location": "VIKI Agent cannot adopt a folder in that place.",
    "detached_head": "It has no branch (detached HEAD); leave it where it is.",
    "not_adopted": "Only an adopted folder can be moved in.",
    "card_not_found": "Pass the card's path as Kanban lists it, such as `kanban/<card>.md`.",
    "card_other_project": "Use a --project its project/ tags name, or fix its tags.",
    "vault_unavailable": (
        "Run it again in a moment; if VIKI Agent has no vault open, ask the owner to open one "
        "and restart the app."
    ),
    "agent_unavailable": "Tell the owner to check that agent in Settings › Providers.",
    "workers_off": "Tell the owner that Worker chats are off. Don't run it again.",
    "workers_held": "Tell the owner that workers are held. Don't run it again.",
    "worker_mode_changed": (
        "Tell the owner that worker settings or this chat's mode changed. Don't rerun it."
    ),
    "workers_full": "3 workers are running. Stop a finished one with chat stop <id>, then start.",
    "workers_used_up": "This chat has started its 12 workers; ask the owner to start a new chat.",
    "worktree_taken": "A worker already has this worktree. Make a new worktree for this work.",
    "chat_ended": "That worker has ended; start a new worker in a new worktree.",
    "chat_busy": "The worker is mid-turn. Wait until its turn ends, then send again.",
    "unknown_chat": "Check the chat's ID with viki-agent chat list; it is not the worktree's.",
    "chat_missing": "Its conversation is gone; start a new worker in a new worktree.",
    "not_sent": (
        "Check it with viki-agent chat list. If it ended, start a new worker in a new worktree; "
        "if not, send again."
    ),
    "not_your_worktree": "Only worktrees this chat made can have workers.",
    "not_allowed": "A worker can't start workers; only the chat that began them can.",
}

# The top help's closing line: what `status.code_work` (agent_api.CODE_WORK) tells an agent.
_CODE_WORK = (
    "Code changes go in a worktree: run viki-agent worktree new --project <project> --name <name>, "
    "then work in the folder it prints. viki-agent project list names the projects."
)
_DEFAULT_FIX = "Try again, or use the VIKI Agent window."

# code -> fix, for a refusal of `project pulls` that `_FIX_BY_CODE` does not already cover.
_PULLS_FIX = {
    "gh_failed": "Run it again in a moment; if it keeps failing, ask the owner to check gh.",
    "gh_timeout": "Run it again in a moment.",
    "gh_invalid_output": "Run it again in a moment.",
    "overloaded": "Another read is running; run it again in a moment.",
    "not_github": "This project's remote is not on GitHub, so it has no pull requests to read.",
}

# code -> fix, for a refusal of `project health`, `project fetch`, `worktree health`, `update` or
# `abort` (the window's sync routes' codes), and for a row error in the health a change reads first.
_SYNC_FIX = {
    "bot_copy": "This is a Bot's worktree; only its Bot changes it.",
    "dirty_worktree": "Commit or discard the worktree's changes, then run it again.",
    "source_missing": (
        "Nothing to merge yet: fetch the base with viki-agent project fetch <project>, or push "
        "the branch before --from remote."
    ),
    "update_refused": (
        "Run git status in the worktree to see what Git refused; nothing changed, so fix that "
        "and run it again."
    ),
    "update_failed": (
        "Undo the stopped merge with git reset --merge in the worktree, then run it again."
    ),
    "update_stopped": (
        "Abort it with viki-agent worktree abort <id>, or finish the merge in the worktree."
    ),
    "merge_committed": (
        "The merge is already in the branch; check with viki-agent worktree health <id>."
    ),
    "no_merge": "Nothing to abort; check with viki-agent worktree health <id>.",
    "other_operation": (
        "Finish or abort that rebase, cherry-pick or revert with git in the worktree."
    ),
    "abort_failed": "Run git status in the worktree, then git merge --abort there.",
    "checkout_busy": (
        "Another chat or its agents are working in this worktree; run it again once they stop."
    ),
    "stale_review": "The worktree moved since its head was read; run the command again.",
    "in_progress": (
        "A merge, rebase or cherry-pick is already in progress; check viki-agent worktree "
        "health <id>."
    ),
    "detached_head": "Check out a branch in the worktree, then run it again.",
    "detached_target": (
        "The project's main checkout has no branch checked out; ask the owner to check one out."
    ),
    "identity_missing": "Ask the owner to set Git's user.name and user.email, then run it again.",
    "no_remote": "This branch has no remote; push it first, or use --from base.",
    "remote_unsupported": "VIKI Agent can't fetch from this remote; use git in the worktree.",
    "unsupported_branch": "VIKI Agent can't use this branch name; use git in the worktree.",
    "no_commits": "The project's main checkout has no commits yet.",
    "workspace_changed": "The project changed since it was read; run the command again.",
    "vault_locked": "VIKI Agent is busy with another change here; run it again in a moment.",
    "worktree_not_ready": "Check its state with viki-agent worktree list.",
    "worktree_moved": "The worktree changed while it was read; run the command again.",
    "git_failed": "Git failed; run git status in the worktree, then run it again.",
    "git_unavailable": "Ask the owner to check that Git is installed, then run it again.",
    "skipped": "Run it again in a moment.",
}

# A call to the agent surface: method, "op/path" under the grant, optional JSON body -> (status,
# parsed JSON object). Loose on purpose: callers invoke it with 2 or 3 positional arguments.
_Call = Callable[..., tuple[int, dict[str, Any]]]


class _CliError(Exception):
    """A request this CLI refuses to send, or a value it cannot make sense of. Exit 1."""

    def __init__(self, code: str, message: str, fix: str) -> None:
        self.code, self.message, self.fix = code, message, fix
        super().__init__(code)


class _HttpFailure(Exception):
    """A preparatory GET came back other than 2xx; `main` renders it like any other reply."""

    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status, self.body = status, body
        super().__init__(str(status))


class _NoReply(OSError):
    """The socket connected, so the request was sent (or was on its way); no whole reply came
    back before the reply timeout, or the connection dropped while waiting for one. A refused
    or failed connection is a plain OSError instead: nothing was sent then."""


def _leaf(sub: Any, name: str, *, help: str | None = None) -> argparse.ArgumentParser:
    leaf = sub.add_parser(name, help=help)
    leaf.add_argument("--json", action="store_true")
    return leaf


# The flags `routines edit` and `profiles create|edit` can change; an edit needs one of them.
_ROUTINE_EDIT_FLAGS = (
    "name",
    "purpose",
    "prompt",
    "prompt_file",
    "daily",
    "weekly",
    "monthly",
    "at",
    "timezone",
    "deadline_minutes",
    "on_confirmation",
)
_PROFILE_EDIT_FLAGS = (
    "name",
    "purpose",
    "instructions",
    "instructions_file",
    "accent",
    "shape",
    "model",
    "effort",
    "permission_mode",
    "mcp_file",
    "no_mcp",
)


def _profile_flags(leaf: argparse.ArgumentParser) -> None:
    leaf.add_argument("--purpose")
    text = leaf.add_mutually_exclusive_group()
    text.add_argument("--instructions")
    text.add_argument("--instructions-file", help="A UTF-8 file, 64 KiB at most.")
    leaf.add_argument("--accent")
    leaf.add_argument("--shape")
    leaf.add_argument("--model", help="A model's name, or default.")
    leaf.add_argument("--effort")
    leaf.add_argument("--permission-mode", help="A permission mode, or inherit.")
    mcp = leaf.add_mutually_exclusive_group()
    mcp.add_argument("--mcp-file", help="MCP servers that replace the profile's whole list.")
    mcp.add_argument("--no-mcp", action="store_true", default=None, help="Remove them all.")


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(prog="viki-agent", epilog=_CODE_WORK)
    sub = top.add_subparsers(dest="command", required=True)

    _leaf(sub, "status").set_defaults(handler=_cmd_status)

    settings_parser = sub.add_parser("settings")
    settings_sub = settings_parser.add_subparsers(dest="settings_command", required=True)

    settings_get = _leaf(settings_sub, "get")
    settings_get.add_argument("key", nargs="?", default=None)
    settings_get.set_defaults(handler=_cmd_settings_get)

    settings_set = _leaf(settings_sub, "set")
    settings_set.add_argument("key")
    settings_set.add_argument("value", nargs="?", default=None)
    settings_set.add_argument("--reset", action="store_true")
    settings_set.set_defaults(handler=_cmd_settings_set)

    routines_parser = sub.add_parser("routines")
    routines_sub = routines_parser.add_subparsers(dest="routines_command", required=True)

    routines_add = _leaf(routines_sub, "add")
    routines_add.add_argument("--name", required=True)
    prompt_group = routines_add.add_mutually_exclusive_group(required=True)
    prompt_group.add_argument("--prompt")
    prompt_group.add_argument("--prompt-file")
    routines_add.add_argument("--profile", required=True)
    routines_add.add_argument("--workspace")
    routines_add.add_argument("--purpose", default="")
    routines_add.add_argument("--deadline-minutes", type=int, default=30)
    schedule_group = routines_add.add_mutually_exclusive_group()
    schedule_group.add_argument("--daily")
    schedule_group.add_argument("--weekly")
    schedule_group.add_argument("--monthly")
    routines_add.add_argument("--at")
    routines_add.add_argument("--timezone")
    routines_add.add_argument("--stop-at-confirmation", action="store_true")
    routines_add.set_defaults(handler=_cmd_routines_add)

    routines_test = _leaf(routines_sub, "test")
    routines_test.add_argument("id")
    routines_test.set_defaults(handler=_cmd_routines_test)

    routines_enable = _leaf(routines_sub, "enable")
    routines_enable.add_argument("id")
    routines_enable.set_defaults(handler=_cmd_routines_enable)

    _leaf(routines_sub, "list", help="List the routines.").set_defaults(handler=_cmd_routines_list)

    routines_show = _leaf(routines_sub, "show", help="Show one routine, its prompt included.")
    routines_show.add_argument("id")
    routines_show.set_defaults(handler=_cmd_routines_show)

    routines_edit = _leaf(routines_sub, "edit", help="Change the fields you name.")
    routines_edit.add_argument("id")
    routines_edit.add_argument("--name")
    routines_edit.add_argument("--purpose")
    edit_prompt = routines_edit.add_mutually_exclusive_group()
    edit_prompt.add_argument("--prompt")
    edit_prompt.add_argument("--prompt-file")
    edit_schedule = routines_edit.add_mutually_exclusive_group()
    edit_schedule.add_argument("--daily", help="HH:MM[,...]")
    edit_schedule.add_argument("--weekly", help="Days 1-7, Monday=1; needs --at.")
    edit_schedule.add_argument(
        "--monthly", help="Days 1-31 of the month, past its end the last day; needs --at."
    )
    routines_edit.add_argument("--at", help="HH:MM[,...], with --weekly or --monthly.")
    routines_edit.add_argument("--timezone")
    routines_edit.add_argument("--deadline-minutes", type=int)
    confirmation = routines_edit.add_mutually_exclusive_group()
    confirmation.add_argument(
        "--stop-at-confirmation", dest="on_confirmation", action="store_const", const="stop"
    )
    confirmation.add_argument(
        "--wait-at-confirmation", dest="on_confirmation", action="store_const", const="wait"
    )
    routines_edit.set_defaults(handler=_cmd_routines_edit)

    routines_pause = _leaf(routines_sub, "pause", help="Turn a routine off.")
    routines_pause.add_argument("id")
    routines_pause.set_defaults(handler=_cmd_routines_pause)

    routines_delete = _leaf(
        routines_sub, "delete", help="Delete a routine (waits for the owner's Apply)."
    )
    routines_delete.add_argument("id")
    routines_delete.set_defaults(handler=_cmd_routines_delete)

    bots_parser = sub.add_parser("bots")
    bots_sub = bots_parser.add_subparsers(dest="bots_command", required=True)

    bots_create = _leaf(bots_sub, "create")
    bots_create.add_argument("--profile", required=True)
    bots_create.add_argument("--workspace")
    bots_create.set_defaults(handler=_cmd_bots_create)

    bots_usage = _leaf(bots_sub, "usage")
    bots_usage.add_argument("--days", type=int, choices=(7, 30, 90), default=30)
    bots_usage.set_defaults(handler=_cmd_bots_usage)

    bots_trace = _leaf(bots_sub, "trace")
    bots_trace.add_argument("id")
    bots_trace.set_defaults(handler=_cmd_bots_trace)

    bots_files = _leaf(bots_sub, "files")
    bots_files.add_argument("id")
    bots_files.set_defaults(handler=_cmd_bots_files)

    bots_show = _leaf(bots_sub, "show", help="Show one Bot and the profile it runs.")
    bots_show.add_argument("id")
    bots_show.set_defaults(handler=_cmd_bots_show)

    bots_delete = _leaf(bots_sub, "delete", help="Delete a Bot (waits for the owner's Apply).")
    bots_delete.add_argument("id")
    bots_delete.set_defaults(handler=_cmd_bots_delete)

    profiles_parser = sub.add_parser("profiles", help="Read, make and change Bot profiles.")
    profiles_sub = profiles_parser.add_subparsers(dest="profiles_command", required=True)

    _leaf(profiles_sub, "list", help="List the profiles.").set_defaults(handler=_cmd_profiles_list)

    profiles_show = _leaf(profiles_sub, "show", help="Show one profile, its instructions included.")
    profiles_show.add_argument("id")
    profiles_show.set_defaults(handler=_cmd_profiles_show)

    profiles_create = _leaf(profiles_sub, "create", help="Make a profile.")
    profiles_create.add_argument("--name", required=True)
    _profile_flags(profiles_create)
    profiles_create.set_defaults(handler=_cmd_profiles_create)

    profiles_edit = _leaf(profiles_sub, "edit", help="Change the fields you name.")
    profiles_edit.add_argument("id")
    profiles_edit.add_argument("--name")
    _profile_flags(profiles_edit)
    profiles_edit.set_defaults(handler=_cmd_profiles_edit)

    dictation_parser = sub.add_parser(
        "dictation", help="Show, start or cancel the in-app dictation install."
    )
    dictation_sub = dictation_parser.add_subparsers(dest="dictation_command", required=True)

    dictation_status = _leaf(
        dictation_sub, "status", help="Show the in-app dictation install's state."
    )
    dictation_status.set_defaults(handler=_cmd_dictation_status)

    dictation_install = _leaf(
        dictation_sub, "install", help="Start installing an in-app dictation model."
    )
    dictation_install.add_argument("model")
    dictation_install.set_defaults(handler=_cmd_dictation_install)

    dictation_cancel = _leaf(dictation_sub, "cancel", help="Cancel the running dictation install.")
    dictation_cancel.set_defaults(handler=_cmd_dictation_cancel)

    issues_parser = sub.add_parser(
        "issues", help="Read a project's open GitHub issues through the owner's gh."
    )
    issues_sub = issues_parser.add_subparsers(dest="issues_command", required=True)

    issues_list = _leaf(issues_sub, "list", help="List up to 50 open issues.")
    issues_list.add_argument("--workspace", help="The project's ID (required).")
    issues_list.set_defaults(handler=_cmd_issues_list)

    issues_view = _leaf(issues_sub, "view", help="Show one issue, its text included.")
    issues_view.add_argument("number", type=int)
    issues_view.add_argument("--workspace", help="The project's ID (required).")
    issues_view.set_defaults(handler=_cmd_issues_view)

    pull = _leaf(
        sub,
        "pull",
        help="Read a project's branch pull request and its checks through the owner's gh.",
    )
    pull.add_argument("--workspace", help="The project's ID (required).")
    pull.add_argument(
        "--comments", action="store_true", help="Include its reviews and review comments."
    )
    pull.set_defaults(handler=_cmd_pull)

    project_parser = sub.add_parser("project", help="List the code projects and show one.")
    project_sub = project_parser.add_subparsers(dest="project_command", required=True)

    project_list = _leaf(project_sub, "list", help="List the projects a worktree can be made in.")
    project_list.set_defaults(handler=_cmd_project_list)

    project_show = _leaf(project_sub, "show", help="Show one project and its worktrees.")
    project_show.add_argument("project")
    project_show.set_defaults(handler=_cmd_project_show)

    project_health = _leaf(
        project_sub,
        "health",
        help="Show each worktree's changes, conflicts and commits ahead and behind.",
    )
    project_health.add_argument("project")
    project_health.set_defaults(handler=_cmd_project_health)

    project_pulls = _leaf(
        project_sub,
        "pulls",
        help="Show each worktree's pull request, its checks and whether it can merge.",
    )
    project_pulls.add_argument("project")
    project_pulls.set_defaults(handler=_cmd_project_pulls)

    project_fetch = _leaf(
        project_sub, "fetch", help="Fetch the project's base branch from its remote."
    )
    project_fetch.add_argument("project")
    project_fetch.set_defaults(handler=_cmd_project_fetch)

    worktree_parser = sub.add_parser(
        "worktree", help="Make, list, change, finish and restore worktrees."
    )
    worktree_sub = worktree_parser.add_subparsers(dest="worktree_command", required=True)

    worktree_list = _leaf(worktree_sub, "list", help="List the worktrees.")
    worktree_list.set_defaults(handler=_cmd_worktree_list)

    worktree_new = _leaf(
        worktree_sub,
        "new",
        help="Make a worktree and its scratch folder; prints both paths. done deletes both.",
    )
    worktree_new.add_argument("--project", required=True)
    worktree_new.add_argument("--name", required=True)
    worktree_new.add_argument("--from", dest="base", help="Branch or commit to start from.")
    worktree_new.add_argument("--branch", help="Branch name (default viki/<name>).")
    worktree_new.add_argument("--purpose")
    worktree_new.add_argument(
        "--card", help="The Kanban card it serves, as Kanban lists it (kanban/<card>.md)."
    )
    worktree_new.set_defaults(handler=_cmd_worktree_new)

    worktree_set = _leaf(worktree_sub, "set", help="Change a worktree's purpose or pin.")
    worktree_set.add_argument("id")
    worktree_set.add_argument("--purpose")
    pin_group = worktree_set.add_mutually_exclusive_group()
    pin_group.add_argument("--pin", action="store_true")
    pin_group.add_argument("--unpin", action="store_true")
    worktree_set.set_defaults(handler=_cmd_worktree_set)

    done_words = (
        "Finish a worktree (remove or archive it). Its scratch folder is deleted, not archived."
    )
    worktree_done = _leaf(worktree_sub, "done", help=done_words)
    worktree_done.description = done_words
    worktree_done.add_argument("id")
    worktree_done.set_defaults(handler=_cmd_worktree_done)

    worktree_restore = _leaf(worktree_sub, "restore", help="Bring an archived worktree back.")
    worktree_restore.add_argument("id")
    worktree_restore.set_defaults(handler=_cmd_worktree_restore)

    worktree_health = _leaf(
        worktree_sub,
        "health",
        help="Show one worktree's changes, conflicts and commits ahead and behind.",
    )
    worktree_health.add_argument("id")
    worktree_health.set_defaults(handler=_cmd_worktree_health)

    worktree_update = _leaf(
        worktree_sub,
        "update",
        help="Merge the base, or the branch's remote copy, into a worktree.",
    )
    worktree_update.add_argument("id")
    worktree_update.add_argument(
        "--from",
        dest="source",
        choices=("base", "remote"),
        default="base",
        help="base (default): the project's base branch; remote: this branch's remote copy.",
    )
    worktree_update.set_defaults(handler=_cmd_worktree_update)

    worktree_abort = _leaf(worktree_sub, "abort", help="Abort a worktree's stopped merge.")
    worktree_abort.add_argument("id")
    worktree_abort.set_defaults(handler=_cmd_worktree_abort)

    worktree_outside = _leaf(
        worktree_sub,
        "outside",
        help="List the worktrees of a project that VIKI Agent did not make.",
    )
    worktree_outside.add_argument("--project", required=True)
    worktree_outside.set_defaults(handler=_cmd_worktree_outside)

    worktree_adopt = _leaf(
        worktree_sub, "adopt", help="Adopt an outside worktree (waits for the owner's Apply)."
    )
    worktree_adopt.add_argument("path")
    worktree_adopt.add_argument("--project", required=True)
    worktree_adopt.add_argument("--name")
    worktree_adopt.set_defaults(handler=_cmd_worktree_adopt)

    worktree_outside_remove = _leaf(
        worktree_sub,
        "outside-remove",
        help="Remove or forget an outside worktree (waits for the owner's Apply).",
    )
    worktree_outside_remove.add_argument("path")
    worktree_outside_remove.add_argument("--project", required=True)
    worktree_outside_remove.add_argument(
        "--unlock", action="store_true", help="Also unlock it; the owner still decides."
    )
    worktree_outside_remove.set_defaults(handler=_cmd_worktree_outside_remove)

    worktree_move = _leaf(
        worktree_sub, "move", help="Move an adopted worktree into the work home (waits for Apply)."
    )
    worktree_move.add_argument("id")
    worktree_move.add_argument("--name", required=True)
    worktree_move.set_defaults(handler=_cmd_worktree_move)

    storage_parser = sub.add_parser(
        "storage", help="Show how much disk the work home's worktrees use."
    )
    storage_sub = storage_parser.add_subparsers(dest="storage_command", required=True)

    storage_show = _leaf(
        storage_sub, "show", help="Show the work home's size, budget and free space per worktree."
    )
    storage_show.set_defaults(handler=_cmd_storage_show)

    chat_parser = sub.add_parser("chat", help="Start and steer worker chats in worktrees.")
    chat_sub = chat_parser.add_subparsers(dest="chat_command", required=True)

    chat_start = _leaf(chat_sub, "start", help="Start a worker chat in a worktree this chat made.")
    chat_start.add_argument("--worktree", required=True, help="The worktree's ID.")
    chat_start.add_argument("--message", required=True, help="The worker's first message.")
    chat_start.set_defaults(handler=_cmd_chat_start)

    chat_list = _leaf(chat_sub, "list", help="List this chat's worker chats.")
    chat_list.set_defaults(handler=_cmd_chat_list)

    chat_read = _leaf(
        chat_sub,
        "read",
        help="Show one worker chat and its latest messages (a cut one is marked).",
    )
    chat_read.add_argument("id")
    chat_read.set_defaults(handler=_cmd_chat_read)

    chat_send = _leaf(chat_sub, "send", help="Send a worker chat its next message.")
    chat_send.add_argument("id")
    chat_send.add_argument("--message", required=True)
    chat_send.set_defaults(handler=_cmd_chat_send)

    chat_stop = _leaf(chat_sub, "stop", help="Stop a worker chat.")
    chat_stop.add_argument("id")
    chat_stop.set_defaults(handler=_cmd_chat_stop)

    return top


def main(
    argv: list[str],
    *,
    env: Mapping[str, str] | None = None,
    send: _Call | None = None,
    out: TextIO = sys.stdout,
    err: TextIO = sys.stderr,
) -> int:
    environment = os.environ if env is None else env
    # Names and server messages can hold what a console or pipe's code page cannot: print an
    # escape there instead of failing. UTF-8 output and `--json` (ASCII) are unchanged.
    for stream in (out, err):
        if reconfigure := getattr(stream, "reconfigure", None):  # a StringIO has none
            reconfigure(errors="backslashreplace")
    top = parser()
    try:
        args = top.parse_args(list(argv))
        if args.handler is _cmd_settings_set:
            if args.reset and args.value is not None:
                top.error("settings set takes either VALUE or --reset, not both.")
            if not args.reset and args.value is None:
                top.error("settings set needs VALUE or --reset.")
        if args.handler is _cmd_worktree_set and (
            args.purpose is None and not args.pin and not args.unpin
        ):
            top.error("worktree set needs --purpose, --pin or --unpin.")
        for handler, name, flags in (
            (_cmd_routines_edit, "routines edit", _ROUTINE_EDIT_FLAGS),
            (_cmd_profiles_edit, "profiles edit", _PROFILE_EDIT_FLAGS),
        ):
            if args.handler is handler and all(getattr(args, flag) is None for flag in flags):
                top.error(f"{name} needs at least one field to change.")
    except SystemExit as exit_signal:
        code = exit_signal.code
        return code if isinstance(code, int) else EXIT_USAGE

    as_json = bool(getattr(args, "json", False))
    handler = getattr(args, "handler", None)
    if handler is None:
        top.print_help(out)
        return EXIT_USAGE

    url_match = _URL_RE.fullmatch(environment.get("VIKI_AGENT_URL", ""))
    key = environment.get("VIKI_AGENT_KEY", "")
    if url_match is None or int(url_match.group(1)) > 65535 or not _KEY_RE.fullmatch(key):
        return _emit_error(
            as_json,
            out,
            err,
            EXIT_NO_KEY,
            "no_agent_chat",
            "This chat has no VIKI Agent connection.",
            _NO_CHAT_FIX,
        )

    base_path = f"/api/agent/{url_match.group(2)}"
    sender = send if send is not None else _default_sender(int(url_match.group(1)), key)

    def call(
        method: str, op: str, body: dict[str, Any] | None = None
    ) -> tuple[int, dict[str, Any]]:
        return sender(method, f"{base_path}/{op}", body)

    try:
        return handler(args, call, as_json, out, err)
    except _HttpFailure as failure:
        return _respond(failure.body, failure.status, as_json, out, err)
    except _CliError as cli_error:
        return _emit_error(
            as_json, out, err, EXIT_REFUSED, cli_error.code, cli_error.message, cli_error.fix
        )
    except _NoReply:
        return _emit_error(
            as_json,
            out,
            err,
            EXIT_UNREACHABLE,
            "no_reply",
            "VIKI Agent did not answer in time; the change may have been made.",
            _NO_REPLY_FIXES.get(
                (args.command, getattr(args, f"{args.command}_command", None)), _NO_REPLY_FIX
            ),
        )
    except OSError:
        return _emit_error(
            as_json,
            out,
            err,
            EXIT_UNREACHABLE,
            "unreachable",
            "VIKI Agent is not answering.",
            _UNREACHABLE_FIX,
        )


def _default_sender(port: int, key: str) -> _Call:
    def send(
        method: str, path: str, body: dict[str, Any] | None = None
    ) -> tuple[int, dict[str, Any]]:
        payload = None if body is None else json.dumps(body, ensure_ascii=True).encode("ascii")
        headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}
        if payload is not None:
            headers["Content-Type"] = "application/json"
        connection = http.client.HTTPConnection(  # noqa: TID251
            "127.0.0.1", port, timeout=CONNECT_TIMEOUT_S
        )
        try:
            connection.connect()  # a refusal or failure here: nothing was sent.
            assert connection.sock is not None
            slow = _SLOW_RE.fullmatch(f"{method} {path}") is not None
            connection.sock.settimeout(SLOW_REPLY_TIMEOUT_S if slow else REPLY_TIMEOUT_S)
            try:
                connection.request(method, path, body=payload, headers=headers)
                response = connection.getresponse()
                data = bytearray()
                while len(data) <= MAX_REPLY_BYTES:
                    chunk = response.read(MAX_REPLY_BYTES + 1 - len(data))
                    if not chunk:
                        break
                    data += chunk
                if len(data) > MAX_REPLY_BYTES:
                    raise OSError("VIKI Agent's reply was too large.")
                try:
                    parsed = json.loads(data.decode("utf-8"))
                except ValueError as error:
                    raise OSError("VIKI Agent's reply was not valid JSON.") from error
                if not isinstance(parsed, dict):
                    raise OSError("VIKI Agent's reply was not a JSON object.")
                return response.status, parsed
            except (http.client.HTTPException, OSError) as error:  # noqa: TID251
                raise _NoReply(str(error)) from error
        finally:
            connection.close()

    return send


def _print_body(body: dict[str, Any], as_json: bool, out: TextIO) -> None:
    if as_json:
        out.write(json.dumps(body, ensure_ascii=True, separators=(",", ":")))
    else:
        out.write(json.dumps(body, ensure_ascii=True, indent=2))
    out.write("\n")


def _emit_error(
    as_json: bool,
    out: TextIO,
    err: TextIO,
    exit_code: int,
    code: str,
    message: str,
    fix: str,
    extra: dict[str, Any] | None = None,
) -> int:
    if as_json:
        _print_body(
            {"error": {"code": code, "message": message, "fix": fix, **(extra or {})}}, True, out
        )
    else:
        err.write(f"error: {message}\n")
        blockers = (extra or {}).get("blockers")
        if isinstance(blockers, list):
            err.write(f"blockers: {', '.join(str(item) for item in blockers)}\n")
        fields = (extra or {}).get("fields")
        if isinstance(fields, dict):
            err.write(f"fields: {', '.join(f'{key}={value}' for key, value in fields.items())}\n")
        err.write(f"fix: {fix}\n")
    return exit_code


def _default_fix(code: str) -> str:
    return _FIX_BY_CODE.get(code, _DEFAULT_FIX)


def _seg(value: str) -> str:
    """One chat-given value as a single URL path segment; a value that cannot be encoded (a lone
    surrogate from an undecodable command-line byte) is refused before anything is sent."""
    try:
        return quote(value, safe="")
    except UnicodeEncodeError:
        raise _CliError(
            "invalid_input",
            "An argument holds a character that cannot be sent.",
            "Use the ID as VIKI Agent printed it.",
        ) from None


def _respond(
    body: dict[str, Any],
    status: int,
    as_json: bool,
    out: TextIO,
    err: TextIO,
    *,
    fix_for: Callable[[str], str | None] | None = None,
) -> int:
    """Render one server reply: a 202 holding `pending` (a held safety change) exits 3; any
    other 2xx, a 202 with `run` included (a run already under way), prints the body as usual
    and exits 0; else an error with a fix."""
    if status == 202 and isinstance(body.get("pending"), dict):
        _print_body(body, as_json, out)
        return EXIT_PENDING
    if 200 <= status < 300:
        _print_body(body, as_json, out)
        return EXIT_OK
    error = body.get("error")
    error = error if isinstance(error, dict) else {}
    code = str(error.get("code", "error"))
    message = str(error.get("message", "VIKI Agent refused the request."))
    if status == 401:
        return _emit_error(as_json, out, err, EXIT_NO_KEY, code, message, _NO_CHAT_FIX)
    fix = (fix_for(code) if fix_for is not None else None) or _default_fix(code)
    if code == "chat_ended" and error.get("ended_by") == "owner":
        fix = _OWNER_ENDED_FIX
    extra = {key: error[key] for key in ("blockers", "fields", "ended_by") if key in error}
    return _emit_error(as_json, out, err, EXIT_REFUSED, code, message, fix, extra)


def _get(call: _Call, op: str) -> dict[str, Any]:
    status, body = call("GET", op)
    if not (200 <= status < 300):
        raise _HttpFailure(status, body)
    return body


def _typed(value: str, info: object) -> bool | int | float | str:
    kind = info.get("kind") if isinstance(info, dict) else None
    if kind == "bool":
        if value in ("true", "false"):
            return value == "true"
        raise _CliError("invalid_value", f"{value!r} is not true or false.", "Use true or false.")
    if kind == "number":
        try:
            return int(value)
        except ValueError:
            pass
        try:
            return float(value)
        except ValueError:
            raise _CliError(
                "invalid_value", f"{value!r} is not a number.", "Use a number."
            ) from None
    return value


def _filtered_settings(body: dict[str, Any], key: str) -> dict[str, Any]:
    result = dict(body)
    for field in ("values", "effective", "sources", "keys"):
        section = body.get(field)
        if isinstance(section, dict):
            result[field] = {key: section[key]} if key in section else {}
    return result


def _parse_times(raw: str) -> list[str]:
    values = [item for item in raw.split(",") if item]
    if not values:
        raise _CliError("invalid_time", "No times given.", "Use HH:MM, for example 09:00.")
    for item in values:
        if not _TIME_RE.fullmatch(item):
            raise _CliError(
                "invalid_time", f"{item!r} is not an HH:MM time.", "Use 24-hour times like 09:00."
            )
    return sorted(set(values))


def _parse_days(raw: str, *, monthly: bool = False) -> list[int]:
    highest = 31 if monthly else 7
    span = "1-31" if monthly else "1-7 (Monday=1)"
    values = [item for item in raw.split(",") if item]
    if not values:
        raise _CliError("invalid_day", "No days given.", f"Use {span}, like 1,3,5.")
    days: list[int] = []
    for item in values:
        if not item.isdigit() or not 1 <= int(item) <= highest:
            raise _CliError("invalid_day", f"{item!r} is not a day {span}.", f"Use {span}.")
        days.append(int(item))
    return sorted(set(days))


def _active_workspace(status_body: dict[str, Any]) -> str:
    for workspace in status_body.get("workspaces") or []:
        if isinstance(workspace, dict) and workspace.get("active"):
            workspace_id = workspace.get("workspace_id")
            if isinstance(workspace_id, str):
                return workspace_id
    raise _CliError("no_active_workspace", "No active vault.", "Open VIKI Agent and pick a vault.")


def _profile_revision(status_body: dict[str, Any], profile_id: str) -> int:
    for profile in status_body.get("profiles") or []:
        if isinstance(profile, dict) and profile.get("profile_id") == profile_id:
            revision = profile.get("current_revision")
            if isinstance(revision, int):
                return revision
    raise _CliError(
        "unknown_profile",
        f"Unknown profile ID: {profile_id}.",
        "Check the ID with viki-agent status --json",
    )


def _find_routine(call: _Call, routine_id: str) -> dict[str, Any]:
    body = _get(call, "routines")
    for routine in body.get("routines") or []:
        if isinstance(routine, dict) and routine.get("routine_id") == routine_id:
            return routine
    raise _CliError(
        "unknown_routine",
        f"Unknown routine ID: {routine_id}.",
        "Check the ID with viki-agent status --json",
    )


def _cmd_status(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "status")
    return _respond(body, status, as_json, out, err)


def _cmd_settings_get(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    body = _get(call, "settings")
    if args.key is not None:
        keys = body.get("keys")
        keys = keys if isinstance(keys, dict) else {}
        if args.key not in keys:
            raise _CliError(
                "unknown_key",
                f"Unknown setting key: {args.key}.",
                "Run `viki-agent settings get --json` to list keys.",
            )
        body = _filtered_settings(body, args.key)
    _print_body(body, as_json, out)
    return EXIT_OK


def _cmd_settings_set(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    body = _get(call, "settings")
    keys = body.get("keys")
    keys = keys if isinstance(keys, dict) else {}
    if args.key not in keys:
        raise _CliError(
            "unknown_key",
            f"Unknown setting key: {args.key}.",
            "Run `viki-agent settings get --json` to list keys.",
        )
    value: Any = None if args.reset else _typed(args.value, keys[args.key])
    status, result = call(
        "PATCH",
        "settings",
        {
            "command_id": str(uuid.uuid4()),
            "expected_revision": body.get("revision"),
            "key": args.key,
            "value": value,
        },
    )

    def fix_for(code: str) -> str | None:
        return (
            f"Run `viki-agent settings get {args.key} --json`."
            if code == "invalid_settings"
            else None
        )

    return _respond(result, status, as_json, out, err, fix_for=fix_for)


def _read_text(path: str, code: str, limit: int | None = None) -> str:
    """A UTF-8 file's text, a byte-order mark dropped; over `limit` bytes it is refused."""
    try:
        with open(path, "rb") as handle:
            data = handle.read(-1 if limit is None else limit + 1)
    except OSError as error:
        raise _CliError(code, f"Can't read {path}.", "Check the file path.") from error
    if limit is not None and len(data) > limit:
        raise _CliError(code, f"{path} is over 64 KiB.", "Make it shorter.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise _CliError(code, f"{path} is not UTF-8 text.", "Save it as UTF-8.") from error
    return text.replace("\r\n", "\n")


def _flag_schedule(args: argparse.Namespace) -> dict[str, Any] | None:
    """The kind, times and days that --daily, --weekly or --monthly name; None when none is."""
    if args.at is not None and args.weekly is None and args.monthly is None:
        raise _CliError(
            "unexpected_at",
            "--at only applies with --weekly or --monthly.",
            "Add --weekly D[,...] or --monthly D[,...], or drop --at.",
        )
    if args.daily is not None:
        return {"kind": "daily", "times": _parse_times(args.daily), "days": []}
    if args.weekly is None and args.monthly is None:
        return None
    kind = "weekly" if args.weekly is not None else "monthly"
    if args.at is None:
        raise _CliError(
            "missing_at",
            f"--{kind} needs --at HH:MM[,...].",
            "Add --at, for example --at 09:00.",
        )
    days = _parse_days(getattr(args, kind), monthly=kind == "monthly")
    return {"kind": kind, "times": _parse_times(args.at), "days": days}


def _missing_timezone() -> _CliError:
    return _CliError(
        "missing_timezone",
        "Scheduled routines need a timezone.",
        "Add --timezone, for example --timezone Asia/Tokyo",
    )


def _manual_timezone() -> _CliError:
    return _CliError(
        "manual_timezone",
        "A manual routine has no timezone.",
        "Add --daily, --weekly or --monthly with it, or drop --timezone.",
    )


def _cmd_routines_add(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    prompt = args.prompt
    if prompt is None:
        prompt = _read_text(args.prompt_file, "prompt_file")

    repeat = _flag_schedule(args)
    if repeat is None:
        if args.timezone is not None:
            raise _manual_timezone()
        timing, timezone = {"kind": "manual", "times": [], "days": []}, None
    elif args.timezone is None:
        raise _missing_timezone()
    else:
        timing, timezone = repeat, args.timezone

    workspace_id = (
        args.workspace if args.workspace is not None else _active_workspace(_get(call, "status"))
    )

    document: dict[str, Any] = {
        "name": args.name,
        "purpose": args.purpose,
        "prompt": prompt,
        "profile_id": args.profile,
        "workspace_id": workspace_id,
        "deadline_minutes": args.deadline_minutes,
        "schedule": {
            **timing,
            "timezone": timezone,
            "start_date": None,
            "end_date": None,
            "catch_up": "skip",
        },
    }
    if args.stop_at_confirmation:
        document["on_confirmation"] = "stop"

    status, body = call("POST", "routines", {"command_id": str(uuid.uuid4()), "document": document})
    return _respond(body, status, as_json, out, err)


def _cmd_routines_test(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    routine = _find_routine(call, args.id)
    status, body = call(
        "POST",
        f"routines/{_seg(args.id)}/run",
        {"command_id": str(uuid.uuid4()), "expected_revision": routine["current_revision"]},
    )

    def fix_for(code: str) -> str | None:
        # The real refusal for an attempt already open (tasks.py's `occupancy`); `enable` can
        # never answer this code, only `run`.
        if code == "run_active":
            return _WAIT_FIX
        if code == "profile_not_allowed":
            # This chat added it, so the profile has changed since.
            return (
                "This routine's profile now has MCP servers or a permission mode that skips "
                "asking (Accept edits or Auto), and no Bot in its vault. Ask the owner to run "
                "it from Routines."
            )
        return None

    return _respond(body, status, as_json, out, err, fix_for=fix_for)


def _cmd_routines_enable(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    routine = _find_routine(call, args.id)
    if routine.get("running"):
        raise _CliError("test_running", "The test run has not finished yet.", _WAIT_FIX)
    status, body = call(
        "POST",
        f"routines/{_seg(args.id)}/enable",
        {"command_id": str(uuid.uuid4()), "expected_state_revision": routine["state_revision"]},
    )

    def fix_for(code: str) -> str | None:
        if code == "invalid_transition":
            return "Test it first: viki-agent routines test ID"
        if code == "not_ready":
            return (
                "Change what the blockers name in VIKI Agent (for example a profile's "
                "permission mode or the vault), then try again."
            )
        return None

    return _respond(body, status, as_json, out, err, fix_for=fix_for)


def _cmd_bots_create(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status_body = _get(call, "status")
    profile_revision = _profile_revision(status_body, args.profile)
    workspace_id = args.workspace if args.workspace is not None else _active_workspace(status_body)
    status, body = call(
        "POST",
        "bots",
        {
            "bot_id": str(uuid.uuid4()),
            "profile_id": args.profile,
            "expected_profile_revision": profile_revision,
            "workspace_id": workspace_id,
        },
    )

    def fix_for(code: str) -> str | None:
        return (
            "A Bot already exists for that profile and vault; check `viki-agent status --json`."
            if code == "conflict"
            else None
        )

    return _respond(body, status, as_json, out, err, fix_for=fix_for)


def _refusal_fix(**overrides: str) -> Callable[[str], str | None]:
    return overrides.get


_ROUTINE_FIX = _refusal_fix(
    not_found="Check the ID with viki-agent routines list.",
    too_long_to_review="Too long to review on the card; ask the owner to change it in Routines.",
)
_BOT_FIX = _refusal_fix(not_found="Check the ID with viki-agent status --json")
_PROFILE_FIX = _refusal_fix(
    not_found="Check the ID with viki-agent profiles list.",
    too_long_to_review="Too long for the review card; ask the owner to change it in Bot settings.",
)


def _read(call: _Call, op: str, key: str, fix_for: Callable[[str], str | None]) -> dict[str, Any]:
    """The `key` object of a preparatory GET; a refusal is rendered with `fix_for`'s fix."""
    status, body = call("GET", op)
    found = body.get(key)
    if 200 <= status < 300 and isinstance(found, dict):
        return found
    if 200 <= status < 300:
        raise _CliError("unavailable", f"VIKI Agent did not return this {key}.", _DEFAULT_FIX)
    error = body.get("error")
    error = error if isinstance(error, dict) else {}
    code = str(error.get("code", "error"))
    fix = fix_for(code)
    if status == 401 or fix is None:
        raise _HttpFailure(status, body)
    message = str(error.get("message", "VIKI Agent refused the request."))
    raise _CliError(code, message, fix)


def _cmd_routines_list(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "routines")
    return _respond(body, status, as_json, out, err)


def _cmd_routines_show(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"routines/{_seg(args.id)}")
    return _respond(body, status, as_json, out, err, fix_for=_ROUTINE_FIX)


def _edited_schedule(args: argparse.Namespace, stored: dict[str, Any]) -> dict[str, Any] | None:
    """The stored schedule with the given flags applied, or None when no flag touches it. The
    start and end dates stay, and so does the timezone unless --timezone names another."""
    repeat = _flag_schedule(args)
    if repeat is None and args.timezone is None:
        return None
    schedule = dict(stored)
    if repeat is not None:
        schedule.update(repeat)
    elif schedule.get("kind") == "manual":
        raise _manual_timezone()
    if args.timezone is not None:
        schedule["timezone"] = args.timezone
    if schedule.get("timezone") is None:
        raise _missing_timezone()
    return schedule


def _cmd_routines_edit(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    prompt = args.prompt
    if args.prompt_file is not None:
        prompt = _read_text(args.prompt_file, "prompt_file")
    operation = f"routines/{_seg(args.id)}"
    routine = _read(call, operation, "routine", _ROUTINE_FIX)
    document = routine.get("document")
    if not isinstance(document, dict) or not isinstance(document.get("schedule"), dict):
        raise _CliError("unavailable", "VIKI Agent did not return this routine.", _DEFAULT_FIX)
    wanted = {
        "name": args.name,
        "purpose": args.purpose,
        "prompt": prompt,
        "schedule": _edited_schedule(args, document["schedule"]),
        "deadline_minutes": args.deadline_minutes,
        "on_confirmation": args.on_confirmation,
    }
    # A document that waits at a confirmation leaves the key out.
    stored = {"on_confirmation": "wait", **document}
    changes = {
        key: value
        for key, value in wanted.items()
        if value is not None and value != stored.get(key)
    }
    if not changes:
        _print_body({"routine": routine}, as_json, out)
        return EXIT_OK
    status, body = call(
        "PATCH",
        operation,
        {
            "command_id": str(uuid.uuid4()),
            "expected_revision": routine.get("current_revision"),
            "changes": changes,
        },
    )
    return _respond(body, status, as_json, out, err, fix_for=_ROUTINE_FIX)


def _routine_state_change(
    args: argparse.Namespace,
    call: _Call,
    as_json: bool,
    out: TextIO,
    err: TextIO,
    action: str,
    fix_for: Callable[[str], str | None],
) -> int:
    operation = f"routines/{_seg(args.id)}"
    routine = _read(call, operation, "routine", _ROUTINE_FIX)
    status, body = call(
        "POST",
        f"{operation}/{action}",
        {
            "command_id": str(uuid.uuid4()),
            "expected_state_revision": routine.get("state_revision"),
        },
    )
    return _respond(body, status, as_json, out, err, fix_for=fix_for)


def _cmd_routines_pause(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    def fix_for(code: str) -> str | None:
        if code == "invalid_transition":
            return "It isn't on, so there is nothing to pause."
        return _ROUTINE_FIX(code)

    return _routine_state_change(args, call, as_json, out, err, "pause", fix_for)


def _cmd_routines_delete(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    return _routine_state_change(args, call, as_json, out, err, "archive", _ROUTINE_FIX)


def _cmd_bots_show(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"bots/{_seg(args.id)}")
    return _respond(body, status, as_json, out, err, fix_for=_BOT_FIX)


def _cmd_bots_delete(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    operation = f"bots/{_seg(args.id)}"
    bot = _read(call, operation, "bot", _BOT_FIX)
    status, body = call(
        "POST", f"{operation}/delete", {"expected_state_revision": bot.get("state_revision")}
    )
    return _respond(body, status, as_json, out, err, fix_for=_BOT_FIX)


def _cmd_profiles_list(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "profiles")
    return _respond(body, status, as_json, out, err)


def _cmd_profiles_show(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"profiles/{_seg(args.id)}")
    return _respond(body, status, as_json, out, err, fix_for=_PROFILE_FIX)


def _profile_changes(args: argparse.Namespace) -> dict[str, Any]:
    """The `changes` the given flags name: the server checks the values."""
    changes: dict[str, Any] = {
        key: getattr(args, key)
        for key in ("name", "purpose", "instructions", "accent", "shape", "effort")
        if getattr(args, key) is not None
    }
    if args.instructions_file is not None:
        changes["instructions"] = _read_text(
            args.instructions_file, "instructions_file", MAX_FILE_BYTES
        )
    instructions = changes.get("instructions", "")
    if len(instructions.encode("utf-8", "replace")) > MAX_FILE_BYTES:
        raise _CliError("instructions_too_long", "Instructions are over 64 KiB.", "Shorten them.")
    if args.model is not None:
        changes["model"] = None if args.model == "default" else args.model
    if args.permission_mode is not None:
        mode = args.permission_mode
        changes["permission_mode"] = None if mode == "inherit" else mode
    if args.mcp_file is not None:
        changes["mcp"] = _read_text(args.mcp_file, "mcp_file", MAX_FILE_BYTES)
    elif args.no_mcp:
        changes["mcp"] = None
    return changes


def _profile_fix(body: dict[str, Any]) -> Callable[[str], str | None]:
    """An MCP server that holds a key is refused as a bad document; name the real fix."""
    error = body.get("error")
    fields = error.get("fields") if isinstance(error, dict) else None
    needs_key = isinstance(fields, dict) and "needs_key" in fields.values()

    def fix_for(code: str) -> str | None:
        if needs_key and code == "invalid_document":
            return _FIX_BY_CODE["needs_key"]
        return _PROFILE_FIX(code)

    return fix_for


def _cmd_profiles_create(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    changes = _profile_changes(args)
    status, body = call("POST", "profiles", {"command_id": str(uuid.uuid4()), "changes": changes})
    return _respond(body, status, as_json, out, err, fix_for=_profile_fix(body))


def _cmd_profiles_edit(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    changes = _profile_changes(args)
    operation = f"profiles/{_seg(args.id)}"
    profile = _read(call, operation, "profile", _PROFILE_FIX)
    if profile.get("archived"):
        raise _CliError(
            "profile_archived", "That profile is archived.", _FIX_BY_CODE["profile_archived"]
        )
    status, body = call(
        "PATCH",
        operation,
        {
            "command_id": str(uuid.uuid4()),
            "expected_revision": profile.get("current_revision"),
            "changes": changes,
        },
    )
    error = body.get("error")
    if status == 400 and isinstance(error, dict) and error.get("code") == "unchanged":
        _print_body({"profile": profile}, as_json, out)
        return EXIT_OK
    return _respond(body, status, as_json, out, err, fix_for=_profile_fix(body))


def _cmd_bots_usage(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"usage/{args.days}")
    return _respond(body, status, as_json, out, err)


def _cmd_bots_trace(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"usage/sessions/{_seg(args.id)}")
    return _respond(body, status, as_json, out, err)


def _cmd_bots_files(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"bots/{_seg(args.id)}/files")
    return _respond(body, status, as_json, out, err)


def _cmd_dictation_status(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "dictation")
    return _respond(body, status, as_json, out, err)


def _cmd_dictation_install(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", "dictation/install", {"model": args.model})

    def fix_for(code: str) -> str | None:
        if code == "dictation_busy":
            return (
                "Another dictation download is running; check `viki-agent dictation status --json`."
            )
        if code == "invalid_input":
            return "Use small-q8_0, or large-v3-turbo-q8_0 for Japanese."
        return None

    return _respond(body, status, as_json, out, err, fix_for=fix_for)


def _cmd_dictation_cancel(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", "dictation/cancel")
    return _respond(body, status, as_json, out, err)


def _project_id(args: argparse.Namespace) -> str:
    """The project id `issues` and `pull` read; the active vault is never one."""
    if args.workspace is None:
        raise _CliError(
            "workspace_required",
            "This command needs --workspace with a project's ID.",
            "Run viki-agent project list for the project's ID, then pass it as --workspace.",
        )
    return str(args.workspace)


def _cmd_issues_list(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"issues/{_seg(_project_id(args))}")
    return _respond(body, status, as_json, out, err)


def _cmd_issues_view(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    if args.number < 1:
        raise _CliError(
            "invalid_number", "An issue number is 1 or more.", "Use the issue's number."
        )
    status, body = call("GET", f"issues/{_seg(_project_id(args))}/{args.number}")
    return _respond(body, status, as_json, out, err)


def _cmd_pull(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    operation = f"pull/{_seg(_project_id(args))}" + ("/comments" if args.comments else "")
    status, body = call("GET", operation)
    return _respond(body, status, as_json, out, err)


def _tree_fix(code: str) -> str | None:
    if code == "unknown_workspace":
        return "Check the project name with viki-agent project list."
    if code == "unknown_worktree":
        return "Check the ID with viki-agent worktree list."
    return None


def _pulls_fix(code: str) -> str | None:
    return _tree_fix(code) or _PULLS_FIX.get(code)


def _sync_fix(code: str) -> str | None:
    return _tree_fix(code) or _SYNC_FIX.get(code)


def _cmd_project_list(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "projects")
    return _respond(body, status, as_json, out, err)


def _cmd_project_show(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"projects/{_seg(args.project)}")
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_chat_start(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", "chats", {"worktree": args.worktree, "message": args.message})
    return _respond(body, status, as_json, out, err)


def _cmd_chat_list(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "chats")
    return _respond(body, status, as_json, out, err)


def _cmd_chat_read(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"chats/{_seg(args.id)}")
    return _respond(body, status, as_json, out, err)


def _cmd_chat_send(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", f"chats/{_seg(args.id)}/send", {"message": args.message})
    return _respond(body, status, as_json, out, err)


def _cmd_chat_stop(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", f"chats/{_seg(args.id)}/stop")
    return _respond(body, status, as_json, out, err)


def _cmd_worktree_list(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "worktrees")
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_new(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    document = {
        "project": args.project,
        "name": args.name,
        "from": args.base,
        "branch": args.branch,
        "purpose": args.purpose,
        "card": args.card,
    }
    status, body = call("POST", "worktrees", document)
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_set(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    pinned = True if args.pin else False if args.unpin else None
    status, body = call(
        "POST", f"worktrees/{_seg(args.id)}/set", {"purpose": args.purpose, "pinned": pinned}
    )
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_done(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", f"worktrees/{_seg(args.id)}/done")
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_restore(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", f"worktrees/{_seg(args.id)}/restore")
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_outside(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"projects/{_seg(args.project)}/outside")
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_adopt(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    document = {"project": args.project, "path": args.path, "name": args.name}
    status, body = call("POST", "worktrees/adopt", document)
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_outside_remove(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    document = {"project": args.project, "path": args.path, "unlock": args.unlock}
    status, body = call("POST", "worktrees/outside-remove", document)
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _cmd_worktree_move(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", f"worktrees/{_seg(args.id)}/move", {"name": args.name})
    return _respond(body, status, as_json, out, err, fix_for=_tree_fix)


def _size(value: object) -> str:
    """`value` bytes in the largest binary unit that keeps it under 1024 ("—" when unknown)."""
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        return "—"
    amount = float(value)
    for unit in ("B", "KB", "MB", "GB"):
        if amount < 1024:
            return f"{int(amount)} B" if unit == "B" else f"{amount:.1f} {unit}"
        amount /= 1024
    return f"{amount:.1f} TB"


def _cmd_storage_show(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", "storage")
    if as_json or not (200 <= status < 300):
        return _respond(body, status, as_json, out, err)
    home = body.get("work_home")
    home = home if isinstance(home, dict) else {}
    trees = body.get("worktrees")
    trees = trees if isinstance(trees, list) else []
    # The reply names no path; the worktree list gives each tree's project and name.
    listed, listing = call("GET", "worktrees")
    rows = listing.get("worktrees") if 200 <= listed < 300 else None
    names = {
        row.get("worktree_id"): f"{row.get('project')} › {row.get('name')}"
        for row in rows or []
        if isinstance(row, dict)
    }
    total = _size(home.get("bytes"))
    if home.get("bytes") is not None and home.get("complete") is False:
        total = f"at least {total}"
    budget = home.get("budget_bytes")
    lines = [
        f"Work home: {total}"
        + (f" of {_size(budget)} budget" if budget is not None else "")
        + (" (over budget)" if home.get("over_budget") else "")
        + f", {_size(home.get('free_bytes'))} free"
    ]
    if body.get("measuring"):
        lines.append("Still measuring; run it again in a minute.")
    for row in trees:
        if not isinstance(row, dict) or not row.get("in_home"):
            continue
        name = names.get(row.get("worktree_id")) or str(row.get("worktree_id"))
        size, scratch = _size(row.get("tree_bytes")), _size(row.get("scratch_bytes"))
        lines.append(f"{name}  {size}  scratch {scratch}")
    out.write("\n".join(lines) + "\n")
    return EXIT_OK


def _cmd_project_health(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"projects/{_seg(args.project)}/health")
    return _respond(body, status, as_json, out, err, fix_for=_sync_fix)


def _cmd_project_pulls(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"projects/{_seg(args.project)}/pulls")
    return _respond(body, status, as_json, out, err, fix_for=_pulls_fix)


def _cmd_project_fetch(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("POST", f"projects/{_seg(args.project)}/fetch")
    return _respond(body, status, as_json, out, err, fix_for=_sync_fix)


def _cmd_worktree_health(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body = call("GET", f"worktrees/{_seg(args.id)}/health")
    return _respond(body, status, as_json, out, err, fix_for=_sync_fix)


def _head(call: _Call, worktree_id: str) -> tuple[int, dict[str, Any], str | None]:
    """The worktree's head as its health reads it now, which an update or an abort names, as
    the window does; on a refused read, its status and body and no head."""
    status, body = call("GET", f"worktrees/{_seg(worktree_id)}/health")
    if not (200 <= status < 300):
        return status, body, None
    rows = body.get("worktrees")
    row = rows[0] if isinstance(rows, list) and len(rows) == 1 else None
    if not isinstance(row, dict):
        raise _CliError(
            "unavailable", "VIKI Agent did not return this worktree's Git state.", _DEFAULT_FIX
        )
    error = row.get("error")
    if isinstance(error, str):
        raise _CliError(
            error,
            "VIKI Agent can't read this worktree's Git state just now.",
            _sync_fix(error) or _DEFAULT_FIX,
        )
    head = row.get("head_oid")
    if not isinstance(head, str):
        raise _CliError(
            "unavailable", "VIKI Agent did not return this worktree's head.", _DEFAULT_FIX
        )
    return status, body, head


def _cmd_worktree_update(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body, head = _head(call, args.id)
    if head is not None:
        update = {"source": args.source, "head_oid": head}
        status, body = call("POST", f"worktrees/{_seg(args.id)}/update", update)
    return _respond(body, status, as_json, out, err, fix_for=_sync_fix)


def _cmd_worktree_abort(
    args: argparse.Namespace, call: _Call, as_json: bool, out: TextIO, err: TextIO
) -> int:
    status, body, head = _head(call, args.id)
    if head is not None:
        status, body = call("POST", f"worktrees/{_seg(args.id)}/abort", {"head_oid": head})
    return _respond(body, status, as_json, out, err, fix_for=_sync_fix)
