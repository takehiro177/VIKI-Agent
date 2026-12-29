"""A worktree branch's GitHub pull request, its checks and its review comments, read through the
user's own `gh` CLI.

The folder or worktree, its github.com repository and the run rules are the issue reader's
(`issues.GhCli`): admitted as a review admits it, `not_github` for a detached head or any other
remote, runs through `winproc.run` with prompts and the update notice off, bounded in time and
output, never retried, its error output never returned or logged, and at most `MAX_GH_RUNS` runs
at once across the readers that share one `GhCli`. This module only reads; the writes are in
`pr_actions`. A read holds one slot for all of its runs. The runs are `gh pr list` (the branch's
pull requests and their checks), `gh pr view` for an open one with more checks than a list
gives, and, only when asked, `gh pr view` (reviews and conversation comments) and a fixed GET of
`gh api` (line comments). A landing also asks one fixed GraphQL query, never a mutation
(`merge_queued`). Nothing is stored on disk; a read happens only when asked.

`PullReader.pull` reads one checkout's branch (and holds its own slot); `status_of` does the same
for an admitted `GhTarget` and holds none, for a caller that holds a slot already. `project`
reads every ready worktree of a folder: one `for-each-ref` for the branch heads and one
`gh pr list` per GitHub repository (`PROJECT_REPOS` at most), then one for each of a few branches
a full page does not show (`PROJECT_BRANCHES`), whose answers it keeps in memory for a while. The
pull request of each row is chosen as a single read chooses it.

Every field of `gh`'s JSON is checked before it leaves: a pull request whose number, state, draft
flag, head commit or link is not usable is dropped, a comment whose link is not on its pull
request's page is dropped, text loses its control and bidi characters and is cut with a visible
marker, a check keeps only fields from fixed sets and a github.com link (one whose name is only
hidden characters is `UNNAMED_CHECK`, so it still counts), and the merge fields
(`mergeable`, `mergeStateStatus`, `baseRefName`) are one of a fixed set or null.

`PullIndex` answers the merge proof's question about a branch: is there a merged pull request of
that very head commit, or one it went into, and an open one that needs the branch. It asks every
github.com remote of the repository, but a merge counts only from one whose merges are the owner's
own to trust (`PrRun.answer`): anyone can merge anything in another. Each run
(`PullIndex.run`) keeps its answers in memory for that run only: `PrRun.fetch` asks `gh pr list`
once per distinct github.com repository (waiting up to `GH_TIMEOUT_S` for a `gh` slot) and
`PrRun.answer` reads only what was fetched. A repository `gh` could not list is unknown
(`PrAnswer.partial`, or None when none was listed), never an empty "no pull requests", and takes
nothing from the others. One GitHub says does not exist is not asked again for `NO_REPOSITORY_S`,
and does not make the answer partial.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections.abc import Collection
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, TypeIs
from urllib.parse import urlsplit

from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit
from viki_agent.code.code_health import MAX_ROWS
from viki_agent.code.code_remote import github_repo, select_remote
from viki_agent.code.issues import (
    GH_TIMEOUT_S,
    MAX_TITLE_CHARS,
    READ_WAIT_S,
    GhCli,
    GhNoRepository,
    GhTarget,
    _login,
    _plain,
    _updated,
    valid_number,
)
from viki_agent.code.merge_proof import MergedHead, PrAnswer
from viki_agent.code.worktrees import valid_branch

MAX_PULLS = 20
# A branch's pull requests with their checks, or a busy one's comments, are larger than an
# issue list.
MAX_OUTPUT_CHARS = 8 << 20
MAX_CHECKS = 100
# `gh pr list` gives at most this many checks of a pull request and says nothing of the others.
LISTED_CHECKS = 100
# The conclusions that count as a failed check, and those not finished or not settled (no
# conclusion yet counts as pending too). They rank a check before the cut here, and `pr_actions`
# gates Merge on them; the window's twins are `FAILED` and `PENDING` in
# frontend/src/state/pullFacts.ts, which decide whether the Merge button shows.
FAILED_CONCLUSIONS = frozenset(
    {"FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED", "ERROR"}
)
PENDING_CONCLUSIONS = frozenset({"PENDING", "EXPECTED", "STALE"})
MAX_CHECK_NAME_CHARS = 256
# The name shown for a check whose own name is only hidden characters (`_check`).
UNNAMED_CHECK = "(unnamed check)"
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
    "isCrossRepository,statusCheckRollup,mergeable,mergeStateStatus,baseRefName"
)
VIEW_FIELDS = "reviews,comments"
# `gh pr view` cannot show a merge queue. This reads one pull request and changes nothing.
_QUEUE_QUERY = (
    "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){"
    "pullRequest(number:$number){state headRefOid isInMergeQueue autoMergeRequest{enabledAt}}}}"
)
# A folder's pull requests for all its worktrees: one page of a repository's newest, in any
# state, for at most this many repositories (the rows of any other are `not_listed`).
# GitHub answers a larger page of a busy repository's checks and merge states with an error.
PROJECT_LIMIT = 30
PROJECT_REPOS = 2
# A branch that a full page does not show is asked about on its own, at most this many in one
# project read. Its answer holds this long while no pull request of it is open: a new one is among
# the newest, which every read lists.
PROJECT_BRANCHES = 8
BRANCH_KEPT_S = 3600.0
_HEADS_FORMAT = "--format=%(refname)%00%(objectname)"
# The merge proof's index: a repository's newest pull requests, in any state.
INDEX_LIMIT = 200
NO_REPOSITORY_S = 3600.0
_REMOTE_URL = re.compile(r"([^\t]+)\t(.+) \((fetch|push)\)(?: \[[^\]]*\])?")
_UPSTREAMS_FORMAT = "--format=%(refname)%00%(upstream:remotename)"
INDEX_MAX_CHARS = 1 << 20
INDEX_FIELDS = "number,state,headRefName,headRefOid,isCrossRepository,baseRefName"

STATES = frozenset({"OPEN", "CLOSED", "MERGED"})
REVIEW_DECISIONS = frozenset({"APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"})
MERGEABLE = frozenset({"MERGEABLE", "CONFLICTING", "UNKNOWN"})
MERGE_STATES = frozenset(
    {"BEHIND", "BLOCKED", "CLEAN", "DIRTY", "DRAFT", "HAS_HOOKS", "UNKNOWN", "UNSTABLE"}
)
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

_LOGGER = logging.getLogger(__name__)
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
    mergeable: str | None = None
    merge_state: str | None = None
    base_ref_name: str | None = None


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
    request's head is the branch's head commit; when asked, its comments; and every candidate,
    the pull request itself included."""

    pull: Pull | None
    others: tuple[int, ...]
    head_matches: bool
    comments: Comments | None
    candidates: tuple[Pull, ...] = ()


