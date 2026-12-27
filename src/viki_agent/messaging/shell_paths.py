r"""Vault places in shell commands: which Bot shell commands name the vault's memory, Bot memory,
agent folders (`.claude`, `.agents`, `.codex`) or instruction files, the app's data folder or
Claude Code's own homes, read from the command text.

Pure and lexical: no filesystem access, so no link, junction or short-name resolution. It reads
every token of `push_guard`'s variants (the command and its expansion variants, each split both
ways, quotes deleted), and each `=` value or embedded drive path in it, as a path. `/` and `\`
are alike; `.` and `..` fold; letter case folds; a stream name and trailing dots and spaces are
cut from each segment, as Windows stores the name.

- An absolute path (a drive, a `\\?\` or `\??\` prefix stripped, Git Bash `/c/...` and
  `/proc/cygdrive/c/...`, Cygwin or WSL drives, a root-relative `\x` on the working folder's drive,
  `~`) refuses with `MSG_VAULT` when it lies in `<vault>/bot-memory`, `<vault>/memory`,
  `<vault>/system/memory` or the app's Bot memory area, or under the vault in an agent folder or
  an instruction file (`bot_fence.INSTRUCTION_NAMES`). The agent folders are `.claude` and, only
  for a session tainted by web or MCP content, `.agents` and `.codex` (`bot_fence.CODEX_FOLDERS`):
  Codex reads the vault's skills through the shell. So a command of an untainted session can also
  change files there, which the write fence refuses to a card run's file tools.
- It refuses with `MSG_DATA` when it is or lies in the app's data folder (`<data>`, the parent of
  the Bot memory area: the database and its journal, settings, logs, run files), except under
  `<data>/session-tmp`, where each Claude process's own temp folder is made: the hook cannot tell
  which one is this session's, so all of `session-tmp` stays open.
- It refuses with `MSG_CLAUDE_HOME` when it is or lies in one of Claude Code's homes
  (`FenceRoots.claude_homes`: `~/.claude`, `~/.claude.json`, the app's Claude home and each
  account's folder), every test below that names the data folder naming a home too, with no
  folder left open. They are a list apart from the vault's places, so a worktree's own agent
  folders and instruction files are not refused.
- A relative path that holds a separator is read against the hook's working folder (the
  session's own folder when the hook names none), so `memory/x` refuses there when that folder is
  the vault. A bare word (`memory`, `AGENTS.md`, `*.md`) is not read as a path.
- `*` and `?` segments refuse when they can match such a place, read with cmd's DOS forms: a `?`
  run before a dot, a wildcard or the name's end, and a dot before a wildcard, may match nothing
  (`.claude.json???`, `.claude.json.*`), and in quotes `<` and `>` are wildcards
  (`".claude.j>>>"`, the word glued back where the split cuts it; a path cut there more than
  8 times refuses as unchecked). cmd's `"` wildcard is not
  read: the split deletes every `"`. An 8.3 short name (`MEMORY~1`,
  `CLAUDE~1.JSO`, `AGENTS~?.MD`) is read as a glob of the long names it can stand for, any run
  before and after each kept character (`*m*e*m*o*r*y*`), `_` and a wildcard as any run, and a
  base ending in 4 hex digits (Windows' hash form) cut to what comes before them; a segment over
  12 characters is no short name and only has each `~N` read as `*`. As cmd matches a wildcard
  against short names too, a wildcard segment, in a path or in a tail read below, also refuses
  when it matches a place's short name `~1` to `~4` (`CLAUDE*.JSO` for `.claude.json`). It does
  not enumerate the hash forms Windows uses after 4 collisions or for a base under 3 usable
  characters (`x y.z w` is `XY8D46~1.ZW`). A brace or `[...]` glob splits the word (next item).
- Where the split cannot tell what the word is (an expansion, brace, bracket or parenthesis
  glue), the word refuses when its literal absolute start reaches under the vault, or is the data
  folder's parent with a last segment (a glob too) the folder's name starts with, or with a
  separator after it (`.../Local/viki-ag{e,x}nt`, `.../vik?{-agent,}`, `.../Local/[v]iki-agent`),
  or when its literal tail
  (after the last expanded segment) has a segment matching `memory`, `bot-memory`, an agent folder
  or an instruction file name, or names the data folder (`%LOCALAPPDATA%\viki-agent\x`: its name
  first in a word holding a separator or glued right after an expansion's end or a path's separator
  (`${D}viki-agent`, `%D%viki-agent`, `$(echo d/)viki-agent`, `d/{viki-agent,x}`), or after
  its parent's name; the name as a command word, the first of a command or of a `$(` or backtick
  substitution, is the app's command, `$(viki-agent kanban list)`; when glue follows the word, a
  last segment the name starts with counts as the name, `$X/viki-ag{e,x}nt`). A word of an expansion
  variant that the command itself does not hold (it lost an expansion:
  `viki-agent${x}/app.sqlite3` read as `viki-agent/app.sqlite3`) is read the same way. A UNC,
  device or drive-relative path is read by that same tail test. A token holding more than four
  drive paths refuses as unchecked.
- Each word is also read as bash reads it, from the command's own text with its quotes
  (`_bash_words`): outside single quotes a backslash is read as bash reads it (`\\` is one `\`,
  which stays a separator; `\x` is `x`; a backslash before a line break joins the lines; in
  double quotes only before `$`, `` ` ``, `"`, `\` or a line break; in `$'...'` the plain escapes
  such as `\\` and `\'`), and an unquoted brace group is read as each of its expansions (comma
  lists, nesting, `{1..3}` and `{a..c}` sequences, the groups found as bash 5.2 finds them:
  `_Braces`; `${...}` and a quoted or escaped brace stay text). Each such reading is a word of
  its own, read by every test above; a word that holds an expansion bash would make at run time
  keeps the tail tests too. It only adds refusals. At most `BRACE_WORD` expansions per word,
  `BRACE_COMMAND` per command and `BRACE_CHARS` characters of them are read, and the search for
  groups walks at most `BRACE_STEPS` pieces: past that, a word holding a separator, a `~` or a
  drive refuses with `MSG_TOO_LONG`, and any other (`{1..1000}`) is read only as above.

`folder_reason` holds a command's own working folder to the same places. Codex names one with
each request and is judged by it too; Claude Code's hooks are judged by the text alone.

The text cannot show a path built at run time, a character written by its code in `$'...'`, a bare
name, a `cd` into a protected folder, or a command run on a folder that holds one
(`rm -r <vault>`). It does not promise to follow every way a shell can rewrite a word. The write
fence still guards the file tools.
"""

