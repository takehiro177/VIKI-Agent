"""The pull request writes from the window (`PullActions`): create a draft, mark it ready and
squash-merge it at the commit the window showed, over real Git (a bare repository as the remote
the branch was pushed to, then a github.com address for it) and a stand-in for `winproc.run`.

No `gh` ever runs and nothing reaches the network: the stand-in records each argv and answers what
a test gives it, one answer per run in order. Every argv a test records is scanned for the flags
and commands these writes must never use. Every repository, account and link here is synthetic.
"""

from __future__ import annotations

import ast
import asyncio
import logging
import os
import threading
import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_code_checkout import Rig as CodeRig
from tests.workspace_code.test_code_checkout import _head, _rig
from tests.workspace_code.test_code_git import _commit, _git, needs_git
from tests.workspace_code.test_code_health import _add, _bare, _insert, _write
from tests.workspace_code.test_issues import REMOTE, REPO, STDERR, TOKEN, Done, _gh
from tests.workspace_code.test_pulls import FakeRuns, _out, _pr
from tests.workspace_code.test_roots_api import (
    HANG_GUARD_S,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent.code import pr_actions, pulls
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_health import Base
from viki_agent.code.issues import GH_TIMEOUT_S, GhCli
from viki_agent.code.merge_proof import PrAnswer, PrIndex
from viki_agent.code.pr_actions import Created, KnownMerge, Merged, PullActions, Readied
from viki_agent.code.pulls import PullReader
from viki_agent.code.worktree_rules import Decision
from viki_agent.code.worktrees import WorktreeError
from viki_agent.storage import StateError

pytestmark = needs_git

BRANCH = "viki/a"
TITLE = "Fix login redirect"
PULL = f"https://github.com/{REPO}/pull"
RENAMED = "https://github.com/octo/renamed/pull"  # `gh` links a renamed repository's new home
UPPER = "https://github.com/OCTO/Repo/pull"  # GitHub matches names in any letter case
# What these writes must never pass `gh`: as a flag (alone or in equals form) or as a word.
BANNED_FLAGS = ("--admin", "--auto", "--delete-branch", "-d", "--body-file")
BANNED_WORDS = frozenset({"close", "comment", "review", "api"})


def _banned(argv: list[str]) -> list[str]:
    return [
        arg
        for arg in argv
        if arg in BANNED_WORDS
        or any(arg == flag or arg.startswith(f"{flag}=") for flag in BANNED_FLAGS)
    ]


class FakeFinish:
    """Stands in for `WorktreeService.finish_merged`: records each call, then answers `decision`
    or raises `raises`."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, PrIndex]] = []
        self.decision: Decision | None = None
        self.raises: BaseException | None = None

    async def __call__(self, worktree_id: str, prs: PrIndex) -> Decision:
        self.calls.append((worktree_id, prs))
        if self.raises is not None:
            raise self.raises
        assert self.decision is not None
        return self.decision


class Rig:
    """A trusted code folder whose `main` and worktree branch `viki/a` (one commit of its own)
    were pushed to a bare `origin`, which then got a github.com address with a token in it."""

    def __init__(self, tmp_path: Path, *, trust: bool = True) -> None:
        self.code: CodeRig = _rig(tmp_path, trust=trust)
        _bare(self.code)
        self.worktree_id, self.path = _add(self.code, "a")
        self.head = self.commit("worktree\n")
        _git(self.path, "push", "-q", "origin", BRANCH)
        _git(self.code.folder, "remote", "set-url", "origin", REMOTE)
        self.run = FakeRuns()
        self.environ = {"PATH": str(_gh(tmp_path).parent), "HOME": str(tmp_path / "home")}
        self.gh = GhCli(self.code.store, self.code.git, environ=self.environ, run=self.run)
        self.finish = FakeFinish()
        self.finish.decision = Decision(self.worktree_id, "remove", "merged", None, None, None)
        self.actions = PullActions(
            self.gh,
            PullReader(self.gh),
            self.code.store,
            self.code.git,
            self.code.resolver,
            self.finish,
        )

    def commit(self, text: str) -> str:
        _write(self.path, "a.txt", text)
        _commit(self.path, "in the worktree")
        return _head(self.path)

    def answer(self, *answers: Done) -> None:
        self.run.answers = list(answers)

    def admission(self) -> tuple[int, str]:
        workspace = self.code.workspaces.get(self.code.workspace_id, kind="code")
        return workspace.policy_revision, workspace.root.physical_id

    def argvs(self) -> list[list[str]]:
        """Each recorded `gh` run's arguments, the program left out."""
        return [call["argv"][1:] for call in self.run.calls]

    async def create(
        self,
        title: object = TITLE,
        *,
        head: str | None = None,
        worktree_id: str | None = None,
        base: object = "main",
    ) -> Created:
        return await self.actions.create(
            worktree_id or self.worktree_id,
            *self.admission(),
            self.head if head is None else head,
            title,  # type: ignore[arg-type]  # a body's field, checked by the service
            base,  # type: ignore[arg-type]  # a body's field, checked by the service
        )

    async def ready(self, number: int = 41, *, head: str | None = None) -> Readied:
        return await self.actions.ready(
            self.worktree_id, *self.admission(), number, self.head if head is None else head
        )

    async def merge(
        self, number: int = 41, *, head: str | None = None, base: object = "main"
    ) -> Merged:
        return await self.actions.merge(
            self.worktree_id,
            *self.admission(),
            number,
            self.head if head is None else head,
            base,  # type: ignore[arg-type]  # a body's field, checked by the service
        )

    def pr(self, number: int = 41, **fields: Any) -> dict[str, Any]:
        """A pull request of `viki/a` at the worktree's head, as `gh pr list --json` writes it,
        with no review decision and no checks."""
        defaults = {"headRefName": BRANCH, "headRefOid": self.head, "reviewDecision": None}
        return _pr(number, **{**defaults, **fields})


@pytest.fixture
def rig(tmp_path: Path) -> Iterator[Rig]:
    """The rig, and afterwards every argv its stand-in recorded scanned for the banned flags and
    commands."""
    made = Rig(tmp_path)
    yield made
    assert [_banned(argv) for argv in made.argvs() if _banned(argv)] == []


async def _refused(awaitable: Any) -> str:
    with pytest.raises(CodeError) as refused:
        await awaitable
    return refused.value.code


def _url(number: int = 41, repo: str = REPO) -> Done:
    return Done(stdout=f"https://github.com/{repo}/pull/{number}\n")


class Expired(Exception):
    """Stands in for `subprocess.TimeoutExpired`, which is no `OSError` (a start failure)."""


def _timeout_on(rig: Rig, subcommand: str) -> None:
    """`gh <pr subcommand>` does not finish in time; every other run answers as given."""

    def during(argv: list[str]) -> None:
        if argv[1:3] == ["pr", subcommand]:
            raise Expired

    rig.run.during = during


def _module_strings() -> list[str]:
    """Every string literal of `pr_actions`, docstrings left out, f-string parts included."""
    tree = ast.parse(Path(pr_actions.__file__).read_text(encoding="utf-8"))
    docs: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Module | ast.ClassDef | ast.FunctionDef | ast.AsyncFunctionDef):
            first = node.body[0] if node.body else None
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                docs.add(id(first.value))
    return [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docs
    ]


