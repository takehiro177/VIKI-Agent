"""Guards the documentation style rules a test can check (CONTRIBUTING.md, "Write documentation").

Prose pages: the pitch pages (`README.md`, `docs/index.html`), the manuals (`docs/*.md`) and Help
(`frontend/src/help/topics/*.md`, `frontend/src/help/whats-new.md`). The two blog pages
(`docs/blog/*.html`) join them for rules 1, 3, 4, 5, 7 and 9. Not scanned: `CONTRIBUTING.md` and
`AGENTS.md` (they state the rules and quote the words), `docs/work/`, the starter vault files, and
the generated `docs/manual/**` pages except for their stylesheets (rule 6).

Prose means visible text. For Markdown: fenced blocks, front matter, inline code, link targets,
URLs, HTML tags and comments are masked, then HTML entities are decoded (`&mdash;` is a dash).
For HTML: the text without `code`, `pre`, `script` and `style`, plus `<title>` and `alt` text.

What each rule reads (rule numbers are the ones in this file, not CONTRIBUTING's):
1. Dashes: every prose page and both blog pages (whole text), and for `docs/index.html` and the
   blog pages also the `alt`, `title` and `aria-label` attributes and the meta description. An em
   dash, U+2015, a spaced hyphen, en dash or double hyphen counts.
2. Listed words and their inflected forms (`leverages`, `streamlined`, `robustly`), in every
   prose page; `harness`, `paradigm` and `unlock` only in the pitch pages.
3. Links: arrows, the external mark, generic link text, on every prose page and blog chrome.
   Markdown link labels are entity-decoded.
4. Quiet pages: banned class names (case-insensitive) in the guide front page and the blog;
   headings; exclamation marks in every prose page.
5. `<title>` of the guide and the blog pages.
6. Stylesheets: every `.css` file under `docs/`, plus every `<style>` element and `style`
   attribute of `docs/index.html`, the blog pages and the generated `docs/manual` pages.
7. Video: file names under `docs/`, banned phrases, raw media tags, link or media targets with a
   video suffix, and video-host links, in every prose page and blog page.
8. README and guide feature lists.
9. Placeholders: `@@` and `STILL-ALT` anywhere in a page; `TODO`, `TBD`, `FIXME`, `placeholder`
   and `lorem ipsum` in alt text; two different local pictures with identical bytes referenced
   from the README or the guide.

Two allow lists (`DASH_ALLOW`, `WORD_ALLOW`) hold text a page may keep on purpose: a string the
app itself shows and a page quotes, or a literal term. Each entry names its reason and the pages
that hold it, must still be found in each of those pages and, for an app string, must still be
found in the one `frontend/src` file it names, so a list cannot rot. A violation that is neither
is fixed in the page, never added here.
"""

from __future__ import annotations

import functools
import hashlib
import html
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit

import public_docs

REPO = Path(__file__).resolve().parents[1]
DOCS = REPO / "docs"
SEE = "see CONTRIBUTING.md, Write documentation"

# ---------------------------------------------------------------------------------------------
# The rules' data
# ---------------------------------------------------------------------------------------------

# Rule 2: the words CONTRIBUTING.md rule 6 lists, as listed. Whole words, any letter case, and
# every inflected form (see `word_forms`).
WORDS_ALL_PROSE = (
    "crucial",
    "seamless",
    "powerful",
    "robust",
    "comprehensive",
    "leverage",
    "empower",
    "streamline",
    "supercharge",
    "revolutionize",
    "game-changing",
    "delve",
    "pivotal",
    "vibrant",
    "testament",
    "cutting-edge",
    "effortless",
)
WORDS_PITCH_ONLY = ("harness", "paradigm", "unlock")

# Rule 3.
LINK_ARROWS = "→←↑↓"
EXTERNAL_MARK = "↗"
GENERIC_LINK_TEXT = {"learn more", "read more", "click here", "here"}

# Rule 4.
QUIET_CLASSES = {
    "kicker",
    "eyebrow",
    "eyebrow-num",
    "edition",
    "loop-step",
    "flow-number",
    "status-dot",
    "icon-chip",
    "badge",
}
BLOG_QUIET_CLASSES = {"edition", "eyebrow"}

# Rule 7.
VIDEO_SUFFIXES = {
    ".mp4",
    ".webm",
    ".mov",
    ".m4a",
    ".mp3",
    ".vtt",
    ".ogv",
    ".m4v",
    ".mkv",
    ".avi",
    ".ogg",
    ".oga",
    ".wav",
    ".flac",
    ".opus",
    ".aac",
    ".srt",
}
VIDEO_PHRASES = re.compile(
    r"launch\s+film|narrated\s+demo|video\s+tour|watch\s+the\s+video|watch\s+the\s+film",
    re.IGNORECASE,
)
VIDEO_TAGS = {"video", "audio", "track", "iframe", "embed", "object"}
VIDEO_HOST = re.compile(
    r"//(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|vimeo\.com|loom\.com)(?![\w-])", re.IGNORECASE
)

# Rule 9.
PLACEHOLDERS = ("@@", "STILL-ALT")
ALT_PLACEHOLDER = re.compile(
    r"(?<![\w-])(?:TODO|TBD|FIXME|placeholder|lorem\s+ipsum)(?![\w-])", re.IGNORECASE
)

EM_DASH = "—"


@dataclass(frozen=True)
class Allow:
    """Text a page may keep. Spaces in `text` match any whitespace run in the prose.

    `pages` are the repo-relative pages that really hold the text; an entry applies to those
    pages only (empty means any page, which only a synthetic test uses).
    """

    text: str
    reason: str
    app: tuple[str, str] | None = None  # (file under frontend/src, snippet it must still hold)
    pages: tuple[str, ...] = ()


DASH_ALLOW = (
    Allow(
        f"Merged {EM_DASH} Approve to finish",
        "the label the app shows on a merged card (frontend/src/i18n/kanban.ts)",
        ("i18n/kanban.ts", f"Merged {EM_DASH} Approve to finish"),
        (
            "docs/bots.md",
            "docs/using-the-app.md",
            "frontend/src/help/topics/messaging.md",
            "frontend/src/help/topics/projects.md",
            "frontend/src/help/whats-new.md",
        ),
    ),
    Allow(
        f"Worker in *worktree* {EM_DASH} running *time*",
        "the row text the app builds for a running worker chat, with placeholders in italics",
        ("components/DecisionLoop/rows/DoingRows.tsx", f"{EM_DASH} running"),
        ("docs/decision-engine.md",),
    ),
    Allow(
        f"Worker in {{worktree}} {EM_DASH} running {{time}}",
        "the same row text, with the placeholders Help writes in braces",
        ("components/DecisionLoop/rows/DoingRows.tsx", f"{EM_DASH} running"),
        ("frontend/src/help/topics/decision.md",),
    ),
    Allow(
        f'"{EM_DASH}"',
        'the lone "nothing" the Size column shows until the size is measured',
        ("components/Projects/StoragePanel.tsx", f'const NONE = "{EM_DASH}"'),
        ("docs/using-the-app.md",),
    ),
)
WORD_ALLOW: tuple[Allow, ...] = ()


