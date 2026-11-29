"""A worktree branch's GitHub pull request, its checks and its review comments, read through the
user's own `gh` CLI.

The folder or worktree, its github.com repository and the run rules are the issue reader's
(`issues.GhCli`): admitted as a review admits it, `not_github` for a detached head or any other
remote, read-only runs through `winproc.run` with prompts and the update notice off, bounded in
time and output, never retried, its error output never returned or logged, and at most
`MAX_GH_RUNS` reads at once across the readers that share one `GhCli`. A read holds one slot for
all of its runs. The runs are `gh pr list` (the branch's pull requests and their checks), and,
only when asked, `gh pr view` (reviews and conversation comments) and a fixed GET of `gh api`
(line comments). VIKI writes nothing to GitHub and stores nothing; it reads only when asked.

Every field of `gh`'s JSON is checked before it leaves: a pull request whose number, state, draft
flag, head commit or link is not usable is dropped, a comment whose link is not on its pull
request's page is dropped, text loses its control and bidi characters and is cut with a visible
marker, and a check keeps only fields from fixed sets and a github.com link.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, TypeIs
from urllib.parse import urlsplit

from viki_agent.code.code_files import CodeError
from viki_agent.code.issues import (
    MAX_TITLE_CHARS,
    GhCli,
    _login,
    _plain,
    _updated,
    valid_number,
)

MAX_PULLS = 20
# A branch's pull requests with their checks, or a busy one's comments, are larger than an
# issue list.
MAX_OUTPUT_CHARS = 8 << 20
MAX_CHECKS = 100
MAX_CHECK_NAME_CHARS = 256
MAX_LINK_CHARS = 2048
MAX_COMMENTS = 200
MAX_COMMENT_CHARS = 8000
# All comment text and paths together, so a reply stays well under a chat CLI's 1 MiB even when
# every character is escaped.
MAX_COMMENTS_TOTAL_CHARS = 64 << 10
MAX_PATH_CHARS = 1024
COMMENT_CUT = "\n\n[VIKI Agent shows only the start of this comment.]"
LIST_FIELDS = (
    "number,title,url,state,isDraft,reviewDecision,headRefName,headRefOid,updatedAt,"
    "isCrossRepository,statusCheckRollup"
)
VIEW_FIELDS = "reviews,comments"

STATES = frozenset({"OPEN", "CLOSED", "MERGED"})
REVIEW_DECISIONS = frozenset({"APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"})
REVIEW_STATES = frozenset({"APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING"})
CHECK_KINDS = {"CheckRun": "check_run", "StatusContext": "status"}
CHECK_STATUSES = frozenset(
    {"QUEUED", "IN_PROGRESS", "COMPLETED", "WAITING", "PENDING", "REQUESTED"}
)
CONCLUSIONS = frozenset(
    {
        "SUCCESS",
        "FAILURE",
        "NEUTRAL",
        "CANCELLED",
        "SKIPPED",
        "TIMED_OUT",
        "ACTION_REQUIRED",
        "STALE",
        "STARTUP_FAILURE",
        "PENDING",
        "ERROR",
        "EXPECTED",
    }
)

_OID = re.compile(r"[0-9a-f]{40}")
_PULL_URL = re.compile(
    r"https://github\.com/([A-Za-z0-9._-]{1,100})/([A-Za-z0-9._-]{1,100})/pull/([1-9][0-9]*)"
)


@dataclass(frozen=True)
class Check:
    name: str
    kind: str | None
    status: str | None
    conclusion: str | None
    link: str | None


@dataclass(frozen=True)
class Pull:
    number: int
    title: str
    url: str
    state: str
    is_draft: bool
    review_decision: str | None
    head_ref_name: str
    head_ref_oid: str
    updated_at: str | None
    checks: tuple[Check, ...]


@dataclass(frozen=True)
class Review:
    author: str | None
    state: str | None
    body: str
    submitted_at: str | None


@dataclass(frozen=True)
class Comment:
    author: str | None
    body: str
    created_at: str | None
    url: str


@dataclass(frozen=True)
class LineComment:
    path: str
    line: int | None
    author: str | None
    body: str
    created_at: str | None
    url: str


@dataclass(frozen=True)
class Comments:
    reviews: tuple[Review, ...]
    comments: tuple[Comment, ...]
    line_comments: tuple[LineComment, ...]
    cut: bool


@dataclass(frozen=True)
class PullStatus:
    """The branch's pull request, or None; the other candidates' numbers; whether the pull
    request's head is the branch's head commit; and, when asked, its comments."""

    pull: Pull | None
    others: tuple[int, ...]
    head_matches: bool
    comments: Comments | None


class PullReader:
    """Reads the pull request of a folder's or worktree's branch through `gh` (`GhCli`)."""

    def __init__(self, gh: GhCli) -> None:
        self._gh = gh

    def pull(
        self, workspace_id: str, worktree_id: str | None, *, comments: bool = False
    ) -> PullStatus:
        """The branch's pull request: the one whose head is the branch's head commit (an open one
        first, then the most recently updated), else the most recently updated open one on that
        branch; None when there is neither. Other candidates come back as numbers. With
        `comments`, its reviews, conversation comments and line comments too."""
        with self._gh.slot():
            target = self._gh.target(workspace_id, worktree_id)
            repo = "/".join(target.repo)
            args = ["pr", "list", "--repo", repo, "--head", target.branch, "--state", "all"]
            args += ["--limit", str(MAX_PULLS), "--json", LIST_FIELDS]
            found = self._gh.read(target.root, args, MAX_OUTPUT_CHARS)
            if not isinstance(found, list):
                raise CodeError("gh_invalid_output")
            pulls = (_pull(item, target.repo) for item in found[:MAX_PULLS])
            on_branch = [p for p in pulls if p is not None and p[0].head_ref_name == target.branch]
            chosen, others = _choose(on_branch, target.head_oid)
            read: Comments | None = None
            if comments and chosen is not None:
                number = str(chosen.number)
                view = ["pr", "view", number, "--repo", repo, "--json", VIEW_FIELDS]
                talk = self._gh.read(target.root, view, MAX_OUTPUT_CHARS)
                # GET only: `gh api` gets no method, field or input flag.
                api = ["api", f"repos/{repo}/pulls/{number}/comments", "--paginate"]
                lines = _pages(self._gh.output(target.root, api, MAX_OUTPUT_CHARS))
                read = _comments(talk, lines, chosen.url)
            elif comments:
                read = Comments((), (), (), cut=False)
        return PullStatus(
            pull=chosen,
            others=others,
            head_matches=chosen is not None and chosen.head_ref_oid == target.head_oid,
            comments=read,
        )


def _choose(found: list[tuple[Pull, bool]], head_oid: str) -> tuple[Pull | None, tuple[int, ...]]:
    """The pull request to show and the other candidates' numbers, newest number first. A
    candidate is open or has the branch's head commit; a pull request from another repository
    is one only with that commit."""
    matching = [pull for pull, _ in found if pull.head_ref_oid == head_oid]
    candidates = matching or [pull for pull, cross in found if pull.state == "OPEN" and not cross]
    if not candidates:
        return None, ()
    chosen = max(candidates, key=_newest)
    rest = {pull.number for pull, cross in found if pull.state == "OPEN" and not cross}
    rest |= {pull.number for pull in matching}
    rest.discard(chosen.number)
    return chosen, tuple(sorted(rest, reverse=True))


def _newest(pull: Pull) -> tuple[bool, str, int]:
    return pull.state == "OPEN", (pull.updated_at or "")[:19], pull.number


def _pull(item: object, repo: tuple[str, str]) -> tuple[Pull, bool] | None:
    """The checked fields of one pull request from `gh`, with whether it comes from another
    repository; None when a field it needs is not usable."""
    if not isinstance(item, dict):
        return None
    number, url = item.get("number"), item.get("url")
    state = _one_of(item.get("state"), STATES)
    draft, oid, head = item.get("isDraft"), item.get("headRefOid"), item.get("headRefName")
    title = _plain(item.get("title"), MAX_TITLE_CHARS)
    if (
        not valid_number(number)
        or title is None
        or state is None
        or type(draft) is not bool
        or not isinstance(oid, str)
        or _OID.fullmatch(oid) is None
        or not isinstance(head, str)
        or not isinstance(url, str)
    ):
        return None
    link = _PULL_URL.fullmatch(url)
    if link is None or (link[1].lower(), link[2].lower(), link[3]) != (
        repo[0].lower(),
        repo[1].lower(),
        str(number),
    ):
        return None
    pull = Pull(
        number=number,
        title=title,
        url=url,
        state=state,
        is_draft=draft,
        review_decision=_one_of(item.get("reviewDecision"), REVIEW_DECISIONS),
        head_ref_name=head,
        head_ref_oid=oid,
        updated_at=_updated(item.get("updatedAt")),
        checks=_checks(item.get("statusCheckRollup")),
    )
    return pull, item.get("isCrossRepository") is not False


def _checks(value: object) -> tuple[Check, ...]:
    """At most `MAX_CHECKS` checks, each a check run or a commit status with a name; others are
    dropped."""
    if not isinstance(value, list):
        return ()
    checks = (_check(item) for item in value if isinstance(item, dict))
    return tuple(check for check in checks if check is not None)[:MAX_CHECKS]


def _check(item: dict[str, Any]) -> Check | None:
    """A check run (`name`, `status`, `conclusion`, `detailsUrl`) or a commit status (`context`,
    `state`, `targetUrl`) in one shape; None without a name."""
    name = _plain(item.get("name") or item.get("context"), MAX_CHECK_NAME_CHARS)
    if not name:
        return None
    kind = _one_of(item.get("__typename"), frozenset(CHECK_KINDS))
    return Check(
        name=name,
        kind=None if kind is None else CHECK_KINDS[kind],
        status=_one_of(item.get("status"), CHECK_STATUSES),
        conclusion=_one_of(item.get("conclusion") or item.get("state"), CONCLUSIONS),
        link=_github_link(item.get("detailsUrl") or item.get("targetUrl")),
    )


def _one_of(value: object, allowed: frozenset[str]) -> str | None:
    return value if isinstance(value, str) and value in allowed else None


def _github_link(value: object) -> str | None:
    """`value` when it is an https link on github.com with no user, password or port."""
    if not isinstance(value, str) or len(value) > MAX_LINK_CHARS or not value.isascii():
        return None
    if any(not char.isprintable() or char.isspace() for char in value):
        return None
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme != "https" or parts.netloc.lower() != "github.com" or port is not None:
        return None
    return value


def _pages(output: str) -> list[Any]:
    """The items of `gh api --paginate`'s output: one JSON array per page, one after another."""
    decoder = json.JSONDecoder()
    items: list[Any] = []
    index = 0
    try:
        while True:
            while index < len(output) and output[index] in " \t\r\n":
                index += 1
            if index == len(output):
                return items
            page, index = decoder.raw_decode(output, index)
            if not isinstance(page, list):
                raise CodeError("gh_invalid_output")
            items += page
    except ValueError, RecursionError:
        raise CodeError("gh_invalid_output") from None


