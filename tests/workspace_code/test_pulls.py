"""A branch's GitHub pull request through `gh`: the reader over a real temporary repository with a
github.com remote and a stand-in for `winproc.run`, and the pull route in front of it.

No `gh` ever runs and nothing reaches the network: the stand-in records each argv, working folder,
timeout and environment, and answers what a test gives it, one answer per run in order. Every
repository, account and link here is synthetic.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import uuid
from collections.abc import Callable
from contextlib import ExitStack
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.workspace_code.test_code_api import ORIGIN
from tests.workspace_code.test_code_git import _git, _repo
from tests.workspace_code.test_issues import (
    AT,
    REMOTE,
    REPO,
    STDERR,
    TOKEN,
    Done,
    _admin,
    _assert_pinned,
    _gh,
)
from tests.workspace_code.test_roots_api import (
    ALPHA,
    AUTH,
    HANG_GUARD_S,
    Rig,
    _committed,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _rig,
    needs_git,
)
from tests.workspace_code.test_workspaces_code import trusted
from viki_agent import winproc
from viki_agent.code import pr_actions, pulls
from viki_agent.code.code_files import CodeError
from viki_agent.code.issues import GH_TIMEOUT_S, MAX_GH_RUNS, READ_WAIT_S, GhCli, IssueReader
from viki_agent.code.pulls import (
    COMMENT_CUT,
    LIST_FIELDS,
    MAX_CHECKS,
    MAX_COMMENT_CHARS,
    MAX_COMMENTS,
    MAX_COMMENTS_TOTAL_CHARS,
    MAX_OUTPUT_CHARS,
    MAX_PATH_CHARS,
    PROJECT_LIMIT,
    ProjectRow,
    PullReader,
    PullStatus,
)
from viki_agent.code.pulls_api import MESSAGES, project_answer, pull_routes

pytestmark = needs_git

PULL_URL = f"https://github.com/{REPO}/pull"
# Flags that would let `gh api` write: none may ever reach its argv.
WRITE_FLAGS = ("-X", "--method", "-f", "-F", "--field", "--raw-field", "--input")


class FakeRuns:
    """Stands in for `winproc.run`: records each call, then answers the next of `answers` (the
    last one again once they run out), or raises `raises`. With `gate`, each call first counts
    itself in `entered` and waits there; `during` is called with each argv."""

    def __init__(self, *answers: Done) -> None:
        self.answers = list(answers) or [Done()]
        self.raises: BaseException | None = None
        self.calls: list[dict[str, Any]] = []
        self.gate: threading.Event | None = None
        self.entered = threading.Semaphore(0)
        self.during: Callable[[list[str]], None] | None = None

    def __call__(self, argv: list[str], *, cwd: Path, timeout: float, env: dict[str, str]) -> Done:
        self.calls.append({"argv": argv, "cwd": cwd, "timeout": timeout, "env": env})
        if self.during is not None:
            self.during(argv)
        if self.gate is not None:
            self.entered.release()
            assert self.gate.wait(HANG_GUARD_S)
        if self.raises is not None:
            raise self.raises
        return self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]


class Setup:
    def __init__(self, tmp_path: Path, *, remote: str | None = REMOTE, gh: bool = True) -> None:
        self.rig: Rig = _rig(tmp_path, _committed(tmp_path), git=True)
        if remote is not None:
            _git(self.rig.root, "remote", "add", "origin", remote)
        self.program = _gh(tmp_path)
        self.environ = {
            "PATH": str(self.program.parent) if gh else str(tmp_path / "empty"),
            "HOME": str(tmp_path / "home"),
            "VIKI_AGENT_KEY": "inherited-key",
        }
        self.run = FakeRuns()
        self.cli = GhCli(self.rig.store, self.rig.git, environ=self.environ, run=self.run)
        self.reader = PullReader(self.cli)
        self.head = _git(self.rig.root, "rev-parse", "HEAD").strip()

    def answer(self, *answers: Done) -> None:
        self.run.answers = list(answers)

    def pull(self, *, comments: bool = False, worktree: str | None = None) -> Any:
        return self.reader.pull(self.rig.workspace_id, worktree, comments=comments)

    def project(self) -> Any:
        """The project read's rows, typed loosely like `pull`: tests read through `status`."""
        return self.reader.project(self.rig.workspace_id)

    def add_worktree(
        self,
        branch: str,
        *,
        stamp: str = "2026-11-20T00:00:00.000Z",
        state: str = "ready",
        workspace_id: str | None = None,
        make_branch: bool = True,
    ) -> str:
        """A worktree row for `branch` (made in the folder's Git when `make_branch`). The project
        read never enters a worktree, so the row's folder is never made."""
        wid = str(uuid.uuid4())
        if make_branch:
            _git(self.rig.root, "branch", branch)
        self.rig.store.insert_worktree(
            {
                "worktree_id": wid,
                "workspace_id": workspace_id or self.rig.workspace_id,
                "path": str(self.rig.tmp_path / f"wt-{wid}"),
                "branch": branch,
                "base_oid": self.head,
                "state": "creating",
                "created_at": stamp,
                "updated_at": stamp,
            },
            limit=512,
        )
        if state != "creating":
            self.rig.store.update_worktree_state(wid, "creating", state, stamp)
        return wid

    def add_remote(self, name: str, repo: str, *branches: str) -> None:
        """A second github.com remote `name`, which each of `branches` pushes to."""
        _git(self.rig.root, "remote", "add", name, f"https://github.com/{repo}.git")
        for branch in branches:
            _git(self.rig.root, "config", f"branch.{branch}.remote", name)

    def spy_git(self, monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, ...]]:
        """Records the arguments of every `output` and `answer` question put to Git."""
        asked: list[tuple[str, ...]] = []
        git = self.rig.git
        output, answer = git.output, git.answer

        def spy_output(root: Path, *args: str, **kwargs: Any) -> str:
            asked.append(args)
            return output(root, *args, **kwargs)

        def spy_answer(root: Path, *args: str) -> str | None:
            asked.append(args)
            return answer(root, *args)

        monkeypatch.setattr(git, "output", spy_output)
        monkeypatch.setattr(git, "answer", spy_answer)
        return asked


def _no_git_process(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Any, ...]]:
    """Records every `winproc.git` start, so a test can say none happened."""
    started: list[tuple[Any, ...]] = []

    def record(*args: Any, **kwargs: Any) -> str:
        started.append(args)
        raise RuntimeError("git must not run here")

    monkeypatch.setattr(winproc, "git", record)
    return started


def _out(value: Any) -> Done:
    return Done(stdout=json.dumps(value))


def _pr(number: int = 7, **fields: Any) -> dict[str, Any]:
    """One pull request as `gh pr list --json` writes it, its head the branch `main`."""
    return {
        "number": number,
        "title": f"Pull {number}",
        "url": f"{PULL_URL}/{number}",
        "state": "OPEN",
        "isDraft": False,
        "reviewDecision": "REVIEW_REQUIRED",
        "headRefName": "main",
        "headRefOid": "b" * 40,
        "updatedAt": "2026-11-20T10:00:00Z",
        "isCrossRepository": False,
        "statusCheckRollup": [],
        "mergeable": "MERGEABLE",
        "mergeStateStatus": "CLEAN",
        "baseRefName": "main",
        **fields,
    }


def _talk(reviews: list[Any] | None = None, comments: list[Any] | None = None) -> Done:
    return _out({"reviews": reviews or [], "comments": comments or []})


def _review(body: str = "Looks close.", **fields: Any) -> dict[str, Any]:
    return {
        "id": "PRR_1",
        "author": {"login": "reviewer"},
        "authorAssociation": "MEMBER",
        "body": body,
        "state": "CHANGES_REQUESTED",
        "submittedAt": "2026-11-21T09:00:00Z",
        "commit": {"oid": "b" * 40},
        **fields,
    }


def _comment(body: str = "Any news?", number: int = 7, **fields: Any) -> dict[str, Any]:
    return {
        "id": "IC_1",
        "author": {"login": "watcher"},
        "body": body,
        "createdAt": "2026-11-21T10:00:00Z",
        "url": f"{PULL_URL}/{number}#issuecomment-1",
        **fields,
    }


def _line(body: str = "Rename this.", number: int = 7, **fields: Any) -> dict[str, Any]:
    return {
        "id": 1,
        "path": "src/app.py",
        "line": 12,
        "original_line": 10,
        "body": body,
        "user": {"login": "reviewer", "id": 1, "type": "User"},
        "html_url": f"{PULL_URL}/{number}#discussion_r1",
        "created_at": "2026-11-21T09:01:00Z",
        "diff_hunk": "@@ -1,3 +1,3 @@",
        **fields,
    }


def _refuses(code: str, call: Any, *args: Any, **kwargs: Any) -> None:
    with pytest.raises(CodeError) as caught:
        call(*args, **kwargs)
    assert caught.value.code == code