# ---------------------------------------------------------------------------------------------
# Which files are scanned
# ---------------------------------------------------------------------------------------------


@functools.cache
def _paths() -> frozenset[Path]:
    return public_docs.inventory(REPO).paths


def _rel(path: Path) -> str:
    return path.relative_to(REPO).as_posix()


def _select(*parts: str, suffix: str, recursive: bool = False) -> list[Path]:
    base = REPO.joinpath(*parts)
    return sorted(
        p
        for p in _paths()
        if p.suffix.lower() == suffix
        and (p.is_relative_to(base) if recursive else p.parent == base)
    )


def _one(*parts: str) -> list[Path]:
    path = REPO.joinpath(*parts)
    return [path] if path in _paths() else []


def pitch_pages() -> list[Path]:
    return _one("README.md") + _one("docs", "index.html")


def manual_pages() -> list[Path]:
    return _select("docs", suffix=".md")


def help_pages() -> list[Path]:
    return _select("frontend", "src", "help", "topics", suffix=".md") + _one(
        "frontend", "src", "help", "whats-new.md"
    )


def blog_pages() -> list[Path]:
    return _select("docs", "blog", suffix=".html")


def stylesheets() -> list[Path]:
    """Every .css file under docs/."""
    return _select("docs", suffix=".css", recursive=True)


def inline_style_pages() -> list[Path]:
    """Pages whose `<style>` elements and `style` attributes are read: the guide, the blog and the
    generated manual pages."""
    return (
        _one("docs", "index.html")
        + blog_pages()
        + _select("docs", "manual", suffix=".html", recursive=True)
    )


def prose_pages() -> list[Path]:
    return pitch_pages() + manual_pages() + help_pages()


def dash_pages() -> list[Path]:
    return prose_pages() + blog_pages()


def attribute_pages() -> list[Path]:
    """Pages whose alt, title and aria-label attributes and meta description count as text."""
    return _one("docs", "index.html") + blog_pages()


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------------------------
# Markdown: mask what is not prose, keep every offset
# ---------------------------------------------------------------------------------------------

_INLINE_CODE = re.compile(r"`[^`\n]+`")
_COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
_LINK_TARGET = re.compile(r"\]\(\s*(<[^>\n]+>|[^\s)]*)")
_URL = re.compile(r"<https?://[^>\s]+>|https?://[^\s)>\]\"']+")
_TAG = re.compile(r"</?[A-Za-z][^>]*>")
_ALT = re.compile(r"""\balt\s*=\s*"([^"]*)\"""")
_IMAGE_BANG = re.compile(r"!(?=\[)")
_MD_LINK = re.compile(
    r"(?<!!)\[((?:[^\[\]]|\[[^\]]*\])*)\]\(\s*(<[^>\n]+>|[^\s)]*)(?:\s+[^)]*)?\)", re.DOTALL
)


def _blank(match: re.Match[str], fill: str = " ") -> str:
    return re.sub(r"[^\n]", fill, match.group(0))


def _mask_fences(text: str) -> str:
    """Blank fenced code blocks and a leading front-matter block, keeping offsets and newlines."""
    out: list[str] = []
    fence: str | None = None
    front = text.startswith("---\n")
    for number, line in enumerate(text.split("\n")):
        stripped = line.strip()
        if front:
            out.append(" " * len(line))
            if number > 0 and stripped == "---":
                front = False
            continue
        marker = stripped[:3] if stripped[:3] in ("```", "~~~") else None
        if fence is None and marker:
            fence = marker
            out.append(" " * len(line))
        elif fence is not None:
            out.append(" " * len(line))
            if marker == fence:
                fence = None
        else:
            out.append(line)
    return "\n".join(out)


def markdown_prose(text: str) -> str:
    """The visible text of a Markdown page, line for line, plus its HTML alt text.

    Entities are decoded last (after code is masked), so `&mdash;` reads as a dash.
    """
    text = _COMMENT.sub(_blank, text)
    text = _mask_fences(text)
    alts = _ALT.findall(text)
    text = _INLINE_CODE.sub(lambda m: _blank(m, "_"), text)
    text = _LINK_TARGET.sub(lambda m: "](" + "_" * len(m.group(1)), text)
    text = _URL.sub(lambda m: _blank(m, "_"), text)
    text = _TAG.sub(_blank, text)
    text = _IMAGE_BANG.sub(" ", text)
    return html.unescape(text + "".join("\n" + alt for alt in alts))


def markdown_links(text: str) -> list[tuple[str, str]]:
    """(href, link text) for every Markdown link and every `<a>` in raw HTML inside the page."""
    unfenced = _mask_fences(_COMMENT.sub(_blank, text))
    links = [
        (
            m.group(2).strip("<>"),
            re.sub(r"\s+", " ", html.unescape(_INLINE_CODE.sub(_unquote, m.group(1)))),
        )
        for m in _MD_LINK.finditer(unfenced)
    ]
    page = parse_html(unfenced)
    return links + [(href, label) for href, label, _inside in page.links]


def _unquote(match: re.Match[str]) -> str:
    return match.group(0).strip("`")


def markdown_headings(text: str) -> list[str]:
    return [
        html.unescape(m.group(1).strip())
        for m in re.finditer(r"^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*$", _mask_fences(text), re.M)
    ]


# ---------------------------------------------------------------------------------------------
# HTML: one pass over a page
# ---------------------------------------------------------------------------------------------

_VOID = {"br", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "area", "col"}
_SKIP = {"code", "pre", "script", "style"}
_BLOCK = {
    "address",
    "article",
    "aside",
    "blockquote",
    "body",
    "br",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "section",
    "summary",
    "table",
    "td",
    "th",
    "title",
    "tr",
    "ul",
}
_HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}


@dataclass
class HtmlPage:
    prose: str = ""
    title: str = ""
    # (href, text, inside an <article>)
    links: list[tuple[str, str, bool]] = field(default_factory=list)
    # every start tag's class tokens
    classes: list[tuple[str, frozenset[str]]] = field(default_factory=list)
    # (tag, text, inside an <article>)
    headings: list[tuple[str, str, bool]] = field(default_factory=list)
    feature_titles: list[str] = field(default_factory=list)
    stray_marks: list[str] = field(default_factory=list)
    # (line, tag) of every start tag, and (line, value) of every link or media target
    tags: list[tuple[int, str]] = field(default_factory=list)
    targets: list[tuple[int, str]] = field(default_factory=list)
    # src of every <img>
    images: list[str] = field(default_factory=list)
    # every alt value, and every alt, title and aria-label value plus the meta description
    alts: list[str] = field(default_factory=list)
    attributes: list[str] = field(default_factory=list)
    # the text of every <style> element and every style attribute
    styles: list[str] = field(default_factory=list)


