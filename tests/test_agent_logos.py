"""Guard for the bundled coding-agent icons and the README's list of supported agents.

Each check is a pure function that takes paths or text and returns problem strings; the tests run
them on the real repo (expect no problems) and on temp copies seeded with one defect each.
"""

from __future__ import annotations

import hashlib
import re
import shutil
from collections.abc import Sequence
from pathlib import Path

import pytest

from viki_agent.code.terminal_roster import AGENTS, SHELL_ID, Agent

REPO = Path(__file__).parent.parent
LOGOS = REPO / "frontend" / "public" / "logos" / "agents"
DOC = REPO / "docs" / "agent-logos.md"
README = REPO / "README.md"
MAX_BYTES = 65_536
ICON_PATH = "frontend/public/logos/agents/"

_FILE = re.compile(r"^(?P<id>[a-z0-9]+)(?P<dark>-dark)?\.(?:svg|png)$")
_ROW = re.compile(r"^\| `([^`]+)` \| `([0-9a-f]{64})` \| `([0-9a-f]{64})` \|\s*$", re.M)
_TITLE = re.compile(rb"<title>.*?</title>", re.S | re.I)
_SVG_BAD = (
    ("script", re.compile(r"<script", re.I)),
    ("foreignObject", re.compile(r"<foreignobject", re.I)),
    ("event handler", re.compile(r"\bon\w+\s*=", re.I)),
    ("javascript: url", re.compile(r"javascript:", re.I)),
    ("@import", re.compile(r"@import", re.I)),
    ("scheme separator", re.compile(r"://")),
    ("character reference", re.compile(r"&#")),
    ("doctype or entity", re.compile(r"<!(?:doctype|entity)", re.I)),
)
# A namespace URI names a vocabulary, it is never fetched, so it is removed before the checks.
_XMLNS = re.compile(r"""\sxmlns(?::[\w.-]+)?\s*=\s*(?:"[^"]*"|'[^']*')""", re.I)
_HREF = re.compile(r"""\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.I)
_URL_FN = re.compile(r"url\(\s*((?:&quot;|[\"'\s])*)(.?)", re.I)


def _files(folder: Path) -> list[Path]:
    return sorted(p for p in folder.iterdir() if p.is_file())


def icon_set_problems(folder: Path, agent_ids: Sequence[str]) -> list[str]:
    problems: list[str] = []
    names = [p.name for p in _files(folder)]
    for agent_id in agent_ids:
        plain = [n for n in names if n in (f"{agent_id}.svg", f"{agent_id}.png")]
        dark = [n for n in names if n in (f"{agent_id}-dark.svg", f"{agent_id}-dark.png")]
        if len(plain) != 1:
            problems.append(f"{agent_id}: expected exactly one icon file, found {plain}")
        if len(dark) > 1:
            problems.append(f"{agent_id}: more than one dark file {dark}")
    known = {f"{i}{d}" for i in agent_ids for d in ("", "-dark")}
    for name in names:
        match = _FILE.match(name)
        stem = name.rsplit(".", 1)[0]
        if not match or stem not in known:
            problems.append(f"{name}: belongs to no roster agent")
    if SHELL_ID in agent_ids:
        problems.append(f"{SHELL_ID}: the shell id is in the agent list")
    if any(n.startswith(SHELL_ID) for n in names):
        problems.append(f"{SHELL_ID}: the shell must have no icon file")
    return problems


def hash_problems(folder: Path, doc_text: str) -> list[str]:
    problems: list[str] = []
    head = doc_text.find("| File | Upstream SHA-256 | Bundled SHA-256 |")
    if head < 0:
        return ["hash table not found"]
    rows: dict[str, tuple[str, str]] = {}
    for name, upstream, bundled in _ROW.findall(doc_text[head:]):
        if name in rows:
            problems.append(f"{name}: listed twice in the hash table")
        rows[name] = (upstream, bundled)
    on_disk = {p.name for p in _files(folder)}
    for name in sorted(on_disk - rows.keys()):
        problems.append(f"{name}: bundled but not in the hash table")
    for name in sorted(rows.keys() - on_disk):
        problems.append(f"{name}: in the hash table but not bundled")
    for name in sorted(on_disk & rows.keys()):
        upstream, bundled = rows[name]
        data = (folder / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != bundled:
            problems.append(f"{name}: bundled hash differs from the file")
        # Only SVGs are checked against upstream: vibe.png is the PNG inside a served .ico, so
        # its upstream hash is the container's.
        if name.endswith(".svg") and hashlib.sha256(_TITLE.sub(b"", data)).hexdigest() != upstream:
            problems.append(f"{name}: upstream hash differs from the file without its titles")
    return problems


def svg_problems(folder: Path) -> list[str]:
    problems: list[str] = []
    for path in _files(folder):
        if not path.name.endswith(".svg"):
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        text = _XMLNS.sub("", text)
        problems += [f"{path.name}: {what}" for what, rx in _SVG_BAD if rx.search(text)]
        for m in _HREF.finditer(text):
            if not (m.group(1) or m.group(2) or "").lstrip().startswith("#"):
                problems.append(f"{path.name}: href outside the file")
        for m in _URL_FN.finditer(text):
            if m.group(2) != "#":
                problems.append(f"{path.name}: url() outside the file")
    return problems


def size_problems(folder: Path) -> list[str]:
    return [
        f"{p.name}: {p.stat().st_size} bytes is over {MAX_BYTES}"
        for p in _files(folder)
        if p.stat().st_size > MAX_BYTES
    ]


def readme_problems(readme_text: str, agents: Sequence[Agent], folder: Path = LOGOS) -> list[str]:
    start = readme_text.find("## Supported agents")
    if start < 0:
        return ["README has no '## Supported agents' section"]
    end = readme_text.find("\n## ", start + 1)
    section = readme_text[start : end if end >= 0 else len(readme_text)]
    chips = re.findall(r'<a href="([^"]*)">(.*?)</a>', section, re.S)
    on_disk = {p.name for p in _files(folder)}
    problems: list[str] = []
    for agent in agents:
        mine = [body for url, body in chips if url == agent.url]
        if len(mine) != 1:
            problems.append(f"{agent.id}: expected one chip for {agent.url}, found {len(mine)}")
            continue
        body = mine[0]
        if agent.label not in re.sub(r"<[^>]*>", "", body):
            problems.append(f"{agent.id}: chip does not name {agent.label!r}")
        for path in re.findall(r'(?:src|srcset)="([^"]*)"', body):
            if not path.startswith(ICON_PATH) or path[len(ICON_PATH) :] not in on_disk:
                problems.append(f"{agent.id}: chip names a missing file {path}")
        light = re.findall(r'<img\b[^>]*\bsrc="([^"]*)"', body)
        want = [n for n in (f"{agent.id}.svg", f"{agent.id}.png") if n in on_disk]
        if [x[len(ICON_PATH) :] for x in light] != want:
            problems.append(f"{agent.id}: chip's light icon is not {want}")
        dark_files = [n for n in (f"{agent.id}-dark.svg", f"{agent.id}-dark.png") if n in on_disk]
        dark_src = re.findall(
            r'<source\b[^>]*prefers-color-scheme: dark[^>]*\bsrcset="([^"]*)"', body
        )
        if [x[len(ICON_PATH) :] for x in dark_src] != dark_files:
            problems.append(f"{agent.id}: chip's dark source is not {dark_files}")
        if dark_files and "<picture" not in body:
            problems.append(f"{agent.id}: dark file exists but the chip has no <picture>")
    known = {a.url for a in agents}
    problems += [f"{url}: chip for no roster agent" for url, _ in chips if url not in known]
    return problems


# --- the real repo -----------------------------------------------------------------------


def test_roster_icon_set_is_complete() -> None:
    assert icon_set_problems(LOGOS, [a.id for a in AGENTS]) == []


def test_bundled_hashes_match_the_sources_page() -> None:
    assert hash_problems(LOGOS, DOC.read_text(encoding="utf-8")) == []


def test_svgs_are_inert() -> None:
    assert svg_problems(LOGOS) == []


def test_icons_are_small() -> None:
    assert size_problems(LOGOS) == []


def test_readme_lists_every_agent_once() -> None:
    assert readme_problems(README.read_text(encoding="utf-8"), AGENTS) == []


# --- seeded defects ----------------------------------------------------------------------


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    dest = tmp_path / "agents"
    shutil.copytree(LOGOS, dest)
    return dest


IDS = [a.id for a in AGENTS]


def test_missing_icon_is_named(folder: Path) -> None:
    (folder / "aider.png").unlink()
    assert any("aider" in p for p in icon_set_problems(folder, IDS))


def test_duplicate_icon_is_named(folder: Path) -> None:
    shutil.copy(folder / "claude.svg", folder / "claude.png")
    assert any("claude" in p for p in icon_set_problems(folder, IDS))


def test_second_dark_file_is_named(folder: Path) -> None:
    shutil.copy(folder / "cline-dark.svg", folder / "cline-dark.png")
    assert any("cline" in p and "dark" in p for p in icon_set_problems(folder, IDS))


def test_stray_file_is_named(folder: Path) -> None:
    (folder / "stray.svg").write_text("<svg/>", encoding="utf-8")
    assert any("stray.svg" in p for p in icon_set_problems(folder, IDS))


def test_shell_icon_is_named(folder: Path) -> None:
    (folder / f"{SHELL_ID}.svg").write_text("<svg/>", encoding="utf-8")
    assert any(SHELL_ID in p for p in icon_set_problems(folder, IDS))


def test_changed_bytes_are_named(folder: Path) -> None:
    with (folder / "gemini.png").open("ab") as f:
        f.write(b"x")
    problems = hash_problems(folder, DOC.read_text(encoding="utf-8"))
    assert any("gemini.png" in p for p in problems)


def test_altered_svg_artwork_is_named(folder: Path) -> None:
    path = folder / "kilo.svg"
    path.write_bytes(path.read_bytes().replace(b"<svg", b"<svg data-x='1'", 1))
    problems = hash_problems(folder, DOC.read_text(encoding="utf-8"))
    assert any("kilo.svg" in p and "upstream" in p for p in problems)


def test_unlisted_file_is_named(folder: Path) -> None:
    (folder / "extra.png").write_bytes(b"x")
    assert any("extra.png" in p for p in hash_problems(folder, DOC.read_text(encoding="utf-8")))


def test_missing_table_row_is_named(folder: Path) -> None:
    doc = "\n".join(
        line
        for line in DOC.read_text(encoding="utf-8").splitlines()
        if "| `amp.svg` | `" not in line
    )
    assert any("amp.svg" in p for p in hash_problems(folder, doc))


@pytest.mark.parametrize(
    ("what", "snippet"),
    [
        ("script", "<script>1</script>"),
        ("foreignObject", "<foreignObject/>"),
        ("event handler", '<rect onload="x()"/>'),
        ("javascript: url", '<a href="javascript:x()"/>'),
        ("scheme separator", '<image xlink:href="https://example.com/a.png"/>'),
        ("href outside", '<image href="data:image/png;base64,AA=="/>'),
        ("character reference", '<image href="&#104;ttp://x"/>'),
        ("href outside", '<image href="ftp:x"/>'),
        ("href outside", '<image href="file:x"/>'),
        ("doctype or entity", '<!DOCTYPE svg [<!ENTITY e SYSTEM "http://x">]>'),
        ("url() outside", '<rect fill="url(&quot;http://x&quot;)"/>'),
        ("url() outside", '<rect fill="url(x.svg#a)"/>'),
        ("@import", "<style>@import 'x.css';</style>"),
    ],
)
def test_unsafe_svg_is_named(folder: Path, what: str, snippet: str) -> None:
    path = folder / "amp.svg"
    path.write_text(path.read_text(encoding="utf-8") + snippet, encoding="utf-8")
    assert any("amp.svg" in p and what in p for p in svg_problems(folder))


def test_oversize_file_is_named(folder: Path) -> None:
    (folder / "aider.png").write_bytes(b"\0" * (MAX_BYTES + 1))
    assert any("aider.png" in p for p in size_problems(folder))


def _icon(agent: Agent, dark: bool = False) -> str:
    suffix = "-dark" if dark else ""
    return next(
        n for n in (f"{agent.id}{suffix}.svg", f"{agent.id}{suffix}.png") if (LOGOS / n).exists()
    )


def _chip(agent: Agent) -> str:
    img = f'<img src="{ICON_PATH}{_icon(agent)}" alt="" />'
    if (LOGOS / f"{agent.id}-dark.svg").exists() or (LOGOS / f"{agent.id}-dark.png").exists():
        img = (
            f'<picture><source media="(prefers-color-scheme: dark)" '
            f'srcset="{ICON_PATH}{_icon(agent, True)}">{img}</picture>'
        )
    return f'  <a href="{agent.url}"><kbd>{img} {agent.label}</kbd></a>'


def _readme() -> str:
    lines = ["# VIKI", "", "## Supported agents", "", "<p>", *map(_chip, AGENTS)]
    lines += ["</p>", "", "## Bring your own model", ""]
    return "\n".join(lines)


def test_seeded_readme_is_clean() -> None:
    assert readme_problems(_readme(), AGENTS) == []


def test_readme_without_section_is_named() -> None:
    assert any("Supported agents" in p for p in readme_problems("# VIKI\n", AGENTS))


def test_readme_missing_chip_is_named() -> None:
    text = _readme().replace(AGENTS[3].url, "https://example.com/other")
    problems = readme_problems(text, AGENTS)
    assert any(AGENTS[3].id in p for p in problems)
    assert any("example.com/other" in p for p in problems)


def test_readme_duplicate_chip_is_named() -> None:
    a = AGENTS[0]
    text = _readme().replace("</p>", f'<a href="{a.url}"><kbd>{a.label}</kbd></a></p>')
    assert any(a.id in p and "found 2" in p for p in readme_problems(text, AGENTS))


def test_readme_wrong_label_is_named() -> None:
    text = _readme().replace(f"{AGENTS[5].label}</kbd>", "Nope</kbd>")
    assert any(AGENTS[5].id in p and "name" in p for p in readme_problems(text, AGENTS))


def test_readme_wrong_icon_path_is_named() -> None:
    text = _readme().replace(f"{ICON_PATH}{AGENTS[6].id}", "elsewhere/x")
    assert any(AGENTS[6].id in p and "icon" in p for p in readme_problems(text, AGENTS))


def test_readme_chip_outside_section_is_ignored() -> None:
    text = _readme() + '\n<a href="https://example.com/x">x</a>\n'
    assert readme_problems(text, AGENTS) == []


def test_readme_missing_light_file_is_named() -> None:
    text = _readme().replace(f"{ICON_PATH}gemini.png", f"{ICON_PATH}gemini.svg")
    assert any("gemini" in p and "missing" in p for p in readme_problems(text, AGENTS))


def test_readme_missing_dark_file_is_named() -> None:
    text = _readme().replace(f"{ICON_PATH}copilot-dark.svg", f"{ICON_PATH}copilot-x.svg")
    assert any("copilot" in p and "missing" in p for p in readme_problems(text, AGENTS))


def test_readme_dark_file_without_source_is_named() -> None:
    text = _readme().replace(
        f'<source media="(prefers-color-scheme: dark)" srcset="{ICON_PATH}cline-dark.svg">', ""
    )
    assert any("cline" in p and "dark" in p for p in readme_problems(text, AGENTS))


def test_readme_dark_source_for_agent_without_one_is_named() -> None:
    text = _readme().replace(
        f'<img src="{ICON_PATH}aider.png" alt="" />',
        f'<source media="(prefers-color-scheme: dark)" srcset="{ICON_PATH}aider.png">'
        f'<img src="{ICON_PATH}aider.png" alt="" />',
    )
    assert any("aider" in p and "dark" in p for p in readme_problems(text, AGENTS))
