"""The fail-closed reader of a GitHub workflow's top-level `on:` triggers."""

from __future__ import annotations

import time
from pathlib import Path

import pytest

from viki_agent.code.workflow_triggers import MAX_BYTES, safe_triggers, starts_elsewhere

REPO = Path(__file__).resolve().parents[2]

RELEASE = """\
on:
  push:
    tags:
      - 'v*'
  workflow_dispatch:
"""

JOBS = """\
jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - run: |
          make && make test
          ls *.txt
          & not an anchor in a block scalar
      - run: echo "a, b" && ls -la
"""

CASES: list[tuple[str, str, bool]] = [
    # Safe shapes.
    ("release shape", RELEASE, True),
    ("release shape with jobs", "name: Release\n" + RELEASE + "\npermissions: {}\n" + JOBS, True),
    ("flow tags value", "on:\n  push:\n    tags: ['v*']\n  workflow_dispatch:\n", True),
    ("tags-ignore only", "on:\n  push:\n    tags-ignore:\n      - 'x*'\n", True),
    ("tags and tags-ignore", "on:\n  push:\n    tags: [v1]\n    tags-ignore: [v0]\n", True),
    ("double-quoted on", '"on":\n  workflow_dispatch:\n', True),
    ("single-quoted on", "'on':\n  workflow_dispatch:\n", True),
    (
        "comment between keys",
        "on:\n  push:\n    tags: [v*]\n  # manual runs too\n  workflow_dispatch:\n",
        True,
    ),
    (
        "comment and blank lines",
        "# top\n\non:   # triggers\n\n  schedule:\n    - cron: '0 3 * * 1'\n",
        True,
    ),
    (
        "release and schedule",
        "on:\n  release:\n    types: [published]\n  schedule:\n  - cron: '0 0 * * *'\n",
        True,
    ),
    (
        "dispatch inputs",
        "on:\n  workflow_dispatch:\n    inputs:\n      level:\n"
        "        description: |\n          pick one\n",
        True,
    ),
    ("tags list at key indent", "on:\n  push:\n    tags:\n    - 'v*'\n", True),
    ("tags scalar", "on:\n  push:\n    tags: v1\n", True),
    ("tags flow with comment", "on:\n  push:\n    tags: ['v*']  # releases\n", True),
    ("tags item with comment", "on:\n  push:\n    tags:\n      - 'v*'  # releases\n", True),
    ("crlf", RELEASE.replace("\n", "\r\n"), True),
    ("leading document start", "---\n" + RELEASE, True),
    ("leading bom", "\ufeff" + RELEASE, True),
    (
        "four-space indent",
        "on:\n    push:\n        tags:\n            - v*\n    workflow_dispatch:\n",
        True,
    ),
    # The on key itself.
    ("no on key", "name: x\njobs: {}\n", False),
    ("empty text", "", False),
    ("scalar on", "on: push\n", False),
    ("flow sequence on", "on: [push, pull_request]\n", False),
    ("flow mapping on", "on: {push: {tags: [v1]}}\n", False),
    ("empty on", "on:\nname: x\n", False),
    ("on as a sequence", "on:\n  - push\n", False),
    ("on sequence at column 0", "on:\n- push\n", False),
    ("two on keys", RELEASE + '"on":\n  pull_request:\n', False),
    ("top-level true key", RELEASE + "true:\n  pull_request:\n", False),
    ("top-level On key", "On:\n  pull_request:\n", False),
    ("space before colon", "on :\n  workflow_dispatch:\n", False),
    ("escaped quoted on", '"\\x6fn":\n  pull_request:\n', False),
    ("complex key", "? on\n: pull_request\n", False),
    ("root flow mapping", "{on: pull_request}\n", False),
    ("indented root mapping", "  on:\n    workflow_dispatch:\n", False),
    ("tagged on value", "on: !!map\n  workflow_dispatch:\n", False),
    ("yaml directive", "%YAML 1.1\n---\n" + RELEASE, False),
    # Event keys.
    ("pull_request", "on:\n  pull_request:\n", False),
    ("pull_request_target", "on:\n  workflow_dispatch:\n  pull_request_target:\n", False),
    ("workflow_run", "on:\n  workflow_run:\n    workflows: [x]\n", False),
    ("workflow_call", "on:\n  workflow_call:\n", False),
    ("issue_comment", "on:\n  issue_comment:\n    types: [created]\n", False),
    ("unknown key", "on:\n  merge_group:\n", False),
    ("quoted pull_request", "on:\n  'pull_request':\n", False),
    ("line between indents", "on:\n    workflow_dispatch:\n  pull_request:\n", False),
    ("property line in on", "on:\n  !!map\n  workflow_dispatch:\n", False),
    # Push.
    (
        "push branches",
        RELEASE.replace("      - 'v*'\n", "      - 'v*'\n    branches: [main]\n"),
        False,
    ),
    ("push empty", "on:\n  push:\n  workflow_dispatch:\n", False),
    ("push empty at end", "on:\n  push:\n", False),
    ("push null", "on:\n  push: ~\n", False),
    ("push scalar", "on:\n  push: tags\n", False),
    ("push flow", "on:\n  push: {tags: [v1]}\n", False),
    ("push branches-ignore", "on:\n  push:\n    branches-ignore: [x]\n", False),
    ("push paths", "on:\n  push:\n    tags: [v1]\n    paths: ['src/**']\n", False),
    ("push paths-ignore", "on:\n  push:\n    paths-ignore: [docs]\n", False),
    ("push sequence", "on:\n  push:\n  - tags\n", False),
    ("push keys at two indents", "on:\n  push:\n      tags: [v1]\n    branches: [main]\n", False),
    ("second push block", "on:\n  push:\n    tags: [v1]\n  push:\n    branches: [main]\n", False),
    # Push tags that name no pattern (R7): fail closed.
    ("tags with no value at end", "on:\n  push:\n    tags:\n", False),
    ("tags with no value", "on:\n  push:\n    tags:\n  workflow_dispatch:\n", False),
    ("tags with no value at top", "on:\n  push:\n    tags:\nname: x\n", False),
    ("tags-ignore with no value", "on:\n  push:\n    tags-ignore:\n    tags: [v1]\n", False),
    ("tags empty flow", "on:\n  push:\n    tags: []\n", False),
    ("tags flow of nulls", "on:\n  push:\n    tags: [~, '', ]\n", False),
    ("tags null", "on:\n  push:\n    tags: ~\n", False),
    ("tags null word", "on:\n  push:\n    tags: null\n", False),
    ("tags empty string", "on:\n  push:\n    tags: ''\n", False),
    ("tags tagged", "on:\n  push:\n    tags: !!null\n", False),
    ("tags flow mapping", "on:\n  push:\n    tags: {a: b}\n", False),
    ("tags multi-line flow", "on:\n  push:\n    tags: [\n      v1,\n    ]\n", False),
    ("tags block scalar", "on:\n  push:\n    tags: |\n      v1\n", False),
    ("tags empty item", "on:\n  push:\n    tags:\n      -\n", False),
    ("tags null item", "on:\n  push:\n    tags:\n    - ~\n", False),
    ("tags mapping", "on:\n  push:\n    tags:\n      a: b\n", False),
    ("tags scalar continuation", "on:\n  push:\n    tags: v1\n      more\n", False),
    # Anchors, aliases, merge keys.
    ("alias as push", "on:\n  push: *p\n", False),
    ("anchor on on", "on: &o\n  workflow_dispatch:\n", False),
    ("merge key in push", "on:\n  push:\n    <<: *p\n", False),
    ("anchor in jobs", RELEASE + "jobs:\n  a: &job\n    runs-on: x\n", False),
    ("alias in jobs", RELEASE + "jobs:\n  b: *job\n", False),
    ("alias in a list", RELEASE + "env:\n  - *x\n", False),
    ("alias in flow", RELEASE + "env: [a, *x]\n", False),
    ("merge key in flow", RELEASE + "env: {<<: *x}\n", False),
    ("merge key in jobs", RELEASE + "jobs:\n  a:\n    <<: {x: 1}\n", False),
    # Text shape.
    ("tab indent", "on:\n\tworkflow_dispatch:\n", False),
    ("tab indent in jobs", RELEASE + "jobs:\n \tx: 1\n", False),
    ("second document", RELEASE + "---\non:\n  pull_request:\n", False),
    ("document end", RELEASE + "...\n", False),
    ("two leading document starts", "---\n---\n" + RELEASE, False),
    ("content on document start", "--- " + RELEASE, False),
    ("nul", RELEASE + "\x00", False),
    ("lone surrogate", RELEASE + "# \udc80\n", False),
    ("lone carriage return", "on:\r  workflow_dispatch:\r", False),
    ("next line break", "on:\x85  pull_request:\n", False),
    ("line separator", "on:\u2028  pull_request:\n", False),
    ("plain continuation at column 0", "name: x\ncontinued\n" + RELEASE, False),
]