class _Parser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.page = HtmlPage()
        self._chunks: list[str] = []
        self._stack: list[str] = []
        self._skip = 0
        self._articles = 0
        self._feature_articles: list[bool] = []
        self._in_title = False
        self._link: tuple[str, list[str], bool] | None = None
        self._heading: tuple[str, list[str], bool] | None = None
        self._title_parts: list[str] = []
        self._style_parts: list[str] = []

    # -- helpers
    def _text(self, text: str) -> None:
        text = re.sub(r"\s+", " ", text)
        if not text:
            return
        self._chunks.append(text)
        if self._link is not None:
            self._link[1].append(text)
        if self._heading is not None:
            self._heading[1].append(text)
        if self._in_title:
            self._title_parts.append(text)
        if EXTERNAL_MARK in text and not (
            self._link is not None and self._link[0].lower().startswith("http")
        ):
            self.page.stray_marks.append(text.strip())

    def _break(self, tag: str) -> None:
        if tag in _BLOCK:
            self._chunks.append("\n")

    def _record(self, tag: str, values: dict[str, str]) -> None:
        """Keep the tag, its link and media targets, picture sources and attribute text."""
        page = self.page
        line = self.getpos()[0]
        page.tags.append((line, tag))
        targets = [values.get(key, "") for key in ("href", "src", "poster")]
        targets += [part.split()[0] for part in values.get("srcset", "").split(",") if part.split()]
        if tag == "meta":
            targets.append(values.get("content", ""))
        page.targets += [(line, target) for target in targets if target]
        if tag == "img" and values.get("src"):
            page.images.append(values["src"])
        if "alt" in values:
            page.alts.append(values["alt"])
        page.attributes += [values[k] for k in ("alt", "title", "aria-label") if values.get(k)]
        if tag == "meta" and values.get("name", "").lower() == "description":
            page.attributes.append(values.get("content", ""))
        if values.get("style"):
            page.styles.append(values["style"])

    # -- parser hooks
    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {k: v or "" for k, v in attrs}
        classes = frozenset(values.get("class", "").split())
        self.page.classes.append((tag, classes))
        self._record(tag, values)
        self._break(tag)
        alt = values.get("alt")
        if tag == "img" and alt and not self._skip:
            self._chunks.append("\n")
            self._text(alt)
            self._chunks.append("\n")
        if tag in _VOID:
            return
        self._stack.append(tag)
        if tag in _SKIP:
            self._skip += 1
        if tag == "article":
            self._articles += 1
            self._feature_articles.append("feature" in classes)
        if tag == "title":
            self._in_title = True
        if tag == "a":
            self._link = (values.get("href", ""), [], self._articles > 0)
        if tag in _HEADINGS:
            self._heading = (tag, [], self._articles > 0)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag not in _VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        if tag not in self._stack:
            return
        while self._stack:
            top = self._stack.pop()
            self._close(top)
            if top == tag:
                break
        self._break(tag)

    def _close(self, tag: str) -> None:
        if tag == "style":
            self.page.styles.append("".join(self._style_parts))
            self._style_parts = []
        if tag in _SKIP:
            self._skip -= 1
        if tag == "article":
            self._articles -= 1
            self._feature_articles.pop()
        if tag == "title":
            self._in_title = False
            # The first <title> is the page's; later ones belong to inline SVG figures.
            self.page.title = self.page.title or "".join(self._title_parts).strip()
            self._title_parts = []
        if tag == "a" and self._link is not None:
            href, parts, inside = self._link
            self.page.links.append((href, "".join(parts).strip(), inside))
            self._link = None
        if tag in _HEADINGS and self._heading is not None:
            name, parts, inside = self._heading
            text = "".join(parts).strip()
            self.page.headings.append((name, text, inside))
            if name == "h3" and any(self._feature_articles):
                self.page.feature_titles.append(text)
            self._heading = None

    def handle_data(self, data: str) -> None:
        if self._stack and self._stack[-1] == "style":
            self._style_parts.append(data)
        if not self._skip or self._in_title:
            self._text(data)


def parse_html(text: str) -> HtmlPage:
    parser = _Parser()
    parser.feed(text)
    parser.close()
    parser.page.prose = "".join(parser._chunks)
    return parser.page


# ---------------------------------------------------------------------------------------------
# Checkers (each returns offending text; empty means clean)
# ---------------------------------------------------------------------------------------------

_DASH = re.compile(rf"[{EM_DASH}―]|(?<=[\w)\]\"'*.,:;!?])[ \t](?:--|[-–])[ \t](?=[\w(\"'*\[`])")


def _line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def _snippet(text: str, start: int, end: int) -> str:
    return re.sub(r"\s+", " ", text[max(0, start - 45) : end + 45]).strip()


def _allow_pattern(entry: Allow) -> str:
    return r"\s+".join(re.escape(part) for part in entry.text.split(" "))


def _allow_spans(prose: str, allow: Iterable[Allow], page: str) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    for entry in allow:
        if entry.pages and page not in entry.pages:
            continue
        spans += [m.span() for m in re.finditer(_allow_pattern(entry), prose)]
    return spans


def find_hits(
    prose: str, pattern: re.Pattern[str], allow: Iterable[Allow] = (), page: str = ""
) -> list[str]:
    """Every match of `pattern` outside text `allow` lets `page` keep, as `line N: ...text...`."""
    spans = _allow_spans(prose, allow, page)
    return [
        f"line {_line_of(prose, m.start())}: ...{_snippet(prose, m.start(), m.end())}..."
        for m in pattern.finditer(prose)
        if not any(s <= m.start() and m.end() <= e for s, e in spans)
    ]


def dash_hits(prose: str, allow: Iterable[Allow] = (), page: str = "") -> list[str]:
    return find_hits(prose, _DASH, allow, page)


def word_forms(word: str) -> list[str]:
    """The word and its inflected forms: `leverage` gives leverages, leveraged, leveraging;
    `robust` gives robustly, robustness. A hyphenated word also matches with a space."""
    if "-" in word:
        return [r"[\s-]+".join(re.escape(part) for part in word.split("-"))]
    stem = word[:-1] if word.endswith("e") else word
    forms = {word, word + "s", word + "es", word + "d", word + "ed", word + "ly", word + "ness"}
    forms |= {stem + "ing", stem + "ed"}
    return [re.escape(form) for form in sorted(forms, key=len, reverse=True)]


def word_pattern(words: Iterable[str]) -> re.Pattern[str]:
    alternation = "|".join(form for word in words for form in word_forms(word))
    return re.compile(rf"(?<![\w-])(?:{alternation})(?![\w-])", re.IGNORECASE)