from __future__ import annotations

import functools
import itertools
import os
import re
import unicodedata
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from fnmatch import fnmatchcase
from typing import TYPE_CHECKING

from viki_agent.messaging.push_guard import (
    MAX_COMMAND,
    MSG_CLAUDE_HOME,
    MSG_DATA,
    MSG_GUARD_FAILED,
    MSG_TOO_LONG,
    MSG_VAULT,
    _Piece,
    _pieces,
    _soft,
    expansion_variants,
)

if TYPE_CHECKING:
    from viki_agent.messaging.bot_fence import FenceRoots

# A place: its root (`c:` for a drive, `` for a POSIX root), then its segments, all folded.
type _Place = tuple[str, ...]
# Why a word is refused, or None: the word, then `judge`'s flags in `_word_judge`.
type _Judge = Callable[[str, bool, bool, bool, bool, bool], str | None]

_EXPANDS = frozenset("$%@`")
_PREFIXES = ("//?/", "//./", "/??/")
_DRIVE = re.compile(r"[a-z*?]:")
# Anywhere in a token, so an option's attached value is read too (`-oC:\x`, `-CC:\x`).
_INNER_DRIVE = re.compile(r"[a-z*?]:[\\/]", re.IGNORECASE)
_GIT_BASH = re.compile(r"/(?:proc/cygdrive/|cygdrive/|mnt/)?([a-z*?])(?=/|$)")
# A short name's `~N`, or a wildcard in its place (`AGENTS~?.MD`).
_SHORT = re.compile(r"~[\d?*]\d*")
_WILD = frozenset("*?[")
# cmd's DOS wildcards (FindFirstFile's): a `?` run before a dot, a wildcard or the name's end and
# a `.` before a wildcard may match nothing, and in quotes `<` and `>` are wildcards. Each reads
# as `*`, which only adds matches.
_DOS = re.compile(r"[<>]|\?+(?=[.*<>]|$)|\.(?=[?*])")
# In quotes, cmd's `<` and `>` are wildcards where `push_guard`'s split cuts the word.
_DOS_GLUE = frozenset("<>")
_VALID_83 = re.compile(r"[\w!#$%&'()@^`{}~-]{1,8}(?:\.[\w!#$%&'()@^`{}~-]{1,3})?", re.ASCII)
# A short name's pieces: a `[...]` class, a `~N` tail, or one character.
_SHORT_PIECE = re.compile(r"\[[^\]]*\]|~\d+|.", re.DOTALL)
_HEX4 = re.compile(r"[0-9a-f]{4}")
# The longest 8.3 name: 8 base characters, a dot and 3 of an extension.
_SHORT_MAX = 12
# Expansions a literal text can follow inside one token: cmd's `%X%`, bash's `$1`, `$@`. A
# `$name` runs on over the letters after it (`$env:X` too), and braces and parentheses split.
_ENDS = re.compile(r"%[^%\s]*%|\$[@*#?!$0-9-]")
# A parenthesis touching a word: `$(pwd)/memory` is one word.
_OPEN_GLUED = re.compile(r"(?<=[^\s;|&(){}\[\]<>,\x00])\(")
_CLOSE_GLUED = re.compile(r"\)(?=[^\s;|&(){}\[\]<>,\x00])")
_FOLDERS = (("bot-memory",), ("memory",), ("system", "memory"))
# Under the data folder, where each Claude process's own temp folder is made (`session_temp`).
SESSION_TMP = "session-tmp"
# How many following tokens a quoted or escaped token may run on over, for a root whose folder
# names hold spaces (`"C:/my vault/memory"`).
_RUN_ON = 8
# Drive paths read inside one token; a token holding more refuses.
_INNER_DRIVES = 4
# bash's brace expansions read (`_bash_readings`): per word, per command, their characters per
# command, and the pieces a command's brace matching may walk.
BRACE_COMMAND = 4096
BRACE_WORD = BRACE_COMMAND
BRACE_CHARS = 4 * MAX_COMMAND
BRACE_STEPS = 10 * MAX_COMMAND
# A bash word's pieces: text (quotes removed, escapes read) and the unquoted `{`, `,` and `}`.
_TEXT, _OPEN, _COMMA, _CLOSE = 0, 1, 2, 3
_BRACE_KINDS = {"{": _OPEN, ",": _COMMA, "}": _CLOSE}
# Where bash ends a word: unquoted whitespace, an operator, a parenthesis or a backtick.
_BASH_ENDS = frozenset(" \t\r\n;|&()<>`")
_BASH_PLAIN = re.compile(r"[^ \t\r\n;|&()<>`'\"\\${},]+")
_BASH_DOUBLE = re.compile(r'(?:\\.|[^"\\])*+', re.DOTALL)
_BASH_ANSI = re.compile(r"(?:\\.|[^'\\])*+", re.DOTALL)
_BASH_ESCAPE = re.compile(r"\\(.)", re.DOTALL)
# In double quotes a backslash escapes only these; a backslash before a line break joins lines.
_DOUBLE_ESCAPES = frozenset('$`"\\')
# The plain escapes of `$'...'`; one that writes a character by its code is kept as written.
_ANSI_ESCAPES = {
    "\\": "\\",
    "'": "'",
    '"': '"',
    "?": "?",
    "a": "\a",
    "b": "\b",
    "e": "\x1b",
    "E": "\x1b",
    "f": "\f",
    "n": "\n",
    "r": "\r",
    "t": "\t",
    "v": "\v",
}
# An expansion bash makes at run time: a variable, a substitution or a backtick.
_LIVE = re.compile(r"\$[A-Za-z_0-9@*#?!$({-]|`")
_SEQ_NUMBERS = re.compile(r"([+-]?[0-9]{1,18})\.\.([+-]?[0-9]{1,18})(?:\.\.([+-]?[0-9]{1,18}))?")
_SEQ_LETTERS = re.compile(r"([A-Za-z])\.\.([A-Za-z])(?:\.\.([+-]?[0-9]{1,18}))?")
_PATH_LIKE = re.compile(r"[/\\~]|[A-Za-z]:")
# A `,` in a group's raw text that no backslash escapes (bash does not count quotes here).
_RAW_COMMA = re.compile(r"(?:\\.|[^\\,])*+,", re.DOTALL)