@dataclass(frozen=True)
class ProjectRow:
    """One ready worktree of a project read: its pull request answer, or the code of why it has
    none (`not_listed`, `branch_missing`, `not_github`, `git_failed`)."""

    worktree_id: str
    status: PullStatus | None
    error: str | None


type _Branch = tuple[tuple[str, str], str]


class PullReader:
    """Reads the pull request of a folder's or worktree's branch through `gh` (`GhCli`), or of
    every ready worktree of a folder (`project`). Reads only; the writes are `pr_actions`'s."""

    def __init__(self, gh: GhCli) -> None:
        self._gh = gh
        # (repository, branch) to the pull requests `gh` last named for it, and when.
        self._kept: dict[_Branch, tuple[float, list[tuple[Pull, bool]]]] = {}

    def pull(
        self, workspace_id: str, worktree_id: str | None, *, comments: bool = False
    ) -> PullStatus:
        """The branch's pull request: the one whose head is the branch's head commit (an open one
        first, then the most recently updated), else the most recently updated open one on that
        branch; None when there is neither. Other candidates come back as numbers. With
        `comments`, its reviews, conversation comments and line comments too. Holds one `gh`
        slot, waited for up to `READ_WAIT_S` (`overloaded`)."""
        with self._gh.slot(wait=READ_WAIT_S):
            target = self._gh.target(workspace_id, worktree_id)
            return self.status_of(target, comments=comments)

    def status_of(
        self, target: GhTarget, *, comments: bool = False, landing: bool = False
    ) -> PullStatus:
        """What `pull` answers for an admitted `target`. Holds no slot: the caller holds one for
        as long as it uses the answer and its own runs. `landing` answers for a landing's writes
        (`_landing_status`)."""
        repo = "/".join(target.repo)
        if landing:
            return self._landing_status(target)
        found = self._on_branch(target.root, target.repo, target.branch, git_dir=target.git_dir)
        status = _status(found, target.head_oid)
        if not comments:
            return status
        read = Comments((), (), (), cut=False)
        if status.pull is not None:
            number = str(status.pull.number)
            view = ["pr", "view", number, "--repo", repo, "--json", VIEW_FIELDS]
            talk = self._gh.read(target.root, view, MAX_OUTPUT_CHARS, git_dir=target.git_dir)
            # GET only: `gh api` gets no method, field or input flag.
            api = ["api", f"repos/{repo}/pulls/{number}/comments", "--paginate"]
            out = self._gh.output(target.root, api, MAX_OUTPUT_CHARS, git_dir=target.git_dir)
            lines = _pages(out)
            read = _comments(talk, lines, status.pull.url)
        return replace(status, comments=read)

    def _landing_status(self, target: GhTarget) -> PullStatus:
        """The branch's one pull request, or none. An answer too weak to authorize a write is
        `forge`, which holds the card: a truncated, ambiguous, cross-repository or malformed one,
        one of a repository that was renamed, or a closed pull request."""
        args = ["pr", "list", "--repo", "/".join(target.repo), "--head", target.branch]
        args += ["--state", "all", "--limit", str(MAX_PULLS), "--json", LIST_FIELDS]
        found = self._gh.read(target.root, args, MAX_OUTPUT_CHARS, git_dir=target.git_dir)
        if not isinstance(found, list):
            raise CodeError("gh_invalid_output")
        if not found:
            return PullStatus(None, (), False, None)
        parsed = _pull(found[0]) if len(found) == 1 else None
        if parsed is None or parsed[1]:
            raise CodeError("forge")
        item, pull = found[0], parsed[0]
        checks = item.get("statusCheckRollup")
        if (
            not _in_repo(pull, target.repo)
            or pull.head_ref_name != target.branch
            or item.get("reviewDecision") not in (None, "", *REVIEW_DECISIONS)
            or not isinstance(checks, list)
            or not all(isinstance(check, dict) for check in checks)
            or len(_standing(checks)) != len(pull.checks)
            or _checks_cut(item, pull)
        ):
            raise CodeError("forge")
        status = _status([parsed], target.head_oid)
        if status.pull is None or status.pull.state == "CLOSED":
            raise CodeError("forge")
        return status

    def merged_pulls(self, target: GhTarget) -> list[tuple[int, str, str]]:
        """The number, head commit and base branch of each merged pull request of the target's
        branch, none while one is open. An answer that may lack one is `gh_invalid_output`. Holds
        no slot, as `status_of`."""
        args = ["pr", "list", "--repo", "/".join(target.repo), "--head", target.branch]
        args += ["--state", "all", "--limit", str(MAX_PULLS), "--json", LIST_FIELDS]
        found = self._gh.read(target.root, args, MAX_OUTPUT_CHARS, git_dir=target.git_dir)
        if not isinstance(found, list) or len(found) >= MAX_PULLS:
            raise CodeError("gh_invalid_output")
        merged = []
        for item in found:
            parsed = _pull(item)
            if parsed is None or not _in_repo(parsed[0], target.repo):
                raise CodeError("gh_invalid_output")
            pull, cross = parsed
            if cross or pull.head_ref_name != target.branch:
                continue
            if pull.state == "OPEN":
                return []
            if pull.state == "MERGED":
                merged.append((pull.number, pull.head_ref_oid, pull.base_ref_name))
        return merged

    def merge_queued(self, target: GhTarget, number: int, head: str) -> bool:
        """Whether GitHub will still merge open pull request `number` at `head` by itself: it is in
        a merge queue or has auto-merge on. Any other answer than a plain one is `pr_changed`.
        Holds no slot, as `status_of`."""
        owner, name = target.repo
        args = ["api", "graphql", f"--raw-field=query={_QUEUE_QUERY}"]
        args += [f"--raw-field=owner={owner}", f"--raw-field=name={name}"]
        args += [f"--field=number={number}"]
        answer = self._gh.read(target.root, args, MAX_OUTPUT_CHARS, git_dir=target.git_dir)
        try:
            pull = answer["data"]["repository"]["pullRequest"]
            state, oid = pull["state"], pull["headRefOid"]
            queued, auto = pull["isInMergeQueue"], pull["autoMergeRequest"]
        except KeyError, TypeError:
            raise CodeError("pr_changed") from None
        if (
            state != "OPEN"
            or oid != head
            or not isinstance(queued, bool)
            or not (auto is None or isinstance(auto, dict))
        ):
            raise CodeError("pr_changed")
        return queued or auto is not None

    def project(self, workspace_id: str, *, wait: float | None = None) -> tuple[ProjectRow, ...]:
        """The pull request of every ready worktree of a trusted code folder, its newest
        `MAX_ROWS` rows (`code_health.CodeHealth`'s choice), each chosen as `pull` chooses.
        Trust comes before any Git or `gh` call; no ready row runs nothing more. Branch heads
        come from one `for-each-ref`, and each GitHub repository the rows push to (at most
        `PROJECT_REPOS`, in row order) from one `gh pr list` of `PROJECT_LIMIT`, all under one
        `gh` slot that waits up to `wait` seconds (None: `GH_TIMEOUT_S`); none free in time is
        `overloaded` before any `gh` run, at once with `wait=0.0` (Decision's sight). A row's own
        failure is its `error`, and the rows of a repository past the limit are `not_listed`. Two
        kinds of row are asked about on their own: one that a full listing, or one `gh` ended in an
        error on, does not match, and one whose pull request may lack checks. At most
        `PROJECT_BRANCHES` of them are asked in one read, those asked longest ago first. The others
        keep their last answer, and are `not_listed` until they have one. Any
        other `gh` failure refuses the whole read."""
        git = self._gh.git
        with git.scope():
            folder = git.repository(workspace_id)
            rows = [
                row
                for row in self._gh.store.worktrees_in_states(("ready",))
                if row["workspace_id"] == workspace_id
            ]
            rows.sort(key=lambda row: row["worktree_id"])
            rows.sort(key=lambda row: row["created_at"], reverse=True)
            rows = rows[:MAX_ROWS]
            if not rows:
                return ()
            heads = _heads(git.output(folder, "for-each-ref", _HEADS_FORMAT, "refs/heads/"))
            sources = {
                row["worktree_id"]: _source(git, folder, row["branch"], heads) for row in rows
            }
            repos: dict[tuple[str, str], tuple[str, str]] = {}
            for source in sources.values():
                if not isinstance(source, str):
                    repos.setdefault((source[0].lower(), source[1].lower()), source)
            if not repos:
                return tuple(_row(row, sources[row["worktree_id"]], heads, {}) for row in rows)
            listed: dict[tuple[str, str], list[tuple[Pull, bool]]] = {}
            full: set[tuple[str, str]] = set()
            unread: set[tuple[str, str]] = set()
            due: list[tuple[float, str, _Branch, tuple[str, str]]] = []
            waiting: set[str] = set()
            with self._gh.slot(wait=GH_TIMEOUT_S if wait is None else wait):
                partly: set[_Branch] = set()  # one of its pull requests came with its checks cut
                for key, repo in list(repos.items())[:PROJECT_REPOS]:
                    try:
                        listed[key], cut, names = self._listing(folder, repo)
                        partly |= {(key, name) for name in names}
                    except CodeError as exc:
                        # GitHub gives up on a page it takes too long over. One branch is a small
                        # question, and an outage refuses that one too.
                        if exc.code != "gh_failed":
                            raise
                        listed[key], cut = [], True
                        unread.add(key)
                    if cut:
                        full.add(key)
                for row in rows:
                    source, branch = sources[row["worktree_id"]], row["branch"]
                    if isinstance(source, str):
                        continue
                    key = (source[0].lower(), source[1].lower())
                    if (key, branch) not in partly and (
                        key not in full or _branch_status(listed[key], branch, heads).pull
                    ):
                        continue
                    asked, found = self._kept.get((key, branch), (float("-inf"), []))
                    lasting = not any(pull.state == "OPEN" for pull, _ in found)
                    fresh = time.monotonic() - asked < BRANCH_KEPT_S
                    if lasting and fresh and key not in unread:
                        listed[key] += found
                    else:
                        due.append((asked, row["worktree_id"], (key, branch), source))
                due.sort(key=lambda one: one[0])
                for at, (_, worktree_id, kept, source) in enumerate(due):
                    if at < PROJECT_BRANCHES:
                        found = self._on_branch(folder, source, kept[1])
                        self._kept[kept] = time.monotonic(), found
                    elif kept in self._kept:
                        found = self._kept[kept][1]
                    else:
                        waiting.add(worktree_id)
                        continue
                    listed[kept[0]] += found
        return tuple(
            ProjectRow(row["worktree_id"], None, "not_listed")
            if row["worktree_id"] in waiting
            else _row(row, sources[row["worktree_id"]], heads, listed)
            for row in rows
        )

    def _on_branch(
        self, root: Path, repo: tuple[str, str], branch: str, *, git_dir: Path | None = None
    ) -> list[tuple[Pull, bool]]:
        """A branch's pull requests in any state, at most `MAX_PULLS` of them. An open one whose
        checks `gh pr list` may have cut is read again with `gh pr view`, which gives them all."""
        args = ["pr", "list", "--repo", "/".join(repo), "--head", branch, "--state", "all"]
        args += ["--limit", str(MAX_PULLS), "--json", LIST_FIELDS]
        found = self._gh.read(root, args, MAX_OUTPUT_CHARS, git_dir=git_dir)
        if not isinstance(found, list):
            raise CodeError("gh_invalid_output")
        pulls: list[tuple[Pull, bool]] = []
        for item in found[:MAX_PULLS]:
            pull = _pull(item)
            if pull is None or pull[0].head_ref_name != branch:
                continue
            if _checks_cut(item, pull[0]):
                view = ["pr", "view", str(pull[0].number), "--repo", "/".join(repo)]
                view += ["--json", LIST_FIELDS]
                pull = _pull(self._gh.read(root, view, MAX_OUTPUT_CHARS, git_dir=git_dir))
                if pull is None or pull[0].head_ref_name != branch:
                    raise CodeError("gh_invalid_output")
            pulls.append(pull)
        return pulls

    def _listing(
        self, folder: Path, repo: tuple[str, str]
    ) -> tuple[list[tuple[Pull, bool]], bool, set[str]]:
        """A repository's newest `PROJECT_LIMIT` pull requests, whether that was a full page, and
        the branches left out of them because an open one's checks may be cut (`_on_branch`)."""
        args = ["pr", "list", "--repo", "/".join(repo), "--state", "all"]
        args += ["--limit", str(PROJECT_LIMIT), "--json", LIST_FIELDS]
        found = self._gh.read(folder, args, MAX_OUTPUT_CHARS)
        if not isinstance(found, list):
            raise CodeError("gh_invalid_output")
        items: list[tuple[Pull, bool]] = []
        partly: set[str] = set()
        for item in found[:PROJECT_LIMIT]:
            if (pull := _pull(item)) is not None:
                items.append(pull)
                if _checks_cut(item, pull[0]):
                    partly.add(pull[0].head_ref_name)
        kept = [item for item in items if item[0].head_ref_name not in partly]
        return kept, len(found) >= PROJECT_LIMIT, partly