def word_hits(
    prose: str, words: Iterable[str], allow: Iterable[Allow] = (), page: str = ""
) -> list[str]:
    return find_hits(prose, word_pattern(words), allow, page)


def link_problems(href: str, text: str) -> list[str]:
    problems = [f"arrow {c!r}" for c in LINK_ARROWS if c in text]
    if EXTERNAL_MARK in text and not href.lower().startswith("http"):
        problems.append(f"{EXTERNAL_MARK!r} on a link that stays on the site")
    if re.sub(r"[\s.!:;,>]+$", "", text.strip()).lower() in GENERIC_LINK_TEXT:
        problems.append("generic link text")
    return problems


def css_problems(css: str) -> list[str]:
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.DOTALL)
    css = re.sub(r"@font-face\s*\{[^}]*\}", "", css)
    checks = {
        "gradient": r"gradient\(",
        "@keyframes": r"@(?:-[a-z]+-)?keyframes",
        "animation other than none": (
            r"(?<![\w-])(?:-[a-z]+-)?animation(?:-name)?\s*:(?!\s*none\b)[^;}]+"
        ),
        "text-transform: uppercase": r"text-transform\s*:\s*uppercase",
        "font-weight of 700 or more": (
            r"font-weight\s*:\s*(?:[7-9]00|bold(?:er)?)\b"
            r"|(?<![\w-])font\s*:[^;}]*?(?<![\d.])(?:[7-9]00|bold(?:er)?)(?![\w.%])"
        ),
    }
    return [
        f"{name}: {re.sub(r'\s+', ' ', m.group(0)).strip()}"
        for name, pattern in checks.items()
        for m in re.finditer(pattern, css, re.IGNORECASE)
    ]


def video_files(paths: Iterable[Path]) -> list[str]:
    docs = DOCS.resolve()
    return sorted(
        _rel(p)
        for p in paths
        if p.suffix.lower() in VIDEO_SUFFIXES and p.resolve().is_relative_to(docs)
    )


def _target_suffix(target: str) -> str:
    try:
        path = urlsplit(target.strip()).path
    except ValueError:
        return ""
    return PurePosixPath(path).suffix.lower()


def media_problems(text: str, markdown: bool) -> list[str]:
    """Raw media tags, link or media targets with a video suffix and video-host links in a page.

    In Markdown, fenced blocks, comments and inline code are masked first, so a manual may show
    `<video>` in code.
    """
    if markdown:
        text = _INLINE_CODE.sub(_blank, _mask_fences(_COMMENT.sub(_blank, text)))
    page = parse_html(text)
    found = [(line, f"<{tag}> element") for line, tag in page.tags if tag in VIDEO_TAGS]
    targets = list(page.targets)
    if markdown:
        targets += [
            (_line_of(text, m.start(1)), m.group(1).strip("<>"))
            for m in _LINK_TARGET.finditer(text)
        ]
    found += [
        (line, f"target {target!r} is a {_target_suffix(target)} file")
        for line, target in targets
        if _target_suffix(target) in VIDEO_SUFFIXES
    ]
    found += [
        (_line_of(text, m.start()), f"link to a video host: {m.group(0)!r}")
        for m in VIDEO_HOST.finditer(text)
    ]
    return [f"line {line}: {what}" for line, what in sorted(set(found))]


def exclamation_hits(prose: str) -> list[str]:
    """Every exclamation mark in prose, except the `[!NOTE]` marker of a GitHub alert."""
    prose = re.sub(r"\[![A-Za-z]+\]", lambda m: " " * len(m.group(0)), prose)
    return find_hits(prose, re.compile(r"!"))


def readme_feature_titles(text: str) -> list[str]:
    start = text.find("## Features")
    table = text[start:] if start >= 0 else ""
    table = table[: table.find("</table>")] if "</table>" in table else table
    table = table[table.find("<table>") :] if "<table>" in table else ""
    return [m.group(1).strip() for m in re.finditer(r"^###[ \t]+(.+?)[ \t]*$", table, re.MULTILINE)]


def _fail(rule: str, problems: list[str]) -> str:
    return f"{rule} ({SEE}):\n" + "\n".join(problems[:60])


@functools.cache
def _prose_of(path: Path) -> str:
    text = _read(path)
    return parse_html(text).prose if path.suffix == ".html" else markdown_prose(text)


# ---------------------------------------------------------------------------------------------
# Rule 1: no dash as punctuation
# ---------------------------------------------------------------------------------------------


def attribute_text(path: Path) -> str:
    """The alt, title and aria-label values and the meta description of an HTML page."""
    return "\n".join(parse_html(_read(path)).attributes)


def test_prose_has_no_dash_as_punctuation() -> None:
    problems = [
        f"{_rel(path)} {hit}"
        for path in dash_pages()
        for hit in dash_hits(_prose_of(path), DASH_ALLOW, _rel(path))
    ]
    problems += [
        f"{_rel(path)} (attribute text) {hit}"
        for path in attribute_pages()
        for hit in dash_hits(attribute_text(path), DASH_ALLOW, _rel(path))
    ]
    assert not problems, _fail(
        "Rule 1: no em dash, and no spaced hyphen or en dash used as a dash; end the sentence or "
        "use a comma or parentheses",
        problems,
    )


@functools.cache
def _all_prose() -> dict[str, str]:
    return {_rel(p): _prose_of(p) for p in dash_pages()}


def _frontend_file(name: str) -> str:
    path = REPO / "frontend" / "src" / name
    return _read(path) if path in _paths() else ""


def _stale_allow(allow: Iterable[Allow]) -> list[str]:
    stale = []
    for entry in allow:
        pages = _all_prose()
        for page in entry.pages:
            if page not in pages:
                stale.append(f"{entry.text!r}: {page} is not a scanned page any more")
            elif not re.search(_allow_pattern(entry), pages[page]):
                stale.append(f"{entry.text!r} is not in {page} any more: remove it from `pages`")
        if not entry.pages:
            stale.append(f"{entry.text!r} names no page: list the pages that hold it")
        if entry.app and entry.app[1] not in _frontend_file(entry.app[0]):
            stale.append(f"{entry.text!r}: {entry.app[1]!r} is not in frontend/src/{entry.app[0]}")
    return stale


def test_dash_allow_entries_are_still_needed_and_still_the_apps_text() -> None:
    stale = _stale_allow(DASH_ALLOW)
    assert not stale, _fail("Rule 1 allow list is stale", stale)


