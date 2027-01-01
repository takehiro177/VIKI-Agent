"""What the protocol itself says, as signals: the part that is the same for every agent."""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass, replace
from typing import Any

from viki_agent.drivers.account import valid_reasoning_effort
from viki_agent.drivers.acp.signals import Call, Called, Object, Said, Signal, Thought
from viki_agent.events import CodexModelOption, Command, CommandsChanged, ContextUpdated, Usage

MAX_OUTPUT = 256 * 1024
MAX_COMMANDS = 512
MAX_CHOICES = 256
MAX_OVER = 4096

_STATES = {"completed": "done", "failed": "failed"}
_OWN = ("tool", "input", "agent")  # what an agent's own record of a call settles


def obj(value: object) -> Object:
    return value if isinstance(value, dict) else {}


def text(value: object) -> str:
    return value if isinstance(value, str) else ""


def items(value: object) -> list[Any]:
    return value if isinstance(value, list) else []


def count(value: object) -> int:
    return value if type(value) is int and 0 <= value < 2**53 else 0


def standard(update: Object) -> Iterator[Signal]:
    """The signals of one `session/update` that need no memory. Tool calls do (`Calls`)."""
    match update.get("sessionUpdate"):
        case "agent_message_chunk":
            if said := text(obj(update.get("content")).get("text")):
                yield Said(said, text(update.get("messageId")))
        case "agent_thought_chunk":
            if thought := text(obj(update.get("content")).get("text")):
                yield Thought(thought)
        case "usage_update":
            size, used = count(update.get("size")), count(update.get("used"))
            if size:
                yield ContextUpdated(context_percent=min(100, 100 * used // size))
        case "available_commands_update":
            yield CommandsChanged(commands=commands(update.get("availableCommands")))


class Calls:
    """The tool calls of one process, filled in frame by frame. An agent can tell of one step in
    more than one way. Where its own record (`Call.sure`) says what runs, no other frame words it
    anew. After a call's end only one thing is new: that it ran, when it had seemed to fail."""

    def __init__(self) -> None:
        self._open: dict[str, Call] = {}
        self._over: dict[str, Call] = {}  # oldest first
        self._begun = 0  # how many calls there were

    def update(self, call_id: str, **known: Any) -> Called | None:
        if not call_id:
            return None
        call, sure = self._open.get(call_id), known.get("sure", False)
        new = call is None
        if call is None and not sure and (over := self._over.get(call_id)) is not None:
            late = Call(
                id=call_id, state=known.get("state", "open"), exit_code=known.get("exit_code")
            )
            if over.ran or not late.ran:
                return None
            call, known, new = over, {"state": "done", "exit_code": late.exit_code}, False
        if call is None:
            self._begun += 1
            call = Call(id=call_id, number=self._begun)
        if call.sure:
            own = {name: known.pop(name) for name in _OWN if name in known}
            if sure and any(getattr(call, name) != value for name, value in own.items()):
                known["shared"] = True
        call = replace(call, **known)
        self._over.pop(call_id, None)
        if call.state == "open":
            self._open[call_id] = call
        else:
            self._open.pop(call_id, None)
            # One that seems to have failed is kept whole: it can turn out to have run.
            self._over[call_id] = (
                Call(id=call_id, state=call.state, exit_code=call.exit_code)
                if call.ran
                else replace(call, output="", change="")
            )
            if len(self._over) > MAX_OVER:
                del self._over[next(iter(self._over))]
        return Called(call, new)

    def find(self, call_id: str) -> Call | None:
        """A call that is not over."""
        return self._open.get(call_id)

    def read(self, frame: Object, agent: str = "") -> Called | None:
        """From a `tool_call` or `tool_call_update`, or the call in a permission request."""
        known: dict[str, Any] = {"agent": agent} if agent else {}
        if title := text(frame.get("title")):
            known["title"] = title
        if given := obj(frame.get("rawInput")):
            known["input"] = given
        if isinstance(frame.get("content"), list):
            known["output"], known["change"] = contents(frame["content"])
        if state := _STATES.get(text(frame.get("status"))):
            known["state"] = state
        return self.update(text(frame.get("toolCallId")), **known)


def contents(blocks: list[Any]) -> tuple[str, str]:
    """A call's text, and the file changes among its content."""
    words: list[str] = []
    changes: list[str] = []
    for value in blocks:
        block = obj(value)
        if block.get("type") == "content":
            words.append(text(obj(block.get("content")).get("text")))
        elif block.get("type") == "diff":
            changes.append(f"{text(block.get('path'))}\n{text(block.get('newText'))}")
    return "\n".join(filter(None, words))[:MAX_OUTPUT], "\n\n".join(changes)[:MAX_OUTPUT]


def commands(value: object) -> list[Command]:
    found = []
    for entry in map(obj, items(value)[:MAX_COMMANDS]):
        if name := text(entry.get("name")):
            hint = text(obj(entry.get("input")).get("hint"))
            about = text(entry.get("description"))
            found.append(Command(name=name, description=about, argument_hint=hint))
    return found


def usage(value: object) -> Usage:
    """A prompt's token counts. The protocol counts cached input on its own."""
    spent = obj(value)
    return Usage(
        input_tokens=count(spent.get("inputTokens")),
        output_tokens=count(spent.get("outputTokens")),
        cache_read_tokens=count(spent.get("cachedReadTokens")),
        cache_creation_tokens=count(spent.get("cachedWriteTokens")),
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class Choice:
    """One of a session's settings: its id, its value, and the values it can have with their
    names."""

    id: str
    now: str
    values: dict[str, str]


def choices(result: Object) -> dict[str, Choice]:
    """A session's settings by category, or by their own id where they have none."""
    found: dict[str, Choice] = {}
    for entry in map(obj, items(result.get("configOptions"))[:MAX_CHOICES]):
        choice_id, now = text(entry.get("id")), text(entry.get("currentValue"))
        if not choice_id or not now:
            continue
        flat = [
            option
            for value in items(entry.get("options"))
            for option in (items(obj(value).get("options")) or [value])  # options can be in groups
        ]
        values = {
            key: text(obj(option).get("name")) or key
            for option in flat[:MAX_CHOICES]
            if (key := text(obj(option).get("value")))
        }
        found[choice_id] = Choice(id=choice_id, now=now, values=values)
        if category := text(entry.get("category")):
            found.setdefault(category, found[choice_id])
    return found


def model_choices(seen: dict[str, Choice]) -> Iterable[CodexModelOption]:
    """The models of a session. Only the current one's thinking levels are known from it."""
    model, effort = seen.get("model"), seen.get("thought_level")
    if model is None:
        return
    for value, label in model.values.items():
        levels = tuple(filter(valid_reasoning_effort, effort.values)) if effort else ()
        current = value == model.now
        yield CodexModelOption(
            value=value,
            label=label,
            reasoning_efforts=levels if current else (),
            default_reasoning_effort=effort.now if current and effort else None,
            is_default=current,
        )