class _Budget:
    """At most `MAX_COMMENTS` comments and `MAX_COMMENTS_TOTAL_CHARS` of their text and paths,
    in order: once one does not fit, none after it is kept. `cut` once anything was cut or left
    out."""

    def __init__(self) -> None:
        self.count = 0
        self.chars = 0
        self.full = False
        self.cut = False

    def text(self, value: object) -> str | None:
        """`value` as comment text, cut to `MAX_COMMENT_CHARS` with `COMMENT_CUT` after."""
        body = _plain(value, MAX_COMMENT_CHARS + 1, lines=True)
        if body is None or len(body) <= MAX_COMMENT_CHARS:
            return body
        self.cut = True
        return body[:MAX_COMMENT_CHARS] + COMMENT_CUT

    def take(self, chars: int) -> bool:
        """Whether one more comment of `chars` characters fits."""
        if self.full or self.count >= MAX_COMMENTS or self.chars + chars > MAX_COMMENTS_TOTAL_CHARS:
            self.full = self.cut = True
            return False
        self.count += 1
        self.chars += chars
        return True


def _comments(talk: object, lines: list[Any], pull_url: str) -> Comments:
    """The checked reviews, conversation comments and line comments of the pull request at
    `pull_url`, filling the budget in that order: reviews, then line comments, then the
    conversation."""
    if not isinstance(talk, dict):
        raise CodeError("gh_invalid_output")
    raw_reviews, raw_comments = talk.get("reviews"), talk.get("comments")
    if not isinstance(raw_reviews, list) or not isinstance(raw_comments, list):
        raise CodeError("gh_invalid_output")
    budget = _Budget()
    reviews: list[Review] = []
    for item in raw_reviews:
        if not isinstance(item, dict) or (body := budget.text(item.get("body"))) is None:
            continue
        if budget.take(len(body)):
            reviews.append(
                Review(
                    author=_login(item.get("author")),
                    state=_one_of(item.get("state"), REVIEW_STATES),
                    body=body,
                    submitted_at=_updated(item.get("submittedAt")),
                )
            )
    line_comments: list[LineComment] = []
    for item in lines:
        if not isinstance(item, dict) or not _on_pull(url := item.get("html_url"), pull_url):
            continue
        path = _plain(item.get("path"), MAX_PATH_CHARS)
        body = budget.text(item.get("body"))
        if not path or body is None or not budget.take(len(body) + len(path)):
            continue
        line = item.get("line")
        line = line if valid_number(line) else item.get("original_line")
        line_comments.append(
            LineComment(
                path=path,
                line=line if valid_number(line) else None,
                author=_login(item.get("user")),
                body=body,
                created_at=_updated(item.get("created_at")),
                url=url,
            )
        )
    comments: list[Comment] = []
    for item in raw_comments:
        if not isinstance(item, dict) or not _on_pull(url := item.get("url"), pull_url):
            continue
        body = budget.text(item.get("body"))
        if body is None or not budget.take(len(body)):
            continue
        comments.append(
            Comment(
                author=_login(item.get("author")),
                body=body,
                created_at=_updated(item.get("createdAt")),
                url=url,
            )
        )
    return Comments(
        reviews=tuple(reviews),
        comments=tuple(comments),
        line_comments=tuple(line_comments),
        cut=budget.cut,
    )


def _on_pull(url: object, pull_url: str) -> TypeIs[str]:
    """Whether `url` is a place on the pull request's own page: the page and a `#` anchor."""
    return (
        isinstance(url, str)
        and url.startswith(pull_url + "#")
        and len(url) <= MAX_LINK_CHARS
        and url.isascii()
        and all(char.isprintable() and not char.isspace() for char in url)
    )
