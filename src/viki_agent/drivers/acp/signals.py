"""What an agent's stream says, in this app's words.

A dialect turns each frame into these, and the driver reads nothing else. So a new agent needs
words for its own frames, not a driver of its own. An `Event` among them goes to the chat as it is.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

from viki_agent.events import BackgroundShell, Event, TurnStatus, Usage

Object = dict[str, Any]


@dataclass(frozen=True, slots=True, kw_only=True)
class Call:
    """One tool call as far as it is known. Each frame about it gives a fuller one."""

    id: str
    tool: str = ""  # the agent's own name of the tool, empty while it gives none
    title: str = ""
    input: Object = field(default_factory=dict)
    state: Literal["open", "done", "failed"] = "open"
    output: str = ""
    change: str = ""  # the files it changed, as text
    exit_code: int | None = None
    agent: str = ""  # the subagent that makes it, empty for the chat's own agent
    # `tool`, `input` and `agent` are from the agent's own record of what it runs.
    sure: bool = False
    shared: bool = False  # another call of this moment has its id, so a request could mean either
    number: int = field(default=0, compare=False)  # tells it from a later call with its id

    @property
    def ran(self) -> bool:
        return self.state == "done" or self.exit_code is not None


@dataclass(frozen=True, slots=True)
class Said:
    """A piece of the reply. Another `message` starts a new paragraph."""

    text: str
    message: str = ""


@dataclass(frozen=True, slots=True)
class Thought:
    text: str


@dataclass(frozen=True, slots=True)
class Called:
    call: Call
    new: bool = False  # a call begins here, maybe under the id of one that is over


@dataclass(frozen=True, slots=True)
class Heard:
    """The agent took the newest message up. What came before belongs to what it did until then."""


@dataclass(frozen=True, slots=True)
class Began:
    """The agent works on a reply. With none open, it is one that the agent starts itself."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Ended:
    """The reply is over. `unsure`: work of its may go on, and if none does the agent says so at
    once, with `Running(0)`."""

    status: TurnStatus = "success"
    usage: Usage = field(default_factory=Usage)
    unsure: bool = False


@dataclass(frozen=True, slots=True)
class Running:
    """What goes on outside the reply and can still bring one: subagents, commands, timers."""

    agents: int
    shells: tuple[BackgroundShell, ...] = ()


@dataclass(frozen=True, slots=True)
class Allowed:
    """The agent's own reviewer said yes to a call, in Auto."""

    call_id: str


Signal = Event | Said | Thought | Called | Heard | Began | Ended | Running | Allowed
