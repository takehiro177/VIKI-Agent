"""The server's read of a card's body: what the Decision picture needs from a card without a
second opinion of its own. It ports `parseCardBody` of the window's `kanbanBody.ts`
(`frontend/src/components/Kanban/`) for the four facts the picture shows, and both parsers run the
same cases (`cardBody.cases.json`), so a rule changed on one side fails the other's test.

For a check, proof_key and check_context bind the claim and proof_reasons validates the
numbered results. The display verdict alone grants no authority.

The text is written by owners and Bots, so this is a parser over untrusted input: pure, linear in
the text's size (no regex that can backtrack over a long run), never raises, logs nothing and
keeps no state. The JavaScript rules are spelled out because Python's differ: `trim` and `\\s` use
`_WS` (not `str.strip()`, which also trims U+001C to U+001F and U+0085), `\\d` is
`[0-9]`, and a line is cut at `\\n` only after CR and CRLF became `\\n`.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterator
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
_VERDICTS = ("PASS", "FAIL", "PROVEN", "NOT PROVEN")
_CARD_SECTIONS = {"summary", "request", *_NEEDS_NAMES, "done when", "handoff", "check"}
_LINE_TERMINATOR = re.compile("[\n\r\u2028\u2029]")
_FENCE_RUN = re.compile(r"`{3,}|~{3,}")


@dataclass(frozen=True)
class CardFacts:
    """`asks`: the card has a Needs you (or Needs decision) section. `question`: that section's
    first line of text, "" when it holds none. `done`, `total`: the Done when items ticked and
    all, None without items. `verdict`: an exact verdict ending the Check section."""

    asks: bool
    question: str
    done: int | None
    total: int | None
    verdict: str | None


def _body_lines(source: str) -> list[str]:
    text = _EOL.sub("\n", source[1:] if source.startswith("\ufeff") else source)
    return _without_front_matter(text.split("\n"))


def parse_card_body(source: str) -> CardFacts:
    lines = _body_lines(source)
    needs = _needs_section(lines)
    done = _done(_section_text(lines, _find_section(lines, "done when")))
    return CardFacts(
        asks=needs is not None,
        question="" if needs is None else _question(_section_text(lines, needs)),
        done=None if done is None else done[0],
        total=None if done is None else done[1],
        verdict=_verdict(lines),
    )


def _without_front_matter(lines: list[str]) -> list[str]:
    if lines[0].strip(_WS) != "---":
        return lines
    for at in range(1, len(lines)):
        if lines[at].strip(_WS) == "---":
            return lines[at + 1 :]
    return lines


def fence_after(fence: str, line: str, tildes: bool = False) -> str:
    """The run of the code fence open after `line` (given without its indent), "" when none;
    `fence` is the one open before it. By CommonMark: a backtick opener has no further backtick
    on its line, and a closer is a run of the same character, at least as long, with nothing
    after it. A card's sections read backtick fences only, its verdict `~` fences too."""
    found = _FENCE_RUN.match(line)
    if found is None or (not tildes and found[0][0] == "~"):
        return fence
    rest = line[found.end() :]
    if not fence:
        return "" if found[0][0] == "`" and "`" in rest else found[0]
    return "" if found[0].startswith(fence) and not rest.strip(_WS) else fence


def _find_section(lines: list[str], name: str) -> tuple[int, int] | None:
    """The first `## <name>` heading (any case) outside a fence, with the line of the next `#` or
    `##` heading outside a fence (or the end): a heading-looking line in a fence is text."""
    fence = ""
    for start, line in enumerate(lines):
        fence = fence_after(fence, line.lstrip(_WS))
        if not fence and line.startswith("## ") and line[3:].strip(_WS).lower() == name:
            return start, _section_end(lines, start)
    return None


def _section_end(lines: list[str], start: int) -> int:
    fence = ""
    for at in range(start + 1, len(lines)):
        fence = fence_after(fence, lines[at].lstrip(_WS))
        if not fence and lines[at].startswith(("# ", "## ")):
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


def _verdict_span(lines: list[str]) -> Iterator[str]:
    """Check can have round headings. Only another named card section ends it."""
    checking = False
    fence = ""
    for line in _without_comments("\n".join(lines)).split("\n"):
        opened, fence = fence, fence_after(fence, line.lstrip(_WS), tildes=True)
        if opened or fence:
            continue
        if line.startswith(("# ", "## ")):
            name = line.split(" ", 1)[1].strip(_WS).lower()
            if checking and name in _CARD_SECTIONS:
                return
            if not checking and line.startswith("## ") and name == "check":
                checking = True
                continue
        if checking:
            yield line


def _verdict(lines: list[str]) -> str | None:
    last = ""
    for line in _verdict_span(lines):
        last = line.strip(" \t\v\f") or last
    verdict = last.removeprefix("Verdict: ")
    return verdict if verdict != last and verdict in _VERDICTS else None


def _section(source: str, name: str) -> str:
    lines = _body_lines(source)
    return _section_text(lines, _find_section(lines, name))