def test_a_status_read_runs_one_pr_list_read_only_in_the_folder(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefOid=setup.head)]))
    found = setup.pull()
    [call] = setup.run.calls
    assert call["argv"] == [
        str(setup.program),
        *("pr", "list", "--repo", REPO, "--head", "main", "--state", "all", "--limit", "20"),
        "--json",
        "number,title,url,state,isDraft,reviewDecision,headRefName,headRefOid,updatedAt,"
        "isCrossRepository,statusCheckRollup,mergeable,mergeStateStatus,baseRefName",
    ]
    assert call["argv"][-1] == LIST_FIELDS
    assert (call["cwd"], call["timeout"]) == (setup.rig.root, GH_TIMEOUT_S)
    env = call["env"]
    assert (env["GH_PROMPT_DISABLED"], env["GH_NO_UPDATE_NOTIFIER"], env["NO_COLOR"]) == (
        "1",
        "1",
        "1",
    )
    assert "VIKI_AGENT_KEY" not in env and env["HOME"] == setup.environ["HOME"]
    assert TOKEN not in json.dumps(call["argv"])
    (only,) = found.candidates
    assert only == found.pull
    assert asdict(replace(found, candidates=())) == {
        "pull": {
            "number": 7,
            "title": "Pull 7",
            "url": f"{PULL_URL}/7",
            "state": "OPEN",
            "is_draft": False,
            "review_decision": "REVIEW_REQUIRED",
            "head_ref_name": "main",
            "head_ref_oid": setup.head,
            "updated_at": "2026-11-20T10:00:00Z",
            "checks": (),
            "mergeable": "MERGEABLE",
            "merge_state": "CLEAN",
            "base_ref_name": "main",
        },
        "others": (),
        "head_matches": True,
        "comments": None,
        "candidates": (),
    }


@pytest.mark.parametrize(
    ("field", "value", "expected"),
    [
        ("mergeable", "CONFLICTING", "CONFLICTING"),
        ("mergeable", "UNKNOWN", "UNKNOWN"),
        ("mergeable", "mergeable", None),
        ("mergeable", "MAYBE", None),
        ("mergeable", "", None),
        ("mergeable", None, None),
        ("mergeable", True, None),
        ("mergeable", ["MERGEABLE"], None),
        ("mergeStateStatus", "BEHIND", "BEHIND"),
        ("mergeStateStatus", "BLOCKED", "BLOCKED"),
        ("mergeStateStatus", "DIRTY", "DIRTY"),
        ("mergeStateStatus", "DRAFT", "DRAFT"),
        ("mergeStateStatus", "HAS_HOOKS", "HAS_HOOKS"),
        ("mergeStateStatus", "UNKNOWN", "UNKNOWN"),
        ("mergeStateStatus", "UNSTABLE", "UNSTABLE"),
        ("mergeStateStatus", "clean", None),
        ("mergeStateStatus", "MERGED", None),
        ("mergeStateStatus", 3, None),
        ("mergeStateStatus", None, None),
        ("baseRefName", "release/1.2", "release/1.2"),
        ("baseRefName", "-x", None),
        ("baseRefName", "a..b", None),
        ("baseRefName", "a b", None),
        ("baseRefName", "main.lock", None),
        ("baseRefName", "", None),
        ("baseRefName", 5, None),
        ("baseRefName", None, None),
    ],
)
def test_the_merge_fields_are_one_of_a_fixed_set_else_null(
    tmp_path: Path, field: str, value: Any, expected: str | None
) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefOid=setup.head, **{field: value})]))
    pull = setup.pull().pull
    key = {"mergeStateStatus": "merge_state", "baseRefName": "base_ref_name"}.get(field, field)
    assert getattr(pull, key) == expected
    assert pull.number == 7


def test_an_older_gh_answer_without_the_merge_fields_reads_them_as_null(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    item = _pr(7, headRefOid=setup.head)
    for name in ("mergeable", "mergeStateStatus", "baseRefName"):
        del item[name]
    setup.answer(_out([item]))
    pull = setup.pull().pull
    assert (pull.mergeable, pull.merge_state, pull.base_ref_name) == (None, None, None)


def test_comments_add_a_pr_view_and_a_get_only_gh_api_read(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk([_review()], [_comment()]),
        _out([_line()]),
    )
    found = setup.pull(comments=True)
    argvs = [call["argv"][1:] for call in setup.run.calls]
    assert argvs[1:] == [
        ["pr", "view", "7", "--repo", REPO, "--json", "reviews,comments"],
        ["api", f"repos/{REPO}/pulls/7/comments", "--paginate"],
    ]
    assert all(call["argv"][0] == str(setup.program) for call in setup.run.calls)
    assert all(call["cwd"] == setup.rig.root for call in setup.run.calls)
    assert all(flag not in argv for argv in argvs for flag in WRITE_FLAGS)
    assert asdict(found)["comments"] == {
        "reviews": (
            {
                "author": "reviewer",
                "state": "CHANGES_REQUESTED",
                "body": "Looks close.",
                "submitted_at": "2026-11-21T09:00:00Z",
            },
        ),
        "comments": (
            {
                "author": "watcher",
                "body": "Any news?",
                "created_at": "2026-11-21T10:00:00Z",
                "url": f"{PULL_URL}/7#issuecomment-1",
            },
        ),
        "line_comments": (
            {
                "path": "src/app.py",
                "line": 12,
                "author": "reviewer",
                "body": "Rename this.",
                "created_at": "2026-11-21T09:01:00Z",
                "url": f"{PULL_URL}/7#discussion_r1",
            },
        ),
        "cut": False,
    }


def test_every_read_of_a_pull_request_with_comments_runs_on_the_verified_git_directory(
    tmp_path: Path,
) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk([_review()], [_comment()]),
        _out([_line()]),
    )
    setup.pull(comments=True)
    assert [call["argv"][1:3] for call in setup.run.calls] == [
        ["pr", "list"],
        ["pr", "view"],
        ["api", f"repos/{REPO}/pulls/7/comments"],
    ]
    admin = _admin(setup.rig.root)
    for call in setup.run.calls:
        _assert_pinned(call, admin, setup.rig.root)


def test_line_comments_from_every_page_are_read(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    pages = json.dumps([_line("one")]) + json.dumps([_line("two")]) + "\n" + json.dumps([])
    setup.answer(_out([_pr(7, headRefOid=setup.head)]), _talk(), Done(stdout=pages))
    found = setup.pull(comments=True)
    assert [line.body for line in found.comments.line_comments] == ["one", "two"]


def test_no_pull_request_is_null_and_reads_no_comments(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    found = setup.pull(comments=True)
    assert len(setup.run.calls) == 1
    assert asdict(found) == {
        "pull": None,
        "others": (),
        "head_matches": False,
        "comments": {"reviews": (), "comments": (), "line_comments": (), "cut": False},
        "candidates": (),
    }


def test_the_one_on_the_head_commit_wins_over_a_newer_open_one(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out(
            [
                _pr(9, updatedAt="2026-11-25T00:00:00Z"),
                _pr(5, state="MERGED", headRefOid=setup.head),
            ]
        )
    )
    found = setup.pull()
    assert (found.pull.number, found.pull.state, found.head_matches) == (5, "MERGED", True)
    assert found.others == (9,)


def test_without_the_head_commit_the_newest_open_one_is_shown_unmatched(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out(
            [
                _pr(4, updatedAt="2026-11-22T00:00:00Z"),
                _pr(6, updatedAt="2026-11-24T00:00:00Z"),
                _pr(8, updatedAt="2026-11-23T00:00:00Z"),
                _pr(3, state="CLOSED", updatedAt="2026-11-29T00:00:00Z"),
            ]
        )
    )
    found = setup.pull()
    assert (found.pull.number, found.head_matches, found.others) == (6, False, (8, 4))


def test_several_on_the_head_commit_prefer_the_open_one(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out(
            [
                _pr(2, state="CLOSED", headRefOid=setup.head, updatedAt="2026-11-28T00:00:00Z"),
                _pr(3, headRefOid=setup.head, updatedAt="2026-11-21T00:00:00Z"),
            ]
        )
    )
    found = setup.pull()
    assert (found.pull.number, found.head_matches, found.others) == (3, True, (2,))


def test_only_closed_or_merged_ones_off_the_head_commit_is_null(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(2, state="CLOSED"), _pr(3, state="MERGED")]))
    assert asdict(setup.pull()) == {
        "pull": None,
        "others": (),
        "head_matches": False,
        "comments": None,
        "candidates": (),
    }


def test_another_repository_s_pull_request_counts_only_on_the_head_commit(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(11, isCrossRepository=True), _pr(12, isCrossRepository=None)]))
    assert setup.pull().pull is None
    setup.answer(_out([_pr(11, isCrossRepository=True, headRefOid=setup.head)]))
    assert setup.pull().pull.number == 11


def test_a_pull_request_on_another_head_branch_is_dropped(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefName="main-2", headRefOid=setup.head)]))
    assert setup.pull().pull is None


