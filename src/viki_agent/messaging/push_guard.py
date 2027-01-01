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
anything but `never`, `GIT_ALLOW_PROTOCOL` naming `ext`) is refused too, and so is a git command
naming `help.autocorrect`. Since the owner's own Git config may turn autocorrect on, an unknown
subcommand that Git could correct to a pushing name (`git pusj`) refuses as that name would, and
so does one whose part before its first `-` Git could correct to `credential` or `remote`
(`git credentail-<x>`, as an installed `git-credential-<x>` would run).
A glob in a program name (`gi?.exe`, `g[i]t`, `g[]i]t`, `[[:lower:]]it`, `gcm gi*`) is read as
each git, gh or pushing `git-<name>` program it may match, except among the operands of a file
command that never runs them (`ls g* docs`, `cp *i* out/`); one with a `[...]` class and no `*`
that may be git or gh refuses however the command goes on (`xargs g[i]t`). An extended glob's
group (`g@(i|x)t`, `+(g)h`) is read as a `*` that refuses the same way, as extglob may be on out
of the command's sight (`bash -O extglob`). A `!(...)` group is read so and also, with the rest
of its word, as one such `*`, as bash may match the word whatever follows the group. A
command's first word holding a `[...]` pattern refuses whatever the class holds
(`./build[1].sh`, `g[" i"]t`), with `MSG_BRACKET`; the tests `[` and `[[` hold none, and four
PowerShell shapes no shell can resolve to a pushing program pass (`[IO.File]::ReadAllText(...)`,
`$h['k'] = 1`, `(Get-ChildItem)[0..9]`, `[int]$n = 3`; `_powershell_value`). Three everyday
PowerShell shapes stay refused on purpose, as their first word holds a class:
`[void]$list.Add('x')`, `[string[]]$names = 'a','b'` and `@(1,2)[0]`; `MSG_BRACKET` tells the
Bot to assign the value to a variable first. Every bracket expression that reading does not take
whole, whatever the reason (a long run of members, a quoted `]` or line break, an earlier `[` on
the line that took its text, a `[:...:]` member holding a `[`), is found from each `[` as bash
reads it, with no quotes, with the shell's own quotes, with one quote alone and with `\\"` as the
quote, and refuses when the word around it may be git or gh (`_odd_class_reason`).
It also reads the command with each shell expansion (`${x}`, `$(...)`, a backtick substitution,
`$name`, `$@`, cmd `%X%` and `!X!`, spaces included) removed, and with each one a space, so
`g${x}it push`, ``gi`:`t push`` and `git${IFS}push` refuse. Nested expansions go inside out, a
pass each, up to `EXPANSION_PASSES` levels: `gi$(echo $(true))t push` refuses, a nesting deeper
than that stays out of sight. Git Bash deletes a carriage return, so `gi\\rt push` refuses too.
The check is linear in the command's length, and each distinct word is worked out once per check
(`_Memo`).

It cannot see a command built at run time: variables, `eval` of computed text, encoded text,
scripts written then run, aliases already in a Git config, a token used by curl, or the output
of a file command run as a command or as the program. Nor does it promise to read a `]` quoted
in a way none of those readings takes (a quote two shells deep, for one), or a misspelled helper
off the list with its first `-` dropped. Nor a glob in a program name that holds a `*` and has
no letter outside its classes or groups, or no letter at all: like a lone `*` it may be any
program, and in a folder that holds gh alone it runs gh. Nor a `git-<name>` glob that does not
show its `-` (one inside a class does not count as shown) and is open at an end (a group at an
end leaves it open): it may be a pushing helper in Git's own program folder. The same holds where
the guard's own reading of a bracket expression leaves such a word open at an end. GitHub branch
protection is the hard stop; this is a guard rail.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from fnmatch import fnmatchcase
from functools import cache, cached_property
from typing import Any, cast

from viki_agent.drivers.roster import PROVIDER_HOMES, PROVIDERS

MAX_COMMAND = 100_000
# How many times expansions are removed from the command, so a nesting of that many levels is
# read and a deeper one is not.
EXPANSION_PASSES = 8

# A glob in an argument or in quoted text can be what refused a harmless command.
_IF_NEITHER = (
    " If this command does neither, a pattern such as [..][..] or ?? in it may read as git or gh: "
    "write that part another way, or use the Grep or Write tool."
)
MSG_PUSH = (
    "Bots don't push. Commit on the card's branch; VIKI Agent publishes from the card."
    + _IF_NEITHER
    + ' Put quotes around a variable: git -C "$WT" status.'
)
MSG_GITHUB = (
    "Bots don't change anything on GitHub. Reading is fine (gh pr view, gh api GET); say in "
    "your reply what should change." + _IF_NEITHER
)
AGENT_FOLDERS = PROVIDER_HOMES | {
    path
    for record in PROVIDERS
    for path, kind in record.project_paths.items()
    if kind == "folder" and "/" not in path
}
SHELL_SKILL_FOLDERS = frozenset(
    path
    for record in PROVIDERS
    if record.shell_skills
    for path in (record.home, *record.project_paths)
    if path in AGENT_FOLDERS
)
MSG_VAULT = (
    "Shell commands can't name the vault's memory, Bot memory, "
    f"{', '.join(sorted(AGENT_FOLDERS - SHELL_SKILL_FOLDERS))} or instruction files, or "
    f"its {' and '.join(sorted(SHELL_SKILL_FOLDERS))} folders once this chat read web or MCP "
    "content. Say in your reply "
    "what should change. A relative name is read against this chat's working folder; name a "
    "worktree's files by their full path."
)
MSG_DATA = (
    "Shell commands can't touch VIKI Agent's data folder. Say in your reply what should change."
)
MSG_CLAUDE_HOME = (
    "Shell commands can't touch Claude Code's own folders: ~/.claude, ~/.claude.json or a Claude "
    "account's folder. Say in your reply what should change."
)
MSG_BRACKET = (
    "A program's name can't hold a [...] pattern: the shell may match it to another program, "
    "such as git. Name the program plainly; in PowerShell, assign a value to a variable first "
    "($o = [pscustomobject]@{...}, $null = $list.Add('x'))."
)
MSG_GUARD_FAILED = "VIKI Agent couldn't check this command, so it was refused. Try again."
MSG_TOO_LONG = "This command is too long for VIKI Agent to check. Split it."

