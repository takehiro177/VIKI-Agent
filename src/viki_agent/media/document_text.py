"""Bounded, in-memory text previews. No files, images, macros or links are opened."""

from __future__ import annotations

import io
import posixpath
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
# Word's older copy of a text box, and the place a tracked move took text from.
_REPEATED = frozenset({"Fallback", "moveFrom"})


class _Budget:
    """Count XML events and elements or PDF tokens across every part of one document."""

    def __init__(self) -> None:
        self.deadline = time.monotonic() + _PARSE_SECONDS
        self.count = 0
        self.elements = 0

    def advance(self) -> None:
        self.count += 1
        if self.count % _CHECK_INTERVAL == 0:
            self.check_time()

    def check_time(self) -> None:
        if time.monotonic() > self.deadline:
            raise ValueError


def _xml_events(xml: bytes, budget: _Budget) -> Iterator[tuple[str, ElementTree.Element]]:
    """One part's elements as they open and close, within the document's limits."""
    parser = ElementTree.XMLPullParser(events=("start", "end"))
    depth = 0
    for offset in range(0, len(xml), _XML_CHUNK):
        parser.feed(xml[offset : offset + _XML_CHUNK])
        # Only start and end events are enabled, so every event has an element.
        for event, node in cast(Iterator[tuple[str, ElementTree.Element]], parser.read_events()):
            budget.advance()
            if event == "start":
                depth += 1
                budget.elements += 1
                if depth > _MAX_DEPTH or budget.elements > _MAX_ELEMENTS:
                    raise ValueError
            else:
                depth -= 1
            yield event, node
    parser.close()


def _main_part(links: bytes, budget: _Budget) -> list[str]:
    """The document part the package names, which need not be `word/document.xml`."""
    return [
        posixpath.normpath(posixpath.join("/", node.get("Target", ""))).lstrip("/")
        for event, node in _xml_events(links, budget)
        if event == "start" and node.get("Type", "").endswith("/officeDocument")
    ][:1]


def _slides(deck: bytes, links: bytes, budget: _Budget) -> list[str]:
    """The slide parts in the deck's own order, which their file numbers need not follow."""
    targets = {
        node.get("Id"): node.get("Target", "")
        for event, node in _xml_events(links, budget)
        if event == "start"
    }
    parts: list[str] = []
    for event, node in _xml_events(deck, budget):
        if event == "start" and node.tag.rsplit("}", 1)[-1] == "sldId":
            # The relationship id is `r:id`; a plain `id` is the slide's number.
            for name, value in node.items():
                if name.endswith("}id"):
                    path = posixpath.normpath(posixpath.join("/ppt", targets[value]))
                    parts.append(path.lstrip("/"))
    return parts


def _office(data: bytes, suffix: str) -> str:
    budget = _Budget()
    paragraphs: list[str] = []
    room = _MAX_EXPANDED
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if len(archive.infolist()) > 2048:
            raise ValueError

        def part(name: str) -> bytes:
            nonlocal room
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
            return xml

        if suffix == ".docx":
            parts = ["word/document.xml"]
            if "_rels/.rels" in archive.namelist():
                parts = _main_part(part("_rels/.rels"), budget) or parts
        else:
            deck, links = part("ppt/presentation.xml"), part("ppt/_rels/presentation.xml.rels")
            parts = _slides(deck, links, budget)
        for name in parts:
            xml = part(name)
            # Read text runs only. Document properties, notes, relationship targets and
            # deleted text are not part of this preview.
            lines: list[str] = []
            runs: list[str] = []
            repeated = 0
            stack: list[tuple[ElementTree.Element, str]] = []
            for event, node in _xml_events(xml, budget):
                if event == "start":
                    tag = node.tag.rsplit("}", 1)[-1]
                    repeated += tag in _REPEATED
                    stack.append((node, tag))
                    continue
                _, tag = stack.pop()
                if stack:
                    stack[-1][0].remove(node)
                if tag in _REPEATED:
                    repeated -= 1
                elif repeated:
                    pass
                elif tag == "t" and node.text:
                    runs.append(node.text)
                elif tag in ("br", "cr"):
                    runs.append("\n")
                elif tag == "noBreakHyphen":
                    runs.append("-")
                # Word: a character of a symbol font, such as one for "at least". In a slide the
                # same name stands in a run's properties and only names a font.
                elif tag == "sym" and stack and stack[-1][1] == "r":
                    runs.append("\ufffd")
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
# not a renderer. Skip images and font programs. Refuse encrypted documents and custom glyph
# codes: a composite (Type0) font's strings number its glyphs, so they would read as nonsense,
# and leaving only them out would hide the gap.
_NOT_CONTENT = re.compile(
    rb"/Subtype\s*/(?:Image|Type1C|CIDFontType0C|OpenType)(?![A-Za-z0-9])|/Length1(?![0-9])"
)
# The third form is a word gap: between two strings of a `TJ` array, LaTeX and others write a
# number of thousandths of the font size to move on by. A kern inside a word is a small one.
# A string's own parentheses may stand unescaped where they balance; two levels are read.
_PLAIN = rb"\\.|[^()\\]"
_NESTED = rb"\((?:" + _PLAIN + rb"|\((?:" + _PLAIN + rb")*+\))*+\)"
# A stream begins with this word right after its dictionary; a link or a title may hold it too.
_STREAM = re.compile(rb">>\s*stream(?=\r?\n)")
_OPERAND = re.compile(
    rb"\((?:" + _PLAIN + rb"|" + _NESTED + rb")*+\)"
    rb"|<[0-9a-fA-F\s]++>"
    rb"|(?<=[)>\s])-(?:[2-9][0-9]{2}|[1-9][0-9]{3,})(?:\.[0-9]*)?(?=\s*+[(<])"
    rb"|(?<![A-Za-z])(?:BT|ET|Tj|TJ|Td|TD|Tm|T\*)(?![A-Za-z])",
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
        elif active and value.startswith(b"-"):
            if runs and not runs[-1].endswith(" "):
                runs.append(" ")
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
    if (
        not data.startswith(b"%PDF-")
        or b"/Encrypt" in data
        or b"/Type0" in data
        or b"%%EOF" not in data[-1024:]
    ):
        raise ValueError
    room = _MAX_EXPANDED
    lines: list[str] = []
    offset = 0
    for _ in range(2048):
        opener = _STREAM.search(data, offset)
        if opener is None:
            return "\n".join(lines)
        start = opener.start()
        # The stream's own dictionary: the objects before it are not about it.
        header = data[max(offset, start - 2048) : start].rpartition(b"obj")[2]
        offset = opener.end()
        end = data.find(b"endstream", offset)
        if end < 0:
            raise ValueError
        body = data[offset:end].lstrip(b"\r\n")
        offset = end + 9
        if _NOT_CONTENT.search(header):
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
        if b"/ObjStm" in header and b"/Type0" in body:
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