def test_the_module_names_no_banned_flag_or_command() -> None:
    strings = _module_strings()
    assert {"create", "ready", "merge", "--squash", "--draft"} <= set(strings)
    assert [text for text in strings if _banned([text, *text.split()])] == []


def test_the_scan_catches_every_banned_form() -> None:
    assert _banned(["--admin", "--auto", "--delete-branch=true", "-d", "--body-file=x"]) == [
        "--admin",
        "--auto",
        "--delete-branch=true",
        "-d",
        "--body-file=x",
    ]
    assert _banned(["close", "comment", "review", "api"]) == ["close", "comment", "review", "api"]
    assert _banned(["--title=--admin", "--title=review", "stale_review"]) == []


async def test_create_runs_its_exact_argv_in_the_worktree(rig: Rig) -> None:
    rig.answer(_out([]), Done(stdout=f"Creating draft pull request\n{PULL}/41\n"))
    found = await rig.create()
    assert found == Created(41, f"{PULL}/41")
    assert found.as_json() == {"outcome": "created", "number": 41, "url": f"{PULL}/41"}
    read, create = rig.argvs()
    assert read[:2] == ["pr", "list"]
    assert create == [
        "pr",
        "create",
        f"--repo={REPO}",
        "--draft",
        f"--head={BRANCH}",
        "--base=main",
        f"--title={TITLE}",
        "--body=",
    ]
    for call in rig.run.calls:
        assert Path(os.path.realpath(call["cwd"])) == Path(os.path.realpath(rig.path))
        assert call["timeout"] == GH_TIMEOUT_S
        assert TOKEN not in " ".join(call["argv"])


async def test_a_title_starting_with_a_dash_stays_one_title_element(rig: Rig) -> None:
    rig.answer(_out([]), _url())
    await rig.create("--admin --delete-branch -d")
    create = rig.argvs()[1]
    assert len(create) == 8
    assert create[6] == "--title=--admin --delete-branch -d"
    assert [arg for arg in create if arg.startswith("-") and not arg.startswith("--")] == []


async def test_the_title_loses_hidden_characters_and_outer_spaces(rig: Rig) -> None:
    rig.answer(_out([]), _url())
    await rig.create("  ‮Fix\x00 login\n  ")
    assert rig.argvs()[1][6] == "--title=Fix login"


async def test_a_title_of_256_characters_is_sent_whole(rig: Rig) -> None:
    rig.answer(_out([]), _url())
    await rig.create("x" * 256)
    assert rig.argvs()[1][6] == "--title=" + "x" * 256