def test_dash_rule_on_synthetic_text() -> None:
    assert dash_hits("It runs — slowly.")
    assert dash_hits("It runs - slowly.")
    assert dash_hits("It runs – slowly.")
    assert dash_hits("**Foo** - bar")
    assert not dash_hits("It runs slowly, (2-3 times), pages 2–3.")
    assert not dash_hits("| Size | - |\n- a list item\n- another")
    assert not dash_hits("a\n  - nested item")
    allow = [Allow("Merged — Approve", "app")]
    assert not dash_hits('the card shows "Merged —\n Approve to finish"', allow)
    assert dash_hits("Merged — Approve, and also — this", allow)
    assert markdown_prose("`a — b` and [x — y](u—v)").count(EM_DASH) == 1
    assert not dash_hits(markdown_prose("```\na — b\n```\n"))
    assert dash_hits(parse_html("<p>a <b>b</b> — c</p>").prose)
    assert not dash_hits(parse_html("<p>a</p><pre>a — b</pre><code>c — d</code>").prose)
    # U+2015 and a spaced double hyphen are dashes too; a table rule and a range are not.
    assert dash_hits("It runs ― slowly.")
    assert dash_hits("It runs -- slowly.")
    assert not dash_hits("| a | b |\n|--|--|\n| x | y |\n| -- | -- |")
    # An entity is decoded after code is masked.
    assert dash_hits(markdown_prose("It runs &mdash; slowly."))
    assert dash_hits(markdown_prose("It runs &#8212; slowly."))
    assert not dash_hits(markdown_prose("It runs `&mdash;` slowly."))
    # An allow entry applies to the pages it names only.
    scoped = [Allow("Merged — Approve", "app", pages=("docs/a.md",))]
    assert not dash_hits("Merged — Approve", scoped, "docs/a.md")
    assert dash_hits("Merged — Approve", scoped, "docs/b.md")
    # Attribute text of an HTML page is read.
    html_in = '<meta name="description" content="A — b"><img alt="c — d">'
    html_in += '<a title="e — f" aria-label="g">x</a>'
    assert parse_html(html_in).attributes == ["A — b", "c — d", "e — f", "g"]
    assert not parse_html("<p>a — b</p>").attributes


# ---------------------------------------------------------------------------------------------
# Rule 2: listed words
# ---------------------------------------------------------------------------------------------


def test_prose_has_no_listed_words() -> None:
    problems = []
    for path in prose_pages():
        prose = _prose_of(path)
        words = WORDS_ALL_PROSE + (WORDS_PITCH_ONLY if path in pitch_pages() else ())
        problems += [
            f"{_rel(path)} {hit}" for hit in word_hits(prose, words, WORD_ALLOW, _rel(path))
        ]
    assert not problems, _fail(
        "Rule 2: say what the feature does in plain words instead of a word that fits any product",
        problems,
    )


def test_word_allow_entries_are_still_needed() -> None:
    stale = _stale_allow(WORD_ALLOW)
    assert not stale, _fail("Rule 2 allow list is stale", stale)


def test_word_list_matches_contributing_rule_6() -> None:
    text = _read(REPO / "CONTRIBUTING.md")
    match = re.search(r"^6\.[ \t]+Avoid words(.*?)(?=^\d+\.[ \t])", text, re.M | re.S)
    assert match, "CONTRIBUTING.md has no rule 6 that starts 'Avoid words'"
    listed = match.group(1).split(":", 1)[1].split(".", 1)[0]
    words = set(re.findall(r"[a-z]+(?:-[a-z]+)*", listed.lower())) - {
        "and",
        "or",
        "as",
        "metaphors",
    }
    enforced = set(WORDS_ALL_PROSE) | set(WORDS_PITCH_ONLY)
    assert words == enforced, (
        f"CONTRIBUTING.md rule 6 lists but this test does not enforce {sorted(words - enforced)}; "
        f"this test enforces but rule 6 does not list {sorted(enforced - words)}: keep the two "
        "lists in step"
    )


def test_word_rule_on_synthetic_text() -> None:
    assert word_hits("A Powerful tool.", WORDS_ALL_PROSE)
    assert word_hits("It works seamlessly.", WORDS_ALL_PROSE)
    assert word_hits("A game-changing, cutting-edge idea.", WORDS_ALL_PROSE)
    assert word_hits("We leverage it.", WORDS_ALL_PROSE)
    assert not word_hits("The harness is a test rig.", WORDS_ALL_PROSE)
    assert word_hits("Unlock the harness.", WORDS_PITCH_ONLY)
    assert not word_hits("The lock is a lock.", WORDS_PITCH_ONLY)
    # Inflected forms of every listed word, and a space where the list has a hyphen.
    forms = re.split(
        r"\s+",
        "leverages leveraged leveraging streamlined streamlines streamlining unlocks unlocked "
        "robustly empowering empowers empowered comprehensively powerfully seamlessly "
        "effortlessly supercharged supercharges revolutionizes revolutionized delving delves "
        "crucially pivotally vibrantly testaments harnessed harnesses paradigms",
    )
    for form in forms:
        assert word_hits(f"It is {form} here.", WORDS_ALL_PROSE + WORDS_PITCH_ONLY), form
    assert word_hits("A game changing idea and a cutting edge one.", WORDS_ALL_PROSE)
    assert len(word_hits("A Game Changing, Cutting-Edge idea.", WORDS_ALL_PROSE)) == 2
    assert not word_hits("The robustly-named, powerfulish thing.", WORDS_ALL_PROSE)
    assert not word_hits("They change the game, then edge ahead.", WORDS_ALL_PROSE)
    assert not word_hits("a robust-ish idea", ["robust"])
    assert not word_hits(markdown_prose("a `robust` idea"), ["robust"])
    assert not word_hits("Test harness (literal term)", ["harness"], [Allow("Test harness", "x")])
    assert not word_hits(markdown_prose("see [powerful](http://x/powerful) `robust`"), ["robust"])


# ---------------------------------------------------------------------------------------------
# Rule 3: links name where they go
# ---------------------------------------------------------------------------------------------


def _page_links(path: Path) -> list[tuple[str, str]]:
    text = _read(path)
    if path.suffix == ".md":
        return markdown_links(text)
    page = parse_html(text)
    if path in blog_pages():
        return [(href, label) for href, label, inside in page.links if not inside]
    return [(href, label) for href, label, _inside in page.links]


def test_links_name_where_they_go() -> None:
    problems = []
    for path in prose_pages() + blog_pages():
        for href, label in _page_links(path):
            problems += [
                f"{_rel(path)}: link [{label}]({href}): {issue}"
                for issue in link_problems(href, label)
            ]
        if path.suffix == ".html" and path not in blog_pages():
            problems += [
                f"{_rel(path)}: {EXTERNAL_MARK!r} outside a link that leaves the site: {text!r}"
                for text in parse_html(_read(path)).stray_marks
            ]
    assert not problems, _fail(
        "Rule 3: name a link by where it goes; no arrow after link text, no 'Learn more'; the "
        f"mark {EXTERNAL_MARK!r} belongs only on a link that leaves the site",
        problems,
    )