def _short_glob(cut: str) -> str:
    """An 8.3 short name read as a glob of every long name it can stand for. Windows drops the
    long name's dots and spaces from the base and keeps at most 6 of its characters before `~N`,
    cuts the extension after the last dot to 3, writes `_` for or drops a character 8.3 cannot
    hold, and in its hash form (after 4 collisions, or for a base under 3 usable characters)
    keeps up to 2 base characters, then 4 hex digits. So any run may stand before
    and after each kept character, `_` and a wildcard stand for any run, and a base ending in 4
    hex digits keeps only what comes before them (`claude~1.jso` is `*c*l*a*u*d*e*.*j*s*o*`,
    `cl1a2b~1` is `*c*l*`). A longer segment is no short name: it keeps `*` for each `~N`."""
    tilde = _SHORT.search(cut)
    if tilde is None or len(cut) > _SHORT_MAX:
        return "*" + _SHORT.sub("*", cut)
    base = cut[: tilde.start()]
    if _HEX4.fullmatch(base[-4:]):
        cut = base[:-4] + cut[tilde.start() :]
    glob = "*"
    for piece in _SHORT_PIECE.findall(cut):
        if piece[0] not in "_*?[~":
            glob += piece + "*"
    return glob


def _kept(text: str, count: int, other: str | None) -> str:
    """A short name's first `count` characters of `text`: dots dropped, `_` for `+,;=[]`, and a
    non-ASCII character as `other` (None keeps it)."""
    return "".join(
        ("_" if c in "+,;=[]" else c) if c.isascii() else (c if other is None else other)
        for c in text.replace(".", "")
    )[:count]


@functools.lru_cache(maxsize=256)
def _short_names(name: str) -> tuple[str, ...]:
    """The short names Windows gives a long name before it turns to hash forms: none for a valid
    8.3 name; else the name with its leading dots, spaces and every dot but the last removed,
    `_` for `+,;=[]`, a non-ASCII character as `_`, dropped or kept (it depends on the code
    page), its first 6 characters, `~1` to `~4`, and the first 3 after the last dot
    (`.claude.json` is `claude~1.jso`)."""
    if _VALID_83.fullmatch(name):
        return ()
    stem, dot, ext = name.lstrip(".").replace(" ", "").rpartition(".")
    if not dot:
        stem, ext = ext, ""
    names: dict[str, None] = {}
    for other in ("_", "", None):
        tail = f".{_kept(ext, 3, other)}" if ext else ""
        names.update(dict.fromkeys(f"{_kept(stem, 6, other)}~{n}{tail}" for n in range(1, 5)))
    return tuple(names)


@functools.lru_cache(maxsize=4096)
def _fits(name: str, glob: str) -> bool:
    """Whether a segment's glob, its DOS forms widened (`_DOS`), matches `name`; a wildcard also
    matches its short names, as cmd matches them."""
    glob = _DOS.sub("*", glob)
    return fnmatchcase(name, glob) or (
        not _WILD.isdisjoint(glob) and any(fnmatchcase(s, glob) for s in _short_names(name))
    )


def _segment(part: str) -> str:
    """One segment as Windows stores it: a stream name and trailing dots and spaces cut; an 8.3
    short name read as a glob of its long names (`_short_glob`). Composed, as macOS finds a name
    by either Unicode spelling."""
    if part in (".", ".."):
        return part
    part = unicodedata.normalize("NFC", part)
    cut = part.split(":", 1)[0].rstrip(". ") or part
    return _short_glob(cut) if _SHORT.search(cut) else cut


