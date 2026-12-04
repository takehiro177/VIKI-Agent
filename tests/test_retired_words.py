"""Guards the words the app retired in what it says to people.

The window, the CLI and the docs say Vault, Project, Main checkout, Worktree, Work home, Stage and
Bot worktree. The eight retired words below must not come back in the CLI's help and messages,
the server's string constants, `docs/*.md`, the root README or the Markdown the starter vault
ships (`src/viki_agent/resources/starter/**/*.md`, text Claude reads in people's vaults). A hit
is a failure that lists every place, grouped by file, so a sweep can fix them; the window's side
is `frontend/src/retiredWords.unit.test.ts`.

What is not scanned: code spans, fenced blocks, link targets and URLs in Markdown; docstrings,
logger calls and string constants without a space in Python (they are ids, keys and flag names);
`docs/manual` (generated) and the other folders under `docs/`. Exempt on purpose, because they
are not scanned (HTML and TypeScript): `docs/showcase/**` and `frontend/e2e/shell.shots.ts`
(both re-made in the public video re-shoot task) and `docs/blog/*.html` (dated posts, history).
A word inside an identifier (`workspace_id`, `workspaces.add.button`, `/api/v2/workspaces`) is
not a hit. `ALLOW` lists the rest: file -> exact text -> why it stays; a hit is allowed when it
begins inside that text.
"""

from __future__ import annotations

import ast
import re
from dataclasses import dataclass
from pathlib import Path

import pytest

REPO = Path(__file__).parent.parent
SRC = REPO / "src" / "viki_agent"

# Boundaries: a word glued to an identifier character, a path separator, a dotted key, a hyphen
# join or a placeholder brace is an id, not prose. `\s+` lets a phrase wrap across lines.
_BEFORE = r"(?<![\w/.{])(?<!\w-)"
_AFTER = r"(?![\w/}])(?!\.\w)(?!-\w)"
RETIRED: dict[str, re.Pattern[str]] = {
    name: re.compile(_BEFORE + body + _AFTER, re.IGNORECASE)
    for name, body in {
        "workspace": r"workspaces?",
        "code folder": r"code\s+folders?",
        "Workbench": r"workbench(?:es)?",
        "Code view": r"code\s+views?",
        "ticked folders": r"ticked\s+folders?",
        "folder group": r"folder\s+groups?",
        "task across folders": r"tasks?\s+across\s+folders?",
        "Bot code copy": r"bot\s+code\s+cop(?:y|ies)",
    }.items()
}

# file (repo-relative, "*" for every file) -> exact text -> reason it stays.
ALLOW: dict[str, dict[str, str]] = {
    "*": {
        "Slack workspace": "Slack's own product term for a team's account (third party)",
    },
    "src/viki_agent/agent_cli.py": {
        "--workspace": "the CLI flag's name stays as an id (D-7); its help and messages change",
    },
}


@dataclass(frozen=True)
class Hit:
    start: int
    end: int
    word: str


def find_retired(text: str) -> list[Hit]:
    """Every retired word in `text`, in order."""
    hits = [
        Hit(m.start(), m.end(), name)
        for name, pattern in RETIRED.items()
        for m in pattern.finditer(text)
    ]
    return sorted(hits, key=lambda hit: hit.start)


def _blank(match: re.Match[str]) -> str:
    return re.sub(r"[^\n]", " ", match.group(0))


_FENCE = re.compile(
    r"^[ \t]*(`{3,}|~{3,}).*?(?:^[ \t]*\1[`~]*[ \t]*$|\Z)", re.MULTILINE | re.DOTALL
)
_CODE_SPAN = re.compile(r"(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)")
_MASKED = (
    re.compile(r"(?<=\])\([^)\n]*\)"),  # link and image targets
    re.compile(r"^[ \t]*\[[^\]\n]+\]:[ \t]*\S+", re.MULTILINE),  # reference definitions
    re.compile(r"<[A-Za-z/][^>\n]*>"),  # HTML tags and autolinks
    re.compile(r"https?://[^\s)>\]]+"),  # bare URLs
)


def mask_markdown(text: str) -> str:
    """`text` with fenced blocks, code spans, link targets and URLs blanked, offsets and line
    breaks kept so a hit's position still maps to the original."""
    text = _FENCE.sub(_blank, text)
    text = _CODE_SPAN.sub(_blank, text)
    for pattern in _MASKED:
        text = pattern.sub(_blank, text)
    return text


def _allowed(rel: str, text: str, hit: Hit, used: set[tuple[str, str]] | None = None) -> bool:
    """True when `hit` begins inside an `ALLOW` text found in `text`; records the entry used."""
    for scope in ("*", rel):
        for allowed_text in ALLOW.get(scope, {}):
            at = text.find(allowed_text)
            while at != -1:
                if at <= hit.start < at + len(allowed_text):
                    if used is not None:
                        used.add((scope, allowed_text))
                    return True
                at = text.find(allowed_text, at + 1)
    return False