def _checks_cut(item: dict[str, Any], pull: Pull) -> bool:
    """Whether `gh pr list` may have left out checks of this open pull request."""
    checks = item.get("statusCheckRollup")
    return pull.state == "OPEN" and isinstance(checks, list) and len(checks) >= LISTED_CHECKS


def _heads(raw: str) -> dict[str, str]:
    """Branch name to commit id from `for-each-ref` in `_HEADS_FORMAT`; a line that is not a
    branch with a 40-hex commit is left out."""
    heads: dict[str, str] = {}
    for line in raw.splitlines():
        ref, separator, oid = line.partition("\0")
        if separator and ref.startswith("refs/heads/") and _OID.fullmatch(oid) is not None:
            heads[ref.removeprefix("refs/heads/")] = oid
    return heads


def _source(
    git: CodeGit, folder: Path, branch: str, heads: dict[str, str]
) -> tuple[str, str] | str:
    """The github.com repository `branch` pushes to, else the code of why a row has none."""
    if branch not in heads:
        return "branch_missing"
    try:
        remote, state = select_remote(git, folder, branch)
    except CodeError, ValueError, RuntimeError:
        return "git_failed"
    found = github_repo(remote.url) if remote is not None and state == "ready" else None
    return "not_github" if found is None else found


def _row(
    row: Any,
    source: tuple[str, str] | str,
    heads: dict[str, str],
    listed: dict[tuple[str, str], list[tuple[Pull, bool]]],
) -> ProjectRow:
    worktree_id, branch = row["worktree_id"], row["branch"]
    if isinstance(source, str):
        return ProjectRow(worktree_id, None, source)
    found = listed.get((source[0].lower(), source[1].lower()))
    if found is None:
        return ProjectRow(worktree_id, None, "not_listed")
    return ProjectRow(worktree_id, _branch_status(found, branch, heads), None)