def _fold(root: str, parts: Iterable[str]) -> _Place:
    place = [root]
    for part in parts:
        segment = _segment(part)
        if segment == "..":
            if len(place) > 1:
                place.pop()
        elif segment not in ("", "."):
            place.append(segment)
    return tuple(place)


@dataclass(frozen=True, slots=True)
class _Read:
    """The absolute places a token may name; whether they come from the working folder (a
    relative or drive-relative path); whether the token is read by its tail (a UNC, device or
    drive-relative path, or another user's home)."""

    places: list[_Place]
    relative: bool = False
    by_tail: bool = False


def _reads(text: str, base: _Place | None, home: str | None) -> _Read:
    t = text.casefold().replace("\\", "/")
    if t.startswith(_PREFIXES):
        t = t[4:]
        if not _DRIVE.match(t):
            return _Read([], by_tail=True)
    elif t.startswith("//"):
        return _Read([], by_tail=True)
    if t == "~" or t.startswith("~/"):
        if home is None:
            return _Read([], by_tail=True)
        t = home.casefold().replace("\\", "/") + t[1:]
    elif t.startswith("~"):
        return _Read([], by_tail=True)
    drive = _DRIVE.match(t)
    if drive:
        rest = t[2:]
        if rest.startswith("/"):
            return _Read([_fold(drive[0], rest.split("/"))])
        # `C:x` is relative to that drive's own working folder.
        if base is not None and base[0] == drive[0]:
            return _Read([_fold(base[0], [*base[1:], *rest.split("/")])], True, True)
        return _Read([], by_tail=True)
    if t.startswith("/"):
        places = [_fold("", t.split("/"))]
        bash = _GIT_BASH.match(t)
        if bash:
            places.append(_fold(bash[1] + ":", t[bash.end() :].split("/")))
        if base is not None and base[0]:
            places.append(_fold(base[0], t.split("/")))
        return _Read(places)
    if "/" in t and base is not None:
        return _Read([_fold(base[0], [*base[1:], *t.split("/")])], relative=True)
    return _Read([])


def _place(path: object) -> _Place | None:
    places = _reads(str(path), None, None).places
    return places[0] if places else None


def _names(pattern: _Place, place: _Place) -> bool:
    """Whether `pattern` (its segments maybe globs) can name `place` or a path inside it."""
    return len(pattern) >= len(place) and all(
        _fits(name, glob) for glob, name in zip(pattern, place, strict=False)
    )


def _matches(segments: Iterable[str], names: frozenset[str]) -> bool:
    return any(_fits(name, segment) for segment in segments for name in names)


def _tail(text: str) -> tuple[_Place, _Place]:
    """The segments after the last one an expansion builds, folded (a leading `..` dropped);
    and that segment's literal text right after its last expansion (`%D%viki-agent`), folded,
    as a place of one segment or none."""
    parts = text.casefold().replace("\\", "/").split("/")
    last = max((k for k, p in enumerate(parts) if any(ch in _EXPANDS for ch in p)), default=-1)
    head: _Place = ()
    if last >= 0:
        ends = [m.end() for m in _ENDS.finditer(parts[last])]
        rest = parts[last][ends[-1] :] if ends else ""
        if rest and not any(ch in _EXPANDS for ch in rest):
            head = _fold("", [rest])[1:]
    return _fold("", parts[last + 1 :])[1:], head


def _candidates(text: str, end: int) -> list[str] | None:
    """The word, each `=` value in it, and each drive path starting in its first `end`
    characters (`-Path:C:\\x`, `file:///C:/x`); None past `_INNER_DRIVES` of those, which this
    check refuses rather than read each one to the word's end."""
    found = _INNER_DRIVE.finditer(text, 1, end)
    inner = [m.start() for m in itertools.islice(found, _INNER_DRIVES + 1)]
    if len(inner) > _INNER_DRIVES:
        return None
    texts = [text, *text.split("=")[1:], *(text[k:] for k in inner)]
    if text[:7].casefold() == "file://":
        texts.append(text[7:])
    return texts


def _glued_pieces(text: str, tick_splits: bool) -> list[_Piece]:
    # push_guard splits at a parenthesis without marking glue; as a brace it marks it.
    glued = _CLOSE_GLUED.sub("}", _OPEN_GLUED.sub("{", text))
    return _pieces(glued, tick_splits=tick_splits)


def _glue(before: str) -> bool:
    """Whether only cmd's `<` and `>` part a token from the one before it."""
    return bool(before) and set(before) <= _DOS_GLUE