@pytest.mark.parametrize("title", ["", "   ", "​‮", "x" * 257, 41, None])
async def test_a_bad_title_is_refused_before_git_or_gh(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, title: object
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(rig.code.store, "get_worktree", _unreachable)
    assert await _refused(rig.create(title)) == "invalid_body"
    assert rig.run.calls == []


def _unreachable(*_args: Any) -> Any:
    raise AssertionError("nothing may be read for a refused body")


@pytest.mark.parametrize(
    ("stdout", "expected"),
    [
        ("https://github.com/OCTO/Repo/pull/41\n", Created(41, f"{UPPER}/41")),
        ("", Created(None, None)),
        ("https://github.com/octo/renamed/pull/41\n", Created(41, f"{RENAMED}/41")),
        (f"{PULL}/41 and more\n", Created(None, None)),
        (f"{PULL}/0\n", Created(None, None)),
        (f"warning: something\r\n{PULL}/7\r\n", Created(7, f"{PULL}/7")),
    ],
)
async def test_the_new_pull_request_comes_from_the_repositorys_link_in_stdout(
    rig: Rig, stdout: str, expected: Created
) -> None:
    rig.answer(_out([]), Done(stdout=stdout))
    found = await rig.create()
    assert found == expected
    if found.number is None:
        assert found.as_json() == {"outcome": "created", "number": None, "url": None}


async def test_create_refuses_an_open_pull_request_on_the_branch(rig: Rig) -> None:
    rig.answer(_out([rig.pr(40, headRefOid="b" * 40)]))
    assert await _refused(rig.create()) == "pr_exists"
    assert len(rig.run.calls) == 1


async def test_create_goes_ahead_past_a_closed_pull_request(rig: Rig) -> None:
    rig.answer(_out([rig.pr(40, state="CLOSED")]), _url())
    assert (await rig.create()).number == 41


async def test_create_goes_ahead_past_two_closed_pull_requests_at_the_head(rig: Rig) -> None:
    rig.answer(_out([rig.pr(40, state="CLOSED"), rig.pr(39, state="CLOSED")]), _url())
    assert (await rig.create()).number == 41


async def test_create_refuses_an_open_pull_request_behind_a_closed_one_at_the_head(
    rig: Rig,
) -> None:
    rig.answer(_out([rig.pr(40, state="CLOSED"), rig.pr(39, headRefOid="b" * 40)]))
    assert await _refused(rig.create()) == "pr_exists"


async def test_create_refuses_a_branch_not_pushed_at_its_head(rig: Rig) -> None:
    head = rig.commit("later\n")
    rig.answer(_out([]))
    assert await _refused(rig.create(head=head)) == "not_pushed"
    assert len(rig.run.calls) == 1


async def test_create_refuses_a_branch_never_pushed(rig: Rig) -> None:
    worktree_id, path = _add(rig.code, "b", 2)
    rig.answer(_out([]))
    assert await _refused(rig.create(head=_head(path), worktree_id=worktree_id)) == "not_pushed"
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]


@pytest.mark.parametrize(
    "setting",
    [
        ("upstream", "https://github.com/other/repo.git"),
        ("upstream", "https://gitlab.com/octo/repo.git"),
        ("nowhere", None),
    ],
)
async def test_create_refuses_a_base_not_on_the_same_github_repository(
    rig: Rig, setting: tuple[str, str | None]
) -> None:
    name, url = setting
    if url is not None:
        _git(rig.code.folder, "remote", "add", name, url)
    _git(rig.code.folder, "config", "branch.main.remote", name)
    rig.answer(_out([]))
    assert await _refused(rig.create()) == "no_base"
    assert len(rig.run.calls) == 1


async def test_create_refuses_a_base_that_is_the_branch_itself(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Git keeps one branch to one checkout, so the base is made to name the worktree's branch.
    monkeypatch.setattr(pr_actions, "sync_base", lambda _git, _folder: Base(BRANCH, "origin", None))
    rig.answer(_out([]))
    assert await _refused(rig.create()) == "no_base"
    assert len(rig.run.calls) == 1


async def test_create_refuses_a_folder_with_no_base(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pr_actions, "sync_base", lambda _git, _folder: None)
    rig.answer(_out([]))
    assert await _refused(rig.create()) == "no_base"


async def test_create_refuses_when_the_main_checkouts_branch_changed_since_the_confirm(
    rig: Rig,
) -> None:
    # The owner's confirm showed `main`; a switch in the main checkout then moved the base.
    _git(rig.code.folder, "switch", "-q", "-c", "release/2.0")
    rig.answer(_out([]), _url())
    assert await _refused(rig.create(base="main")) == "pr_changed"
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]


async def test_create_opens_the_draft_into_the_base_the_confirm_showed(rig: Rig) -> None:
    _git(rig.code.folder, "switch", "-q", "-c", "release/2.0")
    # As a push of the base leaves it.
    _git(rig.code.folder, "update-ref", "refs/remotes/origin/release/2.0", "HEAD")
    rig.answer(_out([]), _url())
    assert (await rig.create(base="release/2.0")).number == 41
    assert "--base=release/2.0" in rig.argvs()[1]


async def test_create_refuses_a_base_with_no_copy_from_the_remote(rig: Rig) -> None:
    _git(rig.code.folder, "switch", "-q", "-c", "release/2.0")  # never pushed
    rig.answer(_out([]), _url())
    assert await _refused(rig.create(base="release/2.0")) == "no_base"
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]


async def test_create_compares_the_base_without_letter_case(rig: Rig) -> None:
    rig.answer(_out([]), _url())
    assert (await rig.create(base="MAIN")).number == 41
    assert "--base=main" in rig.argvs()[1]


