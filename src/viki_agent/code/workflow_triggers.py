"""Whether a GitHub workflow provably can't run on a branch push or a pull request.

`safe_triggers` reads only the workflow's top-level `on:` key, line by line, with no YAML library.
It refuses what it does not understand, by design: a False means "not proven safe", never
"proven unsafe". True needs one `on` key (spelled `on`, `"on"` or `'on'`) at column 0 whose value
is a block mapping of `workflow_dispatch`, `schedule`, `release` and `push` only, where every
`push` is a block mapping of `tags` and `tags-ignore` only and each of those names a pattern: a
scalar on its line that is neither empty nor null, a one-line flow sequence holding one, or a
block list whose every item is one (`tags:` with no value, `tags: []` and `tags: ~` refuse). The
text must be one document whose top-level mapping starts at column 0, with no tab in any
indentation, no top-level key a YAML 1.1 reader could take for `on` (`On`, `true`, `yes`, ...),
and no anchor, alias or merge key at a node start anywhere outside block-scalar content. The size
cap is checked before any other work.

`starts_elsewhere` reads the same way and also takes a `push` that names its `branches`, for a
pull request that shows no check: is one still missing, or can no workflow start on it at all?
"""

from __future__ import annotations

import re

MAX_BYTES = 262_144

_ON_EVENTS = frozenset({"workflow_dispatch", "schedule", "release", "push"})
_PUSH_KEYS = frozenset({"tags", "tags-ignore"})
# These only narrow a push that names its branches.
_PATHS = frozenset({"paths", "paths-ignore"})
# A `branches` item that means itself: no pattern character, no `!`, one spelling per quote.
_LITERAL = r"[A-Za-z0-9_][A-Za-z0-9_./-]*"
_BRANCH = re.compile(rf"""(?:({_LITERAL})|"({_LITERAL})"|'({_LITERAL})')(?:[ \t]+#.*)?[ \t]*\Z""")
# Keys a YAML 1.1 reader turns into the boolean that `on` also means.
_BOOLISH = frozenset({"on", "true", "yes", "y"})
_NAME = r"[A-Za-z0-9_][A-Za-z0-9_.-]*"
_KEY = re.compile(rf"""(?:({_NAME})|"({_NAME})"|'({_NAME})'):(?:[ \t](.*))?\Z""")
_DOC_START = re.compile(r"---(?:[ \t]+#.*)?[ \t]*\Z")
_SPLIT = re.compile(r"(.*?):(?:[ \t]|\Z)")
_FLOW_NODE = re.compile(r"[\[{,:][ \t]*(?:[&*]|<<[ \t]*:)")
_MERGE = re.compile(r"<<[ \t]*:(?:[ \t]|\Z)")
_BLOCK_SCALAR = re.compile(r"[|>][1-9+-]*[ \t]*(?:#.*)?\Z")
# A tag pattern's spellings: a quoted scalar, a one-line flow sequence, each with an optional
# comment after it; a plain scalar's comment.
_QUOTED = re.compile(r"""('(?:[^']|'')*'|"(?:[^"\\]|\\.)*")(?:[ \t]+#.*)?\Z""")
_FLOW_SEQUENCE = re.compile(r"\[([^\[\]{}]*)\](?:[ \t]+#.*)?\Z")
_COMMENT = re.compile(r"[ \t]#")
# What a plain scalar may not start with to count as a pattern here: YAML's indicators.
_INDICATORS = "-?:,[]{}#&*!|>%@`'\""
_NULLS = frozenset({"", "~", "null", "Null", "NULL"})
# Line breaks YAML or a tool reads that a split at "\n" alone would miss, after CRLF is folded.
_LINE_BREAKS = ("\r", "\x85", "\N{LINE SEPARATOR}", "\N{PARAGRAPH SEPARATOR}")


def _key(line: str) -> tuple[str, bool] | None:
    """A simple `key:` line's name and whether its value on the line is empty."""
    match = _KEY.match(line)
    if match is None:
        return None
    name = match.group(1) or match.group(2) or match.group(3)
    rest = (match.group(4) or "").strip()
    return name, not rest or rest.startswith("#")


def _value(line: str) -> str:
    """A simple `key:` line's value on the line, its comment included."""
    match = _KEY.match(line)
    return (match.group(4) or "") if match is not None else ""


def _scalar(value: str) -> bool:
    """A quoted or plain scalar that is neither empty nor null, a comment after it aside."""
    quoted = _QUOTED.match(value)
    if quoted is not None:
        return len(quoted.group(1)) > 2
    if not value or value[0] in _INDICATORS:
        return False
    # The first space or tab before a `#` starts the comment; one search keeps this linear.
    hit = _COMMENT.search(value)
    plain = value if hit is None else value[: hit.start()].rstrip(" \t")
    return plain not in _NULLS


def _pattern(value: str) -> bool:
    """Whether a `tags` or `tags-ignore` value, or one item of its block list, names a pattern:
    a scalar (`_scalar`), or a one-line flow sequence with one scalar item."""
    value = value.strip(" \t")
    flow = _FLOW_SEQUENCE.match(value)
    if flow is not None:
        return any(_scalar(item.strip(" \t")) for item in flow.group(1).split(","))
    return _scalar(value)