def _words(
    pieces: Sequence[_Piece], spaced: Sequence[str], known: frozenset[str] | None, dos: bool
) -> Iterator[tuple[str | None, bool, int, bool, bool, bool]]:
    """Each token, whether its word is odd (expanded or glued; in an expansion variant also a
    token the command itself lacks, `known` being the command's tokens: it lost an expansion),
    its length, whether it is glued right after an expansion's end or a path's separator
    (`${D}x`, `$(echo d/)x`, `` `echo d/`x ``, `d/{x,y}`), and whether it is a command word (a
    command's first word, or a `$(` or backtick substitution's), and whether the next token is
    glued to it (`x{a,b}`, `x[a]`: the word runs on). After a quoted or escaped token
    whose last segment can start a root's folder name that holds a space (`spaced`), also that
    token run on over the next few, each joined by its `<` and `>` or else a space. With `dos`,
    after a loose token not glued into an earlier one, also that token run on over the next few
    that only `<` and `>` part from it, joined with them (cmd's wildcards in quotes:
    `"x.j>>>"`), at its first loose token and at the run's end, each word once. A run longer than
    that, from a token holding a path separator, yields None: unchecked."""
    ticks, glued_to = 0, 0
    seen: set[tuple[str, bool, bool, bool]] = set()
    for k, piece in enumerate(pieces):
        lost = known is not None and piece.text not in known
        ticks += piece.before.count("`")
        mark, prev = piece.before[-1:], pieces[k - 1].text if k else ""
        command = (
            not k
            or piece.after_break
            or piece.opened
            or (mark == "{" and prev.endswith("$"))
            or (mark == "`" and ticks % 2 == 1)
        )
        follows = (
            _soft(piece.before)
            and not command
            and (mark in ("}", "`") or (mark == "{" and prev.endswith(("/", "\\"))))
        )
        cut = k + 1 < len(pieces) and _soft(pieces[k + 1].before)
        yield piece.text, piece.odd or lost, len(piece.text), follows, command, cut
        last = re.split(r"[\\/]", piece.text)[-1].casefold()
        runs = (
            piece.loose and not piece.odd and not lost and any(s.startswith(last) for s in spaced)
        )
        globs = dos and piece.loose and k >= glued_to
        if not (runs or globs):
            continue
        text, odd = piece.text, piece.odd or lost
        for n in range(k + 1, len(pieces)):
            after = pieces[n]
            glue = _glue(after.before)
            if not (runs or glue):
                break
            if n - k > _RUN_ON:
                if glue and ("/" in piece.text or "\\" in piece.text):
                    yield None, odd, 0, follows, command, False
                break
            text = f"{text}{after.before if glue else ' '}{after.text}"
            odd = odd or after.odd or (known is not None and after.text not in known)
            if globs and glue:
                glued_to = n + 1
            # A glued word may end where its quote closes, at any loose token, before a
            # redirection (`"x.j>>>">out`, `"x\<\..\y">out`).
            ends = n - k == _RUN_ON or n + 1 == len(pieces) or not _glue(pieces[n + 1].before)
            key = (text, odd, follows, command)
            if runs or ((after.loose or ends) and key not in seen):
                seen.add(key)
                yield text, odd, len(piece.text), follows, command, False


@dataclass(slots=True)
class _BashWord:
    """One word as bash reads it: its raw text, its pieces (`_TEXT`, quoted or escaped or not, or
    a brace mark) and where each starts in the raw text, whether it holds an expansion bash makes
    at run time, and whether it is a command's first word."""

    raw: str
    kinds: list[int]
    parts: list[str]
    quoted: list[bool]
    starts: list[int]
    live: bool
    command: bool


def _add(word: _BashWord, kind: int, text: str, quoted: bool, at: int) -> None:
    """A piece; text joins the text before it when both are quoted or both are not, and an empty
    quoted text stays a piece, as bash's reader sees its quotes."""
    if kind == _TEXT and word.kinds and word.kinds[-1] == _TEXT and word.quoted[-1] == quoted:
        word.parts[-1] += text
    elif text or quoted:
        word.kinds.append(kind)
        word.parts.append(text)
        word.quoted.append(quoted)
        word.starts.append(at)


def _parameter_end(command: str, k: int) -> int:
    """The end of a `${...}` whose text starts at `k`, its nested braces counted."""
    depth = 1
    for j in range(k, len(command)):
        if command[j] == "{":
            depth += 1
        elif command[j] == "}":
            depth -= 1
            if not depth:
                return j + 1
    return len(command)


def _double_quoted(content: str) -> str:
    return _BASH_ESCAPE.sub(
        lambda m: m[1] if m[1] in _DOUBLE_ESCAPES else "" if m[1] == "\n" else m[0], content
    )


def _bash_words(command: str) -> Iterator[_BashWord]:
    """The command's words as bash splits them, quotes and escapes read (see the module
    docstring). A parenthesis and a backtick end a word too, so a substitution's words are words
    of their own."""
    n, i, first = len(command), 0, True
    while i < n:
        ch = command[i]
        if ch in _BASH_ENDS:
            if ch not in " \t\r":
                first = ch in ";|&(\n`"
            i += 1
            continue
        # The raw text as bash's parser leaves it for brace expansion: a line joined, and a
        # `$'...'` already single-quoted text.
        word = _BashWord("", [], [], [], [], False, first)
        raw: list[str] = []
        at, first = 0, False
        while i < n and (ch := command[i]) not in _BASH_ENDS:
            start = i
            if ch == "\\":
                if command.startswith("\n", i + 1):
                    i += 2
                    continue
                if command.startswith("\r\n", i + 1):
                    i += 3
                    continue
                _add(word, _TEXT, command[i + 1 : i + 2] or "\\", True, at)
                i += 2
            elif ch == "'":
                end = command.find("'", i + 1)
                end = n if end < 0 else end
                _add(word, _TEXT, command[i + 1 : end], True, at)
                i = end + 1
            elif ch == "$" and command.startswith("'", i + 1):
                body = _BASH_ANSI.match(command, i + 2)
                assert body is not None
                text = _BASH_ESCAPE.sub(lambda m: _ANSI_ESCAPES.get(m[1], m[0]), body[0])
                _add(word, _TEXT, text, True, at)
                i = body.end() + 1
                raw.append("'" + text.replace("'", "'\\''") + "'")
                at += len(raw[-1])
                continue
            elif ch == '"' or (ch == "$" and command.startswith('"', i + 1)):
                body = _BASH_DOUBLE.match(command, i + (2 if ch == "$" else 1))
                assert body is not None
                word.live = word.live or _LIVE.search(body[0]) is not None
                _add(word, _TEXT, _double_quoted(body[0]), True, at)
                i = body.end() + 1
            elif ch == "$" and command.startswith("{", i + 1):
                # Its braces, commas and dots are its own, as quoted text's are.
                end = _parameter_end(command, i + 2)
                word.live = True
                _add(word, _TEXT, command[i:end], True, at)
                i = end
            elif ch == "$":
                word.live = word.live or _LIVE.match(command, i) is not None
                _add(word, _TEXT, ch, False, at)
                i += 1
            elif ch in _BRACE_KINDS:
                _add(word, _BRACE_KINDS[ch], ch, False, at)
                i += 1
            else:
                plain = _BASH_PLAIN.match(command, i)
                assert plain is not None
                _add(word, _TEXT, plain[0], False, at)
                i = plain.end()
            raw.append(command[start:i])
            at += len(raw[-1])
        word.raw = "".join(raw)
        yield word