@pytest.mark.parametrize("base", ["", "-main", "a..b", "HEAD", "x" * 101, "main\n", 5, None])
async def test_create_refuses_a_bad_base_before_git_or_gh(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, base: object
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(rig.code.store, "get_worktree", _unreachable)
    assert await _refused(rig.create(base=base)) == "invalid_body"
    assert rig.run.calls == []


async def test_create_answers_gh_refusals_by_their_codes(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING)
    rig.answer(_out([]), Done(returncode=1, stdout="", stderr=STDERR))
    assert await _refused(rig.create()) == "create_refused"
    rig.answer(_out([]), Done(returncode=4, stdout="", stderr=STDERR))
    assert await _refused(rig.create()) == "gh_signed_out"
    rig.answer(_out([]), _url())
    _timeout_on(rig, "create")
    assert await _refused(rig.create()) == "gh_timeout"
    assert caplog.records
    for text in (STDERR, TITLE, TOKEN, "octo"):
        assert text not in caplog.text


async def test_ready_runs_its_exact_argv(rig: Rig) -> None:
    rig.answer(_out([rig.pr(41, isDraft=True)]), Done(stdout=""))
    found = await rig.ready()
    assert found == Readied(41)
    assert found.as_json() == {"outcome": "ready", "number": 41}
    assert rig.argvs()[1] == ["pr", "ready", "41", f"--repo={REPO}"]
    assert len(rig.run.calls) == 2


@pytest.mark.parametrize(
    "fields",
    [
        {"number": 40, "url": f"{PULL}/40"},
        {"isDraft": False},
        {"state": "CLOSED"},
        {"state": "MERGED"},
        {"headRefOid": "b" * 40},
    ],
)
async def test_ready_refuses_a_pull_request_that_changed(rig: Rig, fields: dict[str, Any]) -> None:
    rig.answer(_out([{**rig.pr(41, isDraft=True), **fields}]))
    assert await _refused(rig.ready()) == "pr_changed"
    assert len(rig.run.calls) == 1


async def test_ready_refuses_when_the_branch_has_no_pull_request(rig: Rig) -> None:
    rig.answer(_out([]))
    assert await _refused(rig.ready()) == "pr_changed"


async def test_ready_answers_gh_refusals_by_their_codes(rig: Rig) -> None:
    rig.answer(_out([rig.pr(41, isDraft=True)]), Done(returncode=1, stderr=STDERR))
    assert await _refused(rig.ready()) == "ready_refused"
    rig.answer(_out([rig.pr(41, isDraft=True)]), Done(returncode=4))
    assert await _refused(rig.ready()) == "gh_signed_out"
    rig.answer(_out([rig.pr(41, isDraft=True)]))
    _timeout_on(rig, "ready")
    assert await _refused(rig.ready()) == "gh_timeout"


async def test_merge_pins_the_head_and_cleans_up_after_a_merge_at_that_head(rig: Rig) -> None:
    rig.answer(
        _out([rig.pr(41)]),
        Done(stdout=""),
        _out([rig.pr(41, state="MERGED", baseRefName="main")]),
    )
    found = await rig.merge()
    read, merge, again = rig.argvs()
    assert merge == [
        "pr",
        "merge",
        "41",
        f"--repo={REPO}",
        "--squash",
        f"--match-head-commit={rig.head}",
    ]
    assert read == again and read[:2] == ["pr", "list"]
    assert found == Merged("merged", 41, rig.finish.decision)
    assert found.as_json() == {
        "outcome": "merged",
        "number": 41,
        "cleanup": {
            "worktree_id": rig.worktree_id,
            "action": "remove",
            "reason": "merged",
            "idle_since": None,
            "eligible_at": None,
            "bytes": None,
            "merged": None,
            "merged_pr": None,
        },
    }
    [(worktree_id, prs)] = rig.finish.calls
    assert worktree_id == rig.worktree_id
    assert prs == KnownMerge(BRANCH, rig.head, 41, "main")


async def test_a_merge_still_open_on_github_is_queued_with_no_cleanup(rig: Rig) -> None:
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41)]))
    found = await rig.merge()
    assert found == Merged("queued", 41, None)
    assert found.as_json() == {"outcome": "queued", "number": 41, "cleanup": None}
    assert rig.finish.calls == []


async def test_a_merge_is_found_beside_another_open_pull_request_of_the_branch(rig: Rig) -> None:
    other = rig.pr(42, baseRefName="release", updatedAt="2026-11-19T10:00:00Z")
    rig.answer(
        _out([rig.pr(41), other]), Done(stdout=""), _out([rig.pr(41, state="MERGED"), other])
    )
    assert await rig.merge() == Merged("merged", 41, rig.finish.decision)
    [(_, prs)] = rig.finish.calls
    assert prs == KnownMerge(BRANCH, rig.head, 41, "main")


@pytest.mark.parametrize(
    "after",
    [
        [],
        [{"state": "CLOSED"}],
        [{"state": "MERGED", "headRefOid": "b" * 40}],
        [{"state": "MERGED", "number": 40, "url": f"{PULL}/40"}],
    ],
)
async def test_any_other_answer_after_a_merge_is_gh_failed(
    rig: Rig, after: list[dict[str, Any]]
) -> None:
    rig.answer(
        _out([rig.pr(41)]), Done(stdout=""), _out([{**rig.pr(41), **fields} for fields in after])
    )
    assert await _refused(rig.merge()) == "gh_failed"
    assert rig.finish.calls == []


@pytest.mark.parametrize(
    "fields",
    [
        {"number": 40, "url": f"{PULL}/40"},
        {"isDraft": True},
        {"state": "CLOSED"},
        {"state": "MERGED"},
        {"headRefOid": "b" * 40},
    ],
)
async def test_merge_refuses_a_pull_request_that_changed(rig: Rig, fields: dict[str, Any]) -> None:
    rig.answer(_out([{**rig.pr(41), **fields}]))
    assert await _refused(rig.merge()) == "pr_changed"
    assert len(rig.run.calls) == 1
    assert rig.finish.calls == []


def _run_check(conclusion: str, status: str = "COMPLETED") -> dict[str, Any]:
    """A check run as `gh` writes it in `statusCheckRollup`; `""` is no conclusion yet."""
    return {"__typename": "CheckRun", "name": "test", "status": status, "conclusion": conclusion}


def _status_check(state: str) -> dict[str, Any]:
    """A commit status as `gh` writes it in `statusCheckRollup`."""
    return {"__typename": "StatusContext", "context": "ci/build", "state": state}