@dataclass(frozen=True)
class _Indexed:
    number: int
    state: str
    head_ref_name: str
    head_ref_oid: str
    base_ref_name: str
    cross: bool


type _Repo = tuple[str, str]  # a github.com repository's owner and name, in lowercase


@dataclass(frozen=True)
class _Remotes:
    """A code root's github.com repositories, each once; whether it has any remote at all; and,
    for each local branch (case-folded) whose upstream is in one of them, that repository."""

    repos: tuple[_Repo, ...]
    some: bool
    tracked: frozenset[tuple[str, _Repo]] = frozenset()


class PullIndex:
    """Makes the per-run indexes (`run`) of a repository's pull requests, read through `gh`
    (`GhCli`) and Git (`CodeGit`)."""

    def __init__(self, gh: GhCli, git: CodeGit) -> None:
        self._gh = gh
        self._git = git
        self._absent: dict[_Repo, float] = {}  # repository to when it is asked again

    def run(self) -> PrRun:
        """A new, empty index for one run (a sweep, a plan, a list)."""
        return PrRun(self._gh, self._git, self._absent)


class PrRun:
    """The pull requests one run asked about. `fetch` may run `gh` and waits for a slot, so call
    it before taking any lease; `answer` reads the cache and runs nothing."""

    def __init__(self, gh: GhCli, git: CodeGit, absent: dict[_Repo, float]) -> None:
        self._gh = gh
        self._git = git
        self._absent = absent
        self._lock = threading.Lock()
        # Each code root's remotes, and for each (code root, branch) pair fetched its root's and
        # the repository the branch pushes to; None for a pair that could not be read.
        self._found: dict[Path, _Remotes] = {}
        self._asked: dict[tuple[Path, str], tuple[_Remotes, _Repo | None] | None] = {}
        # Repository to its pull requests, None when `gh` could not list them. One GitHub does
        # not know is in `_absent` alone.
        self._pulls: dict[_Repo, tuple[_Indexed, ...] | None] = {}
        self._gates: dict[_Repo, threading.Lock] = {}

    def fetch(self, code_root: Path, branch: str) -> None:
        """Make `answer` ready for `branch`: find the repository's github.com remotes and, once
        per remote repository and run, list its pull requests. Never raises; a remote that fails
        leaves the others' answers, and only its code is logged."""
        try:
            self._fetch(code_root, branch)
        except (CodeError, ValueError, RuntimeError) as exc:
            self._log(exc)
            with self._lock:
                self._asked.setdefault((code_root, branch), None)

    @staticmethod
    def _log(exc: Exception) -> None:
        code = exc.code if isinstance(exc, CodeError) else type(exc).__name__
        _LOGGER.warning("pull index unavailable: %s", code)

    def answer(
        self, code_root: Path, branch: str, head: str, names: Collection[str]
    ) -> PrAnswer | None:
        """From the cache only: the newest merged pull request whose head commit is `head` and
        whose base branch is one of `names` (case-folded), and the newest open pull request on
        `branch`, from this repository or at `head` from any, each of the first remote that has
        one. A merged one counts only in a repository the owner works with: the one `branch`
        pushes to, or the upstream of a local branch named in `names` (the main checkout's is
        one). None when `fetch` got no listing."""
        with self._lock:
            asked = self._asked.get((code_root, branch))
            if asked is None:
                return None
            remotes, own = asked
            listed = {
                repo: found
                for repo in remotes.repos
                if (found := self._pulls.get(repo)) is not None
            }
            partial = any(repo not in listed and repo not in self._absent for repo in remotes.repos)
        if not listed:
            return None if partial else PrAnswer(elsewhere=remotes.some)
        trusted = {own, *(repo for name, repo in remotes.tracked if name in names)}
        # A number counts only within its own repository, so the newest is picked in each.
        heads = tuple(
            MergedHead(p.number, p.head_ref_oid, p.head_ref_name)
            for repo, pulls in listed.items()
            if repo in trusted
            for p in sorted(pulls, key=lambda p: p.number, reverse=True)
            if p.state == "MERGED" and p.base_ref_name.casefold() in names
        )
        opened = (
            max(
                (
                    p.number
                    for p in pulls
                    if p.state == "OPEN"
                    and p.head_ref_name == branch
                    and (not p.cross or p.head_ref_oid == head)
                ),
                default=None,
            )
            for pulls in listed.values()
        )
        return PrAnswer(
            merged=next((found.number for found in heads if found.oid == head), None),
            open=next((number for number in opened if number is not None), None),
            partial=partial,
            heads=heads,
        )

    def _fetch(self, code_root: Path, branch: str) -> None:
        key = (code_root, branch)
        with self._lock:
            if key in self._asked:
                return
            remotes = self._found.get(code_root)
        if not valid_branch(branch):
            raise ValueError("unsupported branch")
        if remotes is None:
            remotes = self._remotes(code_root)
            with self._lock:
                self._found[code_root] = remotes
        own = None
        if remotes.repos:
            remote, state = select_remote(self._git, code_root, branch)
            own = _repo(remote.url) if remote is not None and state == "ready" else None
        with self._lock:
            self._asked[key] = remotes, own
        started = time.monotonic()
        for repo in remotes.repos:
            # Slow remotes must not hold a caller for one wait each: the rest stay unknown here
            # and are listed for the run's next branch.
            if time.monotonic() - started > GH_TIMEOUT_S:
                break
            self._listed_once(code_root, repo)

    def _remotes(self, code_root: Path) -> _Remotes:
        with self._git.operation(code_root):
            raw = self._git.answer(code_root, "remote", "-v")
            heads = self._git.answer(code_root, "for-each-ref", _UPSTREAMS_FORMAT, "refs/heads/")
        if raw is None or heads is None:
            raise CodeError("git_failed")
        repos: dict[_Repo, None] = {}
        fetched: dict[str, _Repo] = {}  # remote name to the repository a branch there tracks
        for line in raw.splitlines():
            match = _REMOTE_URL.fullmatch(line)
            if match is not None and (repo := _repo(match[2])) is not None:
                repos[repo] = None
                if match[3] == "fetch":
                    fetched[match[1]] = repo
        upstreams = (line.partition("\0") for line in heads.splitlines())
        tracked = frozenset(
            (ref.removeprefix("refs/heads/").casefold(), fetched[name])
            for ref, _nul, name in upstreams
            if name in fetched
        )
        return _Remotes(tuple(repos), bool(raw), tracked)

    def _listed_once(self, code_root: Path, repo: _Repo) -> None:
        with self._lock:
            gate = self._gates.setdefault(repo, threading.Lock())
        # One listing per repository, even when several threads fetch together.
        with gate:
            with self._lock:
                if repo in self._pulls or self._absent.get(repo, 0.0) > time.monotonic():
                    return
                self._absent.pop(repo, None)
            pulls = None
            try:
                pulls = self._list(code_root, repo)
            except GhNoRepository as exc:
                self._log(exc)
                with self._lock:
                    self._absent[repo] = time.monotonic() + NO_REPOSITORY_S
                return
            except (CodeError, ValueError, RuntimeError) as exc:
                self._log(exc)
            with self._lock:
                self._pulls[repo] = pulls

    def _list(self, code_root: Path, repo: _Repo) -> tuple[_Indexed, ...]:
        args = ["pr", "list", "--repo", "/".join(repo), "--state", "all"]
        args += ["--limit", str(INDEX_LIMIT), "--json", INDEX_FIELDS]
        with self._gh.slot(wait=GH_TIMEOUT_S):
            found = self._gh.read(code_root, args, INDEX_MAX_CHARS)
        if not isinstance(found, list):
            raise CodeError("gh_invalid_output")
        items = (_indexed(item) for item in found[:INDEX_LIMIT])
        return tuple(item for item in items if item is not None)