@pytest.mark.parametrize(
    ("text", "safe"), [(t, s) for _, t, s in CASES], ids=[n for n, _, _ in CASES]
)
def test_safe_triggers(text: str, safe: bool) -> None:
    assert safe_triggers(text) is safe


def test_the_reader_s_source_spells_its_invisible_marks_as_escapes() -> None:
    # A literal U+FEFF, U+2028 or U+2029 splits the line for `str.splitlines()` and some tools.
    text = (REPO / "src" / "viki_agent" / "code" / "workflow_triggers.py").read_text("utf-8")
    marks = ("\N{ZERO WIDTH NO-BREAK SPACE}", "\N{LINE SEPARATOR}", "\N{PARAGRAPH SEPARATOR}")
    assert [mark for mark in marks if mark in text] == []


def test_the_repository_release_workflow_is_safe() -> None:
    text = (REPO / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert safe_triggers(text)


def test_input_above_the_cap_is_refused() -> None:
    assert MAX_BYTES == 262_144
    padded = RELEASE + "# " + "x" * (300 * 1024) + "\n"
    assert not safe_triggers(padded)
    # Under the cap in characters, over it in bytes.
    wide = RELEASE + "# " + "あ" * (MAX_BYTES // 3) + "\n"
    assert len(wide) < MAX_BYTES
    assert not safe_triggers(wide)


def test_reading_at_the_cap_is_fast() -> None:
    lines = RELEASE + "jobs:\n  a:\n    steps:\n"
    step = "      - run: echo a, b && ls -la *.txt  # comment\n"
    text = lines + step * ((MAX_BYTES - len(lines)) // len(step))
    assert len(text.encode()) <= MAX_BYTES
    long_line = RELEASE + "env: [" + ", " * ((MAX_BYTES - len(RELEASE) - 8) // 2) + "]\n"
    assert len(long_line.encode()) <= MAX_BYTES
    for sample in (text, long_line):
        started = time.perf_counter()
        safe_triggers(sample)
        assert time.perf_counter() - started < 0.5
    assert safe_triggers(text)


def test_a_long_run_of_spaces_in_a_tag_value_is_read_fast() -> None:
    head = "on:\n  push:\n    tags: a"
    text = head + " " * (MAX_BYTES - len(head) - 2) + "b\n"
    assert len(text.encode()) <= MAX_BYTES
    started = time.perf_counter()
    safe_triggers(text)
    assert time.perf_counter() - started < 0.5


@pytest.mark.parametrize(
    ("value", "safe"),
    [("v1  \t # note", True), ("# only a comment", False), ("  #x", False), ("a#b", True)],
)
def test_a_trailing_comment_is_cut_at_the_first_space_hash(value: str, safe: bool) -> None:
    assert safe_triggers(f"on:\n  push:\n    tags: {value}\n") is safe


BOT = "viki/bot-20261205-a1b2c3"


@pytest.mark.parametrize(
    ("text", "proven"), [(t, s) for _, t, s in CASES], ids=[n for n, _, _ in CASES]
)
def test_starts_elsewhere_takes_what_safe_triggers_takes(text: str, proven: bool) -> None:
    if proven:
        assert starts_elsewhere(text, BOT)


@pytest.mark.parametrize(
    ("on", "proven"),
    [
        ("  push:\n    branches: [main]\n", True),
        ("  push:\n    branches: [main, 'release/1.0', \"v2\"]  # ships\n", True),
        ("  push:\n    branches:\n      - main  # ships\n      - 'next'\n", True),
        ("  push:\n    branches:\n    - main\n  workflow_dispatch:\n", True),
        ("  push:\n    branches: [main]\n    tags: ['v*']\n", True),
        ("  push:\n    paths:\n      - 'src/**'\n    branches: [main]\n", True),
        # Patterns, exclusions and anything that is not one literal name.
        *(
            (f"  push:\n    branches: ['{name}']\n", False)
            for name in ("*", "**", "viki/**", "!main", "mai?", "main+", "[m]ain", "", "a b", "~")
        ),
        ("  push:\n    branches: [main, 'viki/*']\n", False),
        ("  push:\n    branches:\n      - main\n      - viki/**\n", False),
        ("  push:\n    branches:\n      - main\n      - '!main'\n", False),
        ("  push:\n    branches: []\n", False),
        ("  push:\n    branches: [main, ]\n", False),
        ("  push:\n    branches: main\n", False),
        ("  push:\n    branches: ~\n", False),
        ("  push:\n    branches: [null]\n", False),
        ("  push:\n    branches:\n", False),
        ("  push:\n    branches:\n      - main\n        more\n", False),
        ("  push:\n    branches:\n      - - main\n", False),
        ("  push:\n    branches: &b [main]\n", False),
        ('  push:\n    branches: ["m\\x61in"]\n', False),
        # The Bot's own branch, in any letter case.
        (f"  push:\n    branches: [main, {BOT}]\n", False),
        (f"  push:\n    branches:\n      - '{BOT.upper()}'\n", False),
        # Other filters alone say nothing about the branch.
        ("  push:\n    branches-ignore: [main]\n", False),
        ("  push:\n    branches: [main]\n    branches-ignore: [x]\n", False),
        ("  push:\n    paths: ['src/**']\n", False),
        ("  push:\n    tags: ['v*']\n    paths: ['src/**']\n", False),
        ("  push:\n    paths: ['src/**']\n    tags: ['v*']\n", False),
        ("  push:\n    paths: ['src/**']\n    branches: [main]\n    tags: ['v*']\n", True),
        ("  push:\n    paths-ignore:\n      - docs\n", False),
        ("  push:\n", False),
        # Another event beside it.
        *(
            (f"  push:\n    branches: [main]\n  {event}:\n", False)
            for event in (
                "pull_request",
                "pull_request_target",
                "merge_group",
                "workflow_run",
                "create",
                "check_run",
                "tomorrows_event",
            )
        ),
        ("  pull_request:\n    branches: [main]\n", False),
    ],
)
def test_starts_elsewhere(on: str, proven: bool) -> None:
    for text in ("on:\n" + on, "name: x\non:\n" + on + JOBS):
        assert starts_elsewhere(text, BOT) is proven
        if "branches" in on:
            assert not safe_triggers(text)  # still needs the owner's switch before a push


def test_a_branches_list_at_the_cap_is_read_fast() -> None:
    head = "on:\n  push:\n    branches: ["
    text = head + "a," * ((MAX_BYTES - len(head) - 4) // 2) + "a]\n"
    started = time.perf_counter()
    assert starts_elsewhere(text, BOT)
    assert time.perf_counter() - started < 0.5