def test_link_rule_on_synthetic_text() -> None:
    assert link_problems("a.md", "Bots guide →")
    assert link_problems("a.md", "← Back")
    assert link_problems("a.md", "Learn more")
    assert link_problems("a.md", "Click here.")
    assert link_problems("a.md", " HERE ")
    assert link_problems("a.md", f"Docs {EXTERNAL_MARK}")
    assert not link_problems("https://example.com", f"Docs {EXTERNAL_MARK}")
    assert not link_problems("a.md", "Bots guide")
    assert not link_problems("a.md", "Learn more about Bots")
    assert markdown_links("[Bots →](bots.md) and [x](https://e.com)") == [
        ("bots.md", "Bots →"),
        ("https://e.com", "x"),
    ]
    assert markdown_links("```\n[Bots →](bots.md)\n```") == []
    assert markdown_links("[Bots &rarr;](bots.md)") == [("bots.md", "Bots →")]
    assert any(link_problems(*link) for link in markdown_links("[Bots &#8594;](bots.md)"))
    assert markdown_links('<a href="x.md">Read more</a>') == [("x.md", "Read more")]
    mark = EXTERNAL_MARK
    page = parse_html(f'<a href="/x">Go {mark}</a> <a href="https://e">E {mark}</a>')
    assert page.stray_marks == [f"Go {EXTERNAL_MARK}"]
    assert [lnk[0] for lnk in page.links] == ["/x", "https://e"]
    chrome = parse_html('<a href="a">One</a><article><a href="b">Two</a></article>')
    assert [(lnk[1], lnk[2]) for lnk in chrome.links] == [("One", False), ("Two", True)]


# ---------------------------------------------------------------------------------------------
# Rule 4: the front page is quiet
# ---------------------------------------------------------------------------------------------


def heading_problems(headings: Iterable[tuple[str, str]]) -> list[str]:
    problems = []
    for tag, text in headings:
        letters = [c for c in text if c.isalpha()]
        if len(letters) >= 2 and all(c.isupper() for c in letters):
            problems.append(f"{tag} in capitals: {text!r}")
        if text.rstrip().endswith("."):
            problems.append(f"{tag} ends with a period: {text!r}")
    return problems


def class_problems(page: HtmlPage, banned: set[str]) -> list[str]:
    """Banned class names, compared without regard to letter case."""
    found = [(tag, sorted(c for c in cs if c.lower() in banned)) for tag, cs in page.classes]
    return [f"<{tag}> has class {names}" for tag, names in found if names]


def test_guide_front_page_is_quiet() -> None:
    path = DOCS / "index.html"
    page = parse_html(_read(path))
    problems = class_problems(page, QUIET_CLASSES)
    problems += heading_problems(
        (tag, text) for tag, text, _ in page.headings if tag in {"h1", "h2", "h3", "h4"}
    )
    assert not problems, _fail(
        "Rule 4 (docs/index.html): no small label, number, dot, chip or badge, no all-capitals "
        "heading, no period after a heading",
        problems,
    )


def test_blog_pages_have_no_edition_or_eyebrow() -> None:
    problems = [
        f"{_rel(path)}: {issue}"
        for path in blog_pages()
        for issue in class_problems(parse_html(_read(path)), BLOG_QUIET_CLASSES)
    ]
    assert not problems, _fail("Rule 4 (blog): no 'edition' and no 'eyebrow' class", problems)


def test_readme_is_quiet() -> None:
    text = _read(REPO / "README.md")
    problems = heading_problems(("#", h) for h in markdown_headings(text) if h.endswith("."))
    assert not problems, _fail("Rule 4 (README.md): no period after a heading", problems)


# Pages whose real text holds an exclamation mark on purpose; every other page is checked. The
# README and the guide are never listed here.
EXCLAMATION_SKIP = {
    # The page repeats the app's own data-flow sentence word for word (frontend/src/productFacts.ts,
    # DATA_FLOWS), and that sentence names the chat command `!viki` as plain text.
    "frontend/src/help/topics/data.md": "the app's sentence that names the `!viki` command",
}


def test_prose_has_no_exclamation_mark() -> None:
    assert not {"README.md", "docs/index.html"} & set(EXCLAMATION_SKIP)
    prose = {_rel(p): _prose_of(p) for p in prose_pages()}
    for page in EXCLAMATION_SKIP:
        assert exclamation_hits(prose.get(page, "")), (
            f"{page} has no '!' now: drop it from the skip"
        )
    problems = [
        f"{_rel(path)} {hit}"
        for path in prose_pages()
        if _rel(path) not in EXCLAMATION_SKIP
        for hit in exclamation_hits(_prose_of(path))
    ]
    assert not problems, _fail("Rule 4: no exclamation mark in any page", problems)


def test_quiet_rule_on_synthetic_text() -> None:
    page = parse_html(
        '<p class="eyebrow">Hi</p><span class="a badge">x</span><h2>LOOK HERE</h2>'
        "<h3>Ends here.</h3><h3>Fine heading</h3><p>Wow!</p>"
    )
    assert len(class_problems(page, QUIET_CLASSES)) == 2
    assert len(heading_problems((t, x) for t, x, _ in page.headings)) == 2
    assert exclamation_hits(page.prose)
    clean = parse_html('<h2 class="title">VIKI</h2><h3>Sentence case</h3><p class="lead">Ok</p>')
    assert not class_problems(clean, QUIET_CLASSES)
    assert not heading_problems([("h2", "Sentence case"), ("h2", "2026")])
    assert markdown_headings("# One.\n```\n# Two.\n```\n## Three") == ["One.", "Three"]
    assert markdown_headings("# One&#46;") == ["One."]
    assert not exclamation_hits(markdown_prose("![alt](x.png) and `a!`"))
    assert exclamation_hits(markdown_prose("Great!"))
    assert exclamation_hits(markdown_prose("Great&#33; and <b>fine</b>"))
    assert exclamation_hits(markdown_prose("Great&excl;"))
    assert not exclamation_hits(markdown_prose("> [!NOTE]\n> Fine.\n<!-- No! -->\n```\nno!\n```"))
    assert exclamation_hits(markdown_prose("> [!NOTE]\n> Fine!"))
    # Class names are compared without regard to letter case; `kicker` is banned.
    shouty = parse_html('<p class="Kicker">a</p><p class="EYEBROW-num">b</p><p class="kick">c</p>')
    assert len(class_problems(shouty, QUIET_CLASSES)) == 2
    assert "kicker" in QUIET_CLASSES


# ---------------------------------------------------------------------------------------------
# Rule 5: titles
# ---------------------------------------------------------------------------------------------


def test_titles_have_no_em_dash() -> None:
    problems = []
    for path in _one("docs", "index.html") + blog_pages():
        title = parse_html(_read(path)).title
        if not title:
            problems.append(f"{_rel(path)}: no <title> found")
        elif EM_DASH in title:
            problems.append(f"{_rel(path)}: <title> has an em dash: {title!r}")
    assert not problems, _fail("Rule 5: no em dash in a <title>", problems)


