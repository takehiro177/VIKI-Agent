"""Keep a terminal's recent output in bounded memory, and rebuild its screen for a late viewer.

`OutputRing` holds the latest `capacity` bytes of a PTY's raw output stream, plus the scanner's
`Modes` and boundary (`Scan.boundary`: the end of what it has fully parsed) as of the most
recently appended chunk (see `terminal_scan.OutputScanner`). `read_from` serves an absolute byte
range to a client that already tracks its own cursor. `replay` instead rebuilds a first screenful
for a client with no cursor yet. It stops at the boundary, before any sequence the scanner still
holds, and `replay_end` is where that client's live stream resumes. While that sequence began
before the first kept byte, no kept byte is a place to resume from: `replay_end` is None and
`replay` is `fixup` alone, until the sequence ends and the scanner's boundary moves. Once bytes
have been dropped, the kept bytes may start mid-line, so replay starts just after the first
newline still held. Kept alt-screen bytes are meaningless without the screen state behind them, so
replay stops at the entry into an alternate screen the terminal is still in, and starts after the
end of one whose entry is gone. Either way, `fixup` is appended last, so the terminal ends up
in the stream's mode state at the boundary even though the replayed prefix no longer carries
every mode-setting sequence that led there.
"""

from __future__ import annotations

from viki_agent.code.terminal_scan import Modes, fixup

RING_BYTES = 1 << 20


class OutputRing:
    """Bounded tail of one terminal's raw output, indexed by absolute byte offset."""

    def __init__(self, capacity: int = RING_BYTES) -> None:
        self._capacity = capacity
        self._buf = bytearray()
        self._start_offset = 0
        self._modes = Modes()
        self._boundary = 0

    @property
    def start_offset(self) -> int:
        return self._start_offset

    @property
    def end_offset(self) -> int:
        return self._start_offset + len(self._buf)

    @property
    def replay_end(self) -> int | None:
        """The offset a client's live stream resumes from after `replay`: the latest boundary.
        None while that boundary is before `start_offset`: a sequence that began before the
        first kept byte is still open, and no kept byte is a place to resume from."""
        return self._boundary if self._boundary >= self._start_offset else None

    def append(self, chunk: bytes, modes: Modes, boundary: int | None = None) -> None:
        """Add `chunk` and trim oldest bytes past capacity. `modes` is the scanner's state
        after `chunk`, and `boundary` its `Scan.boundary`; None stands for the new end."""
        self._buf.extend(chunk)
        overrun = len(self._buf) - self._capacity
        if overrun > 0:
            del self._buf[:overrun]
            self._start_offset += overrun
        self._modes = modes
        self._boundary = self.end_offset if boundary is None else boundary

    def read_from(self, offset: int, limit: int) -> tuple[int, bytes]:
        """Up to `limit` bytes from `max(offset, start_offset)`, with the offset it starts at."""
        start = max(offset, self._start_offset)
        rel = start - self._start_offset
        return start, bytes(self._buf[rel : rel + limit])

    def replay(self) -> bytes:
        """A screen rebuild for a client with no cursor yet; see the module docstring."""
        modes = self._modes
        end = self.replay_end
        if end is None:
            return fixup(modes)
        start = self._past_alt(self._start_offset)
        if start == self._start_offset > 0:  # dropped bytes: a partial first line is unusable
            newline = self._buf.find(b"\n", 0, end - start)
            if newline == -1:
                return fixup(modes)
            start = self._past_alt(start + newline + 1)
        if modes.alt_since is not None:
            end = modes.alt_since
        first = self._start_offset
        return bytes(self._buf[start - first : max(end, start) - first]) + fixup(modes)

    def _past_alt(self, offset: int) -> int:
        """`offset`, or the end of the ended alternate screen it is inside."""
        for since, end in self._modes.alt_ended:
            if since < offset < end:
                return end
        return offset