# A backslash or caret before a line break continues the line (bash, cmd): the word goes on.
_CONTINUED = re.compile(r"[\\^]\r?\n")
# A carriage return no line feed follows, which Git Bash deletes (`push_reason`), and one such
# run glued to text on both sides, where deleting it joins a word.
_LONE_CR = re.compile(r"\r(?!\n)")
_GLUED_CR = re.compile(r"\S\r+(?=\S)")
# bash ANSI-C and locale quoting: `$'git'` and `$"git"` are the word `git`.
_DOLLAR_QUOTE = re.compile(r"\$(?=[\"'])")
# PowerShell reads the typographic quotes as quotes: `& ‘git’ push` runs git.
_TYPOGRAPHIC = "‘’‚‛“”„"
_DELETED = str.maketrans("", "", "\"'^" + _TYPOGRAPHIC)
# A shell expansion inside a word (`g${x}it`, `gi$()t`, ``gi`:`t``, `git${IFS}push`,
# `g%X:~0,0%it`, cmd's delayed `g!X:~0,0!it`) may be empty text or a space when it runs. Its
# inner text stops at a brace, parenthesis or backtick, so an unclosed run is read in one pass;
# an outer one is read once the inner ones are gone (`gi$(echo $(true))t`), a pass at a time.
# cmd's `%...%` and `!...!` run to the next `%` or `!` on the line, spaces included
# (`g%ProgramFiles:C:\Program Files=%it`).
_EXPANSION = re.compile(
    r"\$\{[^{}]*\}|\$\([^()]*\)|`[^`\n]*`|\$[A-Za-z_][A-Za-z0-9_]*|\$[@*#?!$0-9-]"
    r"|%[^%\r\n]*%|![^!\r\n]*!"
)
# A glob's `[...]` class, which the split cuts apart: read as `?` (`g[i]t` may run git). As in
# bash, a `]` right after the `[` (or `[!`, `[^`) or escaped (`\]`) is a member, a `[` is a member
# unless it opens a `[:name:]`, `[=c=]` or `[.c.]` member, and the first other `]` closes it:
# `g[]i]t`, `[[:lower:]]it`, `g[\]i]t`, `g[[=]=]i]t`. A space, quote or escaped character is a
# member too, as a quoted or escaped space is (`g[" i"]t`, `g[i\ ]t`). Up to `CLASS_ITEMS` members
# are read so. A longer class is read too when no member is a `[` or an escaped `[` outside a
# `[:name:]`, `[=c=]` or `[.c.]` member: each search then stops at the next such `[`, which keeps
# it linear. Every bracket expression this reading does not take whole is read on its own by
# `_odd_class_reason`.
CLASS_ITEMS = 64
# A short `[:name:]`, `[=c=]` or `[.c.]` member; the character right after `[=` or `[.` may be
# `]` (`[=]=]`, `[.].]`). A longer member is left to `_brackets`.
_CLASS = re.compile(
    rf"\[[!^]?\]?(?:\[([:=.])\]?[^\s\[\]]{{0,16}}?\1\]|\\.|[^\]\\\r\n]){{0,{CLASS_ITEMS}}}+\]"
    rf"|\[[!^]?\]?(?:\[([:=.])\]?[^\s\[\]]{{0,16}}?\2\]|\\[^\[\r\n]|[^\[\]\\\r\n])"
    rf"{{{CLASS_ITEMS + 1},}}+\]"
)
# An extended glob's group (`@(...)`, `+(...)`, `!(...)`, `?(...)`, `*(...)`), which bash matches
# once extglob is on, as a command may turn it on out of sight (`bash -O extglob`): read as this
# mark, a `*` that refuses like a class (`_without_groups`).
_GROUP_MARK = "\x01"
_GROUP_OPENERS = frozenset("@+!?*")
_GROUP_OPEN = re.compile(r"[@+!?*]\(")
# A group's index of digits leaves one digit, which no pushing name holds: `@(1,2)[0]`.
_GROUP_DIGIT = re.compile(rf"{_GROUP_MARK}\[[0-9]+\]")
# The bracket expressions (`_odd_class_reason`) are found in tokens, under each way a shell may
# quote the command: an escape, a quoted span, or one character. The modes: no quotes, an
# expression running to its line's end as a quoted space lets it; both quotes, as the shell
# running the command reads them; one quote alone, and `\"` as the quote, as a shell run from a
# quoted string reads them (`bash -c "..."`). bash's `$'...'` holds backslash escapes, so `$'\''`
# is one quoted `'`, not a quote left open.
_ANSI = r"\$'(?:\\.|[^'\\])*+'?"
_SINGLE = r"'[^']*+'?"
_DOUBLE = r'"(?:\\.|[^"\\])*+"?'
_NESTED = r'\\"(?:(?!\\").)*+(?:\\")?'
_CLASS_TOKENS = {
    "": re.compile(r"\\.|.", re.S),
    "'\"": re.compile(rf"{_ANSI}|{_SINGLE}|{_DOUBLE}|\\.|.", re.S),
    "'": re.compile(rf"{_ANSI}|{_SINGLE}|\\.|.", re.S),
    '"': re.compile(rf"{_DOUBLE}|\\.|.", re.S),
    '\\"': re.compile(rf"{_NESTED}|\\.|.", re.S),
}
# An empty quoted word, which the shell drops before it reads a glob (`_brackets`).
_EMPTY_QUOTED = frozenset({"''", '""', "$''", '\\"\\"'})
# A backslash escape: inside `$'...'` a quote or backslash stands for itself and any other is a
# character the guard does not decode; in a word bash keeps the escaped character.
_ESCAPE = re.compile(r"\\(.)", re.S)
_LINE_ENDS = frozenset("\r\n")
_WORD_ENDS = frozenset(" \t\r\n;|&()<>`")
# Where a program's name starts within a word: after a path separator, an `=` or a `:`.
_NAME_STARTS = frozenset("/\\=:")
# How far around such an expression its word is read; a farther part reads as `*`. Every
# program the guard matches has a shorter name.
NAME_ROOM = 64
# A here-doc's opener (`<<EOF`, `<<-'EOF'`, `<<\EOF`): the lines up to its delimiter are text.
_HEREDOC = re.compile(r"(?<!<)<<-?[ \t]*\\?([\"']?)([A-Za-z0-9_.-]+)\1")
# A shell word, its quoted spans (an unclosed one runs to the end) and escaped characters kept in
# it, or one other character.
_WORD = re.compile(r"""(?:"(?:[\\`].|[^"\\`])*+"?|'[^']*+'?|[\\^].|[^\s;|&()<>`"'\\^])++|.""", re.S)
# A variable assignment before a command's program: `X=1 cmd`, `a[0]=x`.
_ASSIGNMENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=")
# PowerShell values whose `[...]` is a type or an index (`_powershell_value`). As a glob, a type
# or an index matches one of its characters. A value may end an argument of a call
# (`Combine($a[0], 'b')`).
_NAME = r"[A-Za-z_][A-Za-z0-9_]*"
_TYPE = rf"\[{_NAME}(?:\.{_NAME})*\]"
_VARIABLE = rf"\${_NAME}(?::{_NAME})?"
_TAIL = rf"(?:\.{_NAME})*,?"
_STATIC_MEMBER = re.compile(rf"{_TYPE}::{_NAME}{_TAIL}")
# After a variable an index may hold any word (`$h['key']`, `$a[$i]`), and an index may follow
# an index (`$m['k'][1]`): as classes they match one character each glued to the variable's text,
# as `${a}t` does.
_INDEXED = re.compile(rf"{_VARIABLE}(?:\.{_NAME})*(?:\[[^\]\s]+\])+{_TAIL}")
# A run of two or more indexes right after a bash or PowerShell variable (`_indexes`).
_INDEX = re.compile(r"\[([^\]\s]*)\]")
_INDEX_RUN = re.compile(rf"\$({_NAME})((?:\[[^\]\s]*\]){{2,}})")
_GROUP_INDEX = re.compile(rf"\[-?[0-9]+(?:\.\.-?[0-9]+)?\]{_TAIL}")
_TYPED = re.compile(rf"{_TYPE}{_VARIABLE}")
_GLOB = re.compile(rf"[*?{_GROUP_MARK}]")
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
_SOFT = ",{}[]`"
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
# The pushing names Git's `help.autocorrect` may run for a misspelled subcommand or a glob may
# name as `git-<name>`: `_PUSHES`, the token sources and remote helpers Git or a common install
# ships, and `_PUSH_TOOLS`.
_PUSH_NAMES = (
    *sorted(_PUSHES),
    "credential",
    "credential-cache",
    "credential-store",
    "credential-wincred",
    "credential-manager",
    "credential-manager-core",
    "credential-helper-selector",
    "credential-osxkeychain",
    "credential-libsecret",
    "remote-ext",
    "remote-fd",
    "remote-ftp",
    "remote-ftps",
    "remote-http",
    "remote-https",
    *sorted(_PUSH_TOOLS),
)
# Any other token source or remote helper an install adds (`git-credential-<x>`,
# `git-remote-<x>`): a word whose part before its first `-` is near one of these is read as that
# family's program of the same tail (`git credentail-<x>`).
_HELPER_FAMILIES = ("credential", "remote")
# Git corrects an unknown subcommand only to a command within this distance of it (`help.c`:
# similarity below 7, the distance plus one).
AUTOCORRECT_LIMIT = 5
# Git's own commands (and git-flow's) within that distance of a pushing name or a helper family.
# Git runs a command that exists as typed, so these are read as themselves.
_REAL_NEAR_PUSH = frozenset(
    [
        "am",
        "flow",
        "gc",
        "gui",
        "lfs",
        "log",
        "mktree",
        "mv",
        "p4",
        "pull",
        "refs",
        "remote",
        "repack",
        "rm",
    ]
)
# Commands every Git has, which Git picks over a pushing name they are closer to: the common
# ones `git help` lists, `am`, `gc` and `help`.
_RIVALS = [
    "add",
    "am",
    "bisect",
    "branch",
    "clone",
    "commit",
    "diff",
    "fetch",
    "gc",
    "grep",
    "help",
    "init",
    "log",
    "merge",
    "mv",
    "pull",
    "rebase",
    "reset",
    "restore",
    "rm",
    "show",
    "status",
    "switch",
    "tag",
]
# File commands that never run their operands: a glob among those (`ls g* docs`, `cp *i* out/`)
# is a file name, not a program. A glob is read as a program anywhere else, the command's first
# word included (`_variant_reason`).
_INERT = frozenset(
    {"cat", "cp", "dir", "du", "grep", "head", "ls", "mkdir", "mv", "rm", "stat", "tail", "touch"}
)
# Separators after which a new command starts: a boundary, a substitution's or a group's edge.
_STARTS = frozenset("();|&\r\n`")
# What a glob in a program name is matched against, and the program each stands for.
_GLOB_PROGRAMS = (
    ("git", "git"),
    ("git.exe", "git"),
    ("gh", "gh"),
    ("gh.exe", "gh"),
    *((f"git-{name}", f"git-{name}") for name in _PUSH_NAMES),
)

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
    return bool(separator) and not separator.strip(_SOFT)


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
    if raw.endswith(("\\", "^", "`")) or "$@" in raw or "%" in raw or _QUOTES.isdisjoint(raw):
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
        expanded = not _EXPANSIONS.isdisjoint(raw)
        loose = glued or expanded or raw.endswith(("\\", "^")) or not _QUOTES.isdisjoint(raw)
        arrows = "<" in before or ">" in before
        bare = _REDIRECT_AMP.sub("", before) if arrows else before
        after_break = not _BREAK.isdisjoint(bare)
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