def test_title_rule_on_synthetic_text() -> None:
    assert parse_html("<head><title>A — B</title></head><body>x</body>").title == ("A — B")
    assert parse_html("<title>A | B</title><p>x</p>").title == "A | B"
    assert "A | B" in parse_html("<title>A | B</title><p>x</p>").prose
    svg = "<title>Page</title><svg><title>Figure</title></svg><p>x</p>"
    assert parse_html(svg).title == "Page"


# ---------------------------------------------------------------------------------------------
# Rule 6: stylesheets stay flat
# ---------------------------------------------------------------------------------------------


def inline_css(path: Path) -> list[str]:
    """The CSS text of every `<style>` element and `style` attribute in an HTML page."""
    return parse_html(_read(path)).styles


def test_stylesheets_stay_flat() -> None:
    problems = [
        f"{_rel(path)}: {issue}" for path in stylesheets() for issue in css_problems(_read(path))
    ]
    problems += [
        f"{_rel(path)} (inline style): {issue}"
        for path in inline_style_pages()
        for css in inline_css(path)
        for issue in css_problems(css)
    ]
    assert not problems, _fail(
        "Rule 6: no gradient, @keyframes, animation (except none), upper-case transform or "
        "font weight of 700 or more",
        problems,
    )


def test_stylesheet_rule_on_synthetic_text() -> None:
    assert css_problems("a{background:linear-gradient(red,blue)}")
    assert css_problems("a{background:radial-gradient(circle,red,blue)}")
    assert css_problems("@keyframes spin{to{opacity:1}}")
    assert css_problems("a{animation: spin 1s linear infinite}")
    assert css_problems("a{text-transform: uppercase}")
    assert css_problems("a{font-weight: 700}")
    assert css_problems("a{font-weight:bold}")
    assert css_problems("a{font: 800 14px/1.2 Inter}")
    assert not css_problems("a{animation: none; font-weight: 600; font: 600 14px/1.2 Inter}")
    assert not css_problems("a{font: 14px/700px Inter; text-transform: none}")
    assert not css_problems("/* linear-gradient( @keyframes */ a{color:red}")
    face = "@font-face{font-family:X;font-weight:700;src:url(x.woff2)} a{font-weight:400}"
    assert not css_problems(face)
    # Vendor-prefixed keyframes and animation-name.
    assert css_problems("@-webkit-keyframes spin{to{opacity:1}}")
    assert css_problems("a{animation-name: spin}")
    assert css_problems("a{-webkit-animation: spin 1s}")
    assert css_problems("a{-webkit-animation-name: spin}")
    assert not css_problems("a{animation-name: none; animation-duration: 1s}")
    # Inline CSS: a style attribute holds declarations only; a legitimate one passes.
    page = parse_html(
        '<style>a{animation:spin 1s}</style><p style="font-weight:800">x</p>'
        '<p style="color:red; width:3px">y</p><svg style="text-transform:none"></svg>'
    )
    assert [bool(css_problems(css)) for css in page.styles] == [True, True, False, False]
    assert not parse_html("<p>no style here</p>").styles
    assert parse_html("<style>a{color:red}</style><style>b{color:blue}</style>").styles == [
        "a{color:red}",
        "b{color:blue}",
    ]


# ---------------------------------------------------------------------------------------------
# Rule 7: no video
# ---------------------------------------------------------------------------------------------


def test_documentation_has_no_video() -> None:
    problems = [f"{name}: a video or audio file under docs/" for name in video_files(_paths())]
    for path in dash_pages():
        problems += [f"{_rel(path)} {hit}" for hit in find_hits(_prose_of(path), VIDEO_PHRASES)]
        problems += [
            f"{_rel(path)} {hit}" for hit in media_problems(_read(path), path.suffix == ".md")
        ]
    assert not problems, _fail(
        "Rule 7: no film, narrated demo, video or audio file, media tag or video link in the "
        "documentation (owner decision 2026-12-17)",
        problems,
    )


def test_video_rule_on_synthetic_text() -> None:
    names = [DOCS / "assets" / "a.MP4", DOCS / "x" / "b.vtt", DOCS / "c.png", REPO / "d.mp4"]
    assert video_files(names) == ["docs/assets/a.MP4", "docs/x/b.vtt"]
    for suffix in ("ogv", "m4v", "mkv", "avi", "ogg", "oga", "wav", "flac", "opus", "aac", "srt"):
        assert video_files([DOCS / f"a.{suffix}"]), suffix
    assert find_hits("Watch the Launch\nFilm now", VIDEO_PHRASES)
    assert find_hits("a narrated demo", VIDEO_PHRASES)
    for phrase in ("a video tour", "Watch the video", "watch the\nfilm"):
        assert find_hits(phrase, VIDEO_PHRASES), phrase
    assert not find_hits("a short silent clip and a transcript of the chat", VIDEO_PHRASES)
    # Raw media tags, in any letter case, in HTML and in Markdown.
    for tag in ("video", "AUDIO", "Track", "iframe", "embed", "object"):
        assert media_problems(f"<p>x</p><{tag} src=a></{tag}>", markdown=False), tag
        assert media_problems(f"Text.\n\n<{tag}>x</{tag}>", markdown=True), tag
    # A target that ends in a video suffix: local or external, any form, query and fragment off.
    assert media_problems('<a href="media/Demo.MP4?x=1#t=3">x</a>', markdown=False)
    assert media_problems('<img src="https://e.com/a/b.webm">', markdown=False)
    assert media_problems('<link href="a.vtt">', markdown=False)
    assert media_problems('<img srcset="a.webp 1x, clip.m4v 2x">', markdown=False)
    assert media_problems('<img poster="a.mkv">', markdown=False)
    assert media_problems("See [the demo](clips/demo.mp4 'title').", markdown=True)
    assert media_problems("![shot](<clips/a b.mov>)", markdown=True)
    assert media_problems("[x](https://e.com/a.srt#frag)", markdown=True)
    # The README's picture element is fine, until its target is a video.
    picture = '<picture><source srcset="a.webp" type="image/webp"><img src="a.png"></picture>'
    assert not media_problems(picture, markdown=True)
    assert media_problems('<picture><source srcset="a.mp4"><img src="a.png"></picture>', True)
    assert not media_problems("[a page](a.md?x=mp4) and [b](https://e.com/mp4)", markdown=True)
    # Video hosts.
    for host in ("youtube.com", "www.youtube.com", "youtu.be", "vimeo.com", "loom.com"):
        assert media_problems(f"[x](https://{host}/abc)", markdown=True), host
        assert media_problems(f'<a href="https://{host}/abc">x</a>', markdown=False), host
    assert not media_problems("[x](https://notyoutube.example/abc)", markdown=True)
    # Code is masked in Markdown.
    assert not media_problems("Use `<video>` or\n```html\n<video src=a.mp4>\n```\n", markdown=True)
    assert not media_problems("<!-- <video> -->\n[x](a.md)", markdown=True)


