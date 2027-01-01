"""One reply as the chat shows it: its words, its thoughts and its steps, each ended once."""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field

from viki_agent.conversations.artifacts import MAX_ARTIFACT_PREVIEW_BYTES, result_preview
from viki_agent.conversations.stream_state import encoded_size
from viki_agent.drivers.acp.signals import Call, Ended, Said
from viki_agent.drivers.kit.gate import Step
from viki_agent.drivers.tool_rows import command_detail, compact, shell_row
from viki_agent.events import (
    Error,
    Event,
    TextDelta,
    TextDone,
    ThinkingDelta,
    ThinkingDone,
    ToolDone,
    ToolRow,
    ToolStarted,
)

# Of one block's text as JSON, which goes to the window twice: piece by piece, then whole. Its
# socket takes four times this at once. No model writes as much, so only a runaway text is cut.
MAX_BLOCK = 1024 * 1024
MAX_ESCAPED = 12  # bytes that one character can take there


def started_row(step: Step, block_id: str) -> ToolStarted:
    if step.kind == "command":
        command = command_detail(step.command)
        row = shell_row(step.command) if command else ToolRow(head=step.label)
        return ToolStarted(block_id=block_id, tool=step.label, row=row, command=command)
    detail = " ".join((step.detail or ", ".join(step.paths[:3])).split())
    row = ToolRow(head=step.label, rest=compact(detail))
    return ToolStarted(block_id=block_id, tool=step.label, row=row)


def _preview(text: str) -> str:
    return result_preview(text[: MAX_ARTIFACT_PREVIEW_BYTES + 1].encode("utf-8", "replace"))[0]


@dataclass
class _Block:
    message: str = ""
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    size: int = 0
    _pieces: list[str] = field(default_factory=list)

    @property
    def text(self) -> str:
        return "".join(self._pieces)

    def take(self, text: str) -> tuple[str, str]:
        """Add as much of `text` as surely fits. Returns that and the rest, for the next block."""
        room, rest = MAX_BLOCK - self.size, ""
        if len(text) > room or encoded_size(text) > room:
            text, rest = text[: room // MAX_ESCAPED], text[room // MAX_ESCAPED :]
        self._pieces.append(text)
        self.size += encoded_size(text)
        return text, rest


@dataclass(eq=False)
class Reply:
    emit: Callable[[Event], None]
    heard: bool  # whether the agent took the message up that this answers
    begun: float = field(default_factory=time.monotonic)
    settled: asyncio.Event = field(default_factory=asyncio.Event)
    stopping: bool = False
    steering: bool = False  # a message that joins it is on its way
    early: bool = False  # the agent has begun to work by itself while the message is prepared
    apart: bool = False  # that message does not go out, and the chat has ended its turn
    stop: asyncio.Task[None] | None = None
    failure: Error | None = None
    over: Ended | None = None  # the agent's word for the end of it, or of what it did by itself
    timer: asyncio.TimerHandle | None = None
    _said: _Block | None = None
    _thought: _Block | None = None
    _steps: dict[str, str] = field(default_factory=dict)  # open ones: the call's id to its block's
    _ended: set[str] = field(default_factory=set)

    def said(self, piece: Said) -> None:
        self._end_thought()
        if self._said is not None and piece.message != self._said.message:
            self._end_said()
        rest = piece.text
        while rest:
            block = self._said = self._said or _Block(piece.message)
            text, rest = block.take(rest)
            if text:
                self.emit(TextDelta(block_id=block.id, text=text))
            if rest:
                self._end_said()

    def thought(self, text: str) -> None:
        self._end_said()
        while text:
            block = self._thought = self._thought or _Block()
            taken, text = block.take(text)
            if taken:
                self.emit(ThinkingDelta(block_id=block.id, text=taken))
            if text:
                self._end_thought()

    def pause(self) -> None:
        """End the open text: what follows it stands in another turn."""
        self._end_thought()
        self._end_said()

    def keep(self, note: Callable[[Event], None]) -> None:
        """Put on record what is said so far: a message is about to join, and comes after it. The
        same block is on record again when it ends."""
        if (said := self._said) is not None:
            note(TextDone(block_id=said.id, text=said.text))
        if (thought := self._thought) is not None:
            note(ThinkingDone(block_id=thought.id, text=thought.text, duration_ms=None))

    def called(self, call: Call, step: Step, why: str | None) -> None:
        """A call as it is known now. `why` says in a few words that it was not allowed."""
        if call.id in self._ended:
            if call.state != "open":
                return
            self._ended.discard(call.id)  # the agent gives the same id to another call
        if call.id not in self._steps:
            if not step.label:
                return  # a call nobody can name
            self._end_said()
            self._end_thought()
            self._steps[call.id] = str(uuid.uuid4())
            self.emit(started_row(step, self._steps[call.id]))
        if call.state == "open":
            return
        self._ended.add(call.id)
        failed = call.state == "failed" or call.exit_code not in (None, 0)
        self.emit(
            ToolDone(
                block_id=self._steps.pop(call.id),
                is_error=failed,
                summary=why or ("Tool failed" if failed else "Tool finished"),
                preview=_preview(call.change or call.output),
                tail="" if call.exit_code is None else f"→ exit {call.exit_code}",
            )
        )

    def close(self) -> None:
        """End what is still open, in the order it began."""
        self.pause()
        for call_id, block_id in self._steps.items():
            self._ended.add(call_id)
            summary = "Tool stopped" if self.stopping else "No result received"
            self.emit(ToolDone(block_id=block_id, is_error=True, summary=summary, preview=""))
        self._steps.clear()
        if self.timer is not None:
            self.timer.cancel()

    def duration_ms(self) -> int:
        return int((time.monotonic() - self.begun) * 1000)

    def _end_said(self) -> None:
        if (block := self._said) is not None:
            self._said = None
            self.emit(TextDone(block_id=block.id, text=block.text))

    def _end_thought(self) -> None:
        if (block := self._thought) is not None:
            self._thought = None
            self.emit(ThinkingDone(block_id=block.id, text=block.text, duration_ms=None))
