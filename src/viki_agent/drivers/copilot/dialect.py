"""How GitHub Copilot speaks the protocol.

Beside the protocol's own frames it sends its session events to a client that asks for them. They
say more: the real name of a tool, which agent calls it, and when a reply and its background work
are over. Measured with 1.0.129; `scripts/acp_trial.py` measures another version.
"""

from __future__ import annotations

import json
import re
import sys
import uuid
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, Any, ClassVar, Literal, NamedTuple

from viki_agent.drivers.acp.dialect import STOPPED, AcpAgent, Dialect, Launch
from viki_agent.drivers.acp.signals import (
    Allowed,
    Began,
    Call,
    Ended,
    Heard,
    Object,
    Running,
    Said,
    Signal,
)
from viki_agent.drivers.acp.updates import count, items, obj, text
from viki_agent.drivers.copilot.record import COPILOT
from viki_agent.drivers.kit.gate import Step, StepKind
from viki_agent.events import (
    Compacted,
    ContextUpdated,
    Error,
    RateLimit,
    SubagentDone,
    SubagentStarted,
    TurnStatus,
    Usage,
)

if TYPE_CHECKING:
    from viki_agent.drivers.acp.rehearsal import TrialSpec

MSG_ASKS = "VIKI Agent asked the owner."
MSG_NO_WORKFLOWS = (
    "VIKI Agent does not run workflows. Use your other tools, or start subagents with the task "
    "tool."
)

MSG_FAILED = "GitHub Copilot couldn't finish this reply. Try again, or choose another model."
# By Copilot's own word for what went wrong.
_FAILED = {
    "authorization": "GitHub refused this for your account. Check your Copilot plan, then try "
    "again.",
    "policy": "Your GitHub Copilot plan or your organization doesn't allow this. Choose another "
    "model, or ask whoever manages the plan.",
    "capacity": "GitHub Copilot is busy right now. Try again in a moment, or choose another model.",
    "context_limit": "This chat is too long for its model. Choose a model that takes more, or "
    "start a new chat.",
}
_OWN = "github.com/copilot"
_EVENT = f"{_OWN}/sessionEvent"
_EVENTS = (
    "assistant.idle",
    "assistant.turn_start",
    "assistant.usage",
    "permission.completed",
    "session.compaction_complete",
    "session.error",
    "session.idle",
    "session.usage_info",
    "subagent.completed",
    "subagent.failed",
    "subagent.started",
    "tool.execution_complete",
    "tool.execution_start",
    "user.message",
)
_AGENT_MODE = "https://agentclientprotocol.com/protocol/session-modes#agent"
# What Copilot itself adds to a reply comes without the id that the model's words have. These two
# say what the chat shows in its own way, and what nobody can do anything about here.
_NOTICE = re.compile(r"\s*(?:Info: |Warning: \d+ of \d+ skills )")
_SESSION = re.compile(r"[\w-]+")
_PATCHED = re.compile(r"^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$", re.MULTILINE)
_LEADS_OUT = re.compile(r"[~/\\]|[A-Za-z]:|.*\.\.", re.DOTALL)
# What a tool that reads or edits is told. Copilot takes more names than it shows the model, so a
# call with any other is one of which nobody here can say what it touches.
_PLACES = frozenset({"path", "paths"})
# What a command is told besides its text that changes neither what runs nor where.
_NO_CHANGE = frozenset({"command", "description", "detach", "initial_wait", "mode", "shellId"})
_NO_PLACES = frozenset(
    {
        "-A",
        "-B",
        "-C",
        "-i",
        "-n",
        "command",
        "file_text",
        "forceReadLargeFiles",
        "glob",
        "head_limit",
        "insert_line",
        "multiline",
        "new_str",
        "old_str",
        "output_mode",
        "pattern",
        "type",
        "view_range",
    }
)


class _Tool(NamedTuple):
    kind: StepKind
    label: str  # the window's name for it, empty for no row
    about: str = ""  # the argument that says in one line what it is for