def _index_member(index: re.Match[str]) -> str:
    """One index of a run after a variable as the glob matches it: an index of one letter or
    digit (quotes deleted) is a class of that one character, so it matches just that; any other
    stays a class."""
    member = index[1].translate(_DELETED)
    return member if len(member) == 1 and member.isalnum() else index[0]


def _indexes(command: str) -> str:
    """`command` with each run of indexes after a variable (`$m['k'][1]`, `$a[g][h]`) read as the
    characters its classes match (`_index_member`), so removing the variable leaves `k1` and
    `gh`, not two classes that may be any `gh`."""
    return _INDEX_RUN.sub(
        lambda run: "${" + run[1] + "}" + _INDEX.sub(_index_member, run[2]), command
    )


def expansion_variants(command: str) -> list[str]:
    """The command and, when it holds a shell expansion, the command with each expansion removed
    (`${IFS}` a space) and with each one a space: `g${x}it push` may run `git push`, and
    `git${IFS}push` too. Expansions nested up to `EXPANSION_PASSES` levels deep are read; a
    deeper nesting stays out of sight. A run of indexes after a variable is read as the
    characters it matches first (`_indexes`)."""
    indexed = _indexes(command)
    removed = _settle(_IFS.sub(" ", indexed), "")
    if removed == command:
        return [command]
    return [command, removed, _settle(indexed, " ")]


