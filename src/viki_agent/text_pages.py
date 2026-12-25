"""One paging rule for reading a large text file in 1 MiB windows.

`page` cuts a window that ends at `before` (or at the end of the file), keeps whole UTF-8
characters at both edges and reads at most four bytes past the window. Request the preceding page
with `before=start`. Keep its exact end offset to return across a UTF-8 boundary.
`sniff` checks the first bytes for binary, UTF-16 and UTF-32 files. Both readers use `parse_before`
and `page_json` for the same query and response format.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import asdict, dataclass
from typing import Literal

PAGE_BYTES = 1_048_576
SNIFF_BYTES = 8000
MAX_BEFORE = 2**53
_UTF8_BOM = b"\xef\xbb\xbf"
# UTF-32 LE shares the first two bytes with UTF-16 LE.
_UNSUPPORTED_BOMS = (b"\xff\xfe", b"\xfe\xff", b"\x00\x00\xfe\xff")
_MAX_SEQUENCE_TAIL = 3  # a UTF-8 character is at most 4 bytes: a lead and 3 continuations

Reason = Literal["binary", "unsupported_encoding"]


@dataclass(frozen=True)
class TextPage:
    size: int
    start: int
    end: int
    text: str | None
    reason: Reason | None


def _continuation(byte: int) -> bool:
    return byte & 0xC0 == 0x80


def page(read: Callable[[int, int], bytes], size: int, before: int | None) -> TextPage:
    """The window of a `size`-byte file that ends at `before`. `read(offset, n)` returns at
    most n bytes from offset; it is called once, for at most `PAGE_BYTES + 4` bytes.

    Keep both edges on character boundaries for valid UTF-8. A run of more than three
    continuation bytes is malformed (or another encoding, such as Shift_JIS). Leave that edge in
    place, at the start and at the end alike: the older page must end where this one starts.
    """
    e0 = size if before is None else max(0, min(before, size))
    s0 = max(0, e0 - PAGE_BYTES)
    # The bytes past e0, when the file has them, tell whether e0 splits a character.
    want = min(e0 + _MAX_SEQUENCE_TAIL + 1, size) - s0
    data = read(s0, want)[:want]
    end = min(e0, s0 + len(data))  # a file that shrank since its stat ends at the bytes read
    past = data[end - s0 :]
    malformed = len(past) > _MAX_SEQUENCE_TAIL and all(map(_continuation, past))
    if past and _continuation(past[0]) and not malformed:
        for back in range(1, _MAX_SEQUENCE_TAIL + 1):
            if end - back < s0:
                break
            if not _continuation(data[end - back - s0]):
                end -= back  # retreat past the incomplete sequence to its lead byte
                break
    start = s0
    if s0 > 0:
        for skip in range(min(_MAX_SEQUENCE_TAIL + 1, end - s0)):
            if not _continuation(data[skip]):
                start = s0 + skip  # skip the tail of a character the older page holds
                break
    raw = data[start - s0 : end - s0]
    if start == 0 and raw.startswith(_UTF8_BOM):
        raw = raw[len(_UTF8_BOM) :]
    return TextPage(size, start, end, raw.decode("utf-8", errors="replace"), None)


def sniff(head: bytes) -> Reason | None:
    """Why the first `SNIFF_BYTES` of a file cannot page as text, or None when they can."""
    if head.startswith(_UNSUPPORTED_BOMS):
        return "unsupported_encoding"
    if b"\x00" in head[:SNIFF_BYTES]:
        return "binary"
    return None


def parse_before(raw: str | None) -> int | None:
    """The `before` query value: absent, or a decimal from 0 to 2^53. Raises ValueError."""
    if raw is None:
        return None
    if not (0 < len(raw) <= 16 and raw.isascii() and raw.isdigit()):
        raise ValueError("before must be a decimal byte offset")
    value = int(raw)
    if value > MAX_BEFORE:
        raise ValueError("before is out of range")
    return value


def page_json(p: TextPage) -> dict[str, object]:
    """The wire shape every page route answers with."""
    return asdict(p)