PASSED = _run_check("SUCCESS")
# The window's failed set (frontend/src/state/pullFacts.ts `FAILED`), written out.
WINDOW_FAILED = (
    "FAILURE",
    "TIMED_OUT",
    "CANCELLED",
    "STARTUP_FAILURE",
    "ACTION_REQUIRED",
    "ERROR",
)


@pytest.mark.parametrize(
    "fields",
    [
        pytest.param({"reviewDecision": "CHANGES_REQUESTED"}, id="changes-requested"),
        pytest.param({"reviewDecision": "REVIEW_REQUIRED"}, id="review-required"),
        pytest.param({"mergeStateStatus": "BLOCKED"}, id="blocked"),
        *[
            pytest.param({"statusCheckRollup": [PASSED, _run_check(c)]}, id=f"failed-{c}")
            for c in WINDOW_FAILED
        ],
        pytest.param({"statusCheckRollup": [PASSED, _status_check("ERROR")]}, id="failed-status"),
        *[
            pytest.param({"statusCheckRollup": [PASSED, _status_check(s)]}, id=f"pending-{s}")
            for s in ("PENDING", "EXPECTED", "STALE")
        ],
        pytest.param(
            {"statusCheckRollup": [PASSED, _run_check("", "IN_PROGRESS")]}, id="null-conclusion"
        ),
        pytest.param({"statusCheckRollup": [_run_check("")]}, id="completed-null-conclusion"),
        pytest.param(
            {"statusCheckRollup": [_run_check("SUCCESS", "QUEUED")]}, id="unfinished-status"
        ),
    ],
)
async def test_merge_refuses_what_the_windows_merge_gate_would_not_show(
    rig: Rig, fields: dict[str, Any]
) -> None:
    # The window's Merge button may be older than this read: the fresh read decides.
    rig.answer(_out([rig.pr(41, **fields)]))
    assert await _refused(rig.merge()) == "pr_changed"
    assert len(rig.run.calls) == 1 and rig.finish.calls == []


async def test_merge_runs_with_no_checks_and_no_review_decision(rig: Rig) -> None:
    rig.answer(
        _out([rig.pr(41, reviewDecision=None, statusCheckRollup=[])]),
        Done(stdout=""),
        _out([rig.pr(41, state="MERGED")]),
    )
    assert await rig.merge() == Merged("merged", 41, rig.finish.decision)
    assert rig.argvs()[1][:2] == ["pr", "merge"]


async def test_merge_runs_approved_with_every_check_done_and_not_failed(rig: Rig) -> None:
    checks = [PASSED, _run_check("NEUTRAL"), _run_check("SKIPPED"), _status_check("SUCCESS")]
    rig.answer(
        _out([rig.pr(41, reviewDecision="APPROVED", statusCheckRollup=checks)]),
        Done(stdout=""),
        # Only the read before the merge is gated: a merge queue may still be running checks.
        _out([rig.pr(41, reviewDecision="REVIEW_REQUIRED", statusCheckRollup=[_run_check("")])]),
    )
    assert await rig.merge() == Merged("queued", 41, None)
    assert rig.argvs()[1][:2] == ["pr", "merge"]


async def test_merge_refuses_a_local_head_other_than_the_one_shown(rig: Rig) -> None:
    shown = rig.head
    rig.commit("moved on\n")
    assert await _refused(rig.merge(head=shown)) == "stale_review"
    assert rig.run.calls == [] and rig.finish.calls == []


async def test_merge_answers_gh_refusals_by_their_codes_and_reads_nothing_after(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING)
    rig.answer(_out([rig.pr(41)]), Done(returncode=1, stderr=STDERR))
    assert await _refused(rig.merge()) == "merge_refused"
    assert len(rig.run.calls) == 2
    rig.answer(_out([rig.pr(41)]), Done(returncode=4))
    assert await _refused(rig.merge()) == "gh_signed_out"
    assert len(rig.run.calls) == 4
    rig.answer(_out([rig.pr(41)]))
    _timeout_on(rig, "merge")
    assert await _refused(rig.merge()) == "gh_timeout"
    assert len(rig.run.calls) == 6
    assert rig.finish.calls == []
    assert STDERR not in caplog.text


async def test_a_merge_whose_cleanup_is_refused_still_answers_merged(rig: Rig) -> None:
    rig.finish.raises = WorktreeError("worktree_not_ready")
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41, state="MERGED")]))
    assert await rig.merge() == Merged("merged", 41, None)
    assert len(rig.finish.calls) == 1


@pytest.mark.parametrize(
    "error", [StateError("unavailable"), OSError("C:/code/repo"), RuntimeError("run-detail")]
)
async def test_any_cleanup_error_still_answers_merged_and_logs_only_its_type(
    rig: Rig, caplog: pytest.LogCaptureFixture, error: Exception
) -> None:
    caplog.set_level(logging.WARNING)
    rig.finish.raises = error
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41, state="MERGED")]))
    assert await rig.merge() == Merged("merged", 41, None)
    assert len(rig.finish.calls) == 1
    records = [r.getMessage() for r in caplog.records if r.name == pr_actions.__name__]
    assert records == [f"cleanup after a merge failed ({type(error).__name__})"]
    assert str(error) not in caplog.text


async def test_merge_refuses_a_pull_request_retargeted_to_another_base(rig: Rig) -> None:
    # The confirm said "into main"; since then the pull request was moved to `release-1`.
    rig.answer(_out([rig.pr(41, baseRefName="release-1")]))
    assert await _refused(rig.merge(base="main")) == "pr_changed"
    assert len(rig.run.calls) == 1 and rig.finish.calls == []