class _Over(Exception):
    """A word's brace expansions pass the bound."""


@dataclass(slots=True)
class _Budget:
    """What is left of a command's brace bound (`BRACE_COMMAND`, `BRACE_CHARS`, `BRACE_STEPS`)."""

    count: int = BRACE_COMMAND
    chars: int = BRACE_CHARS
    steps: int = BRACE_STEPS


def _sequence(text: str) -> list[str] | None:
    """A `{x..y}` or `{x..y..step}` sequence's items as bash makes them, or None: numbers (a
    leading zero pads every item to the longer end's width) or single letters; a step's sign is
    ignored and 0 is 1."""
    numbers = _SEQ_NUMBERS.fullmatch(text)
    letters = None if numbers else _SEQ_LETTERS.fullmatch(text)
    found = numbers or letters
    if found is None:
        return None
    step = abs(int(found[3] or 1)) or 1
    if letters:
        a, b = ord(found[1]), ord(found[2])
        codes = range(a, b + 1, step) if a <= b else range(a, b - 1, -step)
        return [chr(c) for c in codes]
    a, b = int(found[1]), int(found[2])
    if abs(b - a) // step >= BRACE_WORD:
        raise _Over
    padded = any(len(e.lstrip("+-")) > 1 and e.lstrip("+-")[0] == "0" for e in found.groups()[:2])
    width = max(len(found[1]), len(found[2])) if padded else 0
    items = range(a, b + 1, step) if a <= b else range(a, b - 1, -step)
    return [("-" + str(-v).zfill(width - 1)) if v < 0 else str(v).zfill(width) for v in items]


def _dots(text: str, before_close: bool) -> bool:
    """Whether unquoted text holds bash's `..` sequence mark: one no `}` follows."""
    k = text.find("..")
    while k >= 0:
        if k + 2 < len(text) or not before_close:
            return True
        k = text.find("..", k + 1)
    return False