def _other_branches(value: str, branch: str, *, item: bool = False) -> bool:
    """Whether a `branches` value (a one-line flow sequence), or with `item` one item of its block
    list, names literal branches only, none of them `branch` in any letter case."""
    value = value.strip(" \t")
    items = [value]
    if not item:
        flow = _FLOW_SEQUENCE.match(value)
        if flow is None:
            return False
        items = [part.strip(" \t") for part in flow.group(1).split(",")]
    for name in items:
        found = _BRANCH.match(name)
        literal = found and (found.group(1) or found.group(2) or found.group(3))
        if not literal or literal in _NULLS or literal.casefold() == branch.casefold():
            return False
    return True


def _is_item(line: str) -> bool:
    return line.startswith("-") and line[1:2] in ("", " ")


def _node_check(line: str, indent: int) -> tuple[bool, int | None]:
    """Whether a content line has no anchor, alias or merge key at a node start, and the column a
    block scalar it opens must be indented past (None when it opens none)."""
    column, node, dash = indent, line, indent
    while _is_item(node):
        rest = node[1:].lstrip(" ")
        dash = column
        column += len(node) - len(rest)
        node = rest
    if node[:1] in ("&", "*") or _MERGE.match(node):
        return False, None
    split = _SPLIT.match(node)
    value = node[split.end() :].lstrip(" \t") if split else node
    if value[:1] in ("&", "*"):
        return False, None
    if value[:1] in ("[", "{") and _FLOW_NODE.search(value):
        return False, None
    # A block scalar's content is indented past its key, or past the `-` of a bare item.
    return True, (column if split else dash) if _BLOCK_SCALAR.match(value) else None


def safe_triggers(text: str) -> bool:
    return _reads(text, None)


def starts_elsewhere(text: str, branch: str) -> bool:
    """Whether the workflow provably can't start on a pull request, nor on a push to `branch`:
    what `safe_triggers` takes, and a `push` whose `branches` are literal names other than
    `branch`. As there, False means "not proven"."""
    return _reads(text, branch)


def _reads(text: str, branch: str | None) -> bool:
    keys = _PUSH_KEYS if branch is None else _PUSH_KEYS | _PATHS | {"branches"}

    def named(key: str, value: str, *, item: bool = False) -> bool:
        if key == "branches":
            return branch is not None and _other_branches(value, branch, item=item)
        return _pattern(value)

    if len(text) > MAX_BYTES:
        return False
    try:
        size = len(text.encode("utf-8"))
    except UnicodeEncodeError:
        return False
    if size > MAX_BYTES or "\x00" in text:
        return False
    text = text.removeprefix("\N{ZERO WIDTH NO-BREAK SPACE}").replace("\r\n", "\n")
    if any(mark in text for mark in _LINE_BREAKS):
        return False
    on_keys = 0
    started = in_on = False
    doc_start = False
    scalar_parent: int | None = None
    level1 = level2 = None
    push_key = ""
    push_keys: set[str] = set()
    in_push = push_filled = level1_list = level2_list = False
    tags_open = False  # the push's last key has no value on its line and no item yet
    for raw in text.split("\n"):
        stripped = raw.lstrip(" \t")
        indent = len(raw) - len(stripped)
        if "\t" in raw[:indent]:
            return False
        if not stripped.strip(" \t") or stripped.startswith("#"):
            continue
        if scalar_parent is not None and indent > scalar_parent:
            continue
        scalar_parent = None
        if indent == 0:
            if not started and not doc_start and _DOC_START.match(stripped):
                doc_start = True
                continue
            key = _key(stripped)
            if key is None:
                return False
            if in_on and (level1 is None or (in_push and (not push_filled or tags_open))):
                return False
            started = True
            name, empty = key
            in_on = name == "on"
            if in_on:
                on_keys += 1
                if on_keys > 1 or not empty:
                    return False
                level1 = None
                in_push = False
            elif name.lower() in _BOOLISH:
                return False
        elif not started:
            return False
        elif in_on:
            if level1 is None:
                level1 = indent
            if indent < level1:
                return False
            if indent == level1:
                if _is_item(stripped):
                    if not level1_list:
                        return False
                else:
                    key = _key(stripped)
                    if key is None or key[0] not in _ON_EVENTS:
                        return False
                    if in_push and (not push_filled or tags_open):
                        return False
                    in_push = key[0] == "push"
                    level1_list = key[1] and not in_push
                    if in_push and not key[1]:
                        return False
                    level2 = None
                    push_filled = level2_list = tags_open = False
                    push_keys = set()
            elif in_push:
                if level2 is None:
                    level2 = indent
                if indent < level2:
                    return False
                if indent == level2 and not _is_item(stripped):
                    key = _key(stripped)
                    if key is None or key[0] not in keys or tags_open:
                        return False
                    push_key = key[0]
                    if not key[1] and not named(push_key, _value(stripped)):
                        return False
                    level2_list = tags_open = key[1]
                    push_keys.add(push_key)
                    push_filled = "branches" in push_keys or not push_keys & _PATHS
                # Past the keys' column, or a `-` at it: only an item of a key's block list.
                elif (
                    not level2_list
                    or not _is_item(stripped)
                    or not named(push_key, stripped[1:], item=True)
                ):
                    return False
                else:
                    tags_open = False
        clean, scalar_parent = _node_check(stripped, indent)
        if not clean:
            return False
    if in_on and (level1 is None or (in_push and (not push_filled or tags_open))):
        return False
    return on_keys == 1
