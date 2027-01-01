"""How one agent speaks the protocol.

`Dialect` asks everything in which agents differ. Most answers have a default, which fits an agent
that does what the protocol says. An agent's folder holds a subclass with its own answers. A new
question here gets a default too, so that it changes no agent that is there already.

One `Dialect` serves one process, so it can remember what it saw. It starts nothing, waits for
nothing and writes no file: the driver does.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, ClassVar, Literal

from viki_agent.drivers.acp import updates
from viki_agent.drivers.acp.signals import Call, Ended, Object, Running, Signal
from viki_agent.drivers.acp.updates import Calls, Choice, obj, text
from viki_agent.drivers.kit.gate import Step
from viki_agent.drivers.kit.rpc import RpcError
from viki_agent.drivers.provider import ModeReach, Provider
from viki_agent.events import Error

if TYPE_CHECKING:
    from viki_agent.drivers.acp.rehearsal import TrialSpec

AUTH_REQUIRED = -32000
STOPPED = frozenset({"cancelled"})


@dataclass(frozen=True, kw_only=True)
class AcpAgent:
    """What is fixed about one agent."""

    record: Provider
    oldest: tuple[int, int, int]  # the oldest version this app runs
    arguments: tuple[str, ...]  # of a chat's process
    sign_in: tuple[str, ...]  # arguments of its own sign-in, which opens the browser itself
    # Names in the environment begin with these when they are the agent's. None of the user's
    # reaches the process: they could bring another account, another model or other permissions.
    variables: tuple[str, ...]
    shared_variables: frozenset[str] = frozenset()  # but these, which the user set for the machine
    # Files of a project that the agent runs by itself and cannot be told to leave alone. A
    # project with one of them is refused.
    runs_from_projects: tuple[str, ...] = ()
    # Files in the agent's private folder that could let steps skip this app's checks.
    unwanted_settings: tuple[str, ...] = ()
    # Slash commands that change what this app decides: permissions, folders, model, account.
    refused_commands: frozenset[str] = frozenset()
    # Tools this app refuses by itself, with what the agent is told.
    refused_tools: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True, kw_only=True)
class Launch:
    """What one process is started with."""

    home: Path  # the agent's private folder, shared by its chats
    own: Path  # this process's folder, gone when it ends
    cwd: Path
    folders: tuple[Path, ...]  # the chat's other folders
    reach: ModeReach
    guidance: str  # what this app tells the agent about this chat


@dataclass(frozen=True, kw_only=True)
class Permission:
    """The agent's request for one step. `yes` allows it once; without it the step is refused."""

    call: Call
    yes: str | None
    no: str | None