class _Braces:
    """A word's brace groups, found as bash's own reader finds them (bash 5.2's `braces.c`).
    From each `{`, its `}` is the first at its level once an unquoted `,` or `..` at that level
    came before it (an earlier `}` is text); a `{` with no such `}`, and a `{}` that starts a
    text, is text. Of a group, the first in a text: when its raw text holds a `,` no backslash
    escapes (quotes do not count), it expands to each part between its top-level commas, or to
    its whole inside when it has none; else a `{x..y}` sequence expands to its items; else it is
    text, and the rest of the text is read on."""

    def __init__(self, word: _BashWord, budget: _Budget) -> None:
        self.word = word
        self.budget = budget
        self.groups: dict[int, tuple[int, list[int] | None] | None] = {}
        self.items: dict[int, list[str]] = {}
        self.prefix = [0, *itertools.accumulate(len(p) for p in word.parts)]

    def group(self, k: int) -> tuple[int, list[int] | None] | None:
        """The `}` that closes the `{` at `k`, and its top-level commas when it expands to its
        parts (None for a sequence, whose items are kept, or for a group that is text); None for
        a `{` that is text."""
        if k in self.groups:
            return self.groups[k]
        kinds, parts, quoted = self.word.kinds, self.word.parts, self.word.quoted
        level, marked, end, commas = 0, False, -1, []
        j = k + 1
        while j < len(kinds):
            kind = kinds[j]
            if kind == _OPEN:
                level += 1
            elif kind == _CLOSE:
                if level:
                    level -= 1
                elif marked:
                    end = j
                    break
            elif level:
                pass
            elif kind == _COMMA:
                commas.append(j)
                marked = True
            elif not (marked or quoted[j]):
                marked = _dots(parts[j], j + 1 < len(kinds) and kinds[j + 1] == _CLOSE)
            j += 1
        self.budget.steps -= j - k
        if self.budget.steps < 0:
            raise _Over
        found: tuple[int, list[int] | None] | None = None
        if end >= 0:
            starts = self.word.starts
            if _RAW_COMMA.match(self.word.raw, starts[k] + 1, starts[end]):
                found = (end, commas)
            else:
                found = (end, None)
                if end == k + 2 and kinds[k + 1] == _TEXT and not quoted[k + 1]:
                    items = _sequence(parts[k + 1])
                    if items is not None:
                        self.items[k] = items
        self.groups[k] = found
        return found

    def next_group(self, head: int, hi: int) -> tuple[int, int, list[int] | None] | None:
        """The first group of the text that starts at `head` and ends before `hi`: its `{`, its
        `}` and its commas (`group`)."""
        kinds = self.word.kinds
        for k in range(head, hi):
            if kinds[k] != _OPEN or (k == head and k + 1 < hi and kinds[k + 1] == _CLOSE):
                continue
            found = self.group(k)
            if found is not None and found[0] < hi:
                return k, *found
        return None

    def expands(self, lo: int, hi: int) -> bool:
        """Whether a group in `[lo, hi)` expands (a sequence or parts)."""
        head = lo
        while (found := self.next_group(head, hi)) is not None:
            k, end, commas = found
            if commas is not None or k in self.items:
                return True
            head = end + 1
        return False

    def size(self, lo: int, hi: int, depth: int, room: _Budget) -> tuple[int, int]:
        """How many expansions `[lo, hi)` has and their characters; `_Over` past `room`."""
        if depth > BRACE_WORD:
            raise _Over
        count, chars, start, head = 1, 0, lo, lo
        while (found := self.next_group(head, hi)) is not None:
            k, end, commas = found
            head = end + 1
            if commas is None and k not in self.items:
                continue
            chars += (self.prefix[k] - self.prefix[start]) * count
            if commas is None:
                items = self.items[k]
                many, length = len(items), sum(map(len, items))
            else:
                many = length = 0
                for a, b in itertools.pairwise([k, *commas, end]):
                    c, n = self.size(a + 1, b, depth + 1, room)
                    many, length = many + c, length + n
            count, chars = count * many, chars * many + length * count
            if count > room.count or chars > room.chars:
                raise _Over
            start = end + 1
        chars += (self.prefix[hi] - self.prefix[start]) * count
        if chars > room.chars:
            raise _Over
        return count, chars

    def expand(self, lo: int, hi: int) -> list[str]:
        out, start, head, parts = [""], lo, lo, self.word.parts
        while (found := self.next_group(head, hi)) is not None:
            k, end, commas = found
            head = end + 1
            if commas is None and k not in self.items:
                continue
            text = "".join(parts[start:k])
            if commas is None:
                items = self.items[k]
            else:
                cuts = itertools.pairwise([k, *commas, end])
                items = [s for a, b in cuts for s in self.expand(a + 1, b)]
            out = [o + text + s for o in out for s in items]
            start = end + 1
        text = "".join(parts[start:hi])
        return [o + text for o in out]


def _bash_readings(word: _BashWord, budget: _Budget) -> list[str] | None:
    """The texts bash makes of a word that holds a backslash or a brace group that expands
    (none for another word: the split reads it the same); None past the bound for a path-like
    word, which refuses unchecked."""
    try:
        braces = _Braces(word, budget) if _OPEN in word.kinds else None
        if braces is None or not braces.expands(0, len(word.kinds)):
            return ["".join(word.parts)] if "\\" in word.raw else []
        room = _Budget(min(BRACE_WORD, budget.count), budget.chars)
        count, chars = braces.size(0, len(word.kinds), 0, room)
    except _Over:
        return None if _PATH_LIKE.search(word.raw) else []
    budget.count -= count
    budget.chars -= chars
    return braces.expand(0, len(word.kinds))


