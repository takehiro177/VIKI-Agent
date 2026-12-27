"""Turns one terminal's raw output signals into a working / waiting / idle verdict.

Three sources speak, in strict priority, for as long as each stays silent: (1) a live OSC 7501
program-status record, (2) Claude Code's and Gemini's title glyphs, (3) for an agent program
only, a BEL and a naive quiet-output heuristic. `StatusTracker.output`'s parameters mirror
`code/terminal_scan.py`'s `Scan` fields by name only: this module imports nothing from it.

`StatusTracker` is a pull model: `output`, `input` and `program_ended` are events the caller
reports as they happen. `tick` lets the one time-based rule -- a `working` verdict decaying to
`idle` after `QUIET_S` of silence -- fire with no new event, and `next_check` tells the caller
when a `tick` would next matter, so it schedules one timer per terminal instead of polling.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Sequence
from typing import Literal

Activity = Literal["working", "waiting", "idle"] | None

_VALID_STATES = {"idle", "working", "done", "blocked", "error", "clear"}
_PAIR_RE = re.compile(r"[a-z]{1,16}=[A-Za-z0-9_.,+/=-]*")


def parse_report(body: str) -> str | None:
    """The `state` an OSC 7501 report body asks for, or None if it names no valid `state` or is
    a child record (an `id` key). A body is `:`-separated `key=value` pairs; a pair outside that
    shape is dropped silently, and every key other than `state` and `id` is ignored."""
    fields: dict[str, str] = {}
    for segment in body.split(":"):
        if _PAIR_RE.fullmatch(segment):
            key, _, value = segment.partition("=")
            fields[key] = value
    if "id" in fields:
        return None
    state = fields.get("state")
    return state if state in _VALID_STATES else None


# Leading status glyphs, Claude Code's and Gemini's. U+2733 only counts alone or right before a
# space, since Claude Code's bare asterisk also turns up in ordinary titles; the rest count
# wherever they lead.
_GLYPH_IDLE_ALONE = "✳"
_GLYPH_WORKING_SINGLES = "✦⏲"
_GLYPH_IDLE = "◇"
_GLYPH_WAITING = "✋"
_GLYPH_SINGLES = _GLYPH_IDLE_ALONE + _GLYPH_WORKING_SINGLES + _GLYPH_IDLE + _GLYPH_WAITING
_GLYPH_WORKING_RANGES = ((0x2800, 0x28FF), (0x25D0, 0x25D3))

_ABS_DRIVE_RE = re.compile(r"[A-Za-z]:[\\/]")
_DISPLAY_MAX = 120


def _is_leading_glyph(ch: str) -> bool:
    if ch in _GLYPH_SINGLES:
        return True
    code = ord(ch)
    return any(lo <= code <= hi for lo, hi in _GLYPH_WORKING_RANGES)


def display_title(raw: str | None, fallback: str) -> str:
    """What a terminal tab shows for its title. Drops any leading status glyphs and spaces,
    removes control and format characters (a bidi override included) from what remains,
    collapses inner whitespace to single spaces, and cuts the result to 120 characters. Answers
    `fallback` instead for an empty result or an absolute path -- a drive letter or a leading
    slash -- since ConPTY starts a tab's title as its program's exe path."""
    text = raw or ""
    start = 0
    while start < len(text) and (text[start] == " " or _is_leading_glyph(text[start])):
        start += 1
    text = "".join(ch for ch in text[start:] if unicodedata.category(ch) not in ("Cc", "Cf"))
    text = " ".join(text.split())[:_DISPLAY_MAX]
    if not text or _ABS_DRIVE_RE.match(text) or text.startswith("/"):
        return fallback
    return text


FALLBACK_BYTES = 4096
ECHO_S = 0.25
FALLBACK_WINDOW_S = 2.0
QUIET_S = 1.5

_RECORD_ACTIVITY: dict[str, Literal["working", "waiting", "idle"]] = {
    "working": "working",
    "blocked": "waiting",
    "done": "idle",
    "idle": "idle",
    "error": "idle",
}


def _title_activity(title: str | None) -> Activity:
    """Source (2): the activity `title`'s first character alone speaks for, or None if it
    speaks for none (including U+2733 neither alone nor followed by a space)."""
    if not title:
        return None
    first = title[0]
    if first == _GLYPH_IDLE_ALONE:
        return "idle" if len(title) == 1 or title[1] == " " else None
    if first in _GLYPH_WORKING_SINGLES:
        return "working"
    code = ord(first)
    if any(lo <= code <= hi for lo, hi in _GLYPH_WORKING_RANGES):
        return "working"
    if first == _GLYPH_IDLE:
        return "idle"
    if first == _GLYPH_WAITING:
        return "waiting"
    return None


class StatusTracker:
    """One terminal's working / waiting / idle verdict, kept current as its output is scanned.

    `agent` marks a tab running a known coding-agent program: only then can a BEL or the quiet
    byte-count heuristic (source 3) ever speak. `clock` is read for "now" on every call; tests
    inject a fake one.
    """

    def __init__(self, *, agent: bool, clock: Callable[[], float]) -> None:
        self._agent = agent
        self._clock = clock
        self._record: str | None = None
        self._bel_waiting = False
        self._last_input: float | None = None
        self._fallback_bytes = 0
        self._last_output: float | None = None
        self.activity: Activity = None
        self.failed = False
        self._own_prompt = False  # a failing command done awaits the prompt that follows it
        self.title: str | None = None

    def output(
        self,
        n_bytes: int,
        title: str | None,
        reports: Sequence[str],
        bells: int,
        prompt: bool,
        command_done: int | None,
        ris: bool,
        marks: Sequence[str] | None = None,
    ) -> None:
        """Report one scan's worth of newly arrived output. Each argument is that scan's own
        finding, not a running total: `title` is None unless this scan held a fresh OSC 0/2,
        `reports` holds only the OSC 7501 bodies this scan found, in the order they arrived, and
        `prompt` / `ris` / a `command_done` other than None are each true only for a marker this
        scan held. `marks` is the scan's `Scan.marks`, the order of those three markers ("a"
        prompt, "f" / "d" command done with / without a failure, "r" RIS); None derives it from
        the flags, a command done first and its prompt after, so the cut of a stream never
        changes `failed`: a failing command done keeps `failed` through the prompt that follows
        it, in this scan or the next, and a later prompt or a RIS clears it."""
        now = self._clock()
        if n_bytes > 0:
            self._add_fallback_bytes(now, n_bytes)
            self._last_output = now
        if title is not None:
            self.title = title
        for body in reports:
            state = parse_report(body)
            if state is None:
                continue
            self._record = None if state == "clear" else state
            if state != "clear":  # an agent that leaves after an error still failed
                self.failed = state == "error"
        if bells:
            self._bel_waiting = True
        if prompt or ris:
            failed, own_prompt = self.failed, self._own_prompt
            self._drop_transient()
            self.failed, self._own_prompt = failed, own_prompt
        if marks is None:
            marks = ["r"] if ris else []
            if command_done is not None:
                marks.append("f" if command_done else "d")
            if prompt:
                marks.append("a")
        self._apply_marks(marks)
        self._evaluate(now)

    def input(self) -> None:
        """The user sent input: ends a BEL's `waiting` and restarts the echo/fallback window
        (source 3)."""
        now = self._clock()
        self._bel_waiting = False
        self._fallback_bytes = 0
        self._last_input = now
        self._evaluate(now)

    def program_ended(self) -> None:
        """The program running in this tab exited: the same drop as `output`'s `prompt` or
        `ris`, done/error exception included."""
        self._drop_transient()
        self._evaluate(self._clock())

    def tick(self) -> None:
        """Re-evaluate against the current time with no new event, so a `working` verdict with
        nothing further to report can still decay to `idle` once `QUIET_S` has passed."""
        self._evaluate(self._clock())

    def next_check(self) -> float | None:
        """Seconds from now at which a `tick` could change `activity` (the `QUIET_S` decay of a
        current `working` verdict), or None while no such decay is pending."""
        if self.activity != "working" or self._last_output is None:
            return None
        return max(QUIET_S - (self._clock() - self._last_output), 0.0)

    def _add_fallback_bytes(self, now: float, n_bytes: int) -> None:
        # ponytail: naive heuristic -- a byte-count burst shortly after input, not a real "the
        # program is thinking" signal -- reached only for an agent program that speaks neither
        # OSC 7501 nor a title glyph. Upgrade path: that agent adopting OSC 7501.
        if self._last_input is None:
            return
        elapsed = now - self._last_input
        if ECHO_S <= elapsed <= FALLBACK_WINDOW_S:
            self._fallback_bytes += n_bytes

    def _apply_marks(self, marks: Sequence[str]) -> None:
        # A failing command done ("f") keeps `failed` through the one prompt that follows it
        # (`_own_prompt`); any later prompt ("a") or a RIS ("r") clears it, unless a done or error
        # record holds it, as `_drop_transient` does.
        for mark in marks:
            if mark == "f":
                self.failed = True
                self._own_prompt = True
            elif mark == "d" or (mark == "a" and self._own_prompt):
                self._own_prompt = False
            else:
                self._own_prompt = False
                if self._record not in ("done", "error"):
                    self.failed = False

    def _drop_transient(self) -> None:
        if self._record in ("done", "error"):
            return
        self._record = None
        self.title = None
        self._bel_waiting = False
        self._fallback_bytes = 0
        self.failed = False
        self._own_prompt = False

    def _evaluate(self, now: float) -> None:
        if self._record is not None:
            candidate: Activity = _RECORD_ACTIVITY[self._record]
        else:
            candidate = _title_activity(self.title)
            if candidate is None and self._agent:
                if self._bel_waiting:
                    candidate = "waiting"
                elif self._fallback_bytes >= FALLBACK_BYTES:
                    candidate = "working"
        if candidate == "working" and (
            self._last_output is None or now - self._last_output >= QUIET_S
        ):
            candidate = "idle"
        if (
            self.activity is None
            and candidate == "working"
            and not self._own_prompt
            and self._record not in ("done", "error")
        ):
            self.failed = False  # started from the prompt after the command that failed
        self.activity = candidate