def test_checks_keep_fixed_fields_and_github_links_only(tmp_path: Path) -> None:
    rollup = [
        {
            "__typename": "CheckRun",
            "name": "build",
            "status": "COMPLETED",
            "conclusion": "FAILURE",
            "detailsUrl": f"https://github.com/{REPO}/actions/runs/1/job/2",
            "workflowName": "CI",
        },
        {
            "__typename": "StatusContext",
            "context": "ci/legacy",
            "state": "PENDING",
            "targetUrl": "https://ci.example/build/1",
        },
        {"__typename": "CheckRun", "name": "lint", "status": "IN_PROGRESS", "conclusion": ""},
        {
            "__typename": "Other",
            "name": "odd\x1b[31m",
            "status": "DONE",
            "conclusion": ["SUCCESS"],
            "detailsUrl": "http://github.com/x",
        },
        {"__typename": "CheckRun", "name": "", "status": "COMPLETED"},
        {"__typename": "CheckRun", "status": "COMPLETED"},
        "loose",
        {"name": "user", "detailsUrl": f"https://user:pw{AT}github.com/{REPO}"},
        {"name": "port", "detailsUrl": f"https://github.com:444/{REPO}"},
        {"name": "space", "detailsUrl": "https://github.com/a b"},
        {"name": "host", "detailsUrl": "https://github.com.evil.example/x"},
    ]
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, statusCheckRollup=rollup)]))
    checks = [asdict(check) for check in setup.pull().pull.checks]
    assert checks == [
        {
            "name": "build",
            "kind": "check_run",
            "status": "COMPLETED",
            "conclusion": "FAILURE",
            "link": f"https://github.com/{REPO}/actions/runs/1/job/2",
        },
        {
            "name": "ci/legacy",
            "kind": "status",
            "status": None,
            "conclusion": "PENDING",
            "link": None,
        },
        {
            "name": "lint",
            "kind": "check_run",
            "status": "IN_PROGRESS",
            "conclusion": None,
            "link": None,
        },
        {"name": "odd[31m", "kind": None, "status": None, "conclusion": None, "link": None},
        # A check with a status and no name still counts, under a name of its own.
        {
            "name": "(unnamed check)",
            "kind": "check_run",
            "status": "COMPLETED",
            "conclusion": None,
            "link": None,
        },
        {
            "name": "(unnamed check)",
            "kind": "check_run",
            "status": "COMPLETED",
            "conclusion": None,
            "link": None,
        },
        {"name": "user", "kind": None, "status": None, "conclusion": None, "link": None},
        {"name": "port", "kind": None, "status": None, "conclusion": None, "link": None},
        {"name": "space", "kind": None, "status": None, "conclusion": None, "link": None},
        {"name": "host", "kind": None, "status": None, "conclusion": None, "link": None},
    ]


HIDDEN_NAMES = ("​", "‮⁦", "\x1b", "", None)


@pytest.mark.parametrize("name", HIDDEN_NAMES)
def test_a_failed_check_with_a_hidden_name_still_blocks_the_merge_gate(name: object) -> None:
    item = _pr(
        7,
        reviewDecision=None,
        mergeStateStatus="UNSTABLE",
        statusCheckRollup=[
            {
                "__typename": "CheckRun",
                "name": name,
                "status": "COMPLETED",
                "conclusion": "FAILURE",
                "detailsUrl": f"https://github.com/{REPO}/actions/runs/1",
            }
        ],
    )
    found = pulls._pull(item)
    assert found is not None
    pull, _cross = found
    [check] = pull.checks
    assert (check.name, check.conclusion) == ("(unnamed check)", "FAILURE")
    # GitHub reports a failed check: the Merge gate reads it as failed, whatever its name.
    assert not pr_actions._merge_ready(pull)


def test_a_commit_status_with_a_hidden_context_still_counts() -> None:
    rollup = [{"__typename": "StatusContext", "context": "⁠", "state": "PENDING"}]
    found = pulls._pull(_pr(7, statusCheckRollup=rollup))
    assert found is not None
    assert [(c.name, c.conclusion) for c in found[0].checks] == [("(unnamed check)", "PENDING")]
    assert not pr_actions._merge_ready(found[0])


def test_an_item_with_no_name_status_or_conclusion_is_still_dropped() -> None:
    rollup = [{"__typename": "CheckRun", "name": "​"}, {"__typename": "CheckRun"}]
    found = pulls._pull(_pr(7, statusCheckRollup=rollup))
    assert found is not None and found[0].checks == ()


def _check_run(conclusion: str | None, minute: int, **fields: Any) -> dict[str, Any]:
    return {
        "__typename": "CheckRun",
        "name": "test",
        "workflowName": "CI",
        "status": "IN_PROGRESS" if conclusion is None else "COMPLETED",
        "conclusion": conclusion or "",
        "startedAt": f"2026-11-20T10:{minute:02}:00Z",
        **fields,
    }


@pytest.mark.parametrize(
    ("rollup", "kept"),
    [
        ([_check_run("CANCELLED", 0), _check_run("SUCCESS", 1)], ["SUCCESS"]),
        ([_check_run("SUCCESS", 1), _check_run("CANCELLED", 0)], ["SUCCESS"]),
        ([_check_run("CANCELLED", 0), _check_run(None, 1)], [None]),
        ([_check_run("CANCELLED", 0), _check_run("CANCELLED", 1)], ["CANCELLED"]),
        ([_check_run("SUCCESS", 0), _check_run("CANCELLED", 1)], ["SUCCESS", "CANCELLED"]),
        ([_check_run("FAILURE", 0), _check_run("SUCCESS", 1)], ["FAILURE", "SUCCESS"]),
        (
            [_check_run("CANCELLED", 0), _check_run("SUCCESS", 1, workflowName="Nightly")],
            ["CANCELLED", "SUCCESS"],
        ),
        (
            [_check_run("CANCELLED", 0), _check_run("SUCCESS", 1, name="lint")],
            ["CANCELLED", "SUCCESS"],
        ),
        (  # no workflow: the two may come from different apps
            [
                _check_run("CANCELLED", 0, workflowName=""),
                _check_run("SUCCESS", 1, workflowName=""),
            ],
            ["CANCELLED", "SUCCESS"],
        ),
    ],
)
def test_a_cancelled_run_counts_until_a_later_run_of_its_workflow_and_name_replaces_it(
    rollup: list[dict[str, Any]], kept: list[str | None]
) -> None:
    found = pulls._pull(_pr(7, reviewDecision=None, statusCheckRollup=rollup))
    assert found is not None
    assert [check.conclusion for check in found[0].checks] == kept
    assert pr_actions._merge_ready(found[0]) is (kept == ["SUCCESS"])


def test_at_most_a_hundred_checks_are_kept(tmp_path: Path) -> None:
    rollup = [{"name": f"check-{index}", "conclusion": "SUCCESS"} for index in range(150)]
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, statusCheckRollup=rollup)]), _out(_pr(7, statusCheckRollup=rollup)))
    assert len(setup.pull().pull.checks) == MAX_CHECKS == 100


def test_an_open_pull_request_with_a_full_list_of_checks_is_read_whole(tmp_path: Path) -> None:
    ok = [{"name": f"ok-{index}", "conclusion": "SUCCESS"} for index in range(100)]
    late = {"name": "late", "conclusion": "FAILURE"}
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, statusCheckRollup=ok)]), _out(_pr(7, statusCheckRollup=[*ok, late])))
    pull = setup.pull().pull
    assert pull.checks[0].name == "late"
    assert not pr_actions._merge_ready(pull)
    assert setup.run.calls[-1]["argv"][1:] == [
        *("pr", "view", "7", "--repo", REPO, "--json", LIST_FIELDS)
    ]


def test_past_the_cap_failed_then_unfinished_checks_are_kept_first(tmp_path: Path) -> None:
    ok = [{"name": f"ok-{index}", "conclusion": "SUCCESS"} for index in range(120)]
    pending = {"name": "late", "status": "IN_PROGRESS"}
    failed = [
        {"name": "red-a", "conclusion": "FAILURE"},
        {"name": "red-b", "conclusion": "TIMED_OUT"},
    ]
    setup = Setup(tmp_path)
    whole = _pr(7, statusCheckRollup=[*ok, pending, *failed])
    setup.answer(_out([whole]), _out(whole))
    kept = setup.pull().pull.checks
    assert len(kept) == MAX_CHECKS
    assert [check.name for check in kept[:3]] == ["red-a", "red-b", "late"]
    assert [check.name for check in kept[3:5]] == ["ok-0", "ok-1"]


def test_a_hundred_failed_checks_cut_to_a_hundred_failed(tmp_path: Path) -> None:
    rollup = [{"name": f"red-{index}", "conclusion": "FAILURE"} for index in range(130)]
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, statusCheckRollup=rollup)]), _out(_pr(7, statusCheckRollup=rollup)))
    assert {check.conclusion for check in setup.pull().pull.checks} == {"FAILURE"}


def test_each_pull_request_field_is_checked(tmp_path: Path) -> None:
    good = _pr(7, updatedAt="2026-11-01T00:00:00Z")
    items = [
        good,
        _pr(20, url="https://gist.github.com/octo/repo/pull/20"),
        _pr(21, url=f"https://github.com/{REPO}/pull/22"),
        _pr(22, url=f"https://github.com/{REPO}/issues/22"),
        _pr(23, url=f"http://github.com/{REPO}/pull/23"),
        _pr(24, url=f"{PULL_URL}/24/files"),
        _pr(25, state="DRAFT"),
        _pr(26, state=["OPEN"]),
        _pr(27, isDraft="false"),
        _pr(28, headRefOid="B" * 40),
        _pr(29, headRefOid="b" * 39),
        _pr(30, title=None),
        {**_pr(31), "number": "31"},
        {**_pr(32), "number": True},
        _pr(0, url=f"{PULL_URL}/0"),
        "not a pull request",
        None,
    ]
    setup = Setup(tmp_path)
    setup.answer(_out(items))
    found = setup.pull()
    assert (found.pull.number, found.others) == (7, ())


