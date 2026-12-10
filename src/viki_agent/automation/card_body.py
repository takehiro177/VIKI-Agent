"""The server's read of a card's body: what the Decision picture needs from a card without a
second opinion of its own. It ports `parseCardBody` of the window's `kanbanBody.ts`
(`frontend/src/components/Kanban/`) for the four facts the picture shows, and both parsers run the
same cases (`cardBody.cases.json`), so a rule changed on one side fails the other's test.

The text is written by owners and Bots, so this is a parser over untrusted input: pure, linear in
the text's size (no regex that can backtrack over a long run), never raises, logs nothing and
keeps no state. The JavaScript rules are spelled out because Python's differ: `trim` and `\\s` use
`_WS` (not `str.strip()`, which also trims U+001C to U+001F and U+0085), `\\b` is ASCII, `\\d` is
`[0-9]`, and a line is cut at `\\n` only after CR and CRLF became `\\n`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# JS `String.prototype.trim` and regex `\s`: white space and line terminators, U+FEFF included.
# The ideographic space is the one Japanese-class character among them: it stands alone as a
# literal so tests/test_english_only.py can list it in DATA.
_IDEOGRAPHIC_SPACE = "　"
_WS = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\ufeff" + _IDEOGRAPHIC_SPACE
)
_S = r"[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]"

_NEEDS_NAMES = ("needs you", "needs decision")
_EOL = re.compile(r"\r\n|\r")
# `- A.` of an option line; the rest of the JS regex (`\s+(.*)$`) is `_is_option`'s own check.
_OPTION_HEAD = re.compile(rf"-{_S}+[A-Z]\.")
_OPTION_LOOKALIKE = re.compile(rf"-{_S}+\**[A-Z][.)]")
_OWNER_LINE = re.compile(r"\*\*Owner, [0-9]{4}-[0-9]{2}-[0-9]{2}:\*\*")
_DONE_ITEM = re.compile(rf"-{_S}*\[([ xX])\]")
_VERDICT = re.compile(r"Verdict: (PASS|FAIL)\b", re.ASCII)
_LINE_TERMINATOR = re.compile("[\n\r\u2028\u2029]")


@dataclass(frozen=True)
class CardFacts:
    """`asks`: the card has a Needs you (or Needs decision) section. `question`: that section's
    first line of text, "" when it holds none. `done`, `total`: the Done when items ticked and
    all, None without items. `verdict`: the last `Verdict:` line of the Check section."""

    asks: bool
    question: str
    done: int | None
    total: int | None
    verdict: str | None


def parse_card_body(source: str) -> CardFacts:
    text = _EOL.sub("\n", source[1:] if source.startswith("\ufeff") else source)
    lines = _without_front_matter(text.split("\n"))
    needs = _needs_section(lines)
    done = _done(_section_text(lines, _find_section(lines, "done when")))
    return CardFacts(
        asks=needs is not None,
        question="" if needs is None else _question(_section_text(lines, needs)),
        done=None if done is None else done[0],
        total=None if done is None else done[1],
        verdict=_verdict(_section_text(lines, _find_section(lines, "check"))),
    )


def _without_front_matter(lines: list[str]) -> list[str]:
    if lines[0].strip(_WS) != "---":
        return lines
    for at in range(1, len(lines)):
        if lines[at].strip(_WS) == "---":
            return lines[at + 1 :]
    return lines


def _is_fence(line: str) -> bool:
    return line.lstrip(_WS).startswith("```")


def _find_section(lines: list[str], name: str) -> tuple[int, int] | None:
    """The first `## <name>` heading (any case) outside a fence, with the line of the next `#` or
    `##` heading outside a fence (or the end): a heading-looking line in a fence is text."""
    in_fence = False
    for start, line in enumerate(lines):
        if _is_fence(line):
            in_fence = not in_fence
        elif not in_fence and line.startswith("## ") and line[3:].strip(_WS).lower() == name:
            return start, _section_end(lines, start)
    return None


def _section_end(lines: list[str], start: int) -> int:
    in_fence = False
    for at in range(start + 1, len(lines)):
        if _is_fence(lines[at]):
            in_fence = not in_fence
        elif not in_fence and lines[at].startswith(("# ", "## ")):
            return at
    return len(lines)


def _needs_section(lines: list[str]) -> tuple[int, int] | None:
    for name in _NEEDS_NAMES:
        found = _find_section(lines, name)
        if found is not None:
            return found
    return None


def _without_comments(text: str) -> str:
    """Drops `<!-- -->` spans; an unclosed `<!--` keeps the rest of the text."""
    out: list[str] = []
    at = 0
    while True:
        opened = text.find("<!--", at)
        closed = -1 if opened == -1 else text.find("-->", opened + 4)
        if closed == -1:
            out.append(text[at:])
            return "".join(out)
        out.append(text[at:opened])
        at = closed + 3


def _section_text(lines: list[str], section: tuple[int, int] | None) -> str:
    if section is None:
        return ""
    return _without_comments("\n".join(lines[section[0] + 1 : section[1]]))


def _is_option(line: str) -> bool:
    """`^-\\s+([A-Z])\\.\\s+(.*)$` in JS, where `.` stops at a line terminator. `\\s+` may give
    back, so the line matches when a space follows `- A.` and no terminator follows that run of
    spaces; checked directly because the regex backtracks quadratically on a long run of spaces."""
    head = _OPTION_HEAD.match(line)
    if head is None:
        return False
    rest = line[head.end() :]
    after_spaces = rest.lstrip(_WS)
    return len(after_spaces) < len(rest) and _LINE_TERMINATOR.search(after_spaces) is None


def _is_malformed(raw_lines: list[str]) -> bool:
    """An option-like line that is no option, or an option followed by an indented line: the
    section's options do not fit, so all of it reads as text."""
    for at, raw in enumerate(raw_lines):
        line = raw.strip(_WS)
        if line == "":
            continue
        is_option = _is_option(line)
        if not is_option and _OPTION_LOOKALIKE.match(line) is not None:
            return True
        following = raw_lines[at + 1] if at + 1 < len(raw_lines) else ""
        if is_option and following[:1] in (" ", "\t") and following.strip(_WS) != "":
            return True
    return False


def _question(text: str) -> str:
    raw_lines = text.split("\n")
    as_text = _is_malformed(raw_lines)
    for raw in raw_lines:
        line = raw.strip(_WS)
        if line == "" or (not as_text and _is_option(line)) or _OWNER_LINE.match(line):
            continue
        return line
    return ""


def _done(text: str) -> tuple[int, int] | None:
    done = total = 0
    for line in text.split("\n"):
        item = _DONE_ITEM.match(line)
        if item is not None:
            total += 1
            done += item.group(1) != " "
    return None if total == 0 else (done, total)


def _verdict(text: str) -> str | None:
    verdict = None
    for line in text.split("\n"):
        found = _VERDICT.match(line.strip(_WS))
        if found is not None:
            verdict = found.group(1)
    return verdict