async def test_merge_into_the_base_shown_runs(rig: Rig) -> None:
    rig.answer(
        _out([rig.pr(41, baseRefName="release-1")]),
        Done(stdout=""),
        _out([rig.pr(41, state="MERGED", baseRefName="release-1")]),
    )
    found = await rig.merge(base="release-1")
    assert found == Merged("merged", 41, rig.finish.decision)
    assert rig.finish.calls[0][1] == KnownMerge(BRANCH, rig.head, 41, "release-1")


async def test_a_merge_that_landed_in_another_base_answers_merged_with_no_cleanup(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING)
    rig.answer(
        _out([rig.pr(41)]),
        Done(stdout=""),
        _out([rig.pr(41, state="MERGED", baseRefName="release-1")]),
    )
    assert await rig.merge(base="main") == Merged("merged", 41, None)
    assert rig.finish.calls == []
    records = [r.getMessage() for r in caplog.records if r.name == pr_actions.__name__]
    assert records == ["merged into a base other than the one shown: pr_changed"]


@pytest.mark.parametrize(
    "after",
    [
        pytest.param(Done(stdout="not json"), id="unreadable-reread"),
        pytest.param(Done(stdout="x" * ((1 << 20) + 1)), id="oversized-reread"),
        pytest.param(Done(returncode=4), id="signed-out-reread"),
        pytest.param(Done(returncode=1, stderr=STDERR), id="failed-reread"),
    ],
)
async def test_a_merge_whose_result_cannot_be_read_is_merge_unconfirmed(
    rig: Rig, caplog: pytest.LogCaptureFixture, after: Done
) -> None:
    caplog.set_level(logging.WARNING)
    # The read before (open, mergeable), the merge itself (exit 0: it was sent), the read after.
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), after)
    assert await _refused(rig.merge()) == "merge_unconfirmed"
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"], ["pr", "merge"], ["pr", "list"]]
    assert rig.finish.calls == []  # the sweep settles the worktree later
    assert STDERR not in caplog.text


async def test_a_timeout_reading_a_sent_merge_is_merge_unconfirmed(rig: Rig) -> None:
    rig.answer(_out([rig.pr(41)]), Done(stdout=""))
    reads: list[int] = []

    def during(argv: list[str]) -> None:
        if argv[1:3] == ["pr", "list"]:
            reads.append(1)
            if len(reads) == 2:
                raise Expired

    rig.run.during = during
    assert await _refused(rig.merge()) == "merge_unconfirmed"
    assert rig.finish.calls == []


async def test_a_merge_still_open_on_another_base_is_gh_failed(rig: Rig) -> None:
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41, baseRefName="release-1")]))
    assert await _refused(rig.merge(base="main")) == "gh_failed"
    assert rig.finish.calls == []


@pytest.mark.parametrize("base", ["", "-main", "a..b", "HEAD", "x" * 101, "main\n", 5, None])
async def test_a_bad_base_is_refused_before_anything(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, base: object
) -> None:
    monkeypatch.setattr(rig.code.store, "get_worktree", _unreachable)
    assert await _refused(rig.merge(base=base)) == "invalid_body"
    assert rig.run.calls == []


def test_a_known_merge_answers_only_for_its_branch_head_and_a_base_name(tmp_path: Path) -> None:
    known = KnownMerge(BRANCH, "c" * 40, 41, "Main")
    names = frozenset({"main"})
    assert known.fetch(tmp_path, BRANCH) is None
    assert known.answer(tmp_path, BRANCH, "c" * 40, names) == PrAnswer(merged=41)
    assert known.answer(tmp_path, "viki/b", "c" * 40, names) is None
    assert known.answer(tmp_path, BRANCH, "d" * 40, names) is None
    assert known.answer(tmp_path, BRANCH, "c" * 40, frozenset({"develop"})) is None
    assert KnownMerge(BRANCH, "c" * 40, 41, None).answer(tmp_path, BRANCH, "c" * 40, names) is None


async def test_an_unknown_worktree_is_refused_before_anything(rig: Rig) -> None:
    assert await _refused(rig.create(worktree_id=str(uuid.uuid4()))) == "unknown_worktree"
    assert rig.run.calls == []


async def test_a_worktree_not_ready_is_refused_before_a_bot_copy(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = _insert(rig.code, rig.code.short / "gone", 3, branch="viki/gone", state="creating")
    monkeypatch.setattr(rig.code.store, "copy_states", lambda ids: {i: {} for i in ids})
    assert await _refused(rig.create(worktree_id=other)) == "worktree_not_ready"
    assert rig.run.calls == []


async def test_a_bot_copy_is_refused_before_the_admission(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rig.code.store, "copy_states", lambda ids: {i: {} for i in ids})
    revision, physical = rig.admission()
    for call in (
        rig.actions.create(rig.worktree_id, revision + 1, physical, rig.head, TITLE, "main"),
        rig.actions.create_card(rig.worktree_id, revision + 1, physical, rig.head, TITLE, "main"),
        rig.actions.ready(rig.worktree_id, revision + 1, physical, 41, rig.head),
        rig.actions.merge(rig.worktree_id, revision + 1, physical, 41, rig.head, "main"),
    ):
        assert await _refused(call) == "bot_copy"
    assert rig.run.calls == []


def _card_copy(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    """The worktree reads as a Kanban card's Bot copy."""
    monkeypatch.setattr(rig.code.store, "copy_states", lambda ids: {i: {} for i in ids})
    monkeypatch.setattr(rig.code.store, "is_card_copy", lambda worktree_id: True)


async def test_a_card_copy_is_admitted_for_ready_and_merge(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _card_copy(rig, monkeypatch)
    rig.answer(_out([rig.pr(41, isDraft=True)]), Done(stdout=""))
    assert await rig.ready() == Readied(41)
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41, state="MERGED")]))
    assert await rig.merge() == Merged("merged", 41, rig.finish.decision)
    assert [argv[:2] for argv in rig.argvs()] == [
        ["pr", "list"],
        ["pr", "ready"],
        ["pr", "list"],
        ["pr", "merge"],
        ["pr", "list"],
    ]