def _word_judge(
    roots: FenceRoots, cwd: str | None, tainted: bool
) -> tuple[_Judge, list[str]] | None:
    """How one word is judged against the kept places, and the names in their roots that hold a
    space. None when a root is no absolute path it can read."""
    # Read at call time, so bot_fence can import this module.
    from viki_agent.messaging.bot_fence import AGENT_FOLDERS, CODEX_FOLDERS, INSTRUCTION_NAMES

    vault, app_memory = _place(roots.vault), _place(roots.app_memory)
    base = (_place(cwd) if cwd else None) or _place(roots.cwd)
    if vault is None or app_memory is None or base is None or len(app_memory) < 3:
        return None
    data = app_memory[:-1]
    # The places kept beside the vault's, each with its refusal and the one folder under it
    # left open: the data folder but its `session-tmp`, and Claude Code's homes. A home is a
    # separate list, so a worktree's own agent folders stay ordinary work.
    kept: list[tuple[_Place, str | None, str]] = [(data, SESSION_TMP, MSG_DATA)]
    for path in roots.claude_homes:
        claude_home = _place(path)
        if claude_home is None or len(claude_home) < 2:
            return None
        kept.append((claude_home, None, MSG_CLAUDE_HOME))
    home = os.path.expanduser("~")
    folders = [app_memory, *(vault + folder for folder in _FOLDERS)]
    inside = INSTRUCTION_NAMES | (AGENT_FOLDERS if tainted else AGENT_FOLDERS - CODEX_FOLDERS)
    marks = inside | {"memory", "bot-memory"}

    def protected(place: _Place) -> bool:
        if any(_names(place, folder) for folder in folders):
            return True
        return (
            len(place) > len(vault)
            and _names(place, vault)
            and _matches(place[len(vault) :], inside)
        )

    def in_kept(place: _Place, root: _Place, open_folder: str | None) -> bool:
        return _names(place, root) and not (
            len(place) > len(root) and place[len(root)] == open_folder
        )

    def near_kept(place: _Place, text: str, root: _Place) -> bool:
        """An odd word's literal place that glue or a glob can make a kept folder: its parent
        and a last segment, maybe a glob, its name starts with (`.../Local/viki-ag{e,x}nt`,
        `.../viki[-]agent`, `.../vik?{-agent,}`), or the parent itself with a separator after it
        (`.../Local/[v]iki-agent`)."""
        if len(place) == len(root) and place[:-1] == root[:-1]:
            return _fits(root[-1], place[-1] + "*")
        return place == root[:-1] and text.endswith(("/", "\\"))

    def kept_tail(
        tail: _Place, text: str, first: bool, cut: bool, root: _Place, open_folder: str | None
    ) -> bool:
        """A tail naming a kept folder: its name after its parent's name, or first when the
        word holds a separator (`$X/viki-agent`, `viki-agent/x`) or `first` holds (the name sits
        right after an expansion's end, not as a command word: `${X}viki-agent`); the name as a
        command word is the app's command (`$(viki-agent kanban list)`). When the word runs on
        (`cut`), its last segment counts once the name starts with it (`$X/viki-ag{e,x}nt`)."""
        separated = "/" in text or "\\" in text
        for k, segment in enumerate(tail):
            open_end = cut and k == len(tail) - 1
            if not _fits(root[-1], segment + "*" if open_end else segment):
                continue
            if (k == 0 and (separated or first)) or (k > 0 and tail[k - 1] == root[-2]):
                rest = tail[k + 1 :]
                if not rest or rest[0] != open_folder:
                    return True
        return False

    # A long command often repeats a word; each reading is judged once.
    @functools.cache
    def judge(
        text: str, odd: bool, whole: bool, leads: bool, follows: bool, cut: bool
    ) -> str | None:
        # The glue and the command place belong to the word itself (`whole`), not to an `=`
        # value or a drive path inside it.
        read = _reads(text, base, None if home.startswith("~") else home)
        if any(protected(place) for place in read.places):
            return MSG_VAULT
        for root, open_folder, message in kept:
            if any(in_kept(place, root, open_folder) for place in read.places):
                return message
        # An odd word with a literal absolute start that reaches under the vault. One read
        # from the working folder counts by its tail alone: `$WT/x` most likely brings its own
        # root, and `open(notes/x.md)` names an ordinary note.
        reaches = odd and not read.relative
        if reaches and any(_names(place, vault) for place in read.places):
            return MSG_VAULT
        for root, _, message in kept:
            if reaches and any(near_kept(place, text, root) for place in read.places):
                return message
        if odd or read.by_tail:
            tail, head = _tail(text)
            if _matches(tail, marks):
                return MSG_VAULT
            named = not (whole and leads)
            runs_on = cut and whole
            first = named and whole and follows
            for root, open_folder, message in kept:
                if kept_tail(tail, text, first, runs_on, root, open_folder) or (
                    head and kept_tail((*head, *tail), "", named, runs_on, root, open_folder)
                ):
                    return message
        return None

    spaced = [
        s
        for s in (*vault, *app_memory, *(s for root, _, _ in kept[1:] for s in root))
        if any(ch.isspace() for ch in s)
    ]
    return judge, spaced


def folder_reason(folder: str, roots: FenceRoots, *, tainted: bool = True) -> str | None:
    """Why a Bot may not run a command in this working folder, or None: it is or lies in a place
    `vault_reason` refuses to name. A folder it cannot read as an absolute path refuses."""
    found = _word_judge(roots, folder, tainted)
    if found is None or _place(folder) is None:
        return MSG_GUARD_FAILED
    return found[0](folder, False, True, False, False, False)


def vault_reason(
    command: str, roots: FenceRoots, cwd: str | None, *, tainted: bool = True
) -> str | None:
    """Why a Bot may not run this shell command, or None. `cwd` is the hook's working folder;
    `tainted` (the session read web or MCP content) also keeps the vault's `.agents` and `.codex`
    folders. Either variant refusing refuses; roots it cannot read as absolute paths refuse."""
    if len(command) > MAX_COMMAND:
        return MSG_TOO_LONG
    found = _word_judge(roots, cwd, tainted)
    if found is None:
        return MSG_GUARD_FAILED
    judge, spaced = found
    variants = expansion_variants(command)
    for variant, tick_splits in itertools.product(variants, (False, True)):
        known: frozenset[str] | None = None
        if variant != command:
            known = frozenset(p.text for p in _glued_pieces(command, tick_splits))
        pieces = _glued_pieces(variant, tick_splits)
        for word, odd, end, follows, leads, cut in _words(pieces, spaced, known, not tick_splits):
            texts = None if word is None else _candidates(word, end)
            if texts is None:
                return MSG_GUARD_FAILED
            for index, text in enumerate(texts):
                reason = judge(text, odd, index == 0, leads, follows, cut)
                if reason:
                    return reason
    # Each word as bash reads it: escapes and brace expansions. In an expansion variant, a word
    # the command itself lacks is odd, as it is above.
    budget = _Budget()
    raw_words: set[str] = set()
    for variant in dict.fromkeys(variants):
        for bash_word in _bash_words(variant):
            if variant == command:
                raw_words.add(bash_word.raw)
            readings = _bash_readings(bash_word, budget)
            if readings is None:
                return MSG_TOO_LONG
            odd = bash_word.live or bash_word.raw not in raw_words
            for reading in readings:
                texts = _candidates(reading, len(reading))
                if texts is None:
                    return MSG_GUARD_FAILED
                for index, text in enumerate(texts):
                    reason = judge(text, odd, index == 0, bash_word.command, False, False)
                    if reason:
                        return reason
    return None