def test_a_renamed_or_moved_repository_keeps_its_pull_requests(tmp_path: Path) -> None:
    # The local remote keeps the old name (GitHub redirects it); `gh --repo` answers with the
    # new name's links. The host and the number in the link are still checked.
    moved = "https://github.com/new-owner/new-name/pull"
    item = {
        "number": 7,
        "title": "Fix",
        "url": f"{moved}/7",
        "state": "OPEN",
        "isDraft": False,
        "headRefOid": "0123456789abcdef0123456789abcdef01234567",
        "headRefName": "viki/x",
        "baseRefName": "main",
        "isCrossRepository": False,
    }
    assert pulls._pull(item) is not None
    assert pulls._pull({**item, "url": f"{moved}/8"}) is None
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, url=f"{moved}/7", headRefOid=setup.head)]))
    found = setup.pull()
    assert (found.pull.number, found.pull.url, found.head_matches) == (7, f"{moved}/7", True)
    assert setup.run.calls[0]["argv"][4] == REPO


def test_text_is_bounded_and_loses_control_and_reordering_characters(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out(
            [
                _pr(
                    7,
                    headRefOid=setup.head,
                    title="Fix\x1b[2J it‮\x00" + "t" * 300,
                    reviewDecision="",
                    updatedAt="yesterday",
                    url="https://github.com/Octo/Repo/pull/7",
                )
            ]
        ),
        _talk([_review("one\r\ntwo\x07⁦", author={"login": "re\tviewer"}, state="WEIRD")]),
        _out(
            [
                _line(
                    path="src/\x1bapp.py\n",
                    body="x\x00y",
                    user=None,
                    line=None,
                    html_url="https://github.com/Octo/Repo/pull/7#discussion_r1",
                )
            ]
        ),
    )
    found = setup.pull(comments=True)
    pull = found.pull
    assert pull.title == ("Fix[2J it" + "t" * 300)[:256]
    # GitHub matches an owner's and a repository's name in any letter case.
    assert (pull.review_decision, pull.updated_at, pull.url) == (
        None,
        None,
        "https://github.com/Octo/Repo/pull/7",
    )
    [review] = found.comments.reviews
    assert (review.body, review.author, review.state) == ("one\ntwo", "reviewer", None)
    [line] = found.comments.line_comments
    assert (line.path, line.body, line.author, line.line) == ("src/app.py", "xy", None, 10)


def test_a_conversation_comment_loses_the_wider_hidden_character_set_too(tmp_path: Path) -> None:
    # Same code points as issues.py's own test: zero width space, left-to-right mark, word
    # joiner, BOM, variation selector-16, a tag character pair, a private-use character and a
    # line separator. Built from code points, never raw characters or `\u`/`\U` escapes here.
    hidden = "".join(
        chr(point)
        for point in (0x200B, 0x200E, 0x2060, 0xFEFF, 0xFE0F, 0xE0041, 0xE007F, 0xE000, 0x2028)
    )
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk(comments=[_comment(f"before{hidden}\nafter\ttab{hidden}")]),
        _out([]),
    )
    found = setup.pull(comments=True)
    [comment] = found.comments.comments
    assert comment.body == "before\nafter\ttab"


def test_a_comment_whose_link_is_not_on_its_pull_request_is_dropped(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk(
            comments=[
                _comment("kept"),
                _comment("other pr", number=70),
                _comment("page", url=f"{PULL_URL}/7"),
                _comment("elsewhere", url="https://evil.example/#x"),
                _comment("no link", url=None),
                _comment("space", url=f"{PULL_URL}/7#a b"),
                {**_comment(), "body": ["not text"]},
            ]
        ),
        _out(
            [
                _line("kept"),
                _line("other pr", number=70),
                _line("other repo", html_url="https://github.com/octo/other/pull/7#discussion_r1"),
                _line("no path", path=""),
                "loose",
            ]
        ),
    )
    found = setup.pull(comments=True)
    assert [comment.body for comment in found.comments.comments] == ["kept"]
    assert [line.body for line in found.comments.line_comments] == ["kept"]


def test_a_long_comment_is_cut_with_a_visible_marker(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk(
            comments=[_comment("c" * (MAX_COMMENT_CHARS + 5)), _comment("c" * MAX_COMMENT_CHARS)]
        ),
        _out([_line(path="p" * (MAX_PATH_CHARS + 5))]),
    )
    found = setup.pull(comments=True)
    cut, whole = found.comments.comments
    assert cut.body == "c" * MAX_COMMENT_CHARS + COMMENT_CUT and COMMENT_CUT.strip()
    assert whole.body == "c" * MAX_COMMENT_CHARS
    assert found.comments.line_comments[0].path == "p" * MAX_PATH_CHARS
    assert found.comments.cut


def test_a_review_with_no_text_takes_no_place_among_the_comments(tmp_path: Path) -> None:
    # GitHub lists each single line comment as a review of its own too, with no text.
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk([_review("", state="COMMENTED")] * 150 + [_review("", state="APPROVED")]),
        _out([_line("l")] * 150),
    )
    comments = setup.pull(comments=True).comments
    assert [review.state for review in comments.reviews] == ["APPROVED"]
    assert (len(comments.line_comments), comments.cut) == (150, False)


def test_at_most_two_hundred_comments_in_all(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk([_review("r")] * 150, [_comment("c")] * 100),
        _out([_line("l")] * 100),
    )
    found = setup.pull(comments=True)
    comments = found.comments
    assert (len(comments.reviews), len(comments.line_comments), len(comments.comments)) == (
        150,
        50,
        0,
    )
    assert MAX_COMMENTS == 200 and comments.cut


def test_comment_text_is_bounded_in_all(tmp_path: Path) -> None:
    count = MAX_COMMENTS_TOTAL_CHARS // MAX_COMMENT_CHARS
    setup = Setup(tmp_path)
    setup.answer(
        _out([_pr(7, headRefOid=setup.head)]),
        _talk([_review("r" * MAX_COMMENT_CHARS)] * (count + 2), [_comment("short")]),
        _out([]),
    )
    comments = setup.pull(comments=True).comments
    assert len(comments.reviews) == count and comments.cut
    assert [comment.body for comment in comments.comments] == []


@pytest.mark.parametrize(
    "stdout",
    ["", "not json", "{", json.dumps({"pulls": []}), "[" * 100_000, " " * (MAX_OUTPUT_CHARS + 1)],
    ids=["empty", "text", "cut", "object", "deep", "too-long"],
)
def test_a_status_answer_that_is_not_a_bounded_json_list_is_refused(
    tmp_path: Path, stdout: str
) -> None:
    setup = Setup(tmp_path)
    setup.answer(Done(stdout=stdout))
    _refuses("gh_invalid_output", setup.pull)


@pytest.mark.parametrize(
    ("talk", "lines"),
    [
        ("nope", "[]"),
        (json.dumps([]), "[]"),
        (json.dumps({"reviews": {}, "comments": []}), "[]"),
        (json.dumps({"reviews": []}), "[]"),
        (json.dumps({"reviews": [], "comments": []}), "nope"),
        (json.dumps({"reviews": [], "comments": []}), json.dumps({"message": "x"})),
        (json.dumps({"reviews": [], "comments": []}), "[][1"),
    ],
)
def test_a_comments_answer_gh_did_not_shape_is_refused(
    tmp_path: Path, talk: str, lines: str
) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefOid=setup.head)]), Done(stdout=talk), Done(stdout=lines))
    _refuses("gh_invalid_output", setup.pull, comments=True)


def test_without_gh_nothing_runs(tmp_path: Path) -> None:
    setup = Setup(tmp_path, gh=False)
    _refuses("gh_missing", setup.pull)
    assert setup.run.calls == []


@pytest.mark.parametrize("failing", [0, 1, 2])
def test_exit_4_on_any_run_is_signed_out_without_a_retry(tmp_path: Path, failing: int) -> None:
    setup = Setup(tmp_path)
    answers = [_out([_pr(7, headRefOid=setup.head)]), _talk(), _out([])]
    answers[failing] = Done(returncode=4, stdout="", stderr=STDERR)
    setup.answer(*answers[: failing + 1])
    _refuses("gh_signed_out", setup.pull, comments=True)
    assert len(setup.run.calls) == failing + 1
    assert all("auth" not in call["argv"] for call in setup.run.calls)


@pytest.mark.parametrize("returncode", [1, 2, -9])
def test_any_other_failure_is_gh_failed_and_logs_its_exit_code_alone(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, returncode: int
) -> None:
    setup = Setup(tmp_path)
    setup.answer(Done(returncode=returncode, stdout="", stderr=STDERR))
    with caplog.at_level(logging.DEBUG):
        _refuses("gh_failed", setup.pull)
    assert len(setup.run.calls) == 1
    assert caplog.records
    assert all(STDERR not in r.getMessage() and TOKEN not in r.getMessage() for r in caplog.records)