# A tool that is not here always asks.
_TOOLS: Mapping[str, _Tool] = {
    "bash": _Tool("command", "Shell"),
    "powershell": _Tool("command", "Shell"),
    "view": _Tool("read", "Read", "path"),
    "glob": _Tool("read", "Search", "pattern"),
    "grep": _Tool("read", "Search", "pattern"),
    "rg": _Tool("read", "Search", "pattern"),
    "create": _Tool("edit", "Write", "path"),
    "edit": _Tool("edit", "Edit", "path"),
    "apply_patch": _Tool("edit", "Edit"),
    "str_replace_editor": _Tool("edit", "Edit", "path"),
    "web_fetch": _Tool("web", "WebFetch", "url"),
    "web_search": _Tool("web", "WebSearch", "query"),
    "lexical_code_search": _Tool("web", "WebSearch", "query"),
    "semantic_code_search": _Tool("web", "WebSearch", "query"),
    "ask_user": _Tool("question", "AskUserQuestion", "message"),
    "skill": _Tool("own", "Skill", "skill"),
    # The rest is between Copilot and its helpers, its running commands and its own notes on this
    # chat. A helper has a row of its own, and each of its steps asks.
    **dict.fromkeys(
        (
            "list_agents",
            "list_bash",
            "list_powershell",
            "read_agent",
            "read_bash",
            "read_memories",
            "read_powershell",
            "report_intent",
            "sql",
            "stop_bash",
            "stop_powershell",
            "task",
            "tool_search_tool",
            "write_agent",
        ),
        _Tool("own", ""),
    ),
}

COPILOT_AGENT = AcpAgent(
    record=COPILOT,
    oldest=(1, 0, 127),  # since then a hook can make every command ask
    arguments=(
        "--acp",
        "--no-auto-update",
        "--disable-builtin-mcps",
        "--disallow-temp-dir",
        "--disable-client-telemetry",
    ),
    sign_in=("login", "--web-flow"),
    variables=("COPILOT_", "GH_TOKEN", "GITHUB_TOKEN"),
    shared_variables=frozenset({"COPILOT_GH_HOST"}),
    runs_from_projects=(".github/hooks/*.json",),
    unwanted_settings=("hooks/*.json",),
    refused_commands=frozenset(
        {
            "add-dir",
            "allow-all",
            "autopilot",
            "cd",
            "config",
            "cwd",
            "experimental",
            "extensions",
            "login",
            "logout",
            "mcp",
            "model",
            "permissions",
            "plugin",
            "remote",
            "remove-dir",
            "reset-allowed-tools",
            "sandbox",
            "settings",
            "share",
            "yolo",
        }
    ),
    refused_tools={
        "dynamic_workflows_manage": MSG_NO_WORKFLOWS,
        "run_dynamic_workflow": MSG_NO_WORKFLOWS,
    },
)