def _repo(url: str) -> _Repo | None:
    found = github_repo(url)
    return None if found is None else (found[0].lower(), found[1].lower())


def _indexed(item: object) -> _Indexed | None:
    """The checked fields of one listed pull request, None when one is not usable: a number, a
    state, a 40-hex head commit, two branch names Git could name and a boolean flag for a pull
    request from another repository."""
    if not isinstance(item, dict):
        return None
    number, state = item.get("number"), _one_of(item.get("state"), STATES)
    oid, head, base = item.get("headRefOid"), item.get("headRefName"), item.get("baseRefName")
    cross = item.get("isCrossRepository")
    if (
        not valid_number(number)
        or state is None
        or not isinstance(oid, str)
        or _OID.fullmatch(oid) is None
        or not isinstance(head, str)
        or not valid_branch(head)
        or not isinstance(base, str)
        or not valid_branch(base)
        or type(cross) is not bool
    ):
        return None
    return _Indexed(number, state, head, oid, base, cross)


def _branch_status(
    pulls: list[tuple[Pull, bool]], branch: str, heads: dict[str, str]
) -> PullStatus:
    return _status([p for p in pulls if p[0].head_ref_name == branch], heads[branch])


def _status(found: list[tuple[Pull, bool]], head_oid: str) -> PullStatus:
    """The pull request to show and the other candidates' numbers, newest number first. A
    candidate is open or has the branch's head commit; a pull request from another repository
    is one only with that commit."""
    matching = [pull for pull, _ in found if pull.head_ref_oid == head_oid]
    opened = [pull for pull, cross in found if pull.state == "OPEN" and not cross]
    candidates = (*matching, *(pull for pull in opened if pull.head_ref_oid != head_oid))
    if not candidates:
        return PullStatus(None, (), False, None)
    chosen = max(matching or opened, key=_newest)
    rest = {pull.number for pull in candidates} - {chosen.number}
    others = tuple(sorted(rest, reverse=True))
    return PullStatus(chosen, others, bool(matching), None, candidates)


