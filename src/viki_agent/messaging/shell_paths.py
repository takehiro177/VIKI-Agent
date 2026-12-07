r"""Vault places in shell commands: which Bot shell commands name the vault's memory, Bot memory,
`.claude` folders or instruction files, the app's data folder or Claude Code's own homes, read
from the command text.

Pure and lexical: no filesystem access, so no link, junction or short-name resolution. It reads
every token of `push_guard`'s variants (the command and its expansion variants, each split both
ways, quotes deleted), and each `=` value or embedded drive path in it, as a path. `/` and `\`
are alike; `.` and `..` fold; letter case folds; a stream name and trailing dots and spaces are
cut from each segment, as Windows stores the name.

- An absolute path (a drive, a `\\?\` or `\??\` prefix stripped, Git Bash `/c/...` and
  `/proc/cygdrive/c/...`, Cygwin or WSL drives, a root-relative `\x` on the working folder's drive,
  `~`) refuses with `MSG_VAULT` when it lies in `<vault>/bot-memory`, `<vault>/memory`,
  `<vault>/system/memory` or the app's Bot memory area, or under the vault in a `.claude` folder or
  an instruction file (`bot_fence.INSTRUCTION_NAMES`).
- It refuses with `MSG_DATA` when it is or lies in the app's data folder (`<data>`, the parent of
  the Bot memory area: the database and its journal, settings, logs, run files), except under
  `<data>/session-tmp`, where each Claude process's own temp folder is made: the hook cannot tell
  which one is this session's, so all of `session-tmp` stays open.
- It refuses with `MSG_CLAUDE_HOME` when it is or lies in one of Claude Code's homes
  (`FenceRoots.claude_homes`: `~/.claude`, `~/.claude.json`, the app's Claude home and each
  account's folder), every test below that names the data folder naming a home too, with no
  folder left open. They are a list apart from the vault's places, so a worktree's own `.claude`
  folder and instruction files are not refused.
- A relative path that holds a separator is read against the hook's working folder (the
  session's own folder when the hook names none), so `memory/x` refuses there when that folder is
  the vault. A bare word (`memory`, `AGENTS.md`, `*.md`) is not read as a path (D-3).
- `*` and `?` segments refuse when they can match such a place; an 8.3 short name (`MEMORY~1`) is
  read as a glob of the long names it can stand for (`*memory*`). A brace or `[...]` glob splits
  the word (next item).
- Where the split cannot tell what the word is (an expansion, brace, bracket or parenthesis
  glue), the word refuses when its literal absolute start reaches under the vault, or is the data
  folder's parent with a last segment (a glob too) the folder's name starts with, or with a
  separator after it (`.../Local/viki-ag{e,x}nt`, `.../vik?{-agent,}`, `.../Local/[v]iki-agent`),
  or when its literal tail
  (after the last expanded segment) has a segment matching `memory`, `bot-memory`, `.claude` or an
  instruction file name, or names the data folder (`%LOCALAPPDATA%\viki-agent\x`: its name first
  in a word holding a separator or glued right after an expansion's end or a path's separator
  (`${D}viki-agent`, `%D%viki-agent`, `$(echo d/)viki-agent`, `d/{viki-agent,x}`), or after
  its parent's name; the name as a command word, the first of a command or of a `$(` or backtick
  substitution, is the app's command, `$(viki-agent kanban list)`; when glue follows the word, a
  last segment the name starts with counts as the name, `$X/viki-ag{e,x}nt`). A word of an expansion
  variant that the command itself does not hold (it lost an expansion:
  `viki-agent${x}/app.sqlite3` read as `viki-agent/app.sqlite3`) is read the same way. A UNC,
  device or drive-relative path is read by that same tail test. A token holding more than four
  drive paths refuses as unchecked.

It cannot see a path built at run time, a bare name, a `cd` into a protected folder, or a command
run on a folder that holds one (`rm -r <vault>`). The write fence still guards the file tools.
"""

from __future__ import annotations

import itertools
import os
import re
from collections.abc import Iterable, Iterator, Sequence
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

_EXPANDS = frozenset("$%@`")
_PREFIXES = ("//?/", "//./", "/??/")
_DRIVE = re.compile(r"[a-z*?]:")
# Anywhere in a token, so an option's attached value is read too (`-oC:\x`, `-CC:\x`).
_INNER_DRIVE = re.compile(r"[a-z*?]:[\\/]", re.IGNORECASE)
_GIT_BASH = re.compile(r"/(?:proc/cygdrive/|cygdrive/|mnt/)?([a-z*?])(?=/|$)")
_SHORT = re.compile(r"~\d+")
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