def proof_key(source: str) -> str | None:
    """Hash the ordered predicate as compact UTF-8 JSON. Ticks and evidence beneath
    an item may change. The Request and the text on each checkbox line may not."""
    lines = _body_lines(source)
    request = _section_text(lines, _find_section(lines, "request")).strip(_WS)
    done = _section_text(lines, _find_section(lines, "done when"))
    items: list[str] = []
    for line in done.split("\n"):
        if match := _DONE_ITEM.match(line):
            items.append(line[match.end() :].strip(_WS))
        # Preserve wrapped conditions. Only explicit evidence lines are editable.
        elif (
            items
            and (extra := line.strip(_WS))
            and not re.match(r"^(?:- )?(?:run|see|shot|src):", extra)
        ):
            items[-1] += "\n" + extra
    if not request or not items or not all(items):
        return None
    text = json.dumps([request, *items], ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()


_REASON = re.compile(
    r"NOT PROVEN \((no_evidence|check_failed|not_reproducible|scope_miss|test_weakened|other)\)"
)


def evidence_complete(source: str) -> bool:
    """Require an explicit, nonempty evidence pointer under every condition.
    The Verifier is responsible for replay and for judging the observed result.
    The server never follows a pointer supplied in a note.
    """
    covered: list[bool] = []
    for line in _section(source, "done when").split("\n"):
        if _DONE_ITEM.match(line):
            covered.append(False)
        elif covered:
            kind, _, value = line.strip(_WS).removeprefix("- ").partition(":")
            value = value.strip(_WS)
            if (
                value
                and kind in ("run", "see", "shot")
                or kind == "src"
                and re.match(r"https?://[^\s/]+", value)
            ):
                covered[-1] = True
    return bool(covered) and all(covered)


def proof_reasons(source: str, total: int) -> tuple[str, ...] | None:
    """An empty tuple proves all items. None is a malformed or inconsistent report.
    No free text from this section belongs in the store."""
    lines = [line.strip(_WS) for line in _section(source, "check").split("\n") if line.strip(_WS)]
    if total < 1 or len(lines) != total + 1:
        return None
    reasons: dict[str, None] = {}
    for number, line in enumerate(lines[:-1], start=1):
        prefix = f"{number}. "
        fields = line.split(" · ", 2)
        if len(fields) != 3 or not fields[0].startswith(prefix):
            return None
        if not fields[1].strip(_WS) or not fields[2].strip(_WS):
            return None
        claim = fields[0][len(prefix) :]
        if claim != "PROVEN":
            reason = _REASON.fullmatch(claim)
            if reason is None:
                return None
            reasons[reason.group(1)] = None
    summary = "Verdict: NOT PROVEN" if reasons else "Verdict: PROVEN"
    return tuple(reasons) if lines[-1] == summary else None


def _handoffs(source: str) -> list[tuple[str, str, str]]:
    entries: list[tuple[str, str, str]] = []
    for raw in _section(source, "handoff").split("\n"):
        line = raw.strip(_WS)
        if line.startswith("- "):
            fields = line.split(" · ", 3)
            seat = fields[1].strip(_WS) if len(fields) >= 3 else ""
            status = fields[2].strip(_WS) if len(fields) >= 3 else ""
            entries.append((line, "verifier" if seat == "checker" else seat, status))
    return entries


def newest_handoff(source: str) -> tuple[str, str] | None:
    """Seat and status on the first Handoff bullet, newest first."""
    entries = _handoffs(source)
    if not entries or not entries[0][1]:
        return None
    return entries[0][1:]


def owner_done(source: str) -> bool:
    return newest_handoff(source) == ("owner", "done")


def handoff_key_text(source: str) -> str | None:
    """Keep the author entries in order, including consecutive repeats."""
    lines = [line for line, seat, _ in _handoffs(source) if seat and seat != "verifier"]
    return "\n".join(lines) or None


def review_handoff_key(source: str) -> str | None:
    """Match the window's newestHandoff and handoffKeyText for a worker's review."""
    newest = newest_handoff(source)
    if newest is None or newest[0] in ("owner", "verifier") or newest[1] != "review":
        return None
    text = handoff_key_text(source)
    return hashlib.sha256(text.encode()).hexdigest() if text else None


_VERIFIER_DONE = re.compile(r"- [0-9]{4}-[0-9]{2}-[0-9]{2} · verifier · done · this card · proven")


def project_tags(source: str) -> tuple[str, ...]:
    """Use the same bounded metadata reader as the vault and Kanban."""
    # note_metadata reads fences with `fence_after`, so a module-level import cycles.
    from viki_agent.vaults.note_metadata import extract_display

    display = extract_display(source.encode(), complete=True)
    return tuple(tag for tag in display.tags or () if tag.startswith("project/"))


def check_context(
    source: str, *, completed: bool = False, claiming: bool = False, merged: int | None = None
) -> str | None:
    """Freeze project, ticks, evidence and handoffs at check claim, after the author finished.
    A successful vault check prepends exactly one completion line."""
    # A report already present at claim is not the new session's evidence, even
    # if the file time advances or an unrelated part of the note is edited.
    if claiming and _section(source, "check").strip(_WS):
        return None
    handoff = _section(source, "handoff").strip(_WS)
    if completed:
        first, _, rest = handoff.partition("\n")
        if not _VERIFIER_DONE.fullmatch(first.strip(_WS)):
            return None
        handoff = rest.strip(_WS)
    elif merged is not None:
        first, _, rest = handoff.partition("\n")
        pull = re.search(r"#([1-9][0-9]*)", first)
        if " · done · " not in first or not pull or pull[1] != str(merged):
            return None
        handoff = rest.strip(_WS)
    done = _section(source, "done when").strip(_WS)
    return hashlib.sha256(
        json.dumps(
            [done, handoff, *project_tags(source)], ensure_ascii=False, separators=(",", ":")
        ).encode()
    ).hexdigest()