class CopilotDialect(Dialect):
    agent: ClassVar[AcpAgent] = COPILOT_AGENT
    says_heard: ClassVar[bool] = True

    def __init__(self, launch: Launch) -> None:
        super().__init__(launch)
        self._asked = False  # the newest prompt has no answer yet
        self._spent = Usage()  # by the newest reply and its helpers
        self._idle = False  # that reply is over
        self._quiet = False  # and so is all its work, which was said before the prompt's answer
        # The running subagents, each with the id of its row and the name there.
        self._helpers: dict[str, tuple[str, str]] = {}

    # How it starts.

    @classmethod
    def rehearsal(cls, address: str) -> TrialSpec:
        from viki_agent.drivers.acp.rehearsal import TrialSpec

        def command(path: Path, *, small: bool = False) -> tuple[str, Object]:
            # Only the trial's fixed, plain filenames go into a shell command.
            if sys.platform == "win32":
                tool = "powershell"
                action = "New-Item -ItemType File" if small else "Set-Content -Value trial -Path"
            else:
                tool = "bash"
                action = "touch" if small else "echo trial >"
            return tool, {"command": f"{action} {path.name}", "description": "Trial step"}

        def review(first: Object, allow: bool) -> str | None:
            if "You judge one proposed developer-tool action" not in json.dumps(first):
                return None
            return "ALLOW: trial decision" if allow else "DENY: trial decision"

        return TrialSpec(
            arguments=(*cls.agent.arguments, "--no-auto-login"),
            environment={
                "COPILOT_DISABLE_KEYTAR": "1",
                "COPILOT_PROVIDER_BASE_URL": address + "/v1",
                "COPILOT_PROVIDER_API_KEY": "trial",
                "COPILOT_MODEL": "trial-model",
            },
            wire="chat",
            write=lambda path: ("create", {"path": str(path), "file_text": "trial\n"}),
            read=lambda path: ("view", {"path": str(path)}),
            command=command,
            small=lambda path: command(path, small=True),
            review=review,
        )

    def environment(self) -> dict[str, str]:
        return {
            "COPILOT_HOME": str(self.launch.home),
            "COPILOT_CUSTOM_INSTRUCTIONS_DIRS": str(self.launch.own / "instructions"),
        }

    def settings_files(self, hook: list[str]) -> dict[str, str]:
        program, *arguments = hook
        entry = {"type": "command", "exec": program, "args": arguments, "timeoutSec": 10}
        hooks = {"version": 1, "hooks": {"preToolUse": [entry]}}
        return {
            "hooks/viki-agent.json": json.dumps(hooks, indent=2) + "\n",
            "settings.json": "{}\n",
        }

    def own_files(self) -> dict[str, str]:
        guidance = f'---\napplyTo: "**"\n---\n{self.launch.guidance}\n'
        return {"instructions/viki-agent.instructions.md": guidance}

    def workspace(self, session: str) -> Path | None:
        if _SESSION.fullmatch(session) is None:
            return None  # no name of a folder there
        return self.launch.home / "session-state" / session

    def capabilities(self) -> Object:
        own = {"interactive": True, "events": list(_EVENTS)}
        return {**super().capabilities(), "_meta": {_OWN: own}}

    def settings(self) -> list[tuple[str, str]]:
        reviewed = "auto" if self.launch.reach == "auto" else "off"
        return [("mode", _AGENT_MODE), ("allow_all", reviewed)]

    # What its frames mean.

    def speaker(self, params: Object) -> str:
        mark = obj(obj(params.get("update")).get("_meta")).get(_OWN)
        return text(obj(mark).get("agentId"))

    def read(self, method: str, params: Object) -> Iterable[Signal]:
        if method == _EVENT:
            yield from self._event(text(params.get("type")), params)
            return
        for signal in super().read(method, params):
            if isinstance(signal, ContextUpdated):
                continue  # it counts a subagent's too, and the event says whose
            if isinstance(signal, Said) and not signal.message and _NOTICE.match(signal.text):
                continue
            yield signal

    def _event(self, kind: str, params: Object) -> Iterable[Signal]:
        about, helper = obj(params.get("data")), text(params.get("agentId"))
        match kind:
            case "tool.execution_start":
                if called := self.calls.update(**_begun(about), agent=helper):
                    yield called
            case "tool.execution_complete":
                call_id = text(about.get("toolCallId"))
                if called := self.calls.update(**_finished(about, self.calls.find(call_id))):
                    yield called
            case "permission.completed":
                result = text(obj(about.get("result")).get("kind"))
                by_person = about.get("decisionSource") == "human_response"
                if self.launch.reach == "auto" and result.startswith("approved") and not by_person:
                    yield Allowed(text(about.get("toolCallId")))
            case "subagent.started" | "subagent.completed" | "subagent.failed":
                yield from self._helper(kind, about, helper)
            case "assistant.usage":
                self._spend(about)
            case _ if helper:
                pass  # the rest counts for the chat's own agent alone
            case "user.message":
                yield Heard()
            case "assistant.turn_start":
                self._quiet = False
                if self._idle:
                    self._idle, self._spent = False, Usage()
                yield Began()
            case "assistant.idle":
                self._idle = True
                status: TurnStatus = "cancelled" if about.get("aborted") is True else "success"
                yield Ended(status=status, usage=self._spent, unsure=True)
            case "session.idle":
                if self._asked:
                    self._quiet = True  # the prompt's answer comes now, with the tokens
                else:
                    yield Running(0)
            case "session.usage_info":
                if limit := count(about.get("tokenLimit")):
                    used = count(about.get("currentTokens"))
                    yield ContextUpdated(context_percent=min(100, 100 * used // limit))
            case "session.compaction_complete" if about.get("success") is True:
                yield Compacted(trigger="auto", pre_tokens=count(about.get("preCompactionTokens")))
            case "session.error":
                yield from _failure(about)

    def _helper(self, kind: str, about: Object, helper: str) -> Iterable[Signal]:
        if kind == "subagent.started":
            row, name = str(uuid.uuid4()), text(about.get("agentName"))
            self._helpers[helper] = row, name
            yield SubagentStarted(
                block_id=row,
                agent=name,
                model=text(about.get("model")) or "inherit",
                description=text(about.get("agentDescription")),
            )
        elif known := self._helpers.pop(helper, None):
            yield SubagentDone(
                block_id=known[0],
                status="completed" if kind == "subagent.completed" else "failed",
                tool_uses=count(about.get("totalToolCalls")),
                total_tokens=count(about.get("totalTokens")),
                duration_ms=count(about.get("durationMs")),
            )

    def prompted(self) -> None:
        self._asked, self._quiet = True, False

    def answered(self, result: Object) -> Iterable[Signal]:
        self._asked = False
        stopped = result.get("stopReason") in STOPPED
        # The answer's own count is for the whole session.
        yield Ended(status="cancelled" if stopped else "success", usage=self._spent)
        if not stopped or self._quiet:  # a Stop can leave background work, until `session.idle`
            yield Running(0)

    def _spend(self, about: Object) -> None:
        read, kept = count(about.get("cacheReadTokens")), count(about.get("cacheWriteTokens"))
        fresh = max(0, count(about.get("inputTokens")) - read - kept)  # it holds the other two
        self._spent = Usage(
            input_tokens=self._spent.input_tokens + fresh,
            output_tokens=self._spent.output_tokens + count(about.get("outputTokens")),
            cache_read_tokens=self._spent.cache_read_tokens + read,
            cache_creation_tokens=self._spent.cache_creation_tokens + kept,
        )

    def joining(self, session: str, content: list[Object]) -> tuple[str, Object] | None:
        return "_session/steering", {"sessionId": session, "prompt": content}

    def joined(self, result: Object) -> bool:
        return result.get("outcome") == "injected"

    # What it wants to do.

    def step(self, call: Call) -> Step:
        given = call.input
        tool = _TOOLS.get(call.tool)
        if tool is None:
            served = call.tool.startswith("mcp__")
            tool = _Tool("server" if served else "other", call.tool or call.title)
        elif call.tool == "str_replace_editor" and given.get("command") == "view":
            tool = _TOOLS["view"]
        places = tool.kind in ("read", "edit")
        paths, unknown = _places(call) if places else ((), ())
        detail = text(given.get(tool.about))
        if given and (tool.kind in ("server", "other") or (places and (unknown or not paths))):
            detail = json.dumps(given, ensure_ascii=False)  # the user decides on all of it
        if tool.kind == "command" and (more := {k: given[k] for k in given if k not in _NO_CHANGE}):
            unknown, detail = tuple(_words(more)), json.dumps(more, ensure_ascii=False)
        return Step(
            id=call.id,
            kind=tool.kind,
            tool=call.tool,
            label=tool.label,
            detail=detail,
            paths=paths,
            unknown=unknown,
            command=text(given.get("command")) if tool.kind == "command" else "",
            change=_change(given) if tool.kind == "edit" else "",
            agent=self._helpers.get(call.agent, ("", ""))[1] or call.agent,
        )

    def hooked(self, told: Object) -> Call:
        return Call(
            id=text(told.get("toolCallId")),
            tool=text(told.get("toolName")),
            input=_arguments(told.get("toolArgs")),
            agent=text(told.get("agentId")),
        )

    def hook_answer(self, verdict: Literal["ask", "no", "pass"], reason: str = "") -> Object:
        if verdict == "pass":
            return {}
        decision = "ask" if verdict == "ask" else "deny"
        return {"permissionDecision": decision, "permissionDecisionReason": reason or MSG_ASKS}


def _begun(about: Object) -> dict[str, Any]:
    tool, server = text(about.get("toolName")), text(about.get("mcpServerName"))
    if server:
        tool = f"mcp__{server}__{text(about.get('mcpToolName')) or tool}"
    return {
        "call_id": text(about.get("toolCallId")),
        "tool": tool,
        "input": _arguments(about.get("arguments")),
        "sure": True,
    }


def _finished(about: Object, call: Call | None) -> dict[str, Any]:
    result, error = obj(about.get("result")), obj(about.get("error"))
    done: dict[str, Any] = {
        "call_id": text(about.get("toolCallId")),
        "state": "done" if about.get("success") is True else "failed",
        "output": text(result.get("content")) or text(error.get("message")),
    }
    tool = None if call is None else _TOOLS.get(call.tool)
    if tool is not None and tool.kind == "edit":
        done["change"] = text(result.get("detailedContent")).strip()  # a diff
    for part in map(obj, items(result.get("contents"))):
        if part.get("type") == "shell_exit" and type(part.get("exitCode")) is int:
            done["exit_code"] = part["exitCode"]
    return done


def _arguments(value: object) -> Object:
    """A tool's arguments. One that takes plain text, such as a patch, has no names for them."""
    if isinstance(value, str):
        try:
            read = json.loads(value)
        except ValueError, RecursionError:
            read = None
        return read if isinstance(read, dict) else {"input": value}
    return obj(value)


def _places(call: Call) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """Every path that a read or an edit names, and what else it is told that means nothing to
    this app."""
    given = call.input
    if call.tool == "apply_patch":
        named: list[object] = [*dict.fromkeys(_PATCHED.findall(text(given.get("input"))))]
        known = frozenset({"input"})
    else:
        named, known = [], _PLACES | _NO_PLACES
        for name in sorted(_PLACES & given.keys()):
            where = given[name]
            named += where if isinstance(where, list) else [where]
    if call.tool in ("glob", "grep", "rg"):
        named = named or ["."]
        pattern = given.get("pattern")
        if call.tool == "glob" and _LEADS_OUT.match(text(pattern)):
            named.append(pattern)
    paths = tuple(path for path in named if isinstance(path, str) and path)
    odd = [value for name, value in given.items() if name not in known]
    odd += [value for value in named if value not in paths]
    return paths, tuple(word for value in odd for word in _words(value))


def _words(value: object) -> Iterable[str]:
    """All the text in a value of unknown meaning: any of it can name a place."""
    if isinstance(value, dict) and value:
        for name, part in value.items():
            yield from (name, *_words(part))
    elif isinstance(value, list) and value:
        for part in value:
            yield from _words(part)
    else:
        yield value if isinstance(value, str) and value else json.dumps(value)


def _change(given: Object) -> str:
    """What an edit writes, for its card."""
    if patch := text(given.get("input")):
        return patch
    removed, added = text(given.get("old_str")), text(given.get("new_str"))
    added = added or text(given.get("file_text"))
    lines = [f"-{line}" for line in removed.splitlines()]
    return "\n".join(lines + [f"+{line}" for line in added.splitlines()])


def _failure(about: Object) -> Iterable[Signal]:
    """Why a reply failed, in this app's words: Copilot's own can hold what it was sent."""
    kind, status = text(about.get("errorType")), about.get("statusCode")
    if kind == "quota" or status == 402:
        yield RateLimit(status="rejected", kind="monthly")
        yield Error(
            code="usage_limit",
            message="Your GitHub Copilot plan has nothing left to use for now.",
            recoverable=False,
        )
    elif kind == "authentication":
        yield Error(
            code="not_logged_in",
            message="Sign in to GitHub Copilot in Settings, then try again.",
            recoverable=False,
        )
    elif kind == "rate_limit" or status == 429:
        yield Error(
            code="bad_request",
            message="GitHub asks for a pause: too many requests in a short time. Try again later.",
            recoverable=True,
        )
    else:
        yield Error(code="bad_request", message=_FAILED.get(kind, MSG_FAILED), recoverable=True)
