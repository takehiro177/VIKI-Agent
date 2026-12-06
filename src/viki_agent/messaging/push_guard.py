"""The push guard: which shell commands a Bot session may not run, read from the command text.

Pure: no I/O. `push_reason` refuses `git push` in any spelling it can see, the other ways Git
pushes or hands out a token, and every `gh` command outside a list of reads. It does not parse a
shell. It deletes quotes (PowerShell's typographic quotes too), carets and a `$` right before a
quote (bash `$'git'`), splits on whitespace and shell punctuation, and reads every token as a
possible command, so `echo git push`
is refused too, and so is the text after each `=` (a command in an environment value:
`GIT_EDITOR="git push" git commit`, `$env:X=`, cmd `set X=`) and after `::` (a remote-helper
transport: `ext::git push`). Where the split cannot tell where a word ends (an option value its
own quotes do not close as one word, an escaped one, an expansion, brace glue, a PowerShell
`(...)` in git's subcommand place), it refuses; a value they close (`-C "$WT"`) is one word,
unless a `"` sits in single quotes or right after a close (`'a"'`, `"a\"\"\"`), which PowerShell
5.1 hands Git bare.
A quoted span holding only separators (`" "`, `"("`, `">"`) is one word, so an option takes it
as its value and a `<` or `>` in it is no redirection.
An empty quoted word (`-C ""`) is read both kept, as bash passes it on, and dropped, as Windows
PowerShell 5.1 does.
A redirection's target and a file descriptor glued to its operator (`2>x`, `2>&1`, `*>x`,
`{fd}>x`, `<<EOF`) are skipped where git's or gh's options, values and command words are read,
as the shell removes them: `git >x push` refuses.
A command that turns on Git's `ext::` transport (`protocol.ext.allow` or `protocol.allow` set to
anything but `never`, `GIT_ALLOW_PROTOCOL` naming `ext`) is refused too.
It also reads the command with each shell expansion (`${x}`, `$(...)`, a backtick substitution,
`$name`, `$@`, cmd `%X%`) removed, and with each one a space, so `g${x}it push`, ``gi`:`t push``
and `git${IFS}push` refuse. Nested expansions go inside out, a pass each, up to
`EXPANSION_PASSES` levels: `gi$(echo $(true))t push` refuses, a nesting deeper than that stays
out of sight. The check is linear in the command's length.

It cannot see a command built at run time: variables, `eval` of computed text, encoded text,
scripts written then run, aliases already in a Git config, a token used by curl. GitHub branch
protection is the hard stop; this is a guard rail.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cached_property
from typing import Any, cast

MAX_COMMAND = 100_000
# How many times expansions are removed from the command, so a nesting of that many levels is
# read and a deeper one is not.
EXPANSION_PASSES = 8

MSG_PUSH = "Bots don't push. Commit on the card's branch; VIKI Agent publishes from the card."
MSG_GITHUB = (
    "Bots don't change anything on GitHub. Reading is fine (gh pr view, gh api GET); say in "
    "your reply what should change."
)
MSG_VAULT = (
    "Shell commands can't name the vault's memory, Bot memory, .claude or instruction files. "
    "Say in your reply what should change. A relative name is read against this chat's "
    "working folder; name a worktree's files by their full path."
)
MSG_DATA = (
    "Shell commands can't touch VIKI Agent's data folder. Say in your reply what should change."
)
MSG_CLAUDE_HOME = (
    "Shell commands can't touch Claude Code's own folders: ~/.claude, ~/.claude.json or a Claude "
    "account's folder. Say in your reply what should change."
)
MSG_GUARD_FAILED = "VIKI Agent couldn't check this command, so it was refused. Try again."
MSG_TOO_LONG = "This command is too long for VIKI Agent to check. Split it."

# A backslash or caret before a line break continues the line (bash, cmd): the word goes on.
_CONTINUED = re.compile(r"[\\^]\r?\n")
# bash ANSI-C and locale quoting: `$'git'` and `$"git"` are the word `git`.
_DOLLAR_QUOTE = re.compile(r"\$(?=[\"'])")
# PowerShell reads the typographic quotes as quotes: `& ‘git’ push` runs git.
_TYPOGRAPHIC = "‘’‚‛“”„"
_DELETED = str.maketrans("", "", "\"'^" + _TYPOGRAPHIC)
# A shell expansion inside a word (`g${x}it`, `gi$()t`, ``gi`:`t``, `git${IFS}push`,
# `g%X:~0,0%it`) may be empty text or a space when it runs. Its inner text stops at a brace,
# parenthesis or backtick, so an unclosed run is read in one pass; an outer one is read once the
# inner ones are gone (`gi$(echo $(true))t`), a pass at a time.
_EXPANSION = re.compile(
    r"\$\{[^{}]*\}|\$\([^()]*\)|`[^`\n]*`|\$[A-Za-z_][A-Za-z0-9_]*|\$[@*#?!$0-9-]|%[^%\s]*%"
)
# The field separator reads as a space (`git${IFS}p${x}ush`), also when it is removed alongside
# another expansion.
_IFS = re.compile(r"\$\{IFS[^{}]*\}|\$IFS(?![A-Za-z0-9_])")
# A plain braced variable no name character follows: `${WT}` is `$WT`, and the braces no longer
# split it into glued pieces (`git -C "${WT}" commit`). Not after `$` (`$${D}` is `$$` then
# `{D}`) or an escape.
_BRACED = re.compile(r"(?<![$\\`])\$\{([A-Za-z_][A-Za-z0-9_]*)\}(?![A-Za-z0-9_])")
# An expansion that is a whole word, whitespace or the command's edge on both sides.
_WHOLE_EXPANSION = re.compile(rf"(?<!\S)(?:{_EXPANSION.pattern})(?!\S)")
_SPLIT = re.compile(r"([\s;|&(){}\[\]<>,\x00]+)")
_SPLIT_TICK = re.compile(r"([\s;|&(){}\[\]<>,\x00`]+)")
# Separators a shell may not split a word at: brace expansion, globs, a PowerShell array and a
# backtick substitution glue the pieces on either side into one word.
_SOFT = frozenset(",{}[]`")
_BREAK = frozenset(";|&\r\n")
# A separator ending in one of these makes the next token a redirection's target; a `&m` or `-`
# after `>&` is that target. A here-doc's delimiter (`<<EOF`) is one too.
_REDIRECTS = ("<", ">", "<&", ">&")
# A file descriptor glued to a redirection's operator: `2>x`, PowerShell's `*>x`.
_DESCRIPTOR = re.compile(r"[0-9]+|\*")
# bash's named file descriptor, `{fd}>x`: the braces split it off, so its name sits between them.
_NAMED_DESCRIPTOR = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# The `&` of `>&`, `<&` and `&>` belongs to the redirection, not a command boundary.
_REDIRECT_AMP = re.compile(r"[<>]&|&(?=>)")
_QUOTES = frozenset("\"'" + _TYPOGRAPHIC)
# A token the split leaves empty stays a piece when it held one of these (`_pieces`).
_KEPT = _QUOTES | {"^"}
_EXPANSIONS = frozenset("$%@`")
_DRIVE = re.compile(r"[a-z]:")
_EXTENSIONS = (".exe", ".cmd", ".bat", ".com")

# Git's options before the subcommand: those taking the next word as a value, those taking
# none, and those with an attached `=value`. Letter case is folded, so `-c` is also `-C`.
_GIT_VALUE = frozenset(
    {"-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--attr-source"}
)
_GIT_FLAGS = frozenset(
    {
        "-p",
        "--paginate",
        "--no-pager",
        "--no-replace-objects",
        "--no-lazy-fetch",
        "--no-optional-locks",
        "--no-advice",
        "--bare",
        "--literal-pathspecs",
        "--glob-pathspecs",
        "--noglob-pathspecs",
        "--icase-pathspecs",
        "--html-path",
        "--man-path",
        "--info-path",
        "--exec-path",
        "-v",
        "--version",
        "-h",
        "--help",
    }
)
_GIT_ATTACHED = _GIT_VALUE | {"--exec-path", "--super-prefix", "--list-cmds"}
_PUSHES = frozenset({"push", "send-pack", "http-push"})
# Token sources and remote helpers, which push when fed a `push` line on stdin.
_PUSH_PREFIXES = ("credential", "remote-")
_PUSH_TOOLS = frozenset({"lfs", "subtree"})
_SUBCOMMAND = re.compile(r"[a-z0-9][a-z0-9._-]*")

_GH_READS: dict[str, frozenset[str]] = {
    "pr": frozenset({"view", "list", "diff", "checks", "status"}),
    "issue": frozenset({"view", "list", "status"}),
    "repo": frozenset({"view", "list"}),
    "run": frozenset({"view", "list", "watch"}),
    "release": frozenset({"view", "list"}),
    "workflow": frozenset({"view", "list"}),
    "auth": frozenset({"status"}),
}
_GH_ANY = frozenset({"search", "status"})
_GH_BARE = frozenset({"--version", "--help", "-h"})
_GH_API_WRITES = frozenset({"--field", "--raw-field", "--input"})
# Git's switches that let a remote URL run a command (`ext::sh`): `protocol.allow` also governs
# `ext` while `protocol.ext.allow` is unset, and `user` allows it from a command line.
_EXT_SWITCH = re.compile(r"protocol\.(?:ext\.)?allow(=?)(.*)")
_ALLOW_PROTOCOL = re.compile(r"git_allow_protocol(=?)(.*)")


@dataclass(frozen=True, slots=True)
class _Piece:
    """One token and what the split may have hidden about the shell word it belongs to."""

    text: str
    # The word may run past the token: quoted, expanded, escaped at its end, or glued.
    loose: bool
    # The word's text may not be the token's: expanded or glued.
    odd: bool
    # A command boundary (`;`, `|`, `&`, a line break) comes right before it.
    after_break: bool
    # A `(` comes right before it: PowerShell runs `git (echo push)` as `git push`.
    opened: bool = False
    # The word is exactly this token, closed by its own quotes (`_closed`).
    closed: bool = False
    # A redirection's target (the word after `<`, `>`, `>>`, `<<`, `<<<`, `>&`, `&>`) or a file
    # descriptor glued to its operator (`2>`, PowerShell `*>`): the shell removes it from the
    # command's words.
    redirect: bool = False
    # The separators right before it (with those of any token dropped in between).
    before: str = ""


def _soft(separator: str) -> bool:
    return bool(separator) and set(separator) <= _SOFT


def _closed(raw: str, before: str, after: str) -> bool:
    """Whether a raw token is one whole word that its own quotes close: whitespace (or the
    command's edge) on both sides, ASCII quotes only, each opened quote closed inside it, none
    escaped (`\\"`, `` `" ``, `^"`) and no escape at its end. A bash `"$@"` (any number of words)
    and cmd's `%X%` (expanded into the text before quotes are read) never close a word. Nor does
    a single-quoted span holding a `"` (`'a"'`) or a quote doubled right after its close
    (`"a\"\"\"`, PowerShell's `a"`): Windows PowerShell 5.1 passes that `"` on bare, so Git's
    argument parser may join the word with the next ones (`git -C 'a"' 'x"' push` runs
    `git -C "a x" push`). A `'` in a double-quoted span (`"O'Brien"`) keeps it closed: Git for
    Windows' git.exe reads only `"` as a quote."""
    if not (before[-1:].isspace() and (not after or after[0].isspace())):
        return False
    if raw.endswith(("\\", "^", "`")) or "$@" in raw or "%" in raw:
        return False
    quote = ""
    for k, ch in enumerate(raw):
        if ch in _TYPOGRAPHIC:
            return False
        if ch in "\"'":
            if k and raw[k - 1] in "\\`^":
                return False
            if quote == ch:
                quote = ""
            elif quote == '"':
                # Git for Windows' git.exe reads only `"` as a quote: `-C "O'Brien"` is one word.
                continue
            elif quote or (k and raw[k - 1] == ch):
                return False
            else:
                quote = ch
    return not quote and any(ch in "\"'" for ch in raw)


def _empty_word(raw: str, before: str, after: str) -> bool:
    """Whether a token made only of quotes is one whole empty word: `""`, `''` or `$''` that
    its own quotes close (`_closed`), or an even run of PowerShell's typographic quotes (`‘’`)
    with whitespace or the command's edge on both sides."""
    if not raw or not set(raw) <= _QUOTES:
        return False
    if set(raw) & set(_TYPOGRAPHIC):
        bounded = before[-1:].isspace() and (not after or after[0].isspace())
        return bounded and len(raw) % 2 == 0
    return _closed(raw, before, after)


def _pieces(command: str, *, tick_splits: bool, keep_empty: bool = False) -> list[_Piece]:
    """The tokens of one variant: quotes and carets deleted, then the backtick either deleted
    with the backslash kept (`tick_splits` false) or a separator with the backslash deleted.
    A quoted span holding only separators (`" "`, `'('`, `">"`) is one token, its text those
    separators. An empty word (`_empty_word`) is dropped, as Windows PowerShell 5.1 drops an
    empty argument; with `keep_empty` it stays as a piece, as bash passes it on. Another token
    left empty stays as a loose piece when it held a quote or caret (a piece of a quoted span the
    split cut, or bash's literal `^`); one that held only an escape is dropped."""
    joined = _DOLLAR_QUOTE.sub("", _CONTINUED.sub("", command))
    parts = (_SPLIT_TICK if tick_splits else _SPLIT).split(joined)
    pieces: list[_Piece] = []
    before = "\n"
    k = 0
    while k < len(parts):
        raw = parts[k]
        after = parts[k + 1] if k + 1 < len(parts) else ""
        k += 2
        if raw in ("'", '"') and k < len(parts) and parts[k] == raw:
            raw += after + raw
            after = parts[k + 1] if k + 1 < len(parts) else ""
            k += 2
        text = raw.translate(_DELETED).replace("\\" if tick_splits else "`", "")
        if not text and (
            not set(raw) & _KEPT or (not keep_empty and _empty_word(raw, before, after))
        ):
            before += after
            continue
        glued = _soft(before) or _soft(after)
        expanded = any(ch in _EXPANSIONS for ch in raw)
        loose = glued or expanded or raw.endswith(("\\", "^")) or any(ch in _QUOTES for ch in raw)
        arrows = "<" in before or ">" in before
        bare = _REDIRECT_AMP.sub("", before) if arrows else before
        after_break = any(ch in _BREAK for ch in bare)
        target = arrows and before.rstrip().endswith(_REDIRECTS)
        # A target's own quotes close it after its operator as after whitespace: `2>"$LOG"`.
        closed = _closed(raw, " " if target else before, after)
        redirect = (
            target
            or (after[:1] in ("<", ">") and _DESCRIPTOR.fullmatch(raw) is not None)
            or (
                before.endswith("{")
                and after[:2] in ("}<", "}>")
                and _NAMED_DESCRIPTOR.fullmatch(raw) is not None
            )
        )
        pieces.append(
            _Piece(
                text, loose, glued or expanded, after_break, "(" in before, closed, redirect, before
            )
        )
        before = after
    return pieces


def shell_variants(command: str) -> tuple[list[str], list[str]]:
    """The command's two token lists: backtick deleted with `\\` kept, and backtick as a
    separator with `\\` deleted. A Windows path survives in the first, a bash escape in the
    second."""
    return (
        [p.text for p in _pieces(command, tick_splits=False)],
        [p.text for p in _pieces(command, tick_splits=True)],
    )


def _settle(text: str, replacement: str) -> str:
    """`text` with each expansion replaced, again until nothing changes or `EXPANSION_PASSES`
    passes are done. An expansion that is a whole word (`-C $WT`) becomes an empty word (`""`),
    as `-C "$WT"` does, so an option keeps its value in place."""
    for _ in range(EXPANSION_PASSES):
        replaced = _EXPANSION.sub(replacement, _WHOLE_EXPANSION.sub('""', text))
        if replaced == text:
            break
        text = replaced
    return text


def expansion_variants(command: str) -> list[str]:
    """The command and, when it holds a shell expansion, the command with each expansion removed
    (`${IFS}` a space) and with each one a space: `g${x}it push` may run `git push`, and
    `git${IFS}push` too. Expansions nested up to `EXPANSION_PASSES` levels deep are read; a
    deeper nesting stays out of sight."""
    removed = _settle(_IFS.sub(" ", command), "")
    if removed == command:
        return [command]
    return [command, removed, _settle(command, " ")]


def command_of(tool_input: object) -> str | None:
    """The string `command` of a tool's input, or None."""
    if not isinstance(tool_input, Mapping):
        return None
    command = cast(Mapping[str, Any], tool_input).get("command")
    return command if isinstance(command, str) else None


def _command_word(token: str) -> str:
    """The program a token names: its last path segment, letter case folded, without a drive,
    a stream name, trailing dots or spaces, or a Windows program extension."""
    word = re.split(r"[\\/]", token)[-1].casefold()
    if _DRIVE.match(word):
        word = word[2:]
    word = word.split(":", 1)[0].rstrip(". ")
    if word.endswith(_EXTENSIONS):
        word = word[:-4].rstrip(". ")
    return word


def _command_words(token: str) -> list[str]:
    """The programs a token may name: the token itself, each text after an `=` (a command in an
    environment value, `GIT_EDITOR=git`), and the text after a `::` in any of those (a remote
    helper's command, `ext::git`)."""
    texts = [token, *token.split("=")[1:]]
    texts += [text.split("::", 1)[1] for text in texts if "::" in text]
    return [_command_word(text) for text in texts]


def _opens_ext(token: str) -> bool:
    """Whether a token turns on Git's `ext::` transport: `protocol.ext.allow` or
    `protocol.allow` set to anything but `never`, or named without its value
    (`GIT_CONFIG_KEY_0=protocol.ext.allow`), or `GIT_ALLOW_PROTOCOL` naming `ext`."""
    folded = token.casefold()
    switch = _EXT_SWITCH.search(folded)
    if switch is not None and not (switch[1] and switch[2] == "never"):
        return True
    allowed = _ALLOW_PROTOCOL.search(folded)
    return allowed is not None and (not allowed[1] or "ext" in allowed[2].split(":"))


def _pushes(word: str) -> bool:
    return word in _PUSHES or word.startswith(_PUSH_PREFIXES)


def _any_from(flags: list[bool]) -> list[bool]:
    """Entry k: whether any of `flags[k:]` holds; one entry longer than `flags`."""
    out = [False] * (len(flags) + 1)
    for k in range(len(flags) - 1, -1, -1):
        out[k] = flags[k] or out[k + 1]
    return out


def _bad_method(value: _Piece | None) -> bool:
    return value is None or value.odd or value.text.casefold() != "get"


class _Facts:
    """One variant's tokens and what a git or gh word reads from its place to the command's end,
    each worked out once, from the end backwards. Every git or gh word then costs a lookup, so the
    check stays linear in the command's length however many such words it holds."""

    def __init__(self, pieces: list[_Piece], shifted: bool = False) -> None:
        self.pieces = pieces
        self.folded = [p.text.casefold() for p in pieces]
        self.git_seen: dict[tuple[int, bool], str | None] = {}
        # The PowerShell reading of a variant whose expansion became an empty word and was
        # dropped: git's later words may sit one place early (`_subcommand_reason`).
        self.shifted = shifted

    @cached_property
    def any_push(self) -> bool:
        return any(map(_pushes, self.folded))

    @cached_property
    def push_from(self) -> list[bool]:
        """Entry k: a token at k or later is a pushing word."""
        return _any_from([_pushes(f) for f in self.folded])

    @cached_property
    def odd_or_push(self) -> list[bool]:
        """Entry k: a token at k or later is odd or a pushing word."""
        return _any_from(
            [p.odd or _pushes(f) for p, f in zip(self.pieces, self.folded, strict=True)]
        )

    @cached_property
    def operand(self) -> list[int]:
        """Entry k: the first token at k or later that is neither an option nor a redirection,
        or the token count."""
        n = len(self.pieces)
        out = [n] * (n + 1)
        for k in range(n - 1, -1, -1):
            piece = self.pieces[k]
            out[k] = out[k + 1] if piece.text.startswith("-") or piece.redirect else k
        return out

    @cached_property
    def word_at(self) -> tuple[list[int], list[bool]]:
        """Entry k: the first token at k or later that the shell keeps as a word (not a
        redirection, or one after a command boundary), or the token count; and whether a
        redirection skipped on the way may run on (`>"a b"`)."""
        pieces, n = self.pieces, len(self.pieces)
        at, unsure = list(range(n + 1)), [False] * (n + 1)
        for k in range(n - 1, -1, -1):
            piece = pieces[k]
            if piece.redirect and not piece.after_break:
                at[k] = at[k + 1]
                unsure[k] = (piece.loose and not piece.closed) or unsure[k + 1]
        return at, unsure

    @cached_property
    def git_options(self) -> tuple[list[int], list[bool]]:
        """Entry k: where git's options read from k end (the subcommand's place, a command
        boundary or the end), and whether one was unsure: its word may run on (quoted or
        escaped, but not closed by its own quotes: `-C "$WT"` is one word), or it is unknown, so
        the subcommand could be any later word. A redirection is skipped (`git 2>x push`)."""
        pieces, n = self.pieces, len(self.pieces)
        word_at, skip_unsure = self.word_at
        end, unsure = list(range(n + 1)), [False] * (n + 1)
        for k in range(n - 1, -1, -1):
            piece = pieces[k]
            if piece.redirect and not piece.after_break:
                end[k] = end[k + 1]
                unsure[k] = (piece.loose and not piece.closed) or unsure[k + 1]
                continue
            if piece.after_break or not piece.text.startswith("-"):
                continue
            option = self.folded[k]
            name, equals, _ = option.partition("=")
            loose = piece.loose and not piece.closed
            after = k + 1
            if option in _GIT_VALUE:
                value = word_at[after]
                if value < n and not pieces[value].after_break:
                    loose = loose or skip_unsure[after]
                    loose = loose or (pieces[value].loose and not pieces[value].closed)
                    after = value + 1
            elif option not in _GIT_FLAGS and not (equals and name in _GIT_ATTACHED):
                loose = True
            end[k], unsure[k] = end[after], loose or unsure[after]
        return end, unsure

    @cached_property
    def api_writes(self) -> list[bool]:
        """Entry k: `gh api`'s arguments read from k ask for a method but GET, a field or an
        input."""
        out = [False] * (len(self.pieces) + 2)
        for k in range(len(self.pieces) - 1, -1, -1):
            out[k] = self._api_writes_at(k, out)
        return out

    def _api_writes_at(self, k: int, out: list[bool]) -> bool:
        piece = self.pieces[k]
        text = piece.text
        if piece.redirect or not text.startswith("-"):
            return out[k + 1]
        if piece.odd:
            return True
        # A method's value is the next word the shell keeps: `-X >GET POST` sends POST.
        word_at, skip_unsure = self.word_at
        nxt, hidden = word_at[k + 1], skip_unsure[k + 1]
        after = self.pieces[nxt] if nxt < len(self.pieces) else None
        if text.startswith("--"):
            name, equals, value = self.folded[k].partition("=")
            if name in _GH_API_WRITES:
                return True
            if name != "--method":
                return out[k + 1]
            if equals:
                return _bad_method(_Piece(value, False, False, False)) or out[k + 1]
            return hidden or _bad_method(after) or out[nxt + 1]
        # Short flags combine (`-iXPOST`); a value flag takes the rest of the token or the next.
        letters = text[1:]
        for j, letter in enumerate(letters):
            if letter in "fF":
                return True
            if letter == "X":
                attached = letters[j + 1 :].removeprefix("=")
                if attached:
                    return _bad_method(_Piece(attached, False, False, False)) or out[k + 1]
                return hidden or _bad_method(after) or out[nxt + 1]
            if letter in "Hqpt":
                break
        return out[k + 1]

    @cached_property
    def not_bare(self) -> list[bool]:
        """Entry k: a token at k or later is not one of bare gh's flags."""
        return _any_from(
            [
                f not in _GH_BARE and not p.redirect
                for p, f in zip(self.pieces, self.folded, strict=True)
            ]
        )

    @cached_property
    def shows_token(self) -> list[bool]:
        """Entry k: a token at k or later asks `gh auth status` to print the token."""
        return _any_from([_shows_token(p.text) for p in self.pieces])


def _tool_reason(word: str, facts: _Facts, after: int) -> str | None:
    """`word` is a Git subcommand (or a `git-<word>` program) whose arguments start at
    `after`: a pushing one, or `lfs`/`subtree` with `push` among its first two operands."""
    if _pushes(word):
        return MSG_PUSH
    if word in _PUSH_TOOLS:
        n = len(facts.pieces)
        first = facts.operand[after]
        second = facts.operand[first + 1] if first < n else n
        if any(k < n and facts.folded[k] == "push" for k in (first, second)):
            return MSG_PUSH
    return None


def _git_reason(facts: _Facts, at: int) -> str | None:
    """`pieces[at]` names git. Skip its options to the subcommand; refuse a pushing one. When
    an option's word may run on (quoted or escaped) or is unknown, the subcommand could be any
    later word, so a later pushing or odd word refuses too."""
    pieces = facts.pieces
    ends, unsure_from = facts.git_options
    i, unsure = ends[at + 1], unsure_from[at + 1]
    if i == len(pieces) or pieces[i].after_break:
        # No subcommand here: it may arrive from elsewhere (`echo push | xargs git`).
        return MSG_PUSH if facts.any_push else None
    # Many git words can share one subcommand (`git -C git -C git x`): read it once.
    if (i, unsure) not in facts.git_seen:
        facts.git_seen[i, unsure] = _subcommand_reason(facts, i, unsure)
    return facts.git_seen[i, unsure]


def _subcommand_reason(facts: _Facts, i: int, unsure: bool) -> str | None:
    sub, word = facts.pieces[i], facts.folded[i]
    reason = _tool_reason(word, facts, i + 1)
    if reason is not None:
        return reason
    if facts.shifted:
        # `-C "$WT" commit -m "fix: x"` read as `-C commit -m "fix: x"`: only a push counts here;
        # the reading that keeps the empty word applies the rest.
        return MSG_PUSH if sub.opened or (unsure and facts.push_from[i]) else None
    if sub.odd or sub.opened or not _SUBCOMMAND.fullmatch(word):
        return MSG_PUSH
    if unsure and facts.odd_or_push[i]:
        return MSG_PUSH
    return None


def _gh_reason(facts: _Facts, at: int) -> str | None:
    """`pieces[at]` names gh. Allow only the reads in `_GH_READS`, `_GH_ANY`, a GET `api` (no
    method but GET, no field or input) and bare `gh`. An option before the command words
    refuses: gh may take the next word as its value and run another command. A redirection is
    skipped (`gh 2>x pr create`); one that may run on refuses."""
    pieces, folded, n = facts.pieces, facts.folded, len(facts.pieces)
    word_at, skip_unsure = facts.word_at
    group_at = word_at[at + 1]
    if skip_unsure[at + 1]:
        return MSG_GITHUB
    first = facts.operand[group_at]
    if first == n:
        return MSG_GITHUB if facts.not_bare[group_at] else None
    if first > group_at or pieces[group_at].odd:
        return MSG_GITHUB
    group = folded[group_at]
    if group in _GH_ANY:
        return None
    if group == "api":
        return MSG_GITHUB if facts.api_writes[group_at + 1] else None
    verb = word_at[group_at + 1]
    if (
        verb == n
        or skip_unsure[group_at + 1]
        or pieces[verb].odd
        or folded[verb] not in _GH_READS.get(group, ())
    ):
        return MSG_GITHUB
    if group == "auth" and facts.shows_token[verb + 1]:
        return MSG_GITHUB
    return None


def _shows_token(text: str) -> bool:
    """`gh auth status -t` / `--show-token` prints the token."""
    if text.startswith("--"):
        return text.casefold().startswith("--show-token")
    return text.startswith("-") and "t" in text[1:]


def _names_alias(token: str) -> bool:
    folded = token.casefold()
    return folded.startswith("alias.") or "=alias." in folded


def _variant_reason(pieces: list[_Piece], shifted: bool = False) -> str | None:
    facts = _Facts(pieces, shifted)
    uses_git = False
    for at, piece in enumerate(pieces):
        for word in _command_words(piece.text):
            if word == "git":
                uses_git = True
                reason = _git_reason(facts, at)
            elif word.startswith("git-"):
                uses_git = True
                reason = _tool_reason(word.removeprefix("git-"), facts, at + 1)
            elif word == "gh":
                reason = _gh_reason(facts, at)
            else:
                continue
            if reason is not None:
                return reason
    # A URL like `ext::sh -c ...` runs any command once Git's `ext` transport is on.
    if any(_opens_ext(p.text) for p in pieces):
        return MSG_PUSH
    # A Git alias defined in the same command (`-c alias.p=push`, `config alias.p`,
    # `GIT_CONFIG_KEY_0=alias.p`) can push under any name.
    if uses_git and any(_names_alias(p.text) for p in pieces):
        return MSG_PUSH
    return None


def _readings(text: str, tick_splits: bool) -> list[list[_Piece]]:
    """One variant's token lists: an empty word kept (bash) and, when the command holds one,
    dropped (Windows PowerShell 5.1), so `git -C "" push` and `git -C "" x push` both refuse."""
    kept = _pieces(text, tick_splits=tick_splits, keep_empty=True)
    if all(p.text for p in kept):
        return [kept]
    return [kept, _pieces(text, tick_splits=tick_splits)]


def push_reason(command: str) -> str | None:
    """Why the guard refuses this shell command, or None. Any variant refusing refuses: each
    expansion variant (`expansion_variants`), split both ways (`shell_variants`), each read with
    an empty quoted word kept and dropped (`_readings`). The dropped reading of a variant with an
    expansion removed reads git's subcommand place for a push only (`_Facts.shifted`)."""
    if len(command) > MAX_COMMAND:
        return MSG_TOO_LONG
    command = _BRACED.sub(r"$\1", command)
    for text in expansion_variants(command):
        for tick_splits in (False, True):
            for n, pieces in enumerate(_readings(text, tick_splits)):
                reason = _variant_reason(pieces, n == 1 and text != command)
                if reason is not None:
                    return reason
    return None