def _line_text(text: str, start: int, end: int) -> str:
    """The original lines the hit sits on, collapsed to one line and cut to about 160 chars."""
    first = text.rfind("\n", 0, start) + 1
    last = text.find("\n", end)
    line = " ".join(text[first : last if last != -1 else len(text)].split())
    if len(line) <= 160:
        return line
    word = text[start:end].split()[0]
    at = max(line.lower().find(word.lower()), 0)
    cut = max(0, at - 70)
    return ("..." if cut else "") + line[cut : cut + 160] + "..."


def prose_hits(rel: str, text: str, scanned: str | None = None) -> list[str]:
    """`file:line: "<text>"` for each retired word in `scanned` (default: `text`) that `ALLOW`
    does not cover. `scanned` is `text` with the parts to skip blanked."""
    scanned = text if scanned is None else scanned
    lines = []
    for hit in find_retired(scanned):
        if _allowed(rel, text, hit, USED):
            continue
        line = text.count("\n", 0, hit.start) + 1
        lines.append(f'{rel}:{line}: "{_line_text(text, hit.start, hit.end)}"  [{hit.word}]')
    return lines


USED: set[tuple[str, str]] = set()

# SQL text names the `workspaces` table; the table is an id, so a constant with SQL keywords in
# capitals is not prose.
_SQL = re.compile(r"\b(?:SELECT|FROM|JOIN|INSERT|UPDATE|DELETE|CREATE|ALTER|REFERENCES|WHERE)\b")

_LOG_METHODS = {"debug", "info", "warning", "warn", "error", "exception", "critical", "log"}


def _dotted_name(node: ast.expr) -> str:
    parts: list[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
    return ".".join(reversed(parts))


def message_constants(source: str) -> list[tuple[int, str]]:
    """(line, value) of every string constant in `source` that holds a space, f-string parts
    included, leaving out bare string statements (docstrings), logger-call arguments and SQL."""
    tree = ast.parse(source)
    skipped: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            skipped.add(id(node.value))
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in _LOG_METHODS
            and "log" in _dotted_name(node.func.value).lower()
        ):
            skipped.update(id(sub) for sub in ast.walk(node) if isinstance(sub, ast.Constant))
    return [
        (node.lineno, node.value)
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and " " in node.value
        and not _SQL.search(node.value)
        and id(node) not in skipped
    ]


def python_hits(rel: str, source: str) -> list[str]:
    found = []
    for lineno, value in message_constants(source):
        for hit in find_retired(value):
            if _allowed(rel, value, hit, USED):
                continue
            line = lineno + value.count("\n", 0, hit.start)
            text = _line_text(value, hit.start, hit.end)
            found.append((line, f'{rel}:{line}: "{text}"  [{hit.word}]'))
    return [text for _, text in sorted(found)]


def _markdown_files() -> list[Path]:
    starter = (SRC / "resources" / "starter").rglob("*.md")
    return sorted([*(REPO / "docs").glob("*.md"), REPO / "README.md", *starter])


def _python_files() -> list[Path]:
    return sorted(SRC.rglob("*.py"))


def _grouped(hits: list[str]) -> str:
    groups: dict[str, list[str]] = {}
    for hit in hits:
        groups.setdefault(hit.split(":", 1)[0], []).append("  " + hit)
    return "\n".join(f"{rel} ({len(rows)})\n" + "\n".join(rows) for rel, rows in groups.items())


# ---- the scanners work, on inline text ----


def test_finds_each_word_in_any_case_and_plural() -> None:
    sample = (
        "Add a workspace. Your Workspaces. Pick a Code folder; the code folders. "
        "Open the WORKBENCH or Code view. Ticked folders, a folder group, a task across folders, "
        "and the Bot code copy."
    )
    assert [hit.word for hit in find_retired(sample)] == [
        "workspace",
        "workspace",
        "code folder",
        "code folder",
        "Workbench",
        "Code view",
        "ticked folders",
        "folder group",
        "task across folders",
        "Bot code copy",
    ]


def test_finds_a_phrase_wrapped_over_two_lines() -> None:
    assert [hit.word for hit in find_retired("the code\nfolder list")] == ["code folder"]


@pytest.mark.parametrize(
    "text",
    [
        "workspace_id",
        "workspaceId",
        "the workspaces.add.button key",
        "GET /api/v2/workspaces/abc",
        "workspaces_table",
        "a code_folder and a folder_groups key",
        "the workbenchOpen flag",
        "workspace-row and app-workspace classes",
        "Added to {workspace}.",
    ],
)
def test_ignores_identifiers(text: str) -> None:
    assert find_retired(text) == []