def test_a_timeout_is_gh_timeout_without_a_retry(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.run.raises = winproc.subprocess.TimeoutExpired(["gh"], GH_TIMEOUT_S)
    _refuses("gh_timeout", setup.pull)
    assert len(setup.run.calls) == 1


@pytest.mark.parametrize(
    "remote",
    [
        None,
        "https://gitlab.com/octo/repo.git",
        f"git{AT}bitbucket.org:octo/repo.git",
        "https://github.com/octo",
    ],
)
def test_a_folder_whose_remote_is_not_github_is_not_github(
    tmp_path: Path, remote: str | None
) -> None:
    setup = Setup(tmp_path, remote=remote)
    _refuses("not_github", setup.pull)
    assert setup.run.calls == []


def test_a_detached_head_is_not_github(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    _git(setup.rig.root, "switch", "-q", "--detach")
    _refuses("not_github", setup.pull, comments=True)
    assert setup.run.calls == []


def test_the_branch_remote_decides_the_repository(tmp_path: Path) -> None:
    """The issue reader's `github_repo`, on the remote the branch pushes to."""
    setup = Setup(tmp_path)
    _git(setup.rig.root, "remote", "add", "upstream", f"git{AT}github.com:Upstream-Org/repo.git")
    _git(setup.rig.root, "config", "branch.main.remote", "upstream")
    setup.pull()
    assert setup.run.calls[0]["argv"][4] == "Upstream-Org/repo"


def test_an_untrusted_or_unknown_folder_runs_nothing(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), trust=False, git=True)
    _git(rig.root, "remote", "add", "origin", REMOTE)
    run = FakeRuns()
    cli = GhCli(rig.store, rig.git, environ={"PATH": str(_gh(tmp_path).parent)}, run=run)
    reader = PullReader(cli)
    _refuses("trust_required", reader.pull, rig.workspace_id, None)
    _refuses("unknown_workspace", reader.pull, ALPHA, None, comments=True)
    assert run.calls == []


def test_a_worktree_reads_its_own_branch_in_its_own_folder(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    path = tmp_path / "worktree"
    _git(setup.rig.root, "worktree", "add", "-q", "-b", "feature/x", str(path))
    setup.rig.store.insert_worktree(
        {
            "worktree_id": ALPHA,
            "workspace_id": setup.rig.workspace_id,
            "path": str(path),
            "branch": "feature/x",
            "base_oid": setup.head,
            "state": "creating",
            "created_at": "2026-11-20T00:00:00.000Z",
            "updated_at": "2026-11-20T00:00:00.000Z",
        },
        limit=32,
    )
    setup.rig.store.update_worktree_state(ALPHA, "creating", "ready", "2026-11-20T00:00:00.000Z")
    setup.answer(_out([_pr(7, headRefName="feature/x", headRefOid=setup.head)]))
    found = setup.pull(worktree=ALPHA)
    [call] = setup.run.calls
    assert Path(os.path.realpath(call["cwd"])) == Path(os.path.realpath(path))
    assert call["argv"][5:7] == ["--head", "feature/x"]
    assert (found.pull.number, found.head_matches) == (7, True)


def test_a_pull_read_waits_for_a_slot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefOid=setup.head)]))
    held = ExitStack()
    held.enter_context(setup.cli.slot())
    held.enter_context(setup.cli.slot())
    slot = setup.cli.slot
    waits: list[float] = []

    def slot_after_a_wait(wait: float = 0.0) -> Any:
        waits.append(wait)
        if wait > 0:
            held.close()  # the other uses finish while this read waits
        return slot(wait)

    monkeypatch.setattr(setup.cli, "slot", slot_after_a_wait)
    try:
        assert setup.pull().pull.number == 7
    finally:
        held.close()
    assert waits == [READ_WAIT_S]


def test_issue_and_pull_request_reads_share_one_run_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("viki_agent.code.issues.READ_WAIT_S", 0.0)
    monkeypatch.setattr("viki_agent.code.pulls.READ_WAIT_S", 0.0)
    setup = Setup(tmp_path)
    issues = IssueReader(setup.rig.store, setup.rig.git, environ=setup.environ, run=setup.run)
    pulls = PullReader(issues.gh)
    setup.run.gate = threading.Event()
    workers = [
        threading.Thread(target=issues.open_issues, args=(setup.rig.workspace_id, None)),
        threading.Thread(target=pulls.pull, args=(setup.rig.workspace_id, None)),
    ]
    assert len(workers) == MAX_GH_RUNS
    for worker in workers:
        worker.start()
    try:
        for _ in workers:
            assert setup.run.entered.acquire(timeout=HANG_GUARD_S)
        _refuses("overloaded", pulls.pull, setup.rig.workspace_id, None)
        _refuses("overloaded", issues.issue, setup.rig.workspace_id, None, 1)
    finally:
        setup.run.gate.set()
        for worker in workers:
            worker.join(HANG_GUARD_S)
    assert len(setup.run.calls) == MAX_GH_RUNS


def test_a_read_holds_its_one_slot_through_all_its_runs(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefOid=setup.head)]), _talk(), _out([]))
    seen: list[str] = []

    def during(_argv: list[str]) -> None:
        # Another read takes the other slot: while this read's runs go on, none is left.
        with setup.cli.slot():
            try:
                with setup.cli.slot():
                    seen.append("free")
            except CodeError as error:
                seen.append(error.code)

    setup.run.during = during
    setup.pull(comments=True)
    assert seen == ["overloaded"] * 3
    with setup.cli.slot(), setup.cli.slot():
        pass


def _app(reader: PullReader) -> Starlette:
    return Starlette(
        routes=pull_routes(
            reader,
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({ORIGIN}),
        )
    )