def command_of(tool_input: object) -> str | None:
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


def _command_words(token: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """The programs a token may name: the token itself, each text after an `=` (a command in an
    environment value, `GIT_EDITOR=git`), and the text after a `::` in any of those (a remote
    helper's command, `ext::git`); and, for a glob among them, each program it may match
    (`_glob_programs`)."""
    texts = [token, *token.split("=")[1:]]
    texts += [text.split("::", 1)[1] for text in texts if "::" in text]
    words = tuple(_command_word(text) for text in texts)
    return words, tuple(
        name for word in words if _GLOB.search(word) for name in _glob_programs(word)
    )


def _glob_programs(word: str, letterless: bool = False) -> list[str]:
    """The programs a glob in a program name may run, its letter case folded (`gi?.exe`,
    `.../g?.exe`, `gcm gi*`): git, gh, or a `git-<pushing name>` program when the pattern holds
    its `-` or has text at both ends (`git-pu?h`, `*-push`, `g*sh`). A pattern without a dash
    that is open at an end is read as git's own name, not as a `git-<name>` helper. A pattern
    of `*` alone, or one of wildcards with no letter or digit, matches nearly every program and
    is not read as any one program; `??` still is gh.
    A group's mark is a `*` (`_without_groups`) that stands for the letters the group held, so it
    keeps a pattern read (`@(gi)[t]`), and so does `letterless`, for a `*` the guard put there
    itself (`_odd_class_reason`)."""
    pattern = word.replace(_GROUP_MARK, "*")
    if not pattern.strip("*"):
        return []
    kept = letterless or _GROUP_MARK in word
    if not kept and "*" in pattern and not any(ch.isalnum() for ch in pattern):
        return []
    anchored = "-" in pattern or not (pattern.startswith("*") or pattern.endswith("*"))
    return [
        program
        for name, program in _GLOB_PROGRAMS
        if fnmatchcase(name, pattern) and (anchored or not name.startswith("git-"))
    ]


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


class _Memo:
    """What one `push_reason` call works out per distinct token or word, once for all its
    readings: the programs a token may name, the pushing names Git may correct a subcommand to,
    and the programs a bracket expression's word may run. A command of many distinct words then
    pays for each word once, not once per reading."""

    def __init__(self) -> None:
        self.words = cache(_command_words)
        self.names = cache(_autocorrect_names)
        self.class_names = cache(_class_programs)


class _Facts:
    """One variant's tokens and what a git or gh word reads from its place to the command's end,
    each worked out once, from the end backwards. Every git or gh word then costs a lookup, so the
    check stays linear in the command's length however many such words it holds."""

    def __init__(self, pieces: list[_Piece], memo: _Memo, shifted: bool = False) -> None:
        self.pieces = pieces
        self.memo = memo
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
    for name in facts.memo.names(word):
        reason = _tool_reason(name, facts, i + 1)
        if reason is not None:
            return reason
    return None


def _git_distance(typed: str, name: str) -> int:
    """Git's autocorrect distance from a typed subcommand to a command name (`levenshtein` in
    Git's `help.c`: swapping two neighbours costs 0, a substitution 2, a letter added 1, a
    letter dropped 3), or `AUTOCORRECT_LIMIT + 1` once it must be more than the limit."""
    over = AUTOCORRECT_LIMIT + 1
    if (
        3 * (len(typed) - len(name)) > AUTOCORRECT_LIMIT
        or len(name) - len(typed) > AUTOCORRECT_LIMIT
    ):
        return over
    before: list[int] = []
    above = list(range(len(name) + 1))
    for i, letter in enumerate(typed):
        row = [3 * (i + 1)]
        for j, wanted in enumerate(name):
            cost = min(above[j] + 2 * (letter != wanted), above[j + 1] + 3, row[j] + 1)
            if i and j and typed[i - 1] == wanted and letter == name[j - 1]:
                cost = min(cost, before[j - 1])
            row.append(cost)
        # A swap reaches back two rows, so two rows past the limit end it.
        if min(row) > AUTOCORRECT_LIMIT and min(above) > AUTOCORRECT_LIMIT:
            return over
        before, above = above, row
    return above[-1]


def _autocorrect_names(word: str) -> tuple[str, ...]:
    """The pushing names Git's `help.autocorrect` may run for the subcommand `word`: those
    within `AUTOCORRECT_LIMIT` of it that no command every Git has (`_RIVALS`) is closer to
    (`git pusj`, `git psuh`, `git lsf push`; not `git x`, which is closer to `am`), and, for a
    word whose part before its first `-` is that near a helper family, that family's program of
    the same tail (`git credentail-<x>` may run `git-credential-<x>`). The owner's own Git config
    may turn autocorrect on out of the guard's sight, so this holds with no setting in the
    command. Git's own commands run as typed (`_REAL_NEAR_PUSH`)."""
    if word in _REAL_NEAR_PUSH:
        return ()
    head, dash, tail = word.partition("-")
    listed = [name for name in _PUSH_NAMES if _git_distance(word, name) <= AUTOCORRECT_LIMIT]
    family = [f for f in _HELPER_FAMILIES if dash and _git_distance(head, f) <= AUTOCORRECT_LIMIT]
    if not listed and not family:
        # Most words are near nothing, so the rivals are read only for a near one.
        return ()
    rival = min(_git_distance(word, name) for name in _RIVALS)
    names = [name for name in listed if _git_distance(word, name) <= rival]
    if family:
        # A family's head is held against the rivals too, so `merge-base` and `rev-parse` run as
        # typed.
        rival = min(rival, *(_git_distance(head, name) for name in _RIVALS))
        names += [f"{f}-{tail}" for f in family if _git_distance(head, f) <= rival]
    return tuple(names)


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


def _names_autocorrect(token: str) -> bool:
    return "help.autocorrect" in token.casefold()


def _variant_reason(
    pieces: list[_Piece], memo: _Memo, shifted: bool = False, classed: bool = False
) -> str | None:
    facts = _Facts(pieces, memo, shifted)
    uses_git = False
    inert = False
    globbed_program = False
    for at, piece in enumerate(pieces):
        words, globbed = memo.words(piece.text)
        # A glob is read as a program except among an inert command's operands (`_INERT`).
        start = at == 0 or not _STARTS.isdisjoint(piece.before)
        if start:
            inert = words[0] in _INERT
        if start or not inert:
            words += globbed
            # A `*` matches any tail, so a file glob (`-name '[a]*'`) is read only as below.
            globbed_program = globbed_program or (bool(globbed) and "*" not in piece.text)
        for word in words:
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
    # `GIT_CONFIG_KEY_0=alias.p`) can push under any name, and `help.autocorrect` (named the same
    # ways) runs a misspelled subcommand as the command it resembles.
    if uses_git and any(_names_alias(p.text) or _names_autocorrect(p.text) for p in pieces):
        return MSG_PUSH
    # With each `[...]` class read as `?`, a program name without `*` that may be git or gh
    # refuses however the command goes on (`env g[i]t push`, `xargs g[i]t`): a bracket pattern in
    # a program name.
    if classed and globbed_program:
        return MSG_PUSH
    return None


def _without_here_doc_bodies(text: str) -> str:
    """`text` without the lines of each here-doc's body and its delimiter line."""
    kept: list[str] = []
    ends: list[str] = []
    for line in text.splitlines(keepends=True):
        if ends:
            if line.strip() == ends[0]:
                ends.pop(0)
            continue
        kept.append(line)
        ends = [opener[2] for opener in _HEREDOC.finditer(line)]
    return "".join(kept)


def _bracket_program(command: str) -> bool:
    """Whether a command's program, the first word of a command after any variable assignment,
    holds a `[...]` pattern: a `[` with a later `]` in the same shell word, its quoted spans and
    escapes kept in it (`g[" i"]t`, `./build[1].sh`), and is no PowerShell value
    (`_powershell_value`). The tests `[` and `[[` hold no `]`. Quoted text and a here-doc's body
    are not commands."""
    words = _WORD.findall(_without_here_doc_bodies(_CONTINUED.sub("", command)))
    start = True
    # Per open `(`: whether it opens a plain group (`_plain_group`).
    groups: list[bool] = []
    after_group = False
    for k, word in enumerate(words):
        if word in _STARTS:
            if word == "(":
                groups.append(_plain_group(words[k - 1] if k else ""))
            after_group = word == ")" and bool(groups) and groups.pop()
            start = True
            continue
        if start and not word.isspace() and word not in "<>":
            start = _ASSIGNMENT.match(word) is not None
            if (
                not start
                and 0 <= word.find("[") < word.rfind("]")
                and not _powershell_value(words, k, after_group)
            ):
                return True
        after_group = False
    return False


def _plain_group(before: str) -> bool:
    """Whether a `(` after the token `before` opens a plain group or a call (`(Get-ChildItem)`,
    `.Split(';')`), which bash cannot glue to a following word: at the command's edge, after
    whitespace, a boundary or another `(`, or glued to a name or a quote. Not `$(`, `<(`, `>(`,
    `=(` or an extended glob's `@(`, `?(`, `*(`, `+(`, `!(`: `$(echo gi)[t]` runs git."""
    if not before or before.isspace() or before in "(;|&":
        return True
    return before[-1].isalnum() or before[-1] in "_'\""


def _powershell_value(words: list[str], at: int, after_group: bool) -> bool:
    """Whether the program word `words[at]` is a PowerShell value no shell runs as a program its
    `[...]` names: a type's static member (`[IO.File]::ReadAllText`), an indexed variable
    (`$h['k']`, `$m['k'][1]`, `$m.Groups[1].Value`), a number or range index on a plain group
    (`(Get-ChildItem)[0..9].Name`), or a typed variable before a lone `=` (`[int]$n = 3`). As a
    bash glob, a type's member leaves a name holding `::`; a variable's indexes leave one character
    each glued to the variable's text, then the literal rest, as `${a}t` does, and the readings
    with the variable removed see those characters (`_indexes`); a bash group cannot glue
    a word to its `)` but a `case` pattern can, and a digit, `.` or `-` alone names no pushing
    program; a typed variable leaves one letter of the type glued to the variable's text, as
    `g$x` does. The guard already leaves a program built from a variable to the variable. cmd
    globs no program name, and PowerShell reads each as a value."""
    word = words[at]
    if _STATIC_MEMBER.fullmatch(word) or _INDEXED.fullmatch(word):
        return True
    if after_group and _GROUP_INDEX.fullmatch(word):
        return True
    if not _TYPED.fullmatch(word):
        return False
    # Only blanks on the same line: after a line break, `=` starts another command.
    following = (words[j] for j in range(at + 1, len(words)) if words[j] not in " \t")
    return next(following, "") == "="


def _without_groups(text: str, open_end: bool = False) -> str:
    """`text` with each extended glob's group that a `)` closes, nested ones in it, replaced by
    `_GROUP_MARK`: `g@(i|x)t` may run git. With `open_end`, a `!(...)` group is an open end, as
    bash may match the word whatever follows it: the group and the rest of its word become one
    mark, so `git.exe*!(n)q` reads as `git.exe*` and a mark. Parentheses are paired in one pass,
    so this is linear."""
    closes: dict[int, int] = {}
    opened: list[int] = []
    for k, ch in enumerate(text):
        if ch == "(":
            opened.append(k)
        elif ch == ")" and opened:
            closes[opened.pop()] = k
    out: list[str] = []
    k = 0
    while k < len(text):
        if text[k] in _GROUP_OPENERS and k + 1 in closes:
            out.append(_GROUP_MARK)
            negated, k = open_end and text[k] == "!", closes[k + 1] + 1
            while negated and k < len(text) and (k in closes or text[k] not in _WORD_ENDS):
                k = closes[k] + 1 if k in closes else k + 1
        else:
            out.append(text[k])
            k += 1
    return "".join(out)


def _globbed(text: str, open_end: bool = False) -> str | None:
    """`text` with each `[...]` class read as `?` and each extended glob's group as a mark (a
    `!(...)` group an open end with `open_end`, `_without_groups`), or None when it holds
    neither."""
    read = _without_groups(text, open_end) if _GROUP_OPEN.search(text) else text
    read = _CLASS.sub("?", _GROUP_DIGIT.sub(_GROUP_MARK + "0", read))
    return None if read == text else read


@dataclass(frozen=True, slots=True)
class _Brackets:
    """One quoting mode's tokens of a command (`_CLASS_TOKENS`) and the bracket expressions in
    them as bash may read them: start token to closing token, and back."""

    text: str
    starts: list[int]
    kinds: list[str]
    spans: dict[int, int]
    opens: dict[int, int]
    runs_on: dict[int, int]

    def token(self, k: int, room: int, tail: bool) -> str:
        """Token k's text as its word holds it, quotes deleted and a `$'...'` span's escapes
        read (a `$` alone before a quote is that quoting, so it reads as nothing), at least
        `room` characters of it where it has them (its end with `tail`)."""
        start, end = self.starts[k], self.starts[k + 1]
        if self.text.startswith("$'", start):
            # An escape is two characters, so twice the room holds `room` characters of the word.
            inner = self.text[start + 2 : end].removesuffix("'")
            inner = inner[-2 * room :] if tail else inner[: 2 * room]
            return _ESCAPE.sub(lambda m: m[1] if m[1] in "'\"\\" else "?", inner)
        start, end = (max(start, end - room), end) if tail else (start, min(end, start + room))
        return self.text[start:end].translate(_DELETED)


def _brackets(text: str, mode: str) -> _Brackets:
    """The bracket expressions of `text` in `mode`: any members (a bare or escaped `[`, POSIX
    members, a quoted or escaped `]`, a leading `!`, `^` or `]`), ending at the first closing `]`
    before the line ends, or in a quoting mode before the word ends. As in bash, a `[:`, `[=` or
    `[.` member runs to the next `:]`, `=]` or `.]` whatever it holds (`[:a[b:]`, `[=]=]`), and a
    `[` that opens none is a plain member. Every `[` is read as a start unless an earlier one in
    the same stretch of text between word ends already holds it as a member (`[[i]`): in the
    no-quote mode an expression may run across a space a quote would hide, and then the `[` after
    that space starts one too, so an earlier `[` on the line cannot hide a later expression
    (`echo [ ; g[i]t`). One pass makes the tokens, backward passes find each token's next member
    end and closing `]`, and one finds the expressions, so it is linear."""
    ends = _WORD_ENDS if mode else _LINE_ENDS
    starts: list[int] = []
    kinds: list[str] = []
    for match in _CLASS_TOKENS[mode].finditer(text):
        token = match[0]
        starts.append(match.start())
        kinds.append(token if len(token) == 1 else "")
    count = len(kinds)
    starts.append(len(text))
    ahead = [*kinds, "", "", "", "", ""]
    # Entry j, per `:`, `=` and `.`: the first `:]`, `=]` or `.]` at token j or later before the
    # expression must end, or `count`.
    member_end = {mark: [count] * (count + 1) for mark in ":=." if f"[{mark}" in text}
    for mark, found in member_end.items():
        for j in range(count - 1, -1, -1):
            kind = kinds[j]
            if kind == mark and ahead[j + 1] == "]":
                found[j] = j
            elif kind not in ends:
                found[j] = found[j + 1]
    # Entry j: the first closing `]` at token j or later before the expression must end, a
    # named member at j skipped whole.
    close = [count] * (count + 2)
    for j in range(count - 1, -1, -1):
        kind = kinds[j]
        if kind == "]":
            close[j] = j
        elif kind in ends:
            close[j] = count
        elif kind == "[" and ahead[j + 1] in member_end and j + 2 < count:
            found = member_end[ahead[j + 1]][j + 2]
            close[j] = close[found + 2] if found < count else close[j + 1]
        else:
            close[j] = close[j + 1]
    # Entry e, a `]` right after a one-character `[=c=]` member: the farthest closing `]` the
    # expression may run on to. For a character the member does not match, bash takes that `]` as
    # a member and reads on to the next closing `]`, and so on (`[[=x=]][i]` matches `i`).
    runs_on: dict[int, int] = {}
    for e in range(count - 1, 4, -1) if "=]]" in text else ():
        if kinds[e] == "]" and kinds[e - 5 : e] == ["[", "=", kinds[e - 3], "=", "]"]:
            farther = close[e + 1]
            if farther < count:
                runs_on[e] = runs_on.get(farther, farther)

    def after_empty(k: int) -> int:
        """The first token at k or later that is no empty quoted word, which the shell drops
        before the glob is read (`[""]i]` is `[]i]`)."""
        while k < count and not kinds[k] and text[starts[k] : starts[k + 1]] in _EMPTY_QUOTED:
            k += 1
        return k

    spans: dict[int, int] = {}
    held = -1
    for j in range(count):
        kind = kinds[j]
        if kind in _WORD_ENDS:
            held = -1
        if kind != "[" or j < held:
            continue
        first = after_empty(j + 1)
        if first < count and kinds[first] in ("!", "^"):
            first = after_empty(first + 1)
        end = close[first + 1 if first < count and kinds[first] == "]" else first]
        if first < end < count:
            spans[j] = end
            held = end
    # Where expressions share a closing `]`, the later start, in the same word, is the neighbour.
    opens = {end: j for j, end in spans.items()}
    return _Brackets(text, starts, kinds, spans, opens, runs_on)


def _class_word(b: _Brackets, at: int, end: int, middle: str = "?") -> str:
    """The word around the expression from token `at` to `end`, the expression read as `middle`:
    to a word's end each way, before it only from where a program's name starts, a neighbouring
    expression as `?`, and past `NAME_ROOM` characters `*`. An escape before the expression is
    kept with its backslash, which bash drops and a Windows path reads as a separator
    (`_class_programs` reads both)."""
    before: list[str] = []
    size, k = 0, at - 1
    while k >= 0 and size <= NAME_ROOM:
        if k in b.opens:
            before.append("?")
            size, k = size + 1, b.opens[k] - 1
            continue
        kind = b.kinds[k]
        if kind in _WORD_ENDS or kind in _NAME_STARTS:
            break
        part = b.token(k, NAME_ROOM + 1, tail=True)
        before.append(part)
        size, k = size + len(part), k - 1
    if size > NAME_ROOM:
        before.append("*")
    after: list[str] = []
    size, k, count = 0, end + 1, len(b.kinds)
    while k < count and size <= NAME_ROOM:
        if k in b.spans:
            after.append("?")
            size, k = size + 1, b.spans[k] + 1
            continue
        kind, raw = b.kinds[k], b.text[b.starts[k]]
        if kind in _WORD_ENDS:
            break
        part = b.token(k, NAME_ROOM + 1, tail=False)
        if not kind and raw == "\\":
            part = part[1:]
        after.append(part)
        size, k = size + len(part), k + 1
    if size > NAME_ROOM:
        after.append("*")
    return "".join(reversed(before)) + middle + "".join(after)


def _class_programs(word: str, letterless: bool = False) -> tuple[str, ...]:
    """The programs a class word (`_class_word`) may run as a program's name, its escapes read as
    a Windows path reads them (`C:\\tools\\g?t.exe`) and as bash reads them (`\\g` is `g`)."""
    for text in (word, _ESCAPE.sub(r"\1", word)):
        programs = _glob_programs(_command_word(text), letterless)
        if programs:
            return tuple(programs)
    return ()


def _odd_class_reason(text: str, memo: _Memo) -> str | None:
    """Why a bracket expression that `_CLASS` does not read whole makes a word that may run git
    or gh, or None. Each expression of each quoting mode (`_brackets`) that is not exactly one of
    `_CLASS`'s matches, whatever the reason (a quoted `]` or line break, an earlier `[` that took
    its text, a long run of members), is read as a class matching any one character, in its word
    (`_class_word`). As a class matches one character, `g[[iii...]t`, `g[i"]"]t` and
    `echo [ ; g[i]t` may run git."""
    if "[" not in text or "]" not in text:
        return None
    whole = {(m.start(), m.end() - 1) for m in _CLASS.finditer(text)}
    modes = ["", "'\"", *(q for q in ("'", '"', '\\"') if q in text)]
    for mode in modes:
        b = _brackets(text, mode)
        for at, end in b.spans.items():
            words = (
                [] if (b.starts[at], b.starts[end]) in whole else [(_class_word(b, at, end), False)]
            )
            if end in b.runs_on:
                # Running on past `]` it still matches one character, and the text between the
                # nearest and the farthest end may match any run: `?*` covers every end at once.
                words.append((_class_word(b, at, b.runs_on[end], "?*"), True))
            for word, letterless in words:
                programs = memo.class_names(word, letterless)
                if programs:
                    return MSG_GITHUB if set(programs) == {"gh"} else MSG_PUSH
    return None


def _readings(text: str, tick_splits: bool) -> list[list[_Piece]]:
    """One variant's token lists: an empty word kept (bash) and, when the command holds one,
    dropped (Windows PowerShell 5.1), so `git -C "" push` and `git -C "" x push` both refuse."""
    kept = _pieces(text, tick_splits=tick_splits, keep_empty=True)
    if all(p.text for p in kept):
        return [kept]
    return [kept, _pieces(text, tick_splits=tick_splits)]


def push_reason(command: str) -> str | None:
    """Why the guard refuses this shell command, or None: its words (`_word_reason`), then its
    bracket expressions (`_odd_class_reason`), then a `[...]` pattern in a program's name, with
    its own message (`_bracket_program`). Git Bash deletes every carriage return from the text
    it reads (`gi\\rt push` runs `git push`), while other shells read one as a break. So the
    words of a command with a run of carriage returns glued to text on both sides are read both
    ways, the text without them only as bash reads it; one beside whitespace or before a line
    feed only drops a break, which the guard reads as stricter. Bracket expressions are bash's
    globs, so they are read in the text without carriage returns."""
    if len(command) > MAX_COMMAND:
        return MSG_TOO_LONG
    memo = _Memo()
    bash_text = _LONE_CR.sub("", command)
    reason = _word_reason(command, memo)
    if reason is None and _GLUED_CR.search(command):
        reason = _word_reason(bash_text, memo, bash_only=True)
    if reason is None:
        reason = _class_reason(bash_text, memo)
    if reason is None and any(map(_bracket_program, {command, bash_text})):
        reason = MSG_BRACKET
    return reason


def _class_reason(command: str, memo: _Memo) -> str | None:
    """Why a bracket expression `_CLASS` does not read whole makes a word git or gh
    (`_odd_class_reason`), in the command and with its expansions removed, its groups as marks
    too, or None."""
    for text in expansion_variants(_BRACED.sub(r"$\1", command))[:2]:
        grouped = _without_groups(text) if _GROUP_OPEN.search(text) else text
        for read in (text, grouped) if grouped != text else (text,):
            reason = _odd_class_reason(read, memo)
            if reason is not None:
                return reason
    return None


def _word_reason(command: str, memo: _Memo, bash_only: bool = False) -> str | None:
    """Why the guard refuses this shell command's words, or None. Any variant refusing refuses:
    each expansion variant (`expansion_variants`), also with each `[...]` glob class read as `?`
    (`_globbed`), split both ways (`_pieces`), each read with an empty quoted word kept
    and dropped (`_readings`). The dropped reading of a variant changed from the command reads
    git's subcommand place for a push only (`_Facts.shifted`). With `bash_only`, the readings
    that are PowerShell's (a backslash kept, an empty word dropped) are left out."""
    command = _BRACED.sub(r"$\1", command)
    texts = expansion_variants(command)
    plain = len(texts)
    texts += [g for g in map(_globbed, texts) if g is not None]
    if "!(" in command:
        # A `!(...)` group is read as a mark and, as bash may match its word whatever follows
        # it, as an open end too.
        opened = (_globbed(text, open_end=True) for text in texts[:plain])
        texts += [g for g in opened if g is not None and g not in texts]
    for k, text in enumerate(texts):
        for tick_splits in (True,) if bash_only else (False, True):
            if bash_only:
                readings = [_pieces(text, tick_splits=True, keep_empty=True)]
            else:
                readings = _readings(text, tick_splits)
            for n, pieces in enumerate(readings):
                reason = _variant_reason(pieces, memo, n == 1 and text != command, k >= plain)
                if reason is not None:
                    return reason
    return None
