"""A code folder's GitHub issues through `gh`: the reader over a real temporary repository with a
github.com remote and a stand-in for `winproc.run`, and the issues route in front of it.

No `gh` ever runs and nothing reaches the network: the stand-in records each argv, working folder,
timeout and environment, and answers what a test gives it.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import threading
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.workspace_code.test_code_api import ORIGIN
from tests.workspace_code.test_code_git import _git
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
from viki_agent import winproc
from viki_agent.code.code_files import CodeError
from viki_agent.code.issues import (
    BODY_CUT,
    GH_TIMEOUT_S,
    LIST_FIELDS,
    MAX_BODY_CHARS,
    MAX_GH_RUNS,
    MAX_OUTPUT_CHARS,
    VIEW_FIELDS,
    IssueReader,
)
from viki_agent.code.issues_api import issue_routes

pytestmark = needs_git

# Built at run time, so the fixture guard (`tests/test_fixtures_clean.py`) does not read the
# remote URL as an e-mail address.
AT = "@"
TOKEN = "ghp_SECRETTOKEN0123456789"
REMOTE = f"https://octo:{TOKEN}{AT}github.com/octo/repo.git"
STDERR = "secret-stderr: HTTP 401 for octo-account"
REPO = "octo/repo"
GH_NAME = "gh.exe" if sys.platform == "win32" else "gh"


@dataclass
class Done:
    returncode: int = 0
    stdout: str = "[]"
    stderr: str = ""


class FakeRun:
    """Stands in for `winproc.run`: records each call, then raises `raises` or answers `done`.
    With `gate`, each call first counts itself in `entered` and waits there."""

    def __init__(self, done: Done | None = None, raises: BaseException | None = None) -> None:
        self.done = done or Done()
        self.raises = raises
        self.calls: list[dict[str, Any]] = []
        self.gate: threading.Event | None = None
        self.entered = threading.Semaphore(0)

    def __call__(
        self,
        argv: list[str],
        *,
        cwd: Path,
        timeout: float,
        env: dict[str, str],
    ) -> Done:
        self.calls.append({"argv": argv, "cwd": cwd, "timeout": timeout, "env": env})
        if self.gate is not None:
            self.entered.release()
            assert self.gate.wait(HANG_GUARD_S)
        if self.raises is not None:
            raise self.raises
        return self.done


def _gh(tmp_path: Path) -> Path:
    """A stand-in `gh` program on its own PATH folder: `find_on_path` accepts it; it never runs."""
    folder = tmp_path / "bin"
    folder.mkdir(exist_ok=True)
    program = folder / GH_NAME
    program.write_bytes(b"#!/bin/sh\nexit 99\n")
    program.chmod(0o755)
    return program


def _item(number: int = 7, **fields: Any) -> dict[str, Any]:
    """One issue as `gh --json` writes it, with fields VIKI does not ask for besides."""
    return {
        "number": number,
        "title": f"Issue {number}",
        "labels": [{"id": "LA_1", "name": "bug", "description": "", "color": "d73a4a"}],
        "author": {"id": "U_1", "is_bot": False, "login": "octocat", "name": "Octo Cat"},
        "updatedAt": "2026-11-20T10:00:00Z",
        "url": f"https://github.com/{REPO}/issues/{number}",
        "assignees": [],
        **fields,
    }


@dataclass
class Setup:
    rig: Rig
    run: FakeRun
    reader: IssueReader
    program: Path
    environ: dict[str, str]


def _setup(
    tmp_path: Path, *, remote: str | None = REMOTE, done: Done | None = None, gh: bool = True
) -> Setup:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    if remote is not None:
        _git(rig.root, "remote", "add", "origin", remote)
    program = _gh(tmp_path)
    environ = {
        "PATH": str(program.parent) if gh else str(tmp_path / "empty"),
        "HOME": str(tmp_path / "home"),
        "GH_HOST": "github.com",
        "VIKI_AGENT_KEY": "inherited-key",
        "CLAUDECODE": "1",
    }
    run = FakeRun(done)
    return Setup(
        rig, run, IssueReader(rig.store, rig.git, environ=environ, run=run), program, environ
    )


def _refuses(code: str, call: Any, *args: Any) -> None:
    with pytest.raises(CodeError) as caught:
        call(*args)
    assert caught.value.code == code


# --- the reader --------------------------------------------------------------------------------


def test_a_list_runs_gh_read_only_in_the_folder_with_its_own_sign_in(tmp_path: Path) -> None:
    setup = _setup(tmp_path, done=Done(stdout=json.dumps([_item(7), _item(3)])))
    found = setup.reader.open_issues(setup.rig.workspace_id, None)
    [call] = setup.run.calls
    assert call["argv"] == [
        str(setup.program),
        *("issue", "list", "--repo", REPO, "--state", "open", "--limit", "50"),
        *("--json", "number,title,labels,author,updatedAt,url"),
    ]
    assert LIST_FIELDS == "number,title,labels,author,updatedAt,url"
    assert (call["cwd"], call["timeout"]) == (setup.rig.root, GH_TIMEOUT_S)
    env = call["env"]
    assert {
        key: env[key] for key in ("GH_PROMPT_DISABLED", "GH_NO_UPDATE_NOTIFIER", "NO_COLOR")
    } == {
        "GH_PROMPT_DISABLED": "1",
        "GH_NO_UPDATE_NOTIFIER": "1",
        "NO_COLOR": "1",
    }
    # The server's own environment, scrubbed as for any child: `gh` keeps its own settings.
    assert env["GH_HOST"] == "github.com" and env["HOME"] == setup.environ["HOME"]
    assert "VIKI_AGENT_KEY" not in env and "CLAUDECODE" not in env
    assert TOKEN not in json.dumps(call["argv"])
    assert [asdict(issue) for issue in found] == [
        {
            "number": number,
            "title": f"Issue {number}",
            "labels": ("bug",),
            "author": "octocat",
            "updated_at": "2026-11-20T10:00:00Z",
            "url": f"https://github.com/{REPO}/issues/{number}",
        }
        for number in (7, 3)
    ]


def test_a_search_goes_to_gh_as_one_argument(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    query = '-label:wontfix crash in "parser"'
    assert setup.reader.open_issues(setup.rig.workspace_id, None, query) == ()
    assert setup.run.calls[0]["argv"][-2:] == ["--search", query]


@pytest.mark.parametrize(
    "query", ["", "a\x00b", "line\nbreak", "\x1b[31m", "x" * 257, "a" + chr(0x200B) + "b"]
)
def test_a_search_out_of_bounds_runs_nothing(tmp_path: Path, query: str) -> None:
    setup = _setup(tmp_path)
    with pytest.raises(ValueError):
        setup.reader.open_issues(setup.rig.workspace_id, None, query)
    assert setup.run.calls == []


def test_a_view_asks_for_one_issue_and_its_text(tmp_path: Path) -> None:
    item = _item(12, body="Steps:\r\n1. run\tit\r\n", state="OPEN")
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(item)))
    shown = setup.reader.issue(setup.rig.workspace_id, None, 12)
    assert setup.run.calls[0]["argv"] == [
        str(setup.program),
        *("issue", "view", "12", "--repo", REPO),
        *("--json", "number,title,body,labels,author,updatedAt,url,state"),
    ]
    assert VIEW_FIELDS == "number,title,body,labels,author,updatedAt,url,state"
    assert asdict(shown) == {
        "number": 12,
        "title": "Issue 12",
        "labels": ("bug",),
        "author": "octocat",
        "updated_at": "2026-11-20T10:00:00Z",
        "url": f"https://github.com/{REPO}/issues/12",
        "state": "OPEN",
        "body": "Steps:\n1. run\tit\n",
        "body_truncated": False,
    }


def test_a_long_text_is_cut_with_a_visible_marker(tmp_path: Path) -> None:
    item = _item(5, body="b" * (MAX_BODY_CHARS + 10), state="CLOSED")
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(item)))
    shown = setup.reader.issue(setup.rig.workspace_id, None, 5)
    assert shown.body == "b" * MAX_BODY_CHARS + BODY_CUT and shown.body_truncated
    assert BODY_CUT.strip() and shown.state == "CLOSED"
    exact = _setup(
        tmp_path / "exact", done=Done(stdout=json.dumps(_item(5, body="b" * MAX_BODY_CHARS)))
    )
    kept = exact.reader.issue(exact.rig.workspace_id, None, 5)
    assert kept.body == "b" * MAX_BODY_CHARS and not kept.body_truncated


def test_control_and_reordering_characters_are_removed(tmp_path: Path) -> None:
    item = _item(
        9,
        title="Fix\x1b[31m red‮ txt\x00",
        labels=[{"name": "ui\x07"}, {"name": "\x1b"}, {"name": 3}, "loose", {"color": "fff"}],
        author={"login": "oc\ttocat\n"},
        body="one\x1b[2Jtwo⁦\nthree\x7f",
        state="OPEN",
    )
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(item)))
    shown = setup.reader.issue(setup.rig.workspace_id, None, 9)
    assert (shown.title, shown.labels, shown.author) == ("Fix[31m red txt", ("ui",), "octocat")
    assert shown.body == "one[2Jtwo\nthree"


def test_the_wider_hidden_and_default_ignorable_characters_are_removed(tmp_path: Path) -> None:
    # Zero width space, left-to-right mark, word joiner, BOM, variation selector-16, a tag
    # character pair (U+E0041, U+E007F), a private-use character and a line separator.
    hidden = "".join(
        chr(point)
        for point in (0x200B, 0x200E, 0x2060, 0xFEFF, 0xFE0F, 0xE0041, 0xE007F, 0xE000, 0x2028)
    )
    item = _item(
        10,
        title=f"Fix{hidden}it",
        body=f"one{hidden}\ntwo\t{hidden}three",
        state="OPEN",
    )
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(item)))
    shown = setup.reader.issue(setup.rig.workspace_id, None, 10)
    assert shown.title == "Fixit"
    assert shown.body == "one\ntwo\tthree"


def test_each_field_is_bounded_and_anything_else_dropped(tmp_path: Path) -> None:
    item = _item(
        4,
        title="t" * 300,
        labels=[{"name": f"label-{index}" + "x" * 60} for index in range(25)],
        author={"login": "a" * 150},
        updatedAt="yesterday",
        state="open; rm -rf",
        body="",
        extra={"nested": True},
    )
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(item)))
    shown = setup.reader.issue(setup.rig.workspace_id, None, 4)
    assert shown.title == "t" * 256
    assert len(shown.labels) == 20 and all(len(label) == 50 for label in shown.labels)
    assert shown.author == "a" * 100
    assert (shown.updated_at, shown.state, shown.body) == (None, None, "")
    assert set(asdict(shown)) == {
        "number",
        "title",
        "labels",
        "author",
        "updated_at",
        "url",
        "state",
        "body",
        "body_truncated",
    }


def test_missing_optional_fields_leave_them_empty(tmp_path: Path) -> None:
    item = {"number": 2, "title": "T", "url": f"https://github.com/{REPO}/issues/2", "body": "x"}
    setup = _setup(tmp_path, done=Done(stdout=json.dumps([item, {**item, "author": None}])))
    found = setup.reader.open_issues(setup.rig.workspace_id, None)
    assert [(issue.labels, issue.author, issue.updated_at) for issue in found] == [
        ((), None, None),
        ((), None, None),
    ]


def test_a_list_drops_every_item_whose_number_title_or_link_is_wrong(tmp_path: Path) -> None:
    good = _item(7)
    items = [
        good,
        _item(8, url="https://github.com/octo/other/issues/8"),
        _item(9, url="https://github.com/evil/repo/issues/9"),
        _item(10, url=f"https://github.com/{REPO}/issues/11"),
        _item(12, url=f"https://github.com/{REPO}/pull/12"),
        _item(13, url=f"http://github.com/{REPO}/issues/13"),
        _item(14, url=f"https://github.com/{REPO}/issues/14#issuecomment-1"),
        _item(15, url=f"https://github.com.evil.example/{REPO}/issues/15"),
        _item(16, url=f"https://github.com/{REPO}/issues/016"),
        _item(17, url=None),
        _item(0, url=f"https://github.com/{REPO}/issues/0"),
        {**_item(18), "number": True},
        {**_item(19), "number": "19"},
        {**_item(20), "number": 20.0},
        _item(21, title=None),
        "not an issue",
        None,
        _item(22, url="https://GitHub.com/Octo/Repo/issues/22"),
        _item(23, url="https://github.com/Octo/Repo/issues/23"),
    ]
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(items)))
    found = setup.reader.open_issues(setup.rig.workspace_id, None)
    # GitHub matches an owner's and a repository's name in any letter case, its host not.
    assert [issue.number for issue in found] == [7, 23]


def test_a_list_keeps_at_most_fifty(tmp_path: Path) -> None:
    items = [_item(number) for number in range(1, 61)]
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(items)))
    assert len(setup.reader.open_issues(setup.rig.workspace_id, None)) == 50


@pytest.mark.parametrize(
    "item",
    [
        _item(12, body="x", url="https://github.com/octo/other/issues/12"),
        _item(13, body="x", url=f"https://github.com/{REPO}/issues/13"),
        _item(12, body=None),
        _item(12, body=["x"]),
        [_item(12, body="x")],
    ],
)
def test_a_view_with_a_wrong_link_number_or_text_is_refused(tmp_path: Path, item: Any) -> None:
    setup = _setup(tmp_path, done=Done(stdout=json.dumps(item)))
    _refuses("gh_invalid_output", setup.reader.issue, setup.rig.workspace_id, None, 12)


@pytest.mark.parametrize(
    "stdout",
    ["", "not json", "{", json.dumps({"issues": []}), "[" * 100_000, " " * (MAX_OUTPUT_CHARS + 1)],
    ids=["empty", "text", "cut", "object", "deep", "too-long"],
)
def test_output_that_is_not_a_bounded_json_list_is_refused(tmp_path: Path, stdout: str) -> None:
    setup = _setup(tmp_path, done=Done(stdout=stdout))
    _refuses("gh_invalid_output", setup.reader.open_issues, setup.rig.workspace_id, None)


def test_without_gh_nothing_runs(tmp_path: Path) -> None:
    setup = _setup(tmp_path, gh=False)
    _refuses("gh_missing", setup.reader.open_issues, setup.rig.workspace_id, None)
    assert setup.run.calls == []


def test_exit_4_is_signed_out_and_no_sign_in_is_attempted(tmp_path: Path) -> None:
    setup = _setup(tmp_path, done=Done(returncode=4, stdout="", stderr=STDERR))
    _refuses("gh_signed_out", setup.reader.open_issues, setup.rig.workspace_id, None)
    assert len(setup.run.calls) == 1  # one run, no retry, no `gh auth`
    assert "auth" not in setup.run.calls[0]["argv"]


@pytest.mark.parametrize("returncode", [1, 2, -9])
def test_any_other_failure_logs_its_exit_code_alone(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, returncode: int
) -> None:
    setup = _setup(tmp_path, done=Done(returncode=returncode, stdout="", stderr=STDERR))
    with caplog.at_level(logging.DEBUG):
        _refuses("gh_failed", setup.reader.issue, setup.rig.workspace_id, None, 3)
    assert len(setup.run.calls) == 1
    assert caplog.records and all(STDERR not in record.getMessage() for record in caplog.records)
    assert all(TOKEN not in record.getMessage() for record in caplog.records)


def test_a_timeout_is_gh_timeout_without_a_retry(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    setup.run.raises = winproc.subprocess.TimeoutExpired(["gh"], GH_TIMEOUT_S)
    _refuses("gh_timeout", setup.reader.open_issues, setup.rig.workspace_id, None)
    assert len(setup.run.calls) == 1


def test_a_gh_that_does_not_start_is_gh_failed(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    setup.run.raises = PermissionError("denied")
    _refuses("gh_failed", setup.reader.open_issues, setup.rig.workspace_id, None)


@pytest.mark.parametrize(
    "remote",
    [
        None,
        "https://gitlab.com/octo/repo.git",
        f"git{AT}bitbucket.org:octo/repo.git",
        "https://github.com/octo",
        "https://github.com/octo/repo/extra",
    ],
)
def test_a_folder_whose_remote_is_not_github_is_not_github(
    tmp_path: Path, remote: str | None
) -> None:
    setup = _setup(tmp_path, remote=remote)
    _refuses("not_github", setup.reader.open_issues, setup.rig.workspace_id, None)
    assert setup.run.calls == []


def test_a_remote_that_is_not_ready_or_a_detached_head_is_not_github(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    _git(setup.rig.root, "remote", "set-url", "--push", "origin", "https://github.com/a/b.git")
    _refuses("not_github", setup.reader.open_issues, setup.rig.workspace_id, None)
    _git(setup.rig.root, "remote", "set-url", "--push", "origin", REMOTE)
    _git(setup.rig.root, "switch", "-q", "--detach")
    _refuses("not_github", setup.reader.open_issues, setup.rig.workspace_id, None)
    assert setup.run.calls == []


def test_the_branch_remote_decides_the_repository(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    _git(setup.rig.root, "remote", "add", "upstream", f"git{AT}github.com:Upstream-Org/repo.git")
    _git(setup.rig.root, "config", "branch.main.remote", "upstream")
    setup.reader.open_issues(setup.rig.workspace_id, None)
    assert setup.run.calls[0]["argv"][4] == "Upstream-Org/repo"


def test_an_untrusted_or_unknown_folder_runs_nothing(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), trust=False, git=True)
    _git(rig.root, "remote", "add", "origin", REMOTE)
    run = FakeRun()
    reader = IssueReader(rig.store, rig.git, environ={"PATH": str(_gh(tmp_path).parent)}, run=run)
    _refuses("trust_required", reader.open_issues, rig.workspace_id, None)
    _refuses("unknown_workspace", reader.issue, ALPHA, None, 1)
    assert run.calls == []


def test_a_worktree_runs_gh_in_its_own_folder(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    path = tmp_path / "worktree"
    _git(setup.rig.root, "worktree", "add", "-q", "-b", "feature", str(path))
    setup.rig.store.insert_worktree(
        {
            "worktree_id": ALPHA,
            "workspace_id": setup.rig.workspace_id,
            "path": str(path),
            "branch": "feature",
            "base_oid": _git(setup.rig.root, "rev-parse", "HEAD").strip(),
            "state": "creating",
            "created_at": "2026-11-20T00:00:00.000Z",
            "updated_at": "2026-11-20T00:00:00.000Z",
        },
        limit=32,
    )
    setup.rig.store.update_worktree_state(ALPHA, "creating", "ready", "2026-11-20T00:00:00.000Z")
    setup.reader.open_issues(setup.rig.workspace_id, ALPHA)
    assert Path(os.path.realpath(setup.run.calls[0]["cwd"])) == Path(os.path.realpath(path))
    _refuses("unknown_worktree", setup.reader.open_issues, setup.rig.workspace_id, ALPHA.upper())


@pytest.mark.parametrize("number", [0, -1, 2**31, True])
def test_an_issue_number_out_of_bounds_runs_nothing(tmp_path: Path, number: Any) -> None:
    setup = _setup(tmp_path)
    with pytest.raises(ValueError):
        setup.reader.issue(setup.rig.workspace_id, None, number)
    assert setup.run.calls == []


def test_at_most_two_reads_run_at_once(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    setup.run.gate = threading.Event()
    workers = [
        threading.Thread(target=setup.reader.open_issues, args=(setup.rig.workspace_id, None))
        for _ in range(MAX_GH_RUNS)
    ]
    for worker in workers:
        worker.start()
    try:
        for _ in workers:
            assert setup.run.entered.acquire(timeout=HANG_GUARD_S)
        _refuses("overloaded", setup.reader.issue, setup.rig.workspace_id, None, 1)
    finally:
        setup.run.gate.set()
        for worker in workers:
            worker.join(HANG_GUARD_S)
    assert len(setup.run.calls) == MAX_GH_RUNS
    setup.run.gate = None
    assert setup.reader.open_issues(setup.rig.workspace_id, None) == ()


# --- the route ---------------------------------------------------------------------------------


def _app(reader: IssueReader) -> Starlette:
    return Starlette(
        routes=issue_routes(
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


def test_the_route_lists_and_views(tmp_path: Path) -> None:
    setup = _setup(tmp_path, done=Done(stdout=json.dumps([_item(7)])))
    url = f"/api/v2/code/{setup.rig.workspace_id}/issues"
    with TestClient(_app(setup.reader)) as client:
        listed = client.get(url, headers=AUTH)
        searched = client.get(f"{url}?q=crash%20report", headers=AUTH)
        setup.run.done = Done(stdout=json.dumps(_item(7, body="text", state="OPEN")))
        viewed = client.get(f"{url}?number=7", headers=AUTH)
    assert all(r.headers["cache-control"] == "no-store" for r in (listed, searched, viewed))
    issue = {
        "number": 7,
        "title": "Issue 7",
        "labels": ["bug"],
        "author": "octocat",
        "updated_at": "2026-11-20T10:00:00Z",
        "url": f"https://github.com/{REPO}/issues/7",
    }
    assert (listed.status_code, listed.json()) == (200, {"issues": [issue]})
    assert searched.json() == {"issues": [issue]}
    assert setup.run.calls[1]["argv"][-2:] == ["--search", "crash report"]
    assert (viewed.status_code, viewed.json()) == (
        200,
        {"issue": {**issue, "state": "OPEN", "body": "text", "body_truncated": False}},
    )
    assert setup.run.calls[2]["argv"][1:4] == ["issue", "view", "7"]


@pytest.mark.parametrize(
    "query",
    [
        "?other=1",
        "?q=a&q=b",
        "?q",
        "?q=",
        "?q=a%00b",
        f"?q={'x' * 257}",
        "?number=7&q=a",
        "?number=0",
        "?number=07",
        "?number=-1",
        "?number=abc",
        "?number=2147483648",
        "?number=99999999999",
        "?worktree=not-a-uuid",
        f"?worktree={ALPHA.upper()}",
    ],
)
def test_the_route_refuses_a_bad_query_before_any_run(tmp_path: Path, query: str) -> None:
    setup = _setup(tmp_path)
    with TestClient(_app(setup.reader)) as client:
        response = client.get(f"/api/v2/code/{setup.rig.workspace_id}/issues{query}", headers=AUTH)
    _refused(response, 400, "invalid_query")
    assert setup.run.calls == []


def test_the_route_admits_as_the_review_route_does(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    url = f"/api/v2/code/{setup.rig.workspace_id}/issues"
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
        _refused(
            client.get("/api/v2/code/not-an-id/issues", headers=AUTH), 404, "unknown_workspace"
        )
        _refused(client.get(f"/api/v2/code/{ALPHA}/issues", headers=AUTH), 404, "unknown_workspace")
        _refused(client.get(f"{url}?worktree={ALPHA}", headers=AUTH), 404, "unknown_worktree")
        assert client.post(url, headers=AUTH).status_code == 405
        # No Origin at all is the app's own window, as on the review route.
        no_origin = {"Authorization": "Bearer secret"}
        assert client.get(url, headers=no_origin).status_code == 200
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
    setup = _setup(tmp_path, done=done)
    setup.run.raises = raises
    with TestClient(_app(setup.reader)) as client:
        _refused(
            client.get(f"/api/v2/code/{setup.rig.workspace_id}/issues", headers=AUTH), status, code
        )


def test_the_route_names_gh_missing_and_not_github(tmp_path: Path) -> None:
    missing = _setup(tmp_path / "missing", gh=False)
    other = _setup(tmp_path / "other", remote="https://gitlab.com/octo/repo.git")
    with TestClient(_app(missing.reader)) as client:
        url = f"/api/v2/code/{missing.rig.workspace_id}/issues"
        assert "gh" in _refused(client.get(url, headers=AUTH), 409, "gh_missing")["message"]
    with TestClient(_app(other.reader)) as client:
        url = f"/api/v2/code/{other.rig.workspace_id}/issues?number=3"
        assert "github.com" in _refused(client.get(url, headers=AUTH), 409, "not_github")["message"]


async def test_a_third_read_in_flight_gets_429(tmp_path: Path) -> None:
    setup = _setup(tmp_path)
    setup.run.gate = threading.Event()
    url = f"/api/v2/code/{setup.rig.workspace_id}/issues"
    transport = httpx.ASGITransport(app=_app(setup.reader))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        calls = [asyncio.create_task(client.get(url, headers=AUTH)) for _ in range(MAX_GH_RUNS)]
        try:
            for _ in calls:
                assert await asyncio.to_thread(setup.run.entered.acquire, timeout=HANG_GUARD_S)
            _refused(await client.get(f"{url}?number=1", headers=AUTH), 429, "overloaded")
        finally:
            setup.run.gate.set()
        assert [r.status_code for r in await asyncio.gather(*calls)] == [200] * MAX_GH_RUNS
    assert len(setup.run.calls) == MAX_GH_RUNS