def _refused(response: Any, status: int, code: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    error = response.json()["error"]
    assert set(response.json()) == {"error"} and set(error) == {"code", "message"}
    assert error["code"] == code and error["message"] and error["message"].isascii()
    for secret in (TOKEN, STDERR, "octo-account"):
        assert secret not in response.text
    return error


def test_the_route_answers_the_status_and_with_comments_the_comments(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    check = {
        "__typename": "CheckRun",
        "name": "build",
        "status": "COMPLETED",
        "conclusion": "SUCCESS",
    }
    status = _out([_pr(7, headRefOid=setup.head, statusCheckRollup=[check]), _pr(9)])
    setup.answer(status)
    url = f"/api/v2/code/{setup.rig.workspace_id}/pull"
    with TestClient(_app(setup.reader)) as client:
        plain = client.get(url, headers=AUTH)
        setup.answer(status, _talk([_review()]), _out([]))
        talked = client.get(f"{url}?comments=1", headers=AUTH)
    pull = {
        "number": 7,
        "title": "Pull 7",
        "url": f"{PULL_URL}/7",
        "state": "OPEN",
        "is_draft": False,
        "review_decision": "REVIEW_REQUIRED",
        "head_ref_name": "main",
        "head_ref_oid": setup.head,
        "updated_at": "2026-11-20T10:00:00Z",
        "checks": [
            {
                "name": "build",
                "kind": "check_run",
                "status": "COMPLETED",
                "conclusion": "SUCCESS",
                "link": None,
            }
        ],
        "mergeable": "MERGEABLE",
        "merge_state": "CLEAN",
        "base_ref_name": "main",
    }
    assert all(r.headers["cache-control"] == "no-store" for r in (plain, talked))
    assert (plain.status_code, plain.json()) == (
        200,
        {"pull": pull, "others": [9], "head_matches": True},
    )
    assert (talked.status_code, talked.json()) == (
        200,
        {
            "pull": pull,
            "others": [9],
            "head_matches": True,
            "reviews": [
                {
                    "author": "reviewer",
                    "state": "CHANGES_REQUESTED",
                    "body": "Looks close.",
                    "submitted_at": "2026-11-21T09:00:00Z",
                }
            ],
            "comments": [],
            "line_comments": [],
            "cut": False,
        },
    )
    assert len(setup.run.calls) == 4


def test_the_route_answers_null_without_a_pull_request(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    with TestClient(_app(setup.reader)) as client:
        response = client.get(f"/api/v2/code/{setup.rig.workspace_id}/pull", headers=AUTH)
    assert (response.status_code, response.json()) == (
        200,
        {"pull": None, "others": [], "head_matches": False},
    )


@pytest.mark.parametrize(
    "query",
    [
        "?other=1",
        "?comments=0",
        "?comments=",
        "?comments",
        "?comments=true",
        "?comments=1&comments=1",
        "?worktree=not-a-uuid",
        f"?worktree={ALPHA.upper()}",
    ],
)
def test_the_route_refuses_a_bad_query_before_any_run(tmp_path: Path, query: str) -> None:
    setup = Setup(tmp_path)
    with TestClient(_app(setup.reader)) as client:
        response = client.get(f"/api/v2/code/{setup.rig.workspace_id}/pull{query}", headers=AUTH)
    _refused(response, 400, "invalid_query")
    assert setup.run.calls == []


def test_the_route_admits_as_the_review_route_does(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    url = f"/api/v2/code/{setup.rig.workspace_id}/pull"
    with TestClient(_app(setup.reader)) as client:
        _refused(client.get(url), 401, "unauthorized")
        _refused(
            client.get(url, headers={**AUTH, "Authorization": "Bearer wrong"}), 401, "unauthorized"
        )
        _refused(
            client.get(url, headers={**AUTH, "Origin": "https://evil.example"}),
            403,
            "forbidden_origin",
        )
        _refused(client.get("/api/v2/code/not-an-id/pull", headers=AUTH), 404, "unknown_workspace")
        _refused(client.get(f"/api/v2/code/{ALPHA}/pull", headers=AUTH), 404, "unknown_workspace")
        _refused(client.get(f"{url}?worktree={ALPHA}", headers=AUTH), 404, "unknown_worktree")
        assert client.post(url, headers=AUTH).status_code == 405
        # No Origin at all is the app's own window, as on the review route.
        assert client.get(url, headers={"Authorization": "Bearer secret"}).status_code == 200
    assert len(setup.run.calls) == 1


@pytest.mark.parametrize(
    ("done", "raises", "status", "code"),
    [
        (Done(returncode=4, stderr=STDERR), None, 409, "gh_signed_out"),
        (Done(returncode=1, stderr=STDERR), None, 503, "gh_failed"),
        (Done(stdout="nope"), None, 503, "gh_invalid_output"),
        (None, winproc.subprocess.TimeoutExpired(["gh"], 1.0), 503, "gh_timeout"),
    ],
)
def test_the_route_answers_each_refusal_with_a_fixed_message(
    tmp_path: Path, done: Done | None, raises: BaseException | None, status: int, code: str
) -> None:
    setup = Setup(tmp_path)
    if done is not None:
        setup.answer(done)
    setup.run.raises = raises
    with TestClient(_app(setup.reader)) as client:
        url = f"/api/v2/code/{setup.rig.workspace_id}/pull?comments=1"
        error = _refused(client.get(url, headers=AUTH), status, code)
    assert error["message"] == MESSAGES[code]


def test_the_route_s_gh_failed_names_the_pull_request() -> None:
    assert MESSAGES["gh_failed"] == "The GitHub CLI (gh) couldn't read the pull request."


def test_the_route_names_gh_missing_and_not_github(tmp_path: Path) -> None:
    missing = Setup(tmp_path / "missing", gh=False)
    other = Setup(tmp_path / "other", remote="https://gitlab.com/octo/repo.git")
    with TestClient(_app(missing.reader)) as client:
        url = f"/api/v2/code/{missing.rig.workspace_id}/pull"
        assert "gh" in _refused(client.get(url, headers=AUTH), 409, "gh_missing")["message"]
    with TestClient(_app(other.reader)) as client:
        url = f"/api/v2/code/{other.rig.workspace_id}/pull"
        assert "github.com" in _refused(client.get(url, headers=AUTH), 409, "not_github")["message"]


async def test_a_third_read_in_flight_gets_429(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("viki_agent.code.pulls.READ_WAIT_S", 0.0)
    setup = Setup(tmp_path)
    setup.run.gate = threading.Event()
    url = f"/api/v2/code/{setup.rig.workspace_id}/pull"
    transport = httpx.ASGITransport(app=_app(setup.reader))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        calls = [asyncio.create_task(client.get(url, headers=AUTH)) for _ in range(MAX_GH_RUNS)]
        try:
            for _ in calls:
                assert await asyncio.to_thread(setup.run.entered.acquire, timeout=HANG_GUARD_S)
            _refused(await client.get(f"{url}?comments=1", headers=AUTH), 429, "overloaded")
        finally:
            setup.run.gate.set()
        assert [r.status_code for r in await asyncio.gather(*calls)] == [200] * MAX_GH_RUNS
    assert len(setup.run.calls) == MAX_GH_RUNS


def test_gh_cli_hands_out_its_store_and_git(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    assert setup.cli.store is setup.rig.store
    assert setup.cli.git is setup.rig.git


def test_status_of_a_target_holds_no_slot_and_reads_what_a_pull_read_does(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("viki_agent.code.pulls.READ_WAIT_S", 0.0)
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefOid=setup.head)]))
    target = setup.cli.target(setup.rig.workspace_id, None)
    with setup.cli.slot(), setup.cli.slot():
        found: Any = setup.reader.status_of(target)
    assert (found.pull.number, found.head_matches, found.comments) == (7, True, None)
    assert [call["argv"][1:4] for call in setup.run.calls] == [["pr", "list", "--repo"]]
    # `pull` keeps its own slot: with none free it still refuses.
    with setup.cli.slot(), setup.cli.slot():
        _refuses("overloaded", setup.pull)
    assert setup.pull() == found


def test_status_of_a_target_can_read_the_comments_too(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.answer(_out([_pr(7, headRefOid=setup.head)]), _talk([_review()]), _out([]))
    target = setup.cli.target(setup.rig.workspace_id, None)
    found: Any = setup.reader.status_of(target, comments=True)
    assert [review.body for review in found.comments.reviews] == ["Looks close."]


def _listing(*items: Any) -> Done:
    return _out(list(items))


def test_a_project_read_lists_every_row_with_one_for_each_ref_and_one_pr_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    setup = Setup(tmp_path)
    old = setup.add_worktree("feat/old", stamp="2026-11-01T00:00:00.000Z")
    new = setup.add_worktree("feat/new", stamp="2026-11-03T00:00:00.000Z")
    mid = setup.add_worktree("feat/mid", stamp="2026-11-02T00:00:00.000Z")
    setup.answer(
        _listing(
            _pr(7, headRefName="feat/new", headRefOid=setup.head),
            _pr(8, headRefName="feat/mid", headRefOid="c" * 40),
            _pr(9, headRefName="elsewhere", headRefOid=setup.head),
        )
    )
    asked = setup.spy_git(monkeypatch)
    rows = setup.project()
    [call] = setup.run.calls
    assert call["argv"] == [
        str(setup.program),
        *("pr", "list", "--repo", REPO, "--state", "all", "--limit", "30"),
        *("--json", LIST_FIELDS),
    ]
    assert PROJECT_LIMIT == 30  # GitHub fails a larger page of a busy repository
    assert (call["cwd"], call["timeout"]) == (setup.rig.root, GH_TIMEOUT_S)
    env = call["env"]
    assert (env["GH_PROMPT_DISABLED"], env["GH_NO_UPDATE_NOTIFIER"], env["NO_COLOR"]) == (
        "1",
        "1",
        "1",
    )
    assert "VIKI_AGENT_KEY" not in env
    refs = [args for args in asked if args[0] == "for-each-ref"]
    assert refs == [("for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads/")]
    # The newest row first, each with the answer a single read of its branch would give.
    assert [row.worktree_id for row in rows] == [new, mid, old]
    assert [row.error for row in rows] == [None, None, None]
    new_row, mid_row, old_row = (row.status for row in rows)
    assert (new_row.pull.number, new_row.head_matches, new_row.comments) == (7, True, None)
    assert (mid_row.pull.number, mid_row.head_matches) == (8, False)
    assert (old_row.pull, old_row.others, old_row.head_matches) == (None, (), False)
    assert new_row.pull.mergeable == "MERGEABLE" and new_row.pull.base_ref_name == "main"


def test_a_row_s_head_is_its_branch_s_commit_in_the_folder(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    _git(setup.rig.root, "switch", "-q", "-c", "feat/moved")
    (setup.rig.root / "c.txt").write_text("c\n", encoding="utf-8")
    _git(setup.rig.root, "add", "c.txt")
    _git(setup.rig.root, "commit", "-q", "-m", "second")
    moved = _git(setup.rig.root, "rev-parse", "HEAD").strip()
    setup.add_worktree("feat/moved", make_branch=False)
    setup.answer(
        _listing(
            _pr(7, headRefName="feat/a", headRefOid=setup.head),
            _pr(8, headRefName="feat/moved", headRefOid=moved),
        )
    )
    matches = {row.status.pull.number: row.status.head_matches for row in setup.project()}
    assert matches == {7: True, 8: True}


def test_each_row_picks_its_pull_request_as_a_single_read_does(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    setup.answer(
        _listing(
            _pr(9, headRefName="feat/a", updatedAt="2026-11-25T00:00:00Z"),
            _pr(5, state="MERGED", headRefName="feat/a", headRefOid=setup.head),
            _pr(6, headRefName="feat/a", isCrossRepository=True),
            _pr(30, headRefName="feat/a", url="https://gist.github.com/octo/repo/pull/30"),
            _pr(31, headRefName="feat/a", state="DRAFT"),
        )
    )
    [row] = setup.project()
    assert (row.status.pull.number, row.status.head_matches, row.status.others) == (5, True, (9,))


def test_a_project_without_ready_rows_reads_nothing_more(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a", state="creating")
    asked = setup.spy_git(monkeypatch)
    assert setup.project() == ()
    assert setup.run.calls == []
    assert not any(args[0] == "for-each-ref" for args in asked)


def test_only_this_folder_s_ready_rows_are_read(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    other = trusted(setup.rig.workspaces, _repo(tmp_path / "other-code"))
    ready = setup.add_worktree("feat/a")
    setup.add_worktree("feat/b", state="creating")
    setup.add_worktree("feat/c", workspace_id=other)
    rows = setup.project()
    assert [row.worktree_id for row in rows] == [ready]


def test_no_more_than_the_row_limit_is_read_newest_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pulls, "MAX_ROWS", 2)
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a", stamp="2026-11-01T00:00:00.000Z")
    newest = setup.add_worktree("feat/b", stamp="2026-11-03T00:00:00.000Z")
    second = setup.add_worktree("feat/c", stamp="2026-11-02T00:00:00.000Z")
    assert [row.worktree_id for row in setup.project()] == [newest, second]


def test_each_row_that_cannot_be_read_answers_its_own_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    setup = Setup(tmp_path)
    _git(setup.rig.root, "remote", "add", "gl", "https://gitlab.com/octo/repo.git")
    _git(setup.rig.root, "config", "branch.feat/gitlab.remote", "gl")
    _git(setup.rig.root, "config", "branch.feat/broken.remote", "unread")
    good = setup.add_worktree("feat/good", stamp="2026-11-05T00:00:00.000Z")
    gone = setup.add_worktree("feat/gone", stamp="2026-11-04T00:00:00.000Z", make_branch=False)
    gitlab = setup.add_worktree("feat/gitlab", stamp="2026-11-03T00:00:00.000Z")
    broken = setup.add_worktree("feat/broken", stamp="2026-11-02T00:00:00.000Z")
    answer = setup.rig.git.answer

    def failing(root: Path, *args: str) -> str | None:
        if args == ("remote", "get-url", "--all", "unread"):
            raise CodeError("git_unavailable")
        return answer(root, *args)

    monkeypatch.setattr(setup.rig.git, "answer", failing)
    setup.answer(_listing(_pr(7, headRefName="feat/good", headRefOid=setup.head)))
    rows = setup.project()
    assert [(row.worktree_id, row.error) for row in rows] == [
        (good, None),
        (gone, "branch_missing"),
        (gitlab, "not_github"),
        (broken, "git_failed"),
    ]
    assert [row.status is None for row in rows] == [False, True, True, True]
    assert len(setup.run.calls) == 1


def test_rows_none_of_which_is_on_github_run_no_gh(tmp_path: Path) -> None:
    setup = Setup(tmp_path, remote="https://gitlab.com/octo/repo.git", gh=False)
    setup.add_worktree("feat/a")
    [row] = setup.project()
    assert (row.status, row.error) == (None, "not_github")
    assert setup.run.calls == []


def test_a_full_page_asks_about_each_row_it_does_not_show_on_its_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = [1000.0]
    monkeypatch.setattr(pulls.time, "monotonic", lambda: now[0])
    setup = Setup(tmp_path)
    shown = setup.add_worktree("feat/a", stamp="2026-11-02T00:00:00.000Z")
    old = setup.add_worktree("feat/b", stamp="2026-11-01T00:00:00.000Z")
    new = setup.add_worktree("feat/c", stamp="2026-10-31T00:00:00.000Z")
    items = [_pr(n, headRefName=f"other-{n}") for n in range(200, 200 + PROJECT_LIMIT - 2)]
    items += [_pr(7, headRefName="feat/a", headRefOid=setup.head), "not a pull request"]
    assert len(items) == PROJECT_LIMIT
    merged = _pr(3, headRefName="feat/b", headRefOid=setup.head, state="MERGED")
    setup.answer(_listing(*items), _listing(merged), _listing())
    rows = setup.project()
    assert [(row.worktree_id, row.error) for row in rows] == [
        (shown, None),
        (old, None),
        (new, None),
    ]
    assert [row.status.pull and row.status.pull.number for row in rows] == [7, 3, None]
    asked = [call["argv"][call["argv"].index("--head") + 1] for call in setup.run.calls[1:]]
    assert asked == ["feat/b", "feat/c"]
    # A new pull request is on the full page, so both answers hold for an hour with no run.
    setup.answer(_listing(*items))
    before = len(setup.run.calls)
    assert [row.status.pull and row.status.pull.number for row in setup.project()] == [7, 3, None]
    assert len(setup.run.calls) == before + 1
    now[0] += pulls.BRANCH_KEPT_S
    late = _pr(4, headRefName="feat/c", headRefOid=setup.head)
    setup.answer(_listing(*items), _listing(merged), _listing(late))
    assert setup.project()[2].status.pull.number == 4
    # One short of a full page lists everything: no match is then a plain "no pull request".
    setup.answer(_listing(*items[1:]))
    rows = setup.project()
    assert [row.error for row in rows] == [None, None, None]
    assert rows[1].status.pull is None


def test_a_read_asks_about_few_branches_and_the_next_read_about_the_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pulls, "PROJECT_BRANCHES", 1)
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a", stamp="2026-11-02T00:00:00.000Z")
    setup.add_worktree("feat/b", stamp="2026-11-01T00:00:00.000Z")
    page = _listing(*[_pr(n, headRefName=f"other-{n}") for n in range(1, PROJECT_LIMIT + 1)])
    setup.answer(page, _listing())
    assert [row.error for row in setup.project()] == [None, "not_listed"]
    setup.answer(page, _listing())
    assert [row.error for row in setup.project()] == [None, None]


def test_an_open_pull_request_does_not_keep_the_other_branches_waiting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pulls, "PROJECT_BRANCHES", 1)
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a", stamp="2026-11-02T00:00:00.000Z")
    setup.add_worktree("feat/b", stamp="2026-11-01T00:00:00.000Z")
    page = _listing(*[_pr(n, headRefName=f"other-{n}") for n in range(1, PROJECT_LIMIT + 1)])
    seen = []
    for branch, number in (("feat/a", 201), ("feat/b", 202), ("feat/a", 201)):
        before = len(setup.run.calls)
        setup.answer(page, _listing(_pr(number, headRefName=branch, headRefOid=setup.head)))
        rows = setup.project()
        argv = setup.run.calls[before + 1]["argv"]
        assert argv[argv.index("--head") + 1] == branch
        seen.append([row.status.pull.number if row.status else row.error for row in rows])
    assert seen == [[201, "not_listed"], [201, 202], [201, 202]]


def test_at_most_two_repositories_are_listed_one_run_each(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.add_remote("two", "octo/other", "feat/b")
    setup.add_remote("three", "octo/third", "feat/c")
    setup.add_remote("dup", "Octo/Repo", "feat/d")
    a = setup.add_worktree("feat/a", stamp="2026-11-04T00:00:00.000Z")
    b = setup.add_worktree("feat/b", stamp="2026-11-03T00:00:00.000Z")
    c = setup.add_worktree("feat/c", stamp="2026-11-02T00:00:00.000Z")
    d = setup.add_worktree("feat/d", stamp="2026-11-01T00:00:00.000Z")
    other = "https://github.com/octo/other/pull/9"
    setup.answer(
        _listing(_pr(7, headRefName="feat/a", headRefOid=setup.head)),
        _listing(_pr(9, headRefName="feat/b", headRefOid=setup.head, url=other)),
    )
    rows = setup.project()
    assert [call["argv"][4] for call in setup.run.calls] == [REPO, "octo/other"]
    assert [(row.worktree_id, row.error) for row in rows] == [
        (a, None),
        (b, None),
        (c, "not_listed"),
        (d, None),
    ]
    assert rows[0].status.pull.number == 7 and rows[1].status.pull.number == 9
    # Another spelling of the first repository is the same repository: its rows share the list.
    assert rows[3].status.pull is None


def test_a_project_read_holds_one_slot_through_all_its_runs(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.add_remote("two", "octo/other", "feat/b")
    setup.add_worktree("feat/a", stamp="2026-11-02T00:00:00.000Z")
    setup.add_worktree("feat/b", stamp="2026-11-01T00:00:00.000Z")
    seen: list[str] = []

    def during(_argv: list[str]) -> None:
        with setup.cli.slot():
            try:
                with setup.cli.slot():
                    seen.append("free")
            except CodeError as error:
                seen.append(error.code)

    setup.run.during = during
    setup.project()
    assert seen == ["overloaded"] * 2
    with setup.cli.slot(), setup.cli.slot():
        pass


def test_a_project_read_waits_for_a_slot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    held = ExitStack()
    held.enter_context(setup.cli.slot())
    held.enter_context(setup.cli.slot())
    slot = setup.cli.slot
    waits: list[float] = []

    def slot_after_a_wait(wait: float = 0.0) -> Any:
        waits.append(wait)
        if wait > 0:
            held.close()  # the other uses finish while this read waits
        return slot(wait)

    monkeypatch.setattr(setup.cli, "slot", slot_after_a_wait)
    try:
        [row] = setup.project()
    finally:
        held.close()
    assert waits == [GH_TIMEOUT_S] and row.error is None and len(setup.run.calls) == 1


def test_a_project_read_that_finds_no_slot_in_time_is_overloaded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pulls, "GH_TIMEOUT_S", 0.05)
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    with setup.cli.slot(), setup.cli.slot():
        _refuses("overloaded", setup.project)
    assert setup.run.calls == []


def test_a_project_read_with_no_wait_is_overloaded_at_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Decision's sight reads with `wait=0.0`: while the window's and the Bots' reads hold both
    slots it asks for one without waiting, is `overloaded` and runs no `gh`."""
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    slot = setup.cli.slot
    waits: list[float] = []

    def recorded_slot(wait: float = 0.0) -> Any:
        waits.append(wait)
        return slot(wait)

    monkeypatch.setattr(setup.cli, "slot", recorded_slot)
    with slot(), slot():
        _refuses("overloaded", setup.reader.project, setup.rig.workspace_id, wait=0.0)
    assert (waits, setup.run.calls) == ([0.0], [])


def test_a_project_read_checks_trust_before_any_git_or_gh_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), trust=False, git=True)
    run = FakeRuns()
    cli = GhCli(rig.store, rig.git, environ={"PATH": str(_gh(tmp_path).parent)}, run=run)
    reader = PullReader(cli)
    started = _no_git_process(monkeypatch)
    _refuses("trust_required", reader.project, rig.workspace_id)
    _refuses("unknown_workspace", reader.project, ALPHA)
    assert (started, run.calls) == ([], [])


@pytest.mark.parametrize(
    ("done", "raises", "code"),
    [
        (Done(returncode=4, stderr=STDERR), None, "gh_signed_out"),
        (Done(stdout="nope"), None, "gh_invalid_output"),
        (Done(stdout=json.dumps({"pulls": []})), None, "gh_invalid_output"),
        (None, winproc.subprocess.TimeoutExpired(["gh"], 1.0), "gh_timeout"),
    ],
)
def test_a_gh_failure_refuses_the_whole_project_read(
    tmp_path: Path, done: Done | None, raises: BaseException | None, code: str
) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    if done is not None:
        setup.answer(done)
    setup.run.raises = raises
    _refuses(code, setup.project)
    assert len(setup.run.calls) == 1


def test_a_list_github_does_not_finish_leaves_each_branch_to_be_asked_on_its_own(
    tmp_path: Path,
) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    failed = Done(returncode=1, stderr=STDERR)
    setup.answer(failed, _listing())
    assert setup.project()[0].status.pull is None
    # No list names a new pull request, so an answer from the last read does not stand.
    setup.answer(failed, _listing(_pr(7, headRefName="feat/a", headRefOid=setup.head)))
    assert setup.project()[0].status.pull.number == 7
    setup.answer(failed, failed)
    _refuses("gh_failed", setup.project)


def test_a_row_whose_checks_the_list_may_have_cut_is_judged_by_all_of_them(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    ok = [{"name": f"ok-{index}", "conclusion": "SUCCESS"} for index in range(100)]
    mine = {"headRefName": "feat/a", "headRefOid": setup.head}
    late = {"name": "late", "conclusion": "FAILURE"}
    page = _listing(_pr(7, statusCheckRollup=ok, **mine))
    setup.answer(page, page, _out(_pr(7, statusCheckRollup=[*ok, late], **mine)))
    assert setup.project()[0].status.pull.checks[0].name == "late"
    assert [call["argv"][2] for call in setup.run.calls] == ["list", "list", "view"]


def test_without_gh_a_project_read_with_github_rows_is_gh_missing(tmp_path: Path) -> None:
    setup = Setup(tmp_path, gh=False)
    setup.add_worktree("feat/a")
    _refuses("gh_missing", setup.project)
    assert setup.run.calls == []


def _wire_pull(number: int, oid: str, **fields: Any) -> dict[str, Any]:
    return {
        "number": number,
        "title": f"Pull {number}",
        "url": f"{PULL_URL}/{number}",
        "state": "OPEN",
        "is_draft": False,
        "review_decision": "REVIEW_REQUIRED",
        "head_ref_name": "feat/a",
        "head_ref_oid": oid,
        "updated_at": "2026-11-20T10:00:00Z",
        "checks": [],
        "mergeable": "MERGEABLE",
        "merge_state": "CLEAN",
        "base_ref_name": "main",
        **fields,
    }


def test_project_answer_is_the_wire_shape() -> None:
    status = PullStatus(pull=None, others=(), head_matches=False, comments=None)
    rows = (ProjectRow("w1", status, None), ProjectRow("w2", None, "not_listed"))
    assert project_answer("ws", rows) == {
        "workspace_id": "ws",
        "worktrees": [
            {"worktree_id": "w1", "pull": None, "others": [], "head_matches": False},
            {"worktree_id": "w2", "error": "not_listed"},
        ],
    }


def test_the_project_route_answers_every_row(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    a = setup.add_worktree("feat/a", stamp="2026-11-03T00:00:00.000Z")
    b = setup.add_worktree("feat/b", stamp="2026-11-02T00:00:00.000Z")
    c = setup.add_worktree("feat/c", stamp="2026-11-01T00:00:00.000Z", make_branch=False)
    setup.answer(
        _listing(
            _pr(7, headRefName="feat/a", headRefOid=setup.head),
            _pr(8, headRefName="feat/a", headRefOid="d" * 40),
        )
    )
    url = f"/api/v2/code/{setup.rig.workspace_id}/pulls"
    with TestClient(_app(setup.reader)) as client:
        response = client.get(url, headers=AUTH)
    assert response.headers["cache-control"] == "no-store"
    assert (response.status_code, response.json()) == (
        200,
        {
            "workspace_id": setup.rig.workspace_id,
            "worktrees": [
                {
                    "worktree_id": a,
                    "pull": _wire_pull(7, setup.head),
                    "others": [8],
                    "head_matches": True,
                },
                {"worktree_id": b, "pull": None, "others": [], "head_matches": False},
                {"worktree_id": c, "error": "branch_missing"},
            ],
        },
    )
    assert len(setup.run.calls) == 1


def test_the_project_route_admits_as_the_pull_route_does(tmp_path: Path) -> None:
    setup = Setup(tmp_path)
    url = f"/api/v2/code/{setup.rig.workspace_id}/pulls"
    with TestClient(_app(setup.reader)) as client:
        _refused(client.get(url), 401, "unauthorized")
        _refused(
            client.get(url, headers={**AUTH, "Authorization": "Bearer wrong"}), 401, "unauthorized"
        )
        _refused(
            client.get(url, headers={**AUTH, "Origin": "https://evil.example"}),
            403,
            "forbidden_origin",
        )
        _refused(client.get("/api/v2/code/not-an-id/pulls", headers=AUTH), 404, "unknown_workspace")
        _refused(client.get(f"/api/v2/code/{ALPHA}/pulls", headers=AUTH), 404, "unknown_workspace")
        assert client.post(url, headers=AUTH).status_code == 405
        assert client.get(url, headers={"Authorization": "Bearer secret"}).status_code == 200
    assert setup.run.calls == []


@pytest.mark.parametrize(
    "query", ["?worktree=" + ALPHA, "?comments=1", "?other=1", "?a", "?worktree=not-a-uuid"]
)
def test_the_project_route_takes_no_query(tmp_path: Path, query: str) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    with TestClient(_app(setup.reader)) as client:
        response = client.get(f"/api/v2/code/{setup.rig.workspace_id}/pulls{query}", headers=AUTH)
    _refused(response, 400, "invalid_query")
    assert setup.run.calls == []


def test_the_project_route_refuses_an_untrusted_folder_before_any_run(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), trust=False, git=True)
    run = FakeRuns()
    cli = GhCli(rig.store, rig.git, environ={"PATH": str(_gh(tmp_path).parent)}, run=run)
    with TestClient(_app(PullReader(cli))) as client:
        response = client.get(f"/api/v2/code/{rig.workspace_id}/pulls", headers=AUTH)
    _refused(response, 409, "trust_required")
    assert run.calls == []


@pytest.mark.parametrize(
    ("done", "raises", "status", "code"),
    [
        (Done(returncode=4, stderr=STDERR), None, 409, "gh_signed_out"),
        (Done(returncode=1, stderr=STDERR), None, 503, "gh_failed"),
        (Done(stdout="nope"), None, 503, "gh_invalid_output"),
        (None, winproc.subprocess.TimeoutExpired(["gh"], 1.0), 503, "gh_timeout"),
    ],
)
def test_the_project_route_answers_each_refusal_with_a_fixed_message(
    tmp_path: Path, done: Done | None, raises: BaseException | None, status: int, code: str
) -> None:
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    if done is not None:
        setup.answer(done)
    setup.run.raises = raises
    with TestClient(_app(setup.reader)) as client:
        url = f"/api/v2/code/{setup.rig.workspace_id}/pulls"
        error = _refused(client.get(url, headers=AUTH), status, code)
    assert error["message"] == MESSAGES[code]


def test_the_project_route_names_gh_missing(tmp_path: Path) -> None:
    setup = Setup(tmp_path, gh=False)
    setup.add_worktree("feat/a")
    with TestClient(_app(setup.reader)) as client:
        url = f"/api/v2/code/{setup.rig.workspace_id}/pulls"
        assert "gh" in _refused(client.get(url, headers=AUTH), 409, "gh_missing")["message"]


def test_the_project_route_without_a_free_slot_is_429(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pulls, "GH_TIMEOUT_S", 0.05)
    setup = Setup(tmp_path)
    setup.add_worktree("feat/a")
    with setup.cli.slot(), setup.cli.slot(), TestClient(_app(setup.reader)) as client:
        url = f"/api/v2/code/{setup.rig.workspace_id}/pulls"
        _refused(client.get(url, headers=AUTH), 429, "overloaded")
    assert setup.run.calls == []
