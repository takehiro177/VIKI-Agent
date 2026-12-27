"""Bounded provider rendering of safe chat and complete literal requests."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from contextlib import suppress

from viki_agent.messaging.mattermost_format import (
    _SHORTENED,
    INERT_SIGN,
    MAX_POST_BYTES,
    _url_like,
)
from viki_agent.messaging.messaging_channel import Provider

# The two fence lines `chat_text` and `final_posts` write; anything else is refused as prose.
_FENCE_OPEN = re.compile(r"(`{3,8})([A-Za-z0-9_-]{0,32})(?:\n|$)")
_FENCE_CLOSE = re.compile(r"(`{3,8})(?:\n|$)")
_ESCAPE = re.compile(r"\\(?:u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)", re.DOTALL)
_LOW_SURROGATE = re.compile(r"\\u[dD][c-fC-F][0-9a-fA-F]{2}")
_SAFE_ESCAPE = re.compile(r"\\(?:u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})")
_CODE_RUN = re.compile(r"(?:`[^`\n]+`)+")
_CODE_SPAN = re.compile(r"`([^`\n]+)`")
# Markdown's emphasis, kept to what Slack also shows as emphasis: no space just inside the marks
# and no letter or digit just outside them, so `2*3*4` and `*.py and *.ts` stay as written.
_ITALIC = re.compile(r"(?<![A-Za-z0-9*])\*(?![\s*])([^*\n]*[^\s*])\*(?![A-Za-z0-9*])")
_BOLD = re.compile(
    r"(?<![A-Za-z0-9*])\*\*(?![\s*])([^*\n]*[^\s*])\*\*(?![A-Za-z0-9*])"
    r"|(?<![A-Za-z0-9_])__(?![\s_])([^_\n]*[^\s_])__(?![A-Za-z0-9_])"
)
_BOLD_ITALIC = re.compile(r"(?<![A-Za-z0-9*])\*{3}(?![\s*])([^*\n]*[^\s*])\*{3}(?![A-Za-z0-9*])")
_HEADING = re.compile(r"(?m)^#{1,6} +(\S(?:[^\n]*\S)?)[ \t]*$")
_MAX_PARTS = 32
_SLACK_ENTITIES = str.maketrans({"&": "&amp;", "<": "&lt;", ">": "&gt;"})


def _atoms(body: str) -> Iterator[str]:
    index = 0
    while index < len(body):
        escaped = _ESCAPE.match(body, index)
        atom = escaped.group() if escaped else body[index]
        if atom.startswith("\\u") and len(atom) == 6 and 0xD800 <= int(atom[2:], 16) <= 0xDBFF:
            following = _LOW_SURROGATE.match(body, index + len(atom))
            if following:
                atom += following.group()
        index += len(atom)
        yield atom


def _width(value: str, provider: Provider) -> int:
    return len(value) if provider == "slack" else sum(1 + (ord(char) > 0xFFFF) for char in value)


def _marked(match: re.Match[str], before: str, after: str) -> str:
    """The match in Slack's marks. Slack reads a mark only beside a space or punctuation, so a
    zero-width space parts it from a letter that touches it, as in unspaced Japanese."""
    line, start, end = match.string, match.start(), match.end()
    left = "\u200b" if line[max(start - 1, 0) : start].isalnum() else ""
    right = "\u200b" if line[end : end + 1].isalnum() else ""
    return left + before + next(filter(None, match.groups())) + after + right


def _slack_prose(line: str) -> str:
    line = _ITALIC.sub(lambda m: _marked(m, "_", "_"), line)
    line = _BOLD.sub(lambda m: _marked(m, "*", "*"), line)
    line = _BOLD_ITALIC.sub(lambda m: _marked(m, "_*", "*_"), line)
    # Slack has no headings: the whole line goes bold, so bold inside it loses its own stars.
    return _HEADING.sub(lambda m: "*" + _ITALIC.sub(r"\1", m[1]) + "*", line)


def _safe_content(value: str, *, code: bool = False) -> None:
    if not code and any(char in INERT_SIGN.sub("", value) for char in "@<>&`~[]"):
        raise ValueError("messaging_render_invalid")
    for char in value:
        plain = char == "\n" or (code and char == "\t")
        if not plain and unicodedata.category(char) in {"Cc", "Cf"}:
            raise ValueError("messaging_render_invalid")
    if not code:
        if any(
            atom.startswith("\\") and not _SAFE_ESCAPE.fullmatch(atom) for atom in _atoms(value)
        ):
            raise ValueError("messaging_render_invalid")
        visible = _SAFE_ESCAPE.sub(" ", value)
        if any(_url_like(match.group()) for match in re.finditer(r"\S+", visible)):
            raise ValueError("messaging_render_invalid")


def _shown(text: str, provider: Provider) -> Iterator[str]:
    """The text's atoms as the provider is sent them: Slack reads `&`, `<` and `>` as its own
    signs everywhere, code included, so each goes as its entity."""
    for atom in _atoms(text):
        yield atom.translate(_SLACK_ENTITIES) if provider == "slack" else atom


def _chat_events(formatted: str, provider: Provider) -> list[tuple[str, str]]:
    """Mark only authored code delimiters; unsafe prose stays inert or is refused."""
    events: list[tuple[str, str]] = []
    fence_width = 0
    lines = formatted.split("\n")
    for index, part in enumerate(lines):
        line = part + ("\n" if index < len(lines) - 1 else "")
        if fence_width:
            closer = _FENCE_CLOSE.fullmatch(line)
            if closer and len(closer.group(1)) >= fence_width:
                events.append(
                    ("```" + line[len(closer.group(1)) :] if provider == "slack" else line, "close")
                )
                fence_width = 0
            else:
                _safe_content(line, code=True)
                if "`" in line:
                    raise ValueError("messaging_render_invalid")
                events.extend((atom, "body") for atom in _shown(line, provider))
            continue
        opener = _FENCE_OPEN.fullmatch(line)
        if opener:
            fence_width = len(opener.group(1))
            events.append(("```\n" if provider == "slack" else line, "open"))
            continue
        # A NUL holds each code span's place while the line's marks are read: `_safe_content`
        # refuses a NUL in the text itself.
        runs = _CODE_RUN.findall(line)
        for prose in _CODE_RUN.split(line):
            _safe_content(prose)
        prose = _CODE_RUN.sub("\0", line)
        prose = _slack_prose(prose) if provider == "slack" else prose
        for place, piece in enumerate(prose.split("\0")):
            if place:
                code = "".join(_CODE_SPAN.findall(runs[place - 1]))
                _safe_content(code, code=True)
                events.append(("`", "open"))
                events.extend((atom, "body") for atom in _shown(code, provider))
                events.append(("`", "close"))
            events.extend((atom, "body") for atom in _shown(piece, provider))
    if fence_width:
        raise ValueError("messaging_render_invalid")
    return events


def _split_chat(events: list[tuple[str, str]], provider: Provider, limit: int) -> tuple[str, ...]:
    chunks: list[str] = []
    current: list[str] = []
    width = 0
    opener = ""
    for atom, action in events:
        following = atom if action == "open" else "" if action == "close" else opener
        suffix = (
            "\n" + "`" * (len(following) - len(following.lstrip("`")))
            if following.startswith("```")
            else "`"
            if following
            else ""
        )
        if width + _width(atom, provider) + _width(suffix, provider) > limit:
            if not current or len(chunks) >= _MAX_PARTS - 1:
                raise ValueError("messaging_render_invalid")
            closing = (
                "\n" + "`" * (len(opener) - len(opener.lstrip("`")))
                if opener.startswith("```")
                else "`"
                if opener
                else ""
            )
            chunks.append("".join(current) + closing)
            current = [opener] if opener else []
            width = _width(opener, provider)
            if width + _width(atom, provider) + _width(suffix, provider) > limit:
                raise ValueError("messaging_render_invalid")
        current.append(atom)
        width += _width(atom, provider)
        opener = following
    chunks.append("".join(current))
    return tuple(chunks)


def render(provider: Provider, formatted: str) -> tuple[str, ...]:
    """Preserve complete literal content, with every expanded post inside its provider cap."""
    if not isinstance(formatted, str) or len(formatted) > MAX_POST_BYTES:
        raise ValueError("messaging_render_invalid")
    size: int | None = None
    with suppress(UnicodeError):
        size = len(formatted.encode("utf-8"))
    if size is None or size > MAX_POST_BYTES:
        raise ValueError("messaging_render_invalid")
    if provider not in ("slack", "discord"):
        raise ValueError("messaging_render_invalid")
    if not formatted.strip():
        raise ValueError("messaging_render_invalid")
    limit = 4000 if provider == "slack" else 2000
    prefix = "```json\n" if formatted.startswith("```json\n") else "```text\n"
    source = formatted.removesuffix(_SHORTENED)
    literal = (
        source.startswith(prefix)
        and source.endswith("\n```")
        and not any(char in source[len(prefix) : -4] for char in "`@<>&")
    )
    if not literal:
        events = _chat_events(formatted, provider)
        parts = _split_chat(events, provider, limit)
        if len(parts) == 1:
            return parts
        budget = limit - len(f"Part {_MAX_PARTS} of {_MAX_PARTS}\n")
        parts = _split_chat(events, provider, budget)
        return tuple(f"Part {index} of {len(parts)}\n{part}" for index, part in enumerate(parts, 1))
    body = source[len(prefix) : -4]
    if source != formatted:
        body += _SHORTENED
    if provider == "slack":
        prefix = "```\n"  # Slack has no fence language: it would show the word as text
    complete = prefix + body + "\n```"
    if _width(complete, provider) <= limit:
        return (complete,)
    budget = limit - len(prefix) - 4 - len(f"Part {_MAX_PARTS} of {_MAX_PARTS}\n")
    chunks: list[str] = []
    current: list[str] = []
    width = 0
    for atom in _atoms(body):
        atom_width = _width(atom, provider)
        if width + atom_width > budget:
            chunks.append("".join(current))
            current, width = [], 0
            if len(chunks) >= _MAX_PARTS:
                raise ValueError("messaging_render_invalid")
        current.append(atom)
        width += atom_width
    chunks.append("".join(current))
    return tuple(
        f"Part {index} of {len(chunks)}\n{prefix}{chunk}\n```"
        for index, chunk in enumerate(chunks, 1)
    )
