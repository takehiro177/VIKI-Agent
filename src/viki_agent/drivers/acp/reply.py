"""One reply as the chat shows it: its words, its thoughts and its steps, each ended once."""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field

from viki_agent.conversations.artifacts import MAX_ARTIFACT_PREVIEW_BYTES, result_preview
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

MAX_TEXT = 4 * 1024 * 1024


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
    id: str
    message: str = ""
    text: str = ""


@dataclass(eq=False)
class Reply:
    emit: Callable[[Event], None]
    heard: bool  # whether the agent took the message up that this answers
    begun: float = field(default_factory=time.monotonic)
    settled: asyncio.Event = field(default_factory=asyncio.Event)
    stopping: bool = False
    steering: bool = False  # a message that joins it is on its way
    stop: asyncio.Task[None] | None = None
    failure: Error | None = None
    over: Ended | None = None  # the agent's word for its end
    timer: asyncio.TimerHandle | None = None
    _said: _Block | None = None
    _thought: _Block | None = None
    _steps: dict[str, str] = field(default_factory=dict)  # open ones: the call's id to its block's
    _ended: set[str] = field(default_factory=set)

    def said(self, piece: Said) -> None:
        self._end_thought()
        if self._said is not None and piece.message != self._said.message:
            self._end_said()
        if self._said is None:
            self._said = _Block(str(uuid.uuid4()), piece.message)
        text = piece.text[: MAX_TEXT - len(self._said.text)]
        if text:
            self._said.text += text
            self.emit(TextDelta(block_id=self._said.id, text=text))

    def thought(self, text: str) -> None:
        self._end_said()
        if self._thought is None:
            self._thought = _Block(str(uuid.uuid4()))
        text = text[: MAX_TEXT - len(self._thought.text)]
        if text:
            self._thought.text += text
            self.emit(ThinkingDelta(block_id=self._thought.id, text=text))

    def called(self, call: Call, step: Step, why: str | None) -> None:
        """A call as it is known now. `why` says in a few words that it was not allowed."""
        if call.id in self._ended:
            return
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
        self._end_thought()
        self._end_said()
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