# ---------------------------------------------------------------------------------------------
# Rule 8: README and guide list the same features
# ---------------------------------------------------------------------------------------------


def test_readme_and_guide_list_the_same_features() -> None:
    readme = readme_feature_titles(_read(REPO / "README.md"))
    guide = parse_html(_read(DOCS / "index.html")).feature_titles
    assert readme, "README.md: no ### titles found in the Features table"
    assert readme == guide, _fail(
        "Rule 8: the README's Features table and the guide's feature articles list the same "
        "features in the same order",
        [f"README: {readme}", f"guide:  {guide}"],
    )


def test_feature_list_rule_on_synthetic_text() -> None:
    readme = "## Features\n\n<table>\n<tr><td>\n\n### One\n\n### Two\n</td></tr>\n</table>\n### Out"
    assert readme_feature_titles(readme) == ["One", "Two"]
    assert readme_feature_titles("### Before\n## Features\n<table>\n### Only\n</table>") == ["Only"]
    guide = (
        '<article class="feature"><h3>One</h3></article><h3>Not a feature</h3>'
        '<article class="feature wide"><div><h3>Two &amp; more</h3></div></article>'
    )
    assert parse_html(guide).feature_titles == ["One", "Two & more"]


# ---------------------------------------------------------------------------------------------
# Rule 9: no placeholder ships
# ---------------------------------------------------------------------------------------------


def placeholder_hits(text: str) -> list[str]:
    """The picture markers `@@` and `STILL-ALT` anywhere in a page, in any letter case."""
    lowered = text.lower()
    return [p for p in PLACEHOLDERS if p.lower() in lowered]


_MD_IMAGE = re.compile(r"!\[((?:[^\[\]]|\[[^\]]*\])*)\]\(\s*(<[^>\n]+>|[^\s)]*)")


def alt_placeholder_hits(text: str, markdown: bool) -> list[str]:
    """Alt texts (HTML `alt` values and Markdown image alt text) that are a to-do or a stand-in."""
    if markdown:
        text = _mask_fences(_COMMENT.sub(_blank, text))
    alts = parse_html(text).alts
    if markdown:
        alts += [html.unescape(m.group(1)) for m in _MD_IMAGE.finditer(text)]
    return [f"alt text {alt!r}" for alt in alts if ALT_PLACEHOLDER.search(alt)]


def _picture_files(path: Path, text: str, markdown: bool) -> list[Path]:
    """The existing local picture files a page shows with `<img>` or a Markdown image."""
    if markdown:
        text = _mask_fences(_COMMENT.sub(_blank, text))
    sources = parse_html(text).images
    if markdown:
        sources += [m.group(2).strip("<>") for m in _MD_IMAGE.finditer(text)]
    found: dict[Path, None] = {}
    for source in sources:
        try:
            parts = urlsplit(source.strip())
        except ValueError:
            continue
        if parts.scheme or parts.netloc or not parts.path or parts.path.startswith("/"):
            continue
        file = (path.parent / unquote(parts.path)).resolve()
        if file.is_file():
            found[file] = None
    return list(found)


def duplicate_pictures(path: Path, text: str, markdown: bool) -> list[str]:
    """Pairs of different picture files with identical bytes (a stand-in copied under two names)."""
    first: dict[str, Path] = {}
    problems = []
    for file in _picture_files(path, text, markdown):
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        if digest in first:
            problems.append(f"{first[digest].name} and {file.name} have identical bytes")
        else:
            first[digest] = file
    return problems


def test_no_placeholder_ships() -> None:
    problems = []
    for path in dash_pages():
        text = _read(path)
        problems += [f"{_rel(path)}: contains {mark!r}" for mark in placeholder_hits(text)]
        problems += [
            f"{_rel(path)}: {hit}" for hit in alt_placeholder_hits(text, path.suffix == ".md")
        ]
    for path in pitch_pages():
        problems += [
            f"{_rel(path)}: {hit}"
            for hit in duplicate_pictures(path, _read(path), path.suffix == ".md")
        ]
    assert not problems, _fail(
        "Rule 9: no picture placeholder, to-do alt text or stand-in picture in any page", problems
    )


def test_placeholder_rule_on_synthetic_text(tmp_path: Path) -> None:
    assert placeholder_hits('<img src="@@shot@@">') == ["@@"]
    assert placeholder_hits("alt=STILL-ALT") == ["STILL-ALT"]
    assert placeholder_hits("alt=still-alt and @@x") == ["@@", "STILL-ALT"]
    assert not placeholder_hits("an ordinary page at home")
    # To-do words in alt text, whole words in any letter case, in HTML and in Markdown.
    for word in ("TODO", "tbd", "FixMe", "Placeholder", "lorem ipsum", "Lorem  Ipsum"):
        assert alt_placeholder_hits(f'<img alt="{word} here">', markdown=False), word
        assert alt_placeholder_hits(f"![a {word}](x.png)", markdown=True), word
        assert alt_placeholder_hits(f'<img alt="{word}" src=x.png>', markdown=True), word
    assert not alt_placeholder_hits('<img alt="Todos and tbds"><p>TODO in prose</p>', False)
    assert not alt_placeholder_hits("![Chat list](x.png)\n```\n![TODO](x.png)\n```", True)
    # Two different local pictures with identical bytes; a missing file is skipped.
    (tmp_path / "a.png").write_bytes(b"same")
    (tmp_path / "b.png").write_bytes(b"same")
    (tmp_path / "c.png").write_bytes(b"other")
    page = tmp_path / "README.md"
    both = '<img src="a.png"> ![x](b.png) ![y](c.png) ![z](gone.png) ![w](https://e.com/a.png)'
    assert duplicate_pictures(page, both, markdown=True) == ["a.png and b.png have identical bytes"]
    assert not duplicate_pictures(page, '<img src="a.png"> ![x](a.png?v=2) ![y](c.png)', True)
    assert not duplicate_pictures(page, "![x](b.png) ![y](c.png) ![z](gone.png)", True)
    assert duplicate_pictures(tmp_path / "index.html", '<img src="a.png"><img src="b.png">', False)


# ---------------------------------------------------------------------------------------------
# The scan itself
# ---------------------------------------------------------------------------------------------


def test_scan_finds_the_pages_it_is_meant_to_scan() -> None:
    assert len(pitch_pages()) == 2
    assert len(manual_pages()) >= 10
    assert len(help_pages()) >= 10
    assert len(blog_pages()) >= 1
    sheets = {_rel(p) for p in stylesheets()}
    assert {"docs/assets/guide.css", "docs/assets/manual.css", "docs/assets/blog.css"} <= sheets
    assert len(inline_style_pages()) >= 10
    assert len(attribute_pages()) == 1 + len(blog_pages())
    assert not any("docs/manual/" in _rel(p) or "docs/work/" in _rel(p) for p in manual_pages())
