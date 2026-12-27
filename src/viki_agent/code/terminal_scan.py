"""Scan a terminal agent's output for the signals VIKI Agent reacts to.

`OutputScanner` is fed raw PTY output chunk by chunk and recognizes a small set of 7-bit escape
sequences: OSC 0/2 (window title), OSC 7501 (this app's own status/probe protocol), OSC 133
(shell integration prompt/command marks), DECSET/DECRST mode toggles, RIS and the two keypad
modes. Everything else (plain text, SGR colour codes, cursor movement, ...) is left alone.

A `Scan` reports only what this one `feed()` call found: title and command_done are the last one
seen in this call (`None` if this call saw none, even if an earlier call did), status collects
every OSC 7501 report body seen in order, bells/prompt/probe/ris are this call's own events, and
boundary is the absolute offset just past the last byte parsed so far. `marks` keeps the order
that the flags above lose: this call's prompt marks ("a"), command-done marks ("f" for a
non-zero code, "d" for zero) and RISes ("r"), squashed by `squash_marks` to the shortest run
with the same effect on a consumer's failed state. `Modes` is different: it is the scanner's
running state, always reflecting the last mode change seen across every call, available through
`modes()`.

An OSC ends at a BEL or an ST, and a DCS/SOS/PM/APC string at an ST. As in xterm, any other ESC
also ends either one and starts the next sequence; the scanner ignores an OSC ended that way. A
sequence cut by a chunk boundary is held into the next `feed()` call, so a reader can split input
at any byte boundary with no change in result; `boundary` stays at its start, or at the start of a
UTF-8 character cut the same way. A sequence
whose bytes before its terminator pass 4096 is ignored, whether it arrives in one chunk or in
many: past that size none of its bytes are kept, and only its end is looked for. A numeric field
of more than 9 digits and every `CSI ?` code after the 32nd are ignored too. A held sequence is
searched for its end only in the new bytes and parsed once, so the work stays linear in the
bytes fed; `feed()` never raises.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from viki_agent.code.check_output import complete_length

PROBE_REPLY = (
    b"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\"
)
# The reply's own OSC 7501 body: a tty that echoes the reply back does not make it a new probe.
_REPLY_BODY = PROBE_REPLY[len(b"\x1b]7501;") : -len(b"\x1b\\")]

# The most bytes a sequence may have before its terminator; a longer one is ignored.
_MAX_PENDING = 4096
# A longer numeric field is ignored, so `int()` only ever sees a few digits.
_MAX_DIGITS = 9
# xterm's parameter cap: the codes of one `CSI ?` sequence past this many are ignored.
_MAX_CODES = 32

# The ended alternate screens `Modes` remembers: a program that enters and leaves in a loop must
# not grow it.
_MAX_ALT_ENDED = 32

# DECSET/DECRST codes `Modes` tracks as plain on/off fields, named `mode_<code>`.
_SIMPLE_MODES = (1, 7, 25, 1000, 1002, 1003, 1004, 1006, 1015, 1016, 2004)
# Alternate-screen codes: collapsed into one `alt` flag rather than tracked separately.
_ALT_MODES = (47, 1047, 1049)


@dataclass(frozen=True)
class Scan:
    title: str | None = None
    status: tuple[str, ...] = ()
    probe: bool = False
    bells: int = 0
    prompt: bool = False
    command_done: int | None = None
    ris: bool = False
    boundary: int = 0
    marks: tuple[str, ...] = ()


def squash_marks(marks: Sequence[str]) -> tuple[str, ...]:
    """The shortest run of `marks` ("a" prompt, "f" and "d" command done with and without a
    failure, "r" RIS) that leaves a consumer's failed state as the whole run does. An "f" or "r"
    sets that state whatever came before, so what precedes the last one goes; after it (or from
    the start), only the first "a" or "d" and whether another "a" follows can matter."""
    cut = max((i for i, mark in enumerate(marks) if mark in "fr"), default=-1)
    tail = list(marks[cut + 1 :])
    if tail:
        tail = tail[:1] + ["a"] * ("a" in tail[1:])
    return (*marks[cut : cut + 1], *tail)


@dataclass(frozen=True)
class Modes:
    mode_1: bool = False
    mode_7: bool = True
    mode_25: bool = True
    mode_1000: bool = False
    mode_1002: bool = False
    mode_1003: bool = False
    mode_1004: bool = False
    mode_1006: bool = False
    mode_1015: bool = False
    mode_1016: bool = False
    mode_2004: bool = False
    keypad: bool = False
    alt: bool = False
    alt_since: int | None = None
    # The latest ended alternate screens: the offset each was entered at, and the one just past
    # the sequence that left it. History, not a mode, so it is no part of equality.
    alt_ended: tuple[tuple[int, int], ...] = field(default=(), compare=False)


# A fresh terminal's modes, as the field dict `feed()` changes modes in; `_leave_alt` does the rest.
_POWER_ON = {k: v for k, v in vars(Modes()).items() if not k.startswith("alt")}

# One compiled regex recognizes every tracked sequence; the last group each alternative closes
# names it (`match.lastgroup`). Every alternative starts with its literal BEL or ESC, so the
# regex engine skips the plain bytes between sequences without trying each alternative there.
# An OSC or a string matches with or without its terminator: one cut short by another ESC stops
# right before it (an OSC's `st` group is then None), so finditer resumes at that ESC.
_SEQUENCE = re.compile(
    rb"\x07(?P<bel>)"
    rb"|\x1b\](?P<body>[^\x07\x1b]*)(?P<st>\x07|\x1b\\)?(?P<osc>)"
    rb"|\x1b\[\?(?P<dec>[0-9;]*)(?P<hl>[hl])"
    rb"|\x1bc(?P<ris>)"
    rb"|\x1b=(?P<kpam>)"
    rb"|\x1b>(?P<kpnm>)"
    rb"|\x1b[PX^_][^\x1b]*(?:\x1b\\)?"
)

# The first byte past a CSI's parameter and intermediate bytes, and past an escape's
# intermediate bytes: where each of the two ends.
_CSI_END = re.compile(rb"[^\x20-\x3f]")
_ESC_END = re.compile(rb"[^\x20-\x2f]")

# The kind of sequence an ESC starts, by the byte after it; any other byte makes it an escape.
_INTRODUCERS = {
    0x5B: "csi",
    0x5D: "osc",
    0x50: "string",
    0x58: "string",
    0x5E: "string",
    0x5F: "string",
}


def _leave_alt(state: dict[str, Any], end: int) -> None:
    if state["alt"]:
        state["alt_ended"] = (*state["alt_ended"], (state["alt_since"], end))[-_MAX_ALT_ENDED:]
        state["alt"], state["alt_since"] = False, None


def _apply_mode(state: dict[str, Any], code: int, on: bool, start: int, end: int) -> None:
    """Apply one DECSET (`on`) or DECRST (not `on`) code to `state`, a `Modes` as its field
    dict; unknown codes are untracked. The sequence runs from offset `start` to `end`."""
    if code in _SIMPLE_MODES:
        state[f"mode_{code}"] = on
    elif code in _ALT_MODES and not on:
        _leave_alt(state, end)
    elif code in _ALT_MODES and not state["alt"]:
        state["alt"], state["alt_since"] = True, start


def _close(kind: str, data: bytes, pos: int) -> int | None:
    """Where an open sequence of `kind`, whose rest starts at `data[pos]`, ends: just past its
    terminator or final byte, or at the byte that cut it short. None while `data` ends inside
    it, which for an OSC or a string includes a last byte ESC that may start its ST."""
    if kind in ("osc", "string"):
        esc = data.find(b"\x1b", pos)
        if kind == "osc":
            bel = data.find(b"\x07", pos, len(data) if esc == -1 else esc)
            if bel != -1:
                return bel + 1
        if esc == -1 or esc + 1 == len(data):
            return None
        return esc + 2 if data[esc + 1] == 0x5C else esc
    found = (_CSI_END if kind == "csi" else _ESC_END).search(data, pos)
    if found is None:
        return None
    end = found.start()
    return end + 1 if (0x40 if kind == "csi" else 0x30) <= data[end] <= 0x7E else end


def _open(data: bytes, start: int) -> str | None:
    """The kind of the sequence that starts at the ESC `data[start]`, if `data` ends inside it."""
    kind = _INTRODUCERS.get(data[start + 1], "esc") if start + 1 < len(data) else "esc"
    return kind if _close(kind, data, start + (1 if kind == "esc" else 2)) is None else None


def _open_tail(data: bytes, pos: int) -> tuple[int, str] | None:
    """The start and kind of the sequence that `data[pos:]` ends inside, if any. Only the one
    that starts at the last ESC can be open, or, when that ESC is the last byte and may start an
    ST, an OSC or a string that starts at the ESC before it."""
    last = data.rfind(b"\x1b", pos)
    if last == -1:
        return None
    if last + 1 == len(data):
        before = data.rfind(b"\x1b", pos, last)
        kind = _open(data, before) if before != -1 else None
        if kind is not None:
            return before, kind
    kind = _open(data, last)
    return None if kind is None else (last, kind)


def _st_pending(kind: str, held: bytes | bytearray) -> bool:
    """Whether the last byte held of an open OSC or string is an ESC that may start its ST."""
    return kind in ("osc", "string") and held[-1:] == b"\x1b"


class OutputScanner:
    """Incremental scanner over one PTY's output stream. Never raises."""

    def __init__(self) -> None:
        self._modes = Modes()
        self._kind: str | None = None  # the kind of the sequence the stream so far ends inside
        self._start = 0  # that sequence's absolute offset
        self._held = bytearray()  # its bytes; once skipped, only an ESC that may start its ST
        self._skip = False  # it passed _MAX_PENDING: ignored, only its end is looked for
        self._cut = b""  # the bytes so far of a UTF-8 character the stream ends inside

    def modes(self) -> Modes:
        return self._modes

    def feed(self, chunk: bytes, offset: int) -> Scan:
        """Scan one more chunk. `offset` is the absolute stream offset of `chunk[0]`."""
        data, base, pos = chunk, offset, 0
        kind, held = self._kind, self._held
        if kind is not None and self._skip:
            data = bytes(held) + chunk
            base = offset - len(held)
            end = _close(kind, data, 0)
            if end is None:
                self._held = bytearray(b"\x1b" if _st_pending(kind, data) else b"")
                return Scan(boundary=self._start)
            pos = end
        elif kind is not None:
            # Any next byte decides a held ESC that may start an ST.
            if not (chunk and _st_pending(kind, held)) and _close(kind, chunk, 0) is None:
                held += chunk
                self._hold(kind, self._start, held)
                return Scan(boundary=self._start)
            data = bytes(held) + chunk  # it ends in this chunk: parsed with the rest, once
            base = self._start

        tail = _open_tail(data, pos)
        limit = len(data) if tail is None else tail[0]

        title: str | None = None
        status: list[str] = []
        probe = False
        bells = 0
        prompt = False
        command_done: int | None = None
        ris = False
        marks: list[str] = []
        state = dict(vars(self._modes))

        for match in _SEQUENCE.finditer(data, pos, limit):
            kind = match.lastgroup
            if kind == "bel":
                bells += 1
            elif (
                kind == "osc"
                and match.group("st")
                and match.end("body") - match.start() <= _MAX_PENDING
            ):
                body = match.group("body")
                if body.startswith(b"0;") or body.startswith(b"2;"):
                    title = body[2:].decode("utf-8", errors="replace")
                elif body.startswith(b"7501;") and body[5:] != _REPLY_BODY:
                    payload = body[5:]
                    if payload == b"?" or payload.startswith(b"?:"):
                        probe = True
                    else:
                        status.append(payload.decode("utf-8", errors="replace"))
                elif body.startswith(b"133;"):
                    # Shells may add options after the letter, or after a "D" and its code.
                    letter, code, *_ = body[4:].split(b";", 2) + [b""]
                    if letter == b"A":
                        prompt = True
                        marks.append("a")
                    elif letter == b"D" and code.isdigit() and len(code) <= _MAX_DIGITS:
                        command_done = int(code)
                        marks.append("f" if command_done else "d")
            elif kind == "hl" and match.start("hl") - match.start() <= _MAX_PENDING:
                turn_on = match.group("hl") == b"h"
                start, end = base + match.start(), base + match.end()
                for code in match.group("dec").split(b";", _MAX_CODES)[:_MAX_CODES]:
                    if code.isdigit() and len(code) <= _MAX_DIGITS:
                        _apply_mode(state, int(code), turn_on, start, end)
            elif kind == "ris":
                state.update(_POWER_ON)
                _leave_alt(state, base + match.end())
                ris = True
                marks.append("r")
            elif kind == "kpam":
                state["keypad"] = True
            elif kind == "kpnm":
                state["keypad"] = False
            # else: an OSC cut short or too long, a DECSET too long, or a DCS/SOS/PM/APC
            # string - skipped, no-op.

        self._kind, self._held = None, bytearray()
        cut, self._cut = self._cut, b""
        if tail is None:
            recent = (cut + data)[-4:]
            self._cut = recent[complete_length(recent) :]
        else:
            self._hold(tail[1], base + limit, bytearray(data[limit:]))
        if state != vars(self._modes):
            self._modes = Modes(**state)
        return Scan(
            title,
            tuple(status),
            probe,
            bells,
            prompt,
            command_done,
            ris,
            base + limit - len(self._cut),
            squash_marks(marks),
        )

    def _hold(self, kind: str, start: int, seq: bytearray) -> None:
        """Keep `seq`, the bytes so far of the open `kind` sequence at absolute offset `start`;
        once they pass _MAX_PENDING, skip it, keeping only an ESC that may start its ST."""
        st_pending = _st_pending(kind, seq)
        self._kind, self._start = kind, start
        self._skip = len(seq) - st_pending > _MAX_PENDING
        self._held = bytearray(b"\x1b" if st_pending else b"") if self._skip else seq


def fixup(modes: Modes) -> bytes:
    """Bytes that bring a freshly reset terminal back to `modes`. The resets come first: in
    xterm.js the reset of one mouse mode turns off another that is on."""
    on = [c for c in _SIMPLE_MODES if getattr(modes, f"mode_{c}")]
    off = [c for c in _SIMPLE_MODES if not getattr(modes, f"mode_{c}")]
    parts = [
        b"\x1b[?" + b";".join(str(c).encode() for c in off) + b"l",
        b"\x1b[?" + b";".join(str(c).encode() for c in on) + b"h",
    ]
    if modes.alt:
        parts.append(b"\x1b[?1049h")
    parts.append(b"\x1b=" if modes.keypad else b"\x1b>")
    parts.append(b"\x1b[?2026l")
    return b"".join(parts)