def _newest(pull: Pull) -> tuple[bool, str, int]:
    return pull.state == "OPEN", (pull.updated_at or "")[:19], pull.number


def _pull(item: object) -> tuple[Pull, bool] | None:
    """The checked fields of one pull request from `gh`, with whether it comes from another
    repository; None when a field it needs is not usable. Its link must be a github.com pull
    request page of its number; the owner and name in it may differ from the ones `gh` was asked
    about with `--repo`: a renamed or transferred repository answers with its new name."""
    if not isinstance(item, dict):
        return None
    number, url = item.get("number"), item.get("url")
    state = _one_of(item.get("state"), STATES)
    draft, oid, head = item.get("isDraft"), item.get("headRefOid"), item.get("headRefName")
    title = _plain(item.get("title"), MAX_TITLE_CHARS)
    base = item.get("baseRefName")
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
    if link is None or link[3] != str(number):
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
        mergeable=_one_of(item.get("mergeable"), MERGEABLE),
        merge_state=_one_of(item.get("mergeStateStatus"), MERGE_STATES),
        base_ref_name=base if isinstance(base, str) and valid_branch(base) else None,
    )
    return pull, item.get("isCrossRepository") is not False


def _in_repo(pull: Pull, repo: tuple[str, str]) -> bool:
    link = _PULL_URL.fullmatch(pull.url)
    return link is not None and (link[1].lower(), link[2].lower()) == (
        repo[0].lower(),
        repo[1].lower(),
    )