def test_markdown_skips_code_fences_links_and_urls_but_keeps_prose() -> None:
    sample = "\n".join(
        [
            "Plain workspace prose.",
            "A `workspace_id` and ``a workspace`` span.",
            "```bash",
            "viki-agent --workspace ws1",
            "```",
            "[the guide](https://example.com/workspace/code-folder) names a Workbench.",
            "Visit https://example.com/workspace now.",
            "[ref]: https://example.com/workspace",
        ]
    )
    masked = mask_markdown(sample)
    assert len(masked) == len(sample)
    assert masked.count("\n") == sample.count("\n")
    hits = prose_hits("synthetic.md", sample, masked)
    assert [(h.split(":")[1], h.rsplit("[", 1)[1]) for h in hits] == [
        ("1", "workspace]"),
        ("6", "Workbench]"),
    ]


def test_a_planted_word_is_caught_in_docs_prose_and_a_python_constant() -> None:
    assert prose_hits("docs/x.md", "Open your Workspace page.") != []
    source = (
        'MESSAGE = "Pick a workspace first"\nKEY = "workspace_id"\n'
        'SQL = "SELECT * FROM workspaces WHERE x=1"\n'
    )
    hits = python_hits("src/viki_agent/x.py", source)
    assert len(hits) == 1
    assert hits[0].startswith("src/viki_agent/x.py:1:")


def test_a_planted_word_is_caught_in_a_starter_markdown_resource() -> None:
    starter = SRC / "resources" / "starter"
    rel = (starter / "dot-claude" / "skills" / "viki-agent" / "SKILL.md").relative_to(REPO)
    assert rel in {path.relative_to(REPO) for path in _markdown_files()}
    text = "Read a code folder's issues with `--workspace <id>`."
    hits = prose_hits(rel.as_posix(), text, mask_markdown(text))
    assert [hit.rsplit("[", 1)[1] for hit in hits] == ["code folder]"]


def test_python_skips_docstrings_logger_calls_and_space_free_constants() -> None:
    source = '''"""Module docs about a workspace."""

def f():
    """Docs about a workspace."""
    log.warning("workspace gone for %s", 1)
    self.logger.info("a workspace here")
    return "workspace", "no workspace here"
'''
    assert [hit.split(":")[1] for hit in python_hits("src/viki_agent/x.py", source)] == ["7"]


def test_allow_map_covers_third_party_and_the_flag_name_only() -> None:
    assert prose_hits("docs/x.md", "Invite them to your Slack workspace.") == []
    assert prose_hits("docs/x.md", "Invite them to your workspace.") != []
    assert python_hits("src/viki_agent/agent_cli.py", 'M = "Pass --workspace to pick one"') == []
    assert python_hits("src/viki_agent/other.py", 'M = "Pass --workspace to pick one"') != []


def test_hit_lines_say_file_line_and_text() -> None:
    (line,) = prose_hits("docs/x.md", "one\ntwo workspace three")
    assert line == 'docs/x.md:2: "two workspace three"  [workspace]'


# ---- the repository ----


def test_scans_the_cli_the_server_the_docs_and_the_readme() -> None:
    assert len(_python_files()) >= 120
    assert SRC / "agent_cli.py" in _python_files()
    names = {path.name for path in _markdown_files()}
    assert {"README.md", "using-the-app.md", "security.md"} <= names
    assert {"AGENTS.template.md", "SKILL.md"} <= names
    assert not any("manual" in path.parts for path in _markdown_files())


def test_no_retired_word_in_cli_server_docs_or_readme() -> None:
    hits: list[str] = []
    for path in _python_files():
        rel = path.relative_to(REPO).as_posix()
        hits += python_hits(rel, path.read_text(encoding="utf-8"))
    for path in _markdown_files():
        rel = path.relative_to(REPO).as_posix()
        text = path.read_text(encoding="utf-8")
        hits += prose_hits(rel, text, mask_markdown(text))
    if hits:
        pytest.fail(
            f"{len(hits)} retired word(s). Reword each (Vault, Project, Main checkout, Worktree, "
            "Work home, Stage, Bot worktree) or add a reasoned entry to ALLOW:\n" + _grouped(hits),
            pytrace=False,
        )


def test_every_allow_entry_still_occurs_and_has_a_reason() -> None:
    for scope, entries in ALLOW.items():
        for allowed_text, reason in entries.items():
            assert reason.strip(), f"{scope}: ALLOW entry needs a reason: {allowed_text!r}"
    # An entry counts as used when a hit in the repository's own files falls inside it.
    USED.clear()
    for path in _python_files():
        python_hits(path.relative_to(REPO).as_posix(), path.read_text(encoding="utf-8"))
    for path in _markdown_files():
        text = path.read_text(encoding="utf-8")
        prose_hits(path.relative_to(REPO).as_posix(), text, mask_markdown(text))
    # "*" entries are third-party terms that may be absent today; a file's own entry is there
    # because a hit needs it.
    unused = [
        (scope, allowed_text)
        for scope, entries in ALLOW.items()
        for allowed_text in entries
        if scope != "*" and (scope, allowed_text) not in USED
    ]
    assert unused == [], f"ALLOW entries no hit needs any more: {unused}"