class Dialect:
    agent: ClassVar[AcpAgent]
    reopens_with: ClassVar[str] = "session/load"  # the method that opens a saved session
    # Whether the agent says when it takes a message up (`Heard`). Until then, the end of a reply
    # belongs to what it did before.
    says_heard: ClassVar[bool] = False

    def __init__(self, launch: Launch) -> None:
        self.launch = launch
        self.calls = Calls()

    # How it starts.

    @classmethod
    def rehearsal(cls, address: str) -> TrialSpec:
        """How to try this agent signed out, against a model listening at `address`."""
        raise NotImplementedError

    def environment(self) -> dict[str, str]:
        """What to add to the process's environment: its private folder at least."""
        raise NotImplementedError

    def settings_files(self, hook: list[str]) -> dict[str, str]:
        """This app's files in the private folder, by path in it: the same for every chat.
        `hook` is the program to run before each step."""
        raise NotImplementedError

    def own_files(self) -> dict[str, str]:
        """Files for this process alone, by path in `launch.own`."""
        return {}

    def workspace(self, session: str) -> Path | None:
        """The folder in the private one that the agent gives a chat for its own notes."""
        return None

    def capabilities(self) -> Object:
        """What this app says it can do. It reads and writes no file for the agent."""
        return {
            "fs": {"readTextFile": False, "writeTextFile": False},
            "terminal": False,
            "elicitation": {"form": {}},
        }

    def settings(self) -> list[tuple[str, str]]:
        """Session settings to write after it opened, as (id, value)."""
        return []

    def runs_as_asked(self, seen: Mapping[str, Choice]) -> bool:
        """Whether the session's settings are what `settings` asked for."""
        return all(
            (choice := seen.get(name)) is not None and choice.now == value
            for name, value in self.settings()
        )

    # What its frames mean.

    def speaker(self, params: Object) -> str:
        """The subagent that a notification comes from, empty for the chat's own agent."""
        return ""

    def read(self, method: str, params: Object) -> Iterable[Signal]:
        """One notification. Of a subagent only its steps count: its words are for the agent
        that started it."""
        if method != "session/update":
            return
        update, helper = obj(params.get("update")), self.speaker(params)
        if update.get("sessionUpdate") in ("tool_call", "tool_call_update"):
            if called := self.calls.read(update, helper):
                yield called
        elif not helper:
            yield from updates.standard(update)

    def prompted(self) -> None:
        """A message goes to the agent as a prompt. `answered` or `refused` gives its end."""

    def answered(self, result: Object) -> Iterable[Signal]:
        """The answer to the newest prompt. By the protocol that is the end of its reply."""
        stopped = result.get("stopReason") in STOPPED
        yield Ended(
            status="cancelled" if stopped else "success", usage=updates.usage(result.get("usage"))
        )
        yield Running(0)

    def refused(self, error: RpcError) -> Error:
        """Why a prompt got no reply, in this app's words."""
        name = self.agent.record.name
        if error.code == AUTH_REQUIRED:
            return Error(
                code="not_logged_in",
                message=f"Sign in to {name} in Settings, then try again.",
                recoverable=False,
            )
        return Error(
            code="bad_request", message=f"{name} could not answer this message.", recoverable=True
        )

    def lost(self, error: RpcError) -> bool:
        """Whether a refusal to reopen a session says that the agent no longer has it."""
        return error.reason == "refused" and error.code != AUTH_REQUIRED

    def joining(self, session: str, content: list[Object]) -> tuple[str, Object] | None:
        """How to add a message to the running reply, as (method, parameters); None when the
        agent cannot, and the message waits for the reply's end."""
        return None

    def joined(self, result: Object) -> bool:
        """Whether the agent took the message into its reply."""
        return True

    # What it wants to do.

    def permission(self, params: Object) -> Permission | None:
        """A `session/request_permission`."""
        asked = obj(params.get("toolCall"))
        known = self.calls.find(text(asked.get("toolCallId")))
        if known is not None and known.input:
            # The request can put the same step in other words, and then it names less of it.
            asked = {name: value for name, value in asked.items() if name != "rawInput"}
        called = self.calls.read(asked)
        if called is None or called.call.shared:
            return None
        by_kind: dict[str, str] = {}
        for option in map(obj, updates.items(params.get("options"))):
            by_kind.setdefault(text(option.get("kind")), text(option.get("optionId")))
        return Permission(
            call=called.call, yes=by_kind.get("allow_once"), no=by_kind.get("reject_once")
        )

    def step(self, call: Call) -> Step:
        """What a call does, by the agent's own name of the tool. One it does not know is
        "other", which always asks."""
        raise NotImplementedError

    def hooked(self, told: Object) -> Call:
        """What the hook was told about a step."""
        raise NotImplementedError

    def hook_answer(self, verdict: Literal["ask", "no", "pass"], reason: str = "") -> Object:
        """What the hook prints: make the step ask, refuse it, or leave it to the agent's own
        rules."""
        raise NotImplementedError


def named_command(message: str) -> str:
    """The slash command a message begins with, in lower case, or nothing."""
    head = message.lstrip().split(maxsplit=1)[:1]
    return head[0][1:].lower() if head and head[0].startswith("/") else ""