def _segment(part: str) -> str:
    """One segment as Windows stores it: a stream name and trailing dots and spaces cut; an 8.3
    short name read as a glob of its long names (`memory~1` is `*memory*`)."""
    if part in (".", ".."):
        return part
    cut = part.split(":", 1)[0].rstrip(". ") or part
    return "*" + _SHORT.sub("*", cut) if _SHORT.search(cut) else cut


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
        fnmatchcase(name, glob) for glob, name in zip(pattern, place, strict=False)
    )


def _matches(segments: Iterable[str], names: frozenset[str]) -> bool:
    return any(fnmatchcase(name, segment) for segment in segments for name in names)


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


def _words(
    pieces: Sequence[_Piece], spaced: Sequence[str], known: frozenset[str] | None
) -> Iterator[tuple[str, bool, int, bool, bool, bool]]:
    """Each token, whether its word is odd (expanded or glued; in an expansion variant also a
    token the command itself lacks, `known` being the command's tokens: it lost an expansion),
    its length, whether it is glued right after an expansion's end or a path's separator
    (`${D}x`, `$(echo d/)x`, `` `echo d/`x ``, `d/{x,y}`), and whether it is a command word (a
    command's first word, or a `$(` or backtick substitution's), and whether the next token is
    glued to it (`x{a,b}`, `x[a]`: the word runs on). After a quoted or escaped token
    whose last segment can start a root's folder name that holds a space (`spaced`), also that
    token run on over the next few, joined with spaces."""
    ticks = 0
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
        if piece.loose and not piece.odd and not lost and any(s.startswith(last) for s in spaced):
            text, odd = piece.text, piece.odd
            for after in pieces[k + 1 : k + 1 + _RUN_ON]:
                text, odd = f"{text} {after.text}", odd or after.odd
                yield text, odd, len(piece.text), follows, command, False


def vault_reason(command: str, roots: FenceRoots, cwd: str | None) -> str | None:
    """Why a Bot may not run this shell command, or None. `cwd` is the hook's working folder.
    Either variant refusing refuses; roots it cannot read as absolute paths refuse."""
    if len(command) > MAX_COMMAND:
        return MSG_TOO_LONG
    # Read at call time, so bot_fence can import this module.
    from viki_agent.messaging.bot_fence import INSTRUCTION_NAMES

    vault, app_memory = _place(roots.vault), _place(roots.app_memory)
    base = (_place(cwd) if cwd else None) or _place(roots.cwd)
    if vault is None or app_memory is None or base is None or len(app_memory) < 3:
        return MSG_GUARD_FAILED
    data = app_memory[:-1]
    # The places kept beside the vault's, each with its refusal and the one folder under it
    # left open: the data folder but its `session-tmp`, and Claude Code's homes. A home is a
    # separate list, so a worktree's own `.claude` folder stays ordinary work.
    kept: list[tuple[_Place, str | None, str]] = [(data, SESSION_TMP, MSG_DATA)]
    for path in roots.claude_homes:
        claude_home = _place(path)
        if claude_home is None or len(claude_home) < 2:
            return MSG_GUARD_FAILED
        kept.append((claude_home, None, MSG_CLAUDE_HOME))
    home = os.path.expanduser("~")
    folders = [app_memory, *(vault + folder for folder in _FOLDERS)]
    inside = INSTRUCTION_NAMES | {".claude"}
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
            return fnmatchcase(root[-1], place[-1] + "*")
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
            if not fnmatchcase(root[-1], segment + "*" if open_end else segment):
                continue
            if (k == 0 and (separated or first)) or (k > 0 and tail[k - 1] == root[-2]):
                rest = tail[k + 1 :]
                if not rest or rest[0] != open_folder:
                    return True
        return False

    spaced = [
        s
        for s in (*vault, *app_memory, *(s for root, _, _ in kept[1:] for s in root))
        if any(ch.isspace() for ch in s)
    ]
    for variant, tick_splits in itertools.product(expansion_variants(command), (False, True)):
        known: frozenset[str] | None = None
        if variant != command:
            known = frozenset(p.text for p in _glued_pieces(command, tick_splits))
        pieces = _glued_pieces(variant, tick_splits)
        for word, odd, end, follows, leads, cut in _words(pieces, spaced, known):
            texts = _candidates(word, end)
            if texts is None:
                return MSG_GUARD_FAILED
            for index, text in enumerate(texts):
                # The glue and the command place belong to the word itself, not to an `=`
                # value or a drive path inside it.
                whole = index == 0
                read = _reads(text, base, None if home.startswith("~") else home)
                if any(protected(place) for place in read.places):
                    return MSG_VAULT
                for root, open_folder, message in kept:
                    if any(in_kept(place, root, open_folder) for place in read.places):
                        return message
                # An odd word with a literal absolute start that reaches under the vault. One
                # read from the working folder counts by its tail alone: `$WT/x` most likely
                # brings its own root, and `open(notes/x.md)` names an ordinary note.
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
                            head
                            and kept_tail((*head, *tail), "", named, runs_on, root, open_folder)
                        ):
                            return message
    return None