async def test_create_still_refuses_a_card_copy(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    # Only `create_card`, after `CardPublish`'s pins, opens a card copy's draft.
    _card_copy(rig, monkeypatch)
    assert await _refused(rig.create()) == "bot_copy"
    assert rig.run.calls == []


async def _create_card(
    rig: Rig,
    title: object = TITLE,
    base: object = "main",
    before_create: Callable[[], None] | None = None,
) -> Created:
    return await rig.actions.create_card(
        rig.worktree_id,
        *rig.admission(),
        rig.head,
        title,  # type: ignore[arg-type]  # a body's field, checked by the service
        base,  # type: ignore[arg-type]  # a body's field, checked by the service
        before_create=before_create,
    )


async def test_create_card_calls_before_create_once_right_before_gh_pr_create(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _card_copy(rig, monkeypatch)
    rig.answer(_out([]), _url())
    seen: list[tuple[list[list[str]], bool]] = []
    runs = rig.gh._runs

    def before_create() -> None:
        # Inside the write's `gh` slot: of the two, only one is still free.
        first, second = runs.acquire(blocking=False), runs.acquire(blocking=False)
        for taken in (first, second):
            if taken:
                runs.release()
        seen.append(([argv[:2] for argv in rig.argvs()], first and not second))

    assert await _create_card(rig, before_create=before_create) == Created(41, f"{PULL}/41")
    assert seen == [([["pr", "list"]], True)]
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"], ["pr", "create"]]


async def test_create_card_runs_before_create_after_the_push_and_open_checks(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _card_copy(rig, monkeypatch)
    calls: list[int] = []
    rig.answer(_out([rig.pr(40, headRefOid="b" * 40)]))
    assert await _refused(_create_card(rig, before_create=lambda: calls.append(1))) == "pr_exists"
    rig.head = rig.commit("later\n")
    rig.answer(_out([]))
    assert await _refused(_create_card(rig, before_create=lambda: calls.append(1))) == "not_pushed"
    assert calls == []


async def test_a_refusal_from_before_create_stops_gh_pr_create(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _card_copy(rig, monkeypatch)
    rig.answer(_out([]), _url())
    calls: list[int] = []

    def card_busy() -> None:
        calls.append(1)
        raise CodeError("card_busy")

    assert await _refused(_create_card(rig, before_create=card_busy)) == "card_busy"
    assert calls == [1]
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]
    rig.answer(_out([]), _url())
    assert await _create_card(rig) == Created(41, f"{PULL}/41")


def _admin(path: Path) -> Path:
    return Path(os.path.realpath(_git(path, "rev-parse", "--absolute-git-dir").strip()))


async def test_every_write_and_its_reads_run_gh_on_the_worktrees_verified_git_directory(
    rig: Rig,
) -> None:
    rig.environ["GIT_DIR"] = str(rig.code.folder / ".git")
    rig.environ["git_work_tree"] = str(rig.code.folder)
    rig.answer(_out([]), _url())
    await rig.create()
    rig.answer(_out([rig.pr(41, isDraft=True)]), Done(stdout=""))
    await rig.ready()
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41, state="MERGED")]))
    await rig.merge()
    rig.answer(_out([]))
    await rig.actions.refuse_open_pull(rig.code.workspace_id, rig.worktree_id, rig.head)
    await rig.actions.refuse_any_pull(rig.code.workspace_id, rig.worktree_id, rig.head)
    assert len(rig.run.calls) == 9
    admin, root = _admin(rig.path), Path(os.path.realpath(rig.path))
    for call in rig.run.calls:
        keys = [key for key in call["env"] if key.upper() in ("GIT_DIR", "GIT_WORK_TREE")]
        assert sorted(keys) == ["GIT_DIR", "GIT_WORK_TREE"]
        assert Path(os.path.realpath(call["env"]["GIT_DIR"])) == admin
        assert Path(os.path.realpath(call["env"]["GIT_WORK_TREE"])) == root


