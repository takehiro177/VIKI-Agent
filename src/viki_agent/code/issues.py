"""A trusted code folder's GitHub issues, read through the user's own `gh` CLI.

VIKI reads no token and never runs `gh auth`: `gh` signs in to GitHub on its own. The folder,
or one of its ready worktrees, is admitted as a review admits it (`code_checkout.checkout`), and
the repository is the github.com remote its branch pushes to (`code_remote.select_remote`,
`github_repo`); a detached head or any other remote is `not_github`. This module's `gh` runs are
reads (`issue list`, `issue view`); each goes through `winproc.run` with prompts and the update
notice off, is bounded in time and output, and is never retried; at most `MAX_GH_RUNS` run at
once. Its error output is never returned or logged. Each field of its JSON is checked before it
leaves: an item whose link is not a github.com issue page of its number is dropped from a list and
refuses a view (the owner and name in the link may be the repository's new ones after a rename or
transfer). Nothing is stored. `GhCli` holds these run rules for every user of a folder's GitHub
items: the readers here and in `pulls` (reads), and the pull request writes in `pr_actions`
(each its own fixed argument list); users that share one `GhCli` share its `MAX_GH_RUNS`. Every
run for an admitted checkout gets that checkout's Git directory as `GIT_DIR` (`GhCli.output`).
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import threading
import unicodedata
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, TypeIs

from viki_agent import winproc
from viki_agent.code import git_guard
from viki_agent.code.code_checkout import checkout
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit
from viki_agent.code.code_remote import github_repo, select_remote
from viki_agent.decision_loop.playbook import _HIDDEN, _IGNORABLE
from viki_agent.storage import SessionStore

GH_TIMEOUT_S = 20.0
MAX_GH_RUNS = 2
# How long a read of the issues or of one branch's pull request waits for a slot: the window
# gives up on an issue read after 30 s, and `gh` may take 20 of them.
READ_WAIT_S = 5.0
MAX_OUTPUT_CHARS = 1 << 20
MAX_LIST = 50
MAX_QUERY_CHARS = 256
MAX_NUMBER = 2**31 - 1
MAX_TITLE_CHARS = 256
MAX_LABELS = 20
MAX_LABEL_CHARS = 50
MAX_LOGIN_CHARS = 100
MAX_BODY_CHARS = 64 << 10
BODY_CUT = "\n\n[VIKI Agent shows only the start of this issue's text.]"
# `gh help exit-codes`: 4 means it needs a sign-in.
GH_SIGNED_OUT = 4
# What `gh` prints when GitHub, or `gh` before it sent anything, says no to a write. A lost reply, a
# timeout or GitHub's own failure ("Something went wrong") is not one: the write may have run. Nor
# is "already in progress": that merge can still end.
_REFUSED = re.compile(
    r"(?m)^(?:gh: )?(?:GraphQL: (?!Something went wrong|[^\n]*already in progress)[^\n]*"
    r"\((?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)[^()\n]*\)\s*$"
    r"|(?:\S+ )?Pull request \S+ is not mergeable\b"
    r"|HTTP 4(?!08)[0-9]{2}\b)"
)
_NO_REPOSITORY = "GraphQL: Could not resolve to a Repository with the name "
LIST_FIELDS = "number,title,labels,author,updatedAt,url"
VIEW_FIELDS = "number,title,body,labels,author,updatedAt,url,state"

_LOGGER = logging.getLogger(__name__)
# GH_HOST: every repository here is a github.com one (`github_repo`), whatever host the server's
# own environment names.
_ENV = {
    "GH_PROMPT_DISABLED": "1",
    "GH_NO_UPDATE_NOTIFIER": "1",
    "NO_COLOR": "1",
    "GH_HOST": "github.com",
}
# The environment keys that name the repository `gh`'s own Git reads (`GhCli.output`), and the
# one that keeps replace refs out of what it reads.
_GIT_PINS = frozenset({"GIT_DIR", "GIT_WORK_TREE", "GIT_NO_REPLACE_OBJECTS"})
_UPDATED = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z")
_STATE = re.compile(r"[A-Z_]{1,16}")
_ISSUE_URL = re.compile(
    r"https://github\.com/([A-Za-z0-9._-]{1,100})/([A-Za-z0-9._-]{1,100})/issues/([1-9][0-9]*)"
)


class _Done(Protocol):
    @property
    def returncode(self) -> int: ...
    @property
    def stdout(self) -> str: ...
    @property
    def stderr(self) -> str: ...


@dataclass(frozen=True)
class Issue:
    number: int
    title: str
    labels: tuple[str, ...]
    author: str | None
    updated_at: str | None
    url: str


@dataclass(frozen=True)
class IssueDetail:
    number: int
    title: str
    labels: tuple[str, ...]
    author: str | None
    updated_at: str | None
    url: str
    state: str | None
    body: str
    body_truncated: bool


def valid_query(query: object) -> TypeIs[str]:
    """A search of 1 to `MAX_QUERY_CHARS` characters with no hidden or default-ignorable
    character (`_hidden`)."""
    return (
        isinstance(query, str)
        and 0 < len(query) <= MAX_QUERY_CHARS
        and not any(_hidden(char) for char in query)
    )


def valid_number(number: object) -> TypeIs[int]:
    return type(number) is int and 0 < number <= MAX_NUMBER


def _hidden(char: str) -> bool:
    """Whether `char` is in one of playbook's `_HIDDEN` Unicode categories (control, format,
    surrogate, line/paragraph separator, private-use or unassigned) or one of its `_IGNORABLE`
    code point ranges (a default-ignorable character outside those categories)."""
    return unicodedata.category(char) in _HIDDEN or any(
        low <= ord(char) <= high for low, high in _IGNORABLE
    )


def _plain(value: object, limit: int, *, lines: bool = False) -> str | None:
    """`value` with every hidden or default-ignorable character removed (`_hidden`; keeping line
    breaks and tabs when `lines`), cut to `limit` characters; None when it is not a string."""
    if not isinstance(value, str):
        return None
    if lines:
        value = value.replace("\r\n", "\n").replace("\r", "\n")
    kept = "".join(char for char in value if not _hidden(char) or (lines and char in "\n\t"))
    return kept[:limit]


@dataclass(frozen=True)
class GhTarget:
    """Where `gh` runs for a folder or worktree, the github.com repository its branch pushes to,
    that branch with its head commit, and the checkout's Git directory (absolute) as Git named
    it while the target was admitted."""

    root: Path
    repo: tuple[str, str]
    branch: str
    head_oid: str
    git_dir: Path


class GhNoRepository(CodeError):
    """GitHub shows this account no such repository: renamed away, deleted or out of its reach."""


class GhRefused(CodeError):
    """GitHub said no, so the request changed nothing."""


class GhCli:
    """Runs the user's own `gh` for a code folder's GitHub items: the readers' reads (`issues`,
    `pulls`) and the pull request writes (`pr_actions`, which gives each its own argument list),
    at most `MAX_GH_RUNS` at once across every user that shares it. `environ` is the environment
    `gh` is found in and starts from (the server's own by default); `run` stands in for
    `winproc.run`. `store` and `git` are the stores the target is admitted through, for a caller
    that works on the same folders."""

    def __init__(
        self,
        store: SessionStore,
        git: CodeGit,
        *,
        environ: Mapping[str, str] | None = None,
        run: Callable[..., _Done] = winproc.run,
    ) -> None:
        self._store = store
        self._git = git
        self._environ = os.environ if environ is None else environ
        self._run = run
        self._runs = threading.BoundedSemaphore(MAX_GH_RUNS)

    @property
    def store(self) -> SessionStore:
        return self._store

    @property
    def git(self) -> CodeGit:
        return self._git

    @contextmanager
    def slot(self, wait: float = 0.0) -> Iterator[None]:
        """One of `MAX_GH_RUNS` uses at once, from its Git admission to `gh`'s last exit; none
        free is `overloaded`, at once, or after waiting up to `wait` seconds for one."""
        if wait > 0:
            acquired = self._runs.acquire(timeout=min(wait, threading.TIMEOUT_MAX))
        else:
            acquired = self._runs.acquire(blocking=False)
        if not acquired:
            raise CodeError("overloaded")
        try:
            yield
        finally:
            self._runs.release()

    def target(self, workspace_id: str, worktree_id: str | None) -> GhTarget:
        """The folder or worktree, admitted as a review admits it, its github.com remote, and
        its Git directory, read under the same checks (`git_failed` unless Git names one
        absolute, existing folder)."""
        with self._git.scope() as scope:
            found = checkout(self._store, self._git, workspace_id, worktree_id)
            if found.branch is None:
                raise CodeError("not_github")
            git_dir = _git_dir(self._git, found.root)
            standing = scope.verified.get(found.root)
            _same_directory(found.root, git_dir, standing.pointer if standing else None)
            remote, state = select_remote(self._git, found.root, found.branch)
        repo = github_repo(remote.url) if remote is not None and state == "ready" else None
        if repo is None:
            raise CodeError("not_github")
        return GhTarget(found.root, repo, found.branch, found.head_oid, git_dir)

    def read(
        self,
        cwd: Path,
        args: Sequence[str],
        limit: int = MAX_OUTPUT_CHARS,
        *,
        git_dir: Path | None = None,
    ) -> Any:
        """`gh`'s parsed JSON output, at most `limit` characters of it (see `output`)."""
        try:
            return json.loads(self.output(cwd, args, limit, git_dir=git_dir))
        except ValueError, RecursionError:
            raise CodeError("gh_invalid_output") from None

    def output(
        self,
        cwd: Path,
        args: Sequence[str],
        limit: int,
        *,
        git_dir: Path | None = None,
        timeout: float = GH_TIMEOUT_S,
    ) -> str:
        """`gh`'s output, at most `limit` characters, from one run that exited 0. `args` is the
        caller's whole argument list: this method adds no flag and checks none. With `git_dir`
        (a `GhTarget`'s), `gh` gets `GIT_DIR=<git_dir>` and `GIT_WORK_TREE=<cwd>`, set after
        any inherited key of those names in any letter case is dropped: `gh`'s own Git reads
        the repository named by `GIT_DIR`, never a `.git` pointer the folder may have changed
        since the check."""
        program = winproc.find_on_path(
            "gh.exe" if sys.platform == "win32" else "gh", self._environ.get("PATH")
        )
        if program is None:
            raise CodeError("gh_missing")
        env = {**winproc.scrub_env(self._environ), **_ENV}
        if git_dir is not None:
            env = {key: value for key, value in env.items() if key.upper() not in _GIT_PINS}
            env["GIT_DIR"] = str(git_dir)
            env["GIT_WORK_TREE"] = str(cwd)
            env["GIT_NO_REPLACE_OBJECTS"] = "1"
        try:
            done = self._run([str(program), *args], cwd=cwd, timeout=timeout, env=env)
        except OSError:
            _LOGGER.warning("gh did not start")
            raise CodeError("gh_failed") from None
        except Exception:  # TimeoutExpired, which TID251 bans naming
            raise CodeError("gh_timeout") from None
        if done.returncode == GH_SIGNED_OUT:
            raise CodeError("gh_signed_out")
        if done.returncode != 0:
            # The exit code alone: its error output may name the account or the repository.
            _LOGGER.warning("gh exited %d", done.returncode)
            if _REFUSED.search(done.stderr or ""):
                raise GhRefused("gh_failed")
            if (done.stderr or "").startswith(_NO_REPOSITORY):
                raise GhNoRepository("gh_failed")
            raise CodeError("gh_failed")
        if len(done.stdout) > limit:
            raise CodeError("gh_invalid_output")
        return done.stdout


def _git_dir(git: CodeGit, root: Path) -> Path:
    """The checkout's Git directory as Git names it, inside the caller's scope: one absolute,
    existing folder, else `git_failed`."""
    lines = git.output(root, "rev-parse", "--absolute-git-dir").splitlines()
    found = Path(lines[0]) if len(lines) == 1 and lines[0] else None
    if found is None or not found.is_absolute() or not found.is_dir():
        raise CodeError("git_failed")
    return found


def _same_directory(root: Path, git_dir: Path, verified: str | None) -> None:
    """`git_settings_changed` unless `git_dir` is, by real path, the folder the checkout's `.git`
    names: the pointer the scope verified (a Bot copy's), else the one `.git` has now, or
    `<root>/.git` itself for a plain folder. Git read the directory in a separate command, so a
    pointer changed around it is refused here, not handed to `gh`."""
    dotgit = root / ".git"
    try:
        text = verified if verified else ("" if dotgit.is_dir() else git_guard._pointer(dotgit))
    except OSError, ValueError, CodeError:
        text = None
    if text is None:
        named = None
    elif text == "":
        named = dotgit
    elif text.startswith("gitdir: "):
        named = Path(root, text.removeprefix("gitdir: "))
    else:
        named = None
    if named is None or os.path.normcase(os.path.realpath(named)) != os.path.normcase(
        os.path.realpath(git_dir)
    ):
        raise CodeError("git_settings_changed")


class IssueReader:
    """Lists and views a code folder's GitHub issues through `gh`, its own `GhCli` made from
    `environ` and `run` (see `GhCli`)."""

    def __init__(
        self,
        store: SessionStore,
        git: CodeGit,
        *,
        environ: Mapping[str, str] | None = None,
        run: Callable[..., _Done] = winproc.run,
    ) -> None:
        self.gh = GhCli(store, git, environ=environ, run=run)

    def open_issues(
        self, workspace_id: str, worktree_id: str | None, query: str | None = None
    ) -> tuple[Issue, ...]:
        """At most `MAX_LIST` open issues, in `gh`'s order, with `query` as its search."""
        if query is not None and not valid_query(query):
            raise ValueError("a search of 1 to 256 characters with no control character")
        with self.gh.slot(wait=READ_WAIT_S):
            target = self.gh.target(workspace_id, worktree_id)
            repo = target.repo
            args = ["issue", "list", "--repo", "/".join(repo), "--state", "open"]
            args += ["--limit", str(MAX_LIST), "--json", LIST_FIELDS]
            if query is not None:
                args += ["--search", query]
            found = self.gh.read(target.root, args, git_dir=target.git_dir)
        if not isinstance(found, list):
            raise CodeError("gh_invalid_output")
        issues = (_issue(item) for item in found[:MAX_LIST])
        return tuple(issue for issue in issues if issue is not None)

    def issue(self, workspace_id: str, worktree_id: str | None, number: int) -> IssueDetail:
        """One issue, open or closed, its text cut to `MAX_BODY_CHARS` with `BODY_CUT` after."""
        if not valid_number(number):
            raise ValueError("an issue number from 1 to 2**31 - 1")
        with self.gh.slot(wait=READ_WAIT_S):
            target = self.gh.target(workspace_id, worktree_id)
            repo = target.repo
            args = ["issue", "view", str(number), "--repo", "/".join(repo), "--json", VIEW_FIELDS]
            found = self.gh.read(target.root, args, git_dir=target.git_dir)
        issue = _issue(found)
        if not isinstance(found, dict) or issue is None or issue.number != number:
            raise CodeError("gh_invalid_output")
        body = _plain(found.get("body"), MAX_BODY_CHARS + 1, lines=True)
        if body is None:
            raise CodeError("gh_invalid_output")
        cut = len(body) > MAX_BODY_CHARS
        state = found.get("state")
        return IssueDetail(
            number=issue.number,
            title=issue.title,
            labels=issue.labels,
            author=issue.author,
            updated_at=issue.updated_at,
            url=issue.url,
            state=state if isinstance(state, str) and _STATE.fullmatch(state) else None,
            body=body[:MAX_BODY_CHARS] + BODY_CUT if cut else body,
            body_truncated=cut,
        )


def _issue(item: object) -> Issue | None:
    """The checked fields of one issue from `gh`, or None when its number, title or link is
    not usable: a github.com issue page of that number. The link's owner and name may differ
    from the ones `gh` was asked about with `--repo`: a renamed or transferred repository
    answers with its new name."""
    if not isinstance(item, dict):
        return None
    number, url = item.get("number"), item.get("url")
    title = _plain(item.get("title"), MAX_TITLE_CHARS)
    if not valid_number(number) or title is None or not isinstance(url, str):
        return None
    link = _ISSUE_URL.fullmatch(url)
    if link is None or link[3] != str(number):
        return None
    return Issue(
        number=number,
        title=title,
        labels=_labels(item.get("labels")),
        author=_login(item.get("author")),
        updated_at=_updated(item.get("updatedAt")),
        url=url,
    )


def _labels(value: object) -> tuple[str, ...]:
    """At most `MAX_LABELS` label names, each cut to `MAX_LABEL_CHARS`; others are dropped."""
    if not isinstance(value, list):
        return ()
    names = (
        _plain(label.get("name"), MAX_LABEL_CHARS) for label in value if isinstance(label, dict)
    )
    return tuple(name for name in names if name)[:MAX_LABELS]


def _login(value: object) -> str | None:
    login = _plain(value.get("login"), MAX_LOGIN_CHARS) if isinstance(value, dict) else None
    return login or None


def _updated(value: object) -> str | None:
    return value if isinstance(value, str) and _UPDATED.fullmatch(value) else None
