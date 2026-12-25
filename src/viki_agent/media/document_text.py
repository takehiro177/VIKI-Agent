"""Bounded, in-memory text previews. No files, images, macros or links are opened."""

from __future__ import annotations

import io
import re
import time
import zipfile
import zlib
from collections.abc import Iterator
from typing import cast
from xml.etree import ElementTree

MAX_DOCUMENT = 10 * 1024 * 1024
MAX_TEXT = 256 * 1024
_MAX_EXPANDED = 8 * 1024 * 1024
_MAX_DEPTH = 256
_MAX_ELEMENTS = 500_000
_MAX_PDF_TOKENS = 400_000
_XML_CHUNK = 64 * 1024
_PARSE_SECONDS = 5
_CHECK_INTERVAL = 4096
_SLIDE = re.compile(r"ppt/slides/slide([1-9][0-9]{0,5})\.xml")


class _Budget:
    """Count XML events or PDF tokens across every part of one document."""

    def __init__(self) -> None:
        self.deadline = time.monotonic() + _PARSE_SECONDS
        self.count = 0

    def advance(self) -> None:
        self.count += 1
        if self.count % _CHECK_INTERVAL == 0:
            self.check_time()

    def check_time(self) -> None:
        if time.monotonic() > self.deadline:
            raise ValueError


def _xml_events(xml: bytes) -> Iterator[tuple[str, ElementTree.Element]]:
    parser = ElementTree.XMLPullParser(events=("start", "end"))
    for offset in range(0, len(xml), _XML_CHUNK):
        parser.feed(xml[offset : offset + _XML_CHUNK])
        # Only start and end events are enabled, so every event has an element.
        yield from cast(Iterator[tuple[str, ElementTree.Element]], parser.read_events())
    parser.close()


def _office(data: bytes, suffix: str) -> str:
    budget = _Budget()
    elements = 0
    paragraphs: list[str] = []
    room = _MAX_EXPANDED
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if len(archive.infolist()) > 2048:
            raise ValueError
        if suffix == ".docx":
            parts = ["word/document.xml"]
        else:
            slides = [
                (int(match[1]), name)
                for name in archive.namelist()
                if (match := _SLIDE.fullmatch(name))
            ]
            parts = [name for _, name in sorted(slides)]
        for name in parts:
            info = archive.getinfo(name)
            if (
                info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                or info.file_size > room
                or info.flag_bits & 1
            ):
                raise ValueError
            xml = archive.read(info)
            room -= len(xml)
            if b"<!" in xml or b"\x00" in xml:
                raise ValueError
            # Read text runs only. Document properties, notes, relationship targets and
            # deleted text are not part of this preview.
            lines: list[str] = []
            runs: list[str] = []
            stack: list[tuple[ElementTree.Element, str]] = []
            for event, node in _xml_events(xml):
                budget.advance()
                if event == "start":
                    elements += 1
                    if elements > _MAX_ELEMENTS or len(stack) >= _MAX_DEPTH:
                        raise ValueError
                    stack.append((node, node.tag.rsplit("}", 1)[-1]))
                    continue
                _, tag = stack.pop()
                if stack:
                    stack[-1][0].remove(node)
                if tag == "t" and node.text:
                    runs.append(node.text)
                elif tag == "br":
                    runs.append("\n")
                elif tag == "tab" and stack and stack[-1][1] == "r":
                    runs.append("\t")
                elif tag == "p" and runs:
                    lines.append("".join(runs))
                    runs.clear()
                node.clear()
            budget.check_time()
            if lines:
                paragraphs.append("\n".join(lines))
    return "\n\n".join(paragraphs)


# Text objects in plain or Flate-compressed PDF streams. This is an excerpt,
# not a renderer. Skip images and refuse encrypted documents and custom glyph codes.
_OPERAND = re.compile(
    rb"\((?:\\.|[^()\\])*+\)|<[0-9a-fA-F\s]++>|(?<![A-Za-z])(?:BT|ET|Tj|TJ|Td|TD|Tm|T\*)(?![A-Za-z])",
    re.DOTALL,
)
_ESCAPE = re.compile(rb"\\([0-7]{1,3}|\r\n|.)", re.DOTALL)
_SPECIAL = {b"n": b"\n", b"t": b"\t", b"r": b"\r", b"\r\n": b"", b"\n": b"", b"\r": b""}


def _unescape(match: re.Match[bytes]) -> bytes:
    arg = match[1]
    if arg.isdigit() and arg[0] < 56:
        return bytes([int(arg, 8) & 255])
    return _SPECIAL.get(arg, arg)


def _pdf_lines(stream: bytes, budget: _Budget) -> list[str]:
    lines: list[str] = []
    runs: list[str] = []
    active = False
    for token in _OPERAND.finditer(stream):
        budget.advance()
        if budget.count > _MAX_PDF_TOKENS:
            raise ValueError
        value = token[0]
        if value == b"BT":
            active = True
            runs.clear()
        elif active and value in {b"Tj", b"TJ"}:
            if runs:
                lines.append("".join(runs))
                runs.clear()
        elif active and value == b"ET":
            active = False
        elif active and value.startswith((b"(", b"<")):
            raw = (
                _ESCAPE.sub(_unescape, value[1:-1])
                if value.startswith(b"(")
                else bytes.fromhex(value[1:-1])
            )
            if raw.startswith((b"\xfe\xff", b"\xff\xfe")):
                runs.append(raw.decode("utf-16"))
            elif b"\x00" not in raw:
                runs.append(raw.decode("cp1252"))
    return lines


def _pdf(data: bytes) -> str:
    budget = _Budget()
    if not data.startswith(b"%PDF-") or b"/Encrypt" in data or b"%%EOF" not in data[-1024:]:
        raise ValueError
    room = _MAX_EXPANDED
    lines: list[str] = []
    offset = 0
    for _ in range(2048):
        start = data.find(b"stream", offset)
        if start < 0:
            return "\n".join(lines)
        header = data[max(offset, start - 2048) : start]
        offset = start + 6
        end = data.find(b"endstream", offset)
        if end < 0:
            raise ValueError
        body = data[offset:end].lstrip(b"\r\n")
        offset = end + 9
        if b"/Image" in header or b"/FontFile" in header:
            continue
        if b"/Filter" in header:
            if b"/FlateDecode" not in header:
                continue
            decoder = zlib.decompressobj()
            body = decoder.decompress(body, room + 1)
            if not decoder.eof:
                raise ValueError
        room -= len(body)
        if room < 0:
            raise ValueError
        if b"BT" in body:
            lines.extend(_pdf_lines(body, budget))
        budget.check_time()
    raise ValueError


def extract_text(name: str, data: bytes) -> str:
    """Return reviewable text or a uniform refusal for unreadable input."""
    if not 0 < len(data) <= MAX_DOCUMENT:
        raise ValueError
    suffix = name.lower()[-5:]
    try:
        if suffix in {".docx", ".pptx"}:
            text = _office(data, suffix)
        elif suffix.endswith(".pdf"):
            text = _pdf(data)
        else:
            raise ValueError
    except (
        zipfile.BadZipFile,
        KeyError,
        ElementTree.ParseError,
        RuntimeError,
        UnicodeError,
        zlib.error,
        LookupError,
        OSError,
        EOFError,
        OverflowError,
    ):
        raise ValueError from None
    text = text.strip()
    if not text or "\x00" in text or len(text.encode()) > MAX_TEXT:
        raise ValueError
    return text