async def test_create_card_opens_a_card_copys_draft_with_its_exact_argv(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _card_copy(rig, monkeypatch)
    rig.answer(_out([]), _url())
    assert await _create_card(rig) == Created(41, f"{PULL}/41")
    assert rig.argvs()[1] == [
        "pr",
        "create",
        f"--repo={REPO}",
        "--draft",
        f"--head={BRANCH}",
        "--base=main",
        f"--title={TITLE}",
        "--body=",
    ]


@pytest.mark.parametrize("title", ["  Fix login", "Fix login ", "Fix​ login", "", 41])
async def test_create_card_refuses_a_title_it_would_change_before_git_or_gh(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, title: object
) -> None:
    # The owner's confirm showed the title: the pull request gets exactly that one or none.
    _card_copy(rig, monkeypatch)
    monkeypatch.setattr(rig.code.store, "get_worktree", _unreachable)
    assert await _refused(_create_card(rig, title)) == "invalid_body"
    assert rig.run.calls == []


async def test_create_card_keeps_the_create_checks(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _card_copy(rig, monkeypatch)
    rig.answer(_out([rig.pr(40, headRefOid="b" * 40)]))
    assert await _refused(_create_card(rig)) == "pr_exists"
    rig.answer(_out([]))
    assert await _refused(_create_card(rig, base="develop")) == "pr_changed"
    rig.commit("later\n")
    assert await _refused(_create_card(rig)) == "stale_review"


async def test_a_stale_admission_is_refused_before_gh(rig: Rig) -> None:
    revision, physical = rig.admission()
    refused = await _refused(
        rig.actions.merge(rig.worktree_id, revision + 1, physical, 41, rig.head, "main")
    )
    assert refused == "workspace_changed"
    assert rig.run.calls == [] and rig.finish.calls == []


async def test_an_untrusted_folder_is_refused_before_gh(tmp_path: Path) -> None:
    rig = Rig(tmp_path, trust=False)
    assert await _refused(rig.merge()) == "trust_required"
    assert rig.run.calls == []


async def test_one_action_at_a_time_per_worktree(rig: Rig) -> None:
    rig.answer(_out([rig.pr(41, isDraft=True)]), Done(stdout=""))
    rig.run.gate = threading.Event()
    first = asyncio.create_task(rig.ready())
    try:
        assert await asyncio.to_thread(rig.run.entered.acquire, timeout=HANG_GUARD_S)
        assert await _refused(rig.merge()) == "pr_busy"
        assert await _refused(rig.create()) == "pr_busy"
    finally:
        rig.run.gate.set()
    assert await first == Readied(41)
    # The worktree is free again once the first action ends.
    rig.run.gate = None
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41)]))
    assert (await rig.merge()).outcome == "queued"


async def test_a_write_waits_for_a_gh_slot_then_refuses_overloaded(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    waits: list[float] = []
    slot = rig.gh.slot

    def recording(wait: float = 0.0) -> Any:
        waits.append(wait)
        return slot(wait)

    monkeypatch.setattr(rig.gh, "slot", recording)
    with ExitStack() as held:
        held.enter_context(slot())
        held.enter_context(slot())
        monkeypatch.setattr(pr_actions, "GH_TIMEOUT_S", 0.01)
        # A head other than the local one too: the slot is checked first.
        assert await _refused(rig.merge(head="c" * 40)) == "overloaded"
    assert waits == [0.01]
    assert rig.run.calls == []
    monkeypatch.setattr(pr_actions, "GH_TIMEOUT_S", GH_TIMEOUT_S)
    rig.answer(_out([rig.pr(41)]), Done(stdout=""), _out([rig.pr(41)]))
    await rig.merge()
    assert waits[-1] == GH_TIMEOUT_S


async def test_a_head_other_than_the_local_one_is_refused_before_the_pull_request_read(
    rig: Rig,
) -> None:
    assert await _refused(rig.create(head="c" * 40)) == "stale_review"
    assert await _refused(rig.ready(head="c" * 40)) == "stale_review"
    assert rig.run.calls == []


async def test_a_worktree_on_a_branch_other_than_its_rows_is_refused_before_gh(rig: Rig) -> None:
    # A chat switched the worktree to another branch at the same commit, pushed there too.
    _git(rig.path, "switch", "-q", "-c", "viki/other")
    _git(rig.path, "update-ref", "refs/remotes/origin/viki/other", "HEAD")
    assert await _refused(rig.create()) == "stale_review"
    assert await _refused(rig.ready()) == "stale_review"
    assert await _refused(rig.merge()) == "stale_review"
    assert rig.run.calls == [] and rig.finish.calls == []


async def test_gh_runs_against_github_com_whatever_the_servers_gh_host(rig: Rig) -> None:
    rig.environ["GH_HOST"] = "ghe.example.com"
    rig.answer(_out([]), _url())
    assert (await rig.create()).number == 41
    for call in rig.run.calls:
        assert call["env"]["GH_HOST"] == "github.com"


async def test_gh_missing_is_its_own_code(rig: Rig) -> None:
    rig.environ["PATH"] = str(rig.code.short / "no-gh")
    assert await _refused(rig.merge()) == "gh_missing"
    assert rig.run.calls == []


@pytest.mark.parametrize("number", [0, -1, 2**31, True, "41"])
async def test_a_bad_number_is_refused_before_anything(rig: Rig, number: Any) -> None:
    assert await _refused(rig.merge(number)) == "invalid_body"
    assert await _refused(rig.ready(number)) == "invalid_body"
    assert rig.run.calls == []


@pytest.mark.parametrize("head", ["c" * 39, "C" * 40, "c" * 64, ""])
async def test_a_bad_head_is_refused_before_anything(rig: Rig, head: str) -> None:
    assert await _refused(rig.merge(head=head)) == "invalid_body"
    assert await _refused(rig.create(head=head)) == "invalid_body"
    assert rig.run.calls == []


def test_the_merge_gate_is_not_ready_when_a_failed_check_is_past_the_cap() -> None:
    rollup = [{"name": f"ok-{index}", "conclusion": "SUCCESS"} for index in range(100)]
    rollup.append({"name": "late-red", "conclusion": "FAILURE"})
    item = _pr(7, statusCheckRollup=rollup, reviewDecision="APPROVED", mergeStateStatus="CLEAN")
    found = pulls._pull(item)
    assert found is not None
    assert len(found[0].checks) == pulls.MAX_CHECKS
    assert pr_actions._merge_ready(found[0]) is False