def _checks(value: object) -> tuple[Check, ...]:
    """At most `MAX_CHECKS` checks, each a check run or a commit status with a name; others are
    dropped, and so is a cancelled run that a later run of its workflow and name replaced. Every
    other repeated run counts, since a push run and a pull request run share both. Past the cap
    the failed checks stay first, then the unfinished ones, in their own order, so this cut
    never makes a list read as passed (the merge gate and the window both read it). The cut `gh`
    makes itself is `_on_branch`'s to undo."""
    if not isinstance(value, list):
        return ()
    items = _standing([item for item in value if isinstance(item, dict)])
    checks = [check for item in items if (check := _check(item))]
    if len(checks) > MAX_CHECKS:
        checks.sort(key=_unsettled)
    return tuple(checks[:MAX_CHECKS])


def _standing(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """`items` without the cancelled runs that a later run of their workflow and name replaced."""
    latest: dict[tuple[str, str], str] = {}
    for item in items:
        if (run := _run_of(item)) is not None:
            latest[run[0]] = max(run[1], latest.get(run[0], ""))
    return [
        item
        for item in items
        if not (
            item.get("conclusion") == "CANCELLED"
            and (run := _run_of(item)) is not None
            and run[1] < latest[run[0]]
        )
    ]


def _run_of(item: dict[str, Any]) -> tuple[tuple[str, str], str] | None:
    """A workflow run's workflow and name, and its start; None for any other check."""
    workflow, name, started = (item.get(key) for key in ("workflowName", "name", "startedAt"))
    if not (isinstance(workflow, str) and isinstance(name, str) and isinstance(started, str)):
        return None
    return ((workflow, name), started) if workflow and name else None


def _unsettled(check: Check) -> int:
    """0 for a failed check, 1 for one not finished or settled, else 2."""
    if check.conclusion in FAILED_CONCLUSIONS:
        return 0
    unfinished = check.status not in (None, "COMPLETED")
    if check.conclusion is None or check.conclusion in PENDING_CONCLUSIONS or unfinished:
        return 1
    return 2


def _check(item: dict[str, Any]) -> Check | None:
    """A check run (`name`, `status`, `conclusion`, `detailsUrl`) or a commit status (`context`,
    `state`, `targetUrl`) in one shape. A check whose name is empty once hidden characters are
    removed is `UNNAMED_CHECK` when it has a status or a conclusion, so it still counts for the
    merge gate and the window; with neither it is None."""
    name = _plain(item.get("name") or item.get("context"), MAX_CHECK_NAME_CHARS)
    raw_status, raw_conclusion = item.get("status"), item.get("conclusion") or item.get("state")
    if not name:
        if not any(isinstance(value, str) and value for value in (raw_status, raw_conclusion)):
            return None
        name = UNNAMED_CHECK
    kind = _one_of(item.get("__typename"), frozenset(CHECK_KINDS))
    return Check(
        name=name,
        kind=None if kind is None else CHECK_KINDS[kind],
        status=_one_of(raw_status, CHECK_STATUSES),
        conclusion=_one_of(raw_conclusion, CONCLUSIONS),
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
        # GitHub files a line comment of its own as a review with no text.
        if not body and item.get("state") == "COMMENTED":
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
