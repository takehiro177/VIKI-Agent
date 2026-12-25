"""A Kanban card's Publish (`CardPublish.publish`): every value the owner's confirm showed pinned
before the push, then one push of that commit to that branch and a draft pull request with that
title, over real Git (a bare repository as the remote) and a stand-in for the `gh` runs.

The bare repository stands in for `github.com/octo/repo`: `github_repo` maps its path to that
name, so the push reaches a local folder and no `gh` ever runs. Every push argv a test records is
scanned for force, a `+` refspec, the base or another branch; every `gh` argv for anything but the
pinned values. Every repository, account and link here is synthetic.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import uuid
from collections.abc import Awaitable, Callable, Iterator
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from tests.automation.test_brief import service, write
from tests.persistence.test_storage import _workspace
from tests.persistence.test_storage_bot_code import _id, _insert
from tests.workspace_code.test_code_checkout import Rig as CodeRig
from tests.workspace_code.test_code_checkout import _head, _rig
from tests.workspace_code.test_code_git import _commit, _git, needs_git
from tests.workspace_code.test_code_health import _bare, _write
from tests.workspace_code.test_issues import REPO, STDERR, Done, _gh
from tests.workspace_code.test_pr_actions import FakeFinish
from tests.workspace_code.test_pulls import FakeRuns, _out, _pr
from tests.workspace_code.test_roots_api import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent.automation.card_body import check_context, proof_key
from viki_agent.automation.kanban import card_key
from viki_agent.code import card_landing, card_publish, code_remote, issues, pr_actions
from viki_agent.code.card_publish import CardPublish, Published
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_health import Base
from viki_agent.code.code_integration import CodeIntegration, PushResult
from viki_agent.code.issues import GhCli
from viki_agent.code.pr_actions import Created, PullActions
from viki_agent.code.pulls import PullReader
from viki_agent.storage import StateError

pytestmark = needs_git

STAMP = "2026-12-05T00:00:00.000Z"
VAULT, OTHER_VAULT, OTHER_CODE = _id(902), _id(903), _id(901)
ENGINEER, VERIFIER = _id(904), _id(905)
START, CHECK = _id(1), _id(2)
WORKTREE = _id(300)
BRANCH = "viki/bot-20261205-a1b2c3"
REF = "kanban/Fix login.md"
TITLE = "Fix the login redirect"
PULL = f"https://github.com/{REPO}/pull"
# A push may carry only these options before its remote and its one refspec.
PUSH_OPTIONS = ("push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no")
REFSPEC = re.compile(rf"[0-9a-f]{{40}}:refs/heads/{re.escape(BRANCH)}")


REPORT = "1. PROVEN · opened a.txt · the login works\nVerdict: PROVEN"


def card(status: str = "review", project: str = "demo") -> str:
    return (
        f"---\nstatus: {status}\ntags: [owner/engineer, project/{project}]\n---\n\n# Fix login\n"
        "## Request\nFix login.\n## Done when\n- [x] Login works.\n"
    )


class Rig:
    """A trusted code folder whose `main` is on a bare `origin`, project `demo`; a vault whose
    card `kanban/Fix login.md` is in review; an Engineer Bot granted the folder; and the card's
    Bot copy: a real worktree in the private area on `viki/bot-20261205-a1b2c3`, one commit ahead
    of `main`, bound to the Start chat and linked to the card."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.code: CodeRig = _rig(tmp_path)
        self.bare = _bare(self.code)
        real = code_remote.github_repo

        def github_repo(url: str) -> tuple[str, str] | None:
            if Path(url) == self.bare:
                owner, name = REPO.split("/")
                return owner, name
            return real(url)

        monkeypatch.setattr(issues, "github_repo", github_repo)
        monkeypatch.setattr(pr_actions, "github_repo", github_repo)
        monkeypatch.setattr(card_landing, "github_repo", github_repo)
        store = self.code.store
        self.vault = tmp_path / "vault"
        write(self.vault / REF, card())
        with store._connection(write=True) as connection:
            for workspace_id, kind in (
                (VAULT, "vault"),
                (OTHER_VAULT, "vault"),
                (OTHER_CODE, "code"),
            ):
                _insert(connection, "workspaces", _workspace(workspace_id, kind=kind))
            for number, bot_id in enumerate((ENGINEER, VERIFIER)):
                _insert(
                    connection,
                    "bots",
                    {
                        "bot_id": bot_id,
                        "profile_id": _id(20000 + number),
                        "workspace_id": VAULT,
                        "chat_session_id": _id(100 + number),
                        "request_hash": "a" * 64,
                        "state_revision": 1,
                        "created_at": STAMP,
                        "updated_at": STAMP,
                    },
                )
                connection.execute(
                    "INSERT INTO bot_code_folders VALUES (?,?,?)",
                    (bot_id, self.code.workspace_id, STAMP),
                )
        assert store.ensure_project(self.code.workspace_id, ["demo"], STAMP) == "demo"
        assert store.ensure_project(OTHER_CODE, ["other"], STAMP) == "other"
        self.area = self.code.short / "area"
        self.area.mkdir()
        self.path = self.area / WORKTREE
        base_oid = _head(self.code.folder)
        _git(self.code.folder, "worktree", "add", "-q", "-b", BRANCH, str(self.path), "HEAD")
        self.head = self.commit("card work\n")
        store.insert_bot_copy(
            {
                "worktree_id": WORKTREE,
                "workspace_id": self.code.workspace_id,
                "path": str(self.path),
                "branch": BRANCH,
                "base_oid": base_oid,
                "state": "creating",
                "created_at": STAMP,
                "updated_at": STAMP,
            },
            {
                "worktree_id": WORKTREE,
                "workspace_id": self.code.workspace_id,
                "bot_id": ENGINEER,
                "session_id": START,
                "thread_id": None,
                "state": "bound",
                "created_at": STAMP,
            },
            limit=32,
            card={"vault_id": VAULT, "card_ref": REF, "card_key": card_key(VAULT, REF)},
        )
        store.update_worktree_state(WORKTREE, "creating", "ready", STAMP)
        self.run = FakeRuns()
        environ = {"PATH": str(_gh(tmp_path).parent), "HOME": str(tmp_path / "home")}
        self.gh = GhCli(store, self.code.git, environ=environ, run=self.run)
        self.actions = PullActions(
            self.gh, PullReader(self.gh), store, self.code.git, self.code.resolver, FakeFinish()
        )
        self.integration = CodeIntegration(
            self.code.git,
            store,
            self.code.coordinator,
            self.code.resolver,
            busy=lambda _session_id: False,
        )
        self.live: set[str] = set()
        self.pushes: list[tuple[str, ...]] = []
        real_git = self.code.git.git

        def recording(root: Path, *args: str, timeout: float = 5.0) -> str:
            if "push" in args:
                self.pushes.append(args)
            return real_git(root, *args, timeout=timeout)

        monkeypatch.setattr(self.code.git, "git", recording)
        # The automatic Publish's switch and hold: the folders it was asked about, and the
        # code it refuses with (None: switched on and not held).
        self.gated: list[str] = []
        self.gate_code: str | None = None
        self.publisher = self.build(self.area)

    def build(self, area: Path, *, gated: bool = True, **options: Any) -> CardPublish:
        return CardPublish(
            self.code.store,
            self.code.git,
            service(self.vault),
            self.code.resolver,
            self.integration,
            self.actions,
            area=area,
            live=lambda session_id: session_id in self.live,
            auto_gate=self.gate if gated else None,
            **options,
        )

    def gate(self, folder_id: str) -> None:
        self.gated.append(folder_id)
        if self.gate_code is not None:
            raise CodeError(self.gate_code)

    def commit(self, text: str, name: str = "a.txt") -> str:
        (self.path / name).parent.mkdir(parents=True, exist_ok=True)
        _write(self.path, name, text)
        _commit(self.path, "in the card's worktree")
        return _head(self.path)

    def on_base(self, files: dict[str, str], *, rebase: bool = True) -> None:
        """Commit `files` on `main`, push it to `origin`, and with `rebase` rebase the card's
        branch onto it."""
        for name, text in files.items():
            (self.code.folder / name).parent.mkdir(parents=True, exist_ok=True)
            _write(self.code.folder, name, text)
        _commit(self.code.folder, "on the base")
        _git(self.code.folder, "push", "-q", "origin", "main")
        if rebase:
            _git(self.path, "rebase", "-q", "main")
            self.head = _head(self.path)

    def run_row(
        self, kind: str, session_id: str, *, state: str = "ended", started_at: str = STAMP
    ) -> str:
        """A run of the card in `card_runs`: its id."""
        run_id = str(uuid.uuid4())
        with self.code.store._connection(write=True) as connection:
            _insert(
                connection,
                "card_runs",
                {
                    "run_id": run_id,
                    "workspace_id": VAULT,
                    "bot_id": VERIFIER,
                    "session_id": session_id,
                    "thread_id": None,
                    "card_key": card_key(VAULT, REF),
                    "ref": REF,
                    "kind": kind,
                    "review_key": uuid.uuid4().hex * 2,
                    "state": state,
                    "started_at": started_at,
                    "ended_at": None if state == "live" else started_at,
                },
            )
        return run_id

    def check(
        self,
        *,
        state: str = "ended",
        turn: bool = True,
        session_id: str = CHECK,
        text: str = REPORT,
        started_at: str = STAMP,
    ) -> str:
        """A check of the card. A completed one leaves its report on the card at STAMP and,
        with `turn`, the server's verdict."""
        run_id = self.run_row("check", session_id, state="live", started_at=started_at)
        self.publisher.note_check(VAULT, REF, run_id, session_id)
        if state == "ended":
            current = (self.vault / REF).read_text(encoding="utf-8").partition("## Check\n")[0]
            write(self.vault / REF, f"{current}## Check\n{text}\n")
            modified = datetime.fromisoformat(STAMP).timestamp()
            os.utime(self.vault / REF, (modified, modified))
            with self.code.store._connection(write=True) as connection:
                connection.execute(
                    "UPDATE card_runs SET state='ended',ended_at=?,verdict=?,"
                    "proof_key=?,check_context=? "
                    "WHERE run_id=?",
                    (
                        STAMP,
                        "PROVEN" if turn else None,
                        proof_key(card()),
                        check_context(card()),
                        run_id,
                    ),
                )
        return run_id

    def row(self) -> dict[str, Any]:
        """The card copy's worktree row as the store has it now."""
        found = self.code.store.get_worktree(WORKTREE)
        assert found is not None
        return dict(found)

    def answer(self, *answers: Done) -> None:
        self.run.answers = list(answers)

    def admission(self) -> tuple[int, str]:
        workspace = self.code.workspaces.get(self.code.workspace_id, kind="code")
        return workspace.policy_revision, workspace.root.physical_id

    def argvs(self) -> list[list[str]]:
        return [call["argv"][1:] for call in self.run.calls]

    def remote_branch(self) -> str:
        """The bare repository's `refs/heads/<BRANCH>`, empty when it has none."""
        return _git(self.bare, "for-each-ref", "--format=%(objectname)", f"refs/heads/{BRANCH}")

    async def publish(self, **changes: Any) -> Published:
        revision, physical = self.admission()
        body: dict[str, Any] = {
            "vault_id": VAULT,
            "ref": REF,
            "worktree_id": WORKTREE,
            "policy_revision": revision,
            "root_physical_id": physical,
            "branch": BRANCH,
            "base": "main",
            "head_oid": self.head,
            "title": TITLE,
            **changes,
        }
        return await self.publisher.publish(**body)

    async def refused(self, **changes: Any) -> str:
        with pytest.raises(CodeError) as refused:
            await self.publish(**changes)
        return refused.value.code

    def nothing_left(self) -> None:
        """No push ran, no `gh` ran and the remote has no copy of the branch."""
        assert self.pushes == []
        assert self.run.calls == []
        assert self.remote_branch() == ""


def _push_problems(args: tuple[str, ...]) -> list[str]:
    """What a push argv holds besides hook options, the fixed options, `origin` and one refspec
    of a commit to the card's branch."""
    found: list[str] = []
    rest = list(args)
    while rest[:1] == ["-c"]:
        if not rest[1].startswith("core.hooksPath="):
            found.append(rest[1])
        rest = rest[2:]
    if tuple(rest[: len(PUSH_OPTIONS)]) != PUSH_OPTIONS:
        found.append("options")
    tail = rest[len(PUSH_OPTIONS) :]
    if len(tail) != 2 or tail[0] != "origin" or REFSPEC.fullmatch(tail[1]) is None:
        found.extend(tail)
    found += [arg for arg in rest if arg.startswith(("+", "--force", "-f", "--mirror", "--all"))]
    found += [arg for arg in rest if "main" in arg or "--delete" in arg]
    return found


def _gh_problems(argv: list[str]) -> list[str]:
    """What a `gh` argv holds besides a list read or the create argv with the pinned values."""
    if argv[:2] == ["pr", "list"]:
        return []
    allowed = [
        "pr",
        "create",
        f"--repo={REPO}",
        "--draft",
        f"--head={BRANCH}",
        "--base=main",
        f"--title={TITLE}",
        "--body=",
    ]
    return [arg for arg in argv if arg not in allowed] + (["argv"] if argv != allowed else [])


@pytest.fixture
def rig(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Rig]:
    """The rig, and afterwards every push and `gh` argv it recorded scanned."""
    made = Rig(tmp_path, monkeypatch)
    yield made
    assert [problem for args in made.pushes for problem in _push_problems(args)] == []
    assert [problem for argv in made.argvs() for problem in _gh_problems(argv)] == []


def test_the_scans_catch_force_a_plus_refspec_the_base_and_other_values() -> None:
    oid = "c" * 40
    good = ("-c", "core.hooksPath=/x", *PUSH_OPTIONS, "origin", f"{oid}:refs/heads/{BRANCH}")
    assert _push_problems(good) == []
    for bad in (
        (
            "-c",
            "core.hooksPath=/x",
            *PUSH_OPTIONS,
            "--force",
            "origin",
            f"{oid}:refs/heads/{BRANCH}",
        ),
        (*PUSH_OPTIONS, "origin", f"+{oid}:refs/heads/{BRANCH}"),
        (*PUSH_OPTIONS, "origin", f"{oid}:refs/heads/main"),
        (*PUSH_OPTIONS, "origin", f"{oid}:refs/heads/viki/bot-20261205-ffffff"),
        (*PUSH_OPTIONS, "origin", f"{oid}:refs/heads/{BRANCH}", "main"),
        ("-c", "remote.origin.mirror=true", *PUSH_OPTIONS, "origin", f"{oid}:refs/heads/{BRANCH}"),
    ):
        assert _push_problems(bad) != [], bad
    assert _gh_problems(["pr", "create", f"--repo={REPO}", "--draft", f"--head={BRANCH}",
                         "--base=main", "--title=Something else", "--body="]) != []  # fmt: skip


# --- publish ------------------------------------------------------------------------------------


async def test_publish_pushes_that_commit_then_opens_the_draft_with_the_title_shown(
    rig: Rig,
) -> None:
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    found = await rig.publish()
    assert found == Published(rig.head, 41, f"{PULL}/41")
    assert found.as_json() == {
        "outcome": "published",
        "pushed_oid": rig.head,
        "number": 41,
        "url": f"{PULL}/41",
    }
    assert rig.remote_branch().strip() == rig.head
    [push] = rig.pushes
    # Hooks off at a private empty folder: the branch is a Bot copy's.
    assert push[0] == "-c" and push[1].startswith("core.hooksPath=")
    assert push[2:] == (*PUSH_OPTIONS, "origin", f"{rig.head}:refs/heads/{BRANCH}")
    before, read, create = rig.argvs()
    # The read before the push is the one `create` makes: the same argv.
    assert before == read and read[:2] == ["pr", "list"]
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


async def test_u1_the_push_moves_the_remote_tracking_branch_so_create_sees_it_pushed(
    rig: Rig,
) -> None:
    # U1: `push origin <oid>:refs/heads/<b>` updates `refs/remotes/origin/<b>` through the
    # remote's fetch refspec, so B3's not-pushed check passes with no fetch.
    assert _git(rig.code.folder, "for-each-ref", f"refs/remotes/origin/{BRANCH}") == ""
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    assert (await rig.publish()).number == 41
    tracking = _git(rig.code.folder, "rev-parse", f"refs/remotes/origin/{BRANCH}").strip()
    assert tracking == rig.head


async def test_with_a_fetch_refspec_that_leaves_the_branch_out_create_refuses_not_pushed(
    rig: Rig,
) -> None:
    # Neither the push nor a one-ref fetch writes a tracking ref no refspec maps.
    _git(
        rig.code.folder,
        "config",
        "remote.origin.fetch",
        "+refs/heads/main:refs/remotes/origin/main",
    )
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    assert await rig.refused() == "not_pushed"
    assert rig.remote_branch().strip() == rig.head
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"], ["pr", "list"]]


async def test_a_retry_pushes_again_and_creates(rig: Rig) -> None:
    rig.answer(_out([]), _out([]), Done(returncode=1, stdout="", stderr=STDERR))
    assert await rig.refused() == "create_refused"
    assert rig.remote_branch().strip() == rig.head
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/42\n"))
    assert (await rig.publish()).number == 42
    assert len(rig.pushes) == 2 and rig.pushes[0][2:] == rig.pushes[1][2:]
    assert [argv[:2] for argv in rig.argvs()] == [
        ["pr", "list"],
        ["pr", "list"],
        ["pr", "create"],
        ["pr", "list"],
        ["pr", "list"],
        ["pr", "create"],
    ]


@pytest.mark.parametrize("head", ["b" * 40, None])
async def test_a_branch_with_an_open_pull_request_is_refused_before_any_push(
    rig: Rig, head: str | None
) -> None:
    # A push would move that pull request to a commit its owner never confirmed for it.
    rig.answer(_out([_pr(41, headRefName=BRANCH, headRefOid=head or rig.head)]))
    assert await rig.refused() == "pr_exists"
    [read] = rig.argvs()
    assert read[:2] == ["pr", "list"] and read[read.index("--head") + 1] == BRANCH
    assert rig.pushes == [] and rig.remote_branch() == ""


async def test_a_closed_pull_request_on_the_branch_does_not_stop_the_publish(rig: Rig) -> None:
    rig.answer(
        _out([_pr(40, headRefName=BRANCH, state="CLOSED")]),
        _out([_pr(40, headRefName=BRANCH, state="CLOSED")]),
        Done(stdout=f"{PULL}/41\n"),
    )
    assert (await rig.publish()).number == 41
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"], ["pr", "list"], ["pr", "create"]]


@pytest.mark.parametrize(
    ("answer", "code"),
    [(Done(returncode=1, stderr=STDERR), "gh_failed"), (Done(returncode=4), "gh_signed_out")],
)
async def test_a_failed_pull_request_read_refuses_with_nothing_pushed(
    rig: Rig, answer: Done, code: str
) -> None:
    rig.answer(answer)
    assert await rig.refused() == code
    assert rig.pushes == [] and rig.remote_branch() == ""


async def test_a_timed_out_pull_request_read_refuses_with_nothing_pushed(rig: Rig) -> None:
    class Expired(Exception):
        """Stands in for `subprocess.TimeoutExpired`."""

    def during(_argv: list[str]) -> None:
        raise Expired

    rig.run.during = during
    assert await rig.refused() == "gh_timeout"
    assert rig.pushes == [] and rig.remote_branch() == ""


async def test_a_push_whose_outcome_is_unknown_opens_no_pull_request(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def unknown(*_args: Any) -> PushResult:
        return PushResult("unknown", None)

    monkeypatch.setattr(rig.integration, "push", unknown)
    rig.answer(_out([]))
    assert await rig.refused() == "push_unknown"
    # Only the read before the push ran: no create.
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]


# --- the pins, each on its own, before any push -------------------------------------------------


async def test_another_worktree_is_not_the_cards(rig: Rig) -> None:
    assert await rig.refused(worktree_id=str(uuid.uuid4())) == "not_card_worktree"
    rig.nothing_left()


async def test_another_card_is_not_the_worktrees(rig: Rig) -> None:
    write(rig.vault / "kanban/Other.md", card())
    assert await rig.refused(ref="kanban/Other.md") == "not_card_worktree"
    assert await rig.refused(vault_id=OTHER_VAULT) == "not_card_worktree"
    rig.nothing_left()


async def test_a_released_card_copy_is_not_the_cards_bound_copy(rig: Rig) -> None:
    with rig.code.store._connection(write=True) as connection:
        connection.execute("UPDATE bot_code_copies SET state='released'")
    assert await rig.refused() == "not_card_worktree"
    rig.nothing_left()


async def test_a_card_copy_not_ready_is_refused(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    row = rig.row()
    monkeypatch.setattr(rig.code.store, "get_worktree", lambda _id: {**row, "state": "removing"})
    assert await rig.refused() == "not_card_worktree"
    rig.nothing_left()


async def test_a_card_copy_outside_the_private_area_is_refused(rig: Rig) -> None:
    rig.publisher = rig.build(rig.code.short / "elsewhere")
    assert await rig.refused() == "not_card_worktree"
    rig.nothing_left()


async def test_two_copies_on_one_card_are_refused(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    def conflict(*_args: Any) -> Any:
        raise StateError("conflict")

    monkeypatch.setattr(rig.code.store, "card_copy", conflict)
    assert await rig.refused() == "not_card_worktree"
    rig.nothing_left()


@pytest.mark.parametrize("text", [card("working"), card("done"), card(project="other")])
async def test_a_card_not_in_review_for_this_project_is_refused(rig: Rig, text: str) -> None:
    write(rig.vault / REF, text)
    assert await rig.refused() == "card_changed"
    rig.nothing_left()


async def test_a_live_run_of_the_card_is_refused(rig: Rig) -> None:
    with rig.code.store._connection(write=True) as connection:
        _insert(
            connection,
            "card_runs",
            {
                "run_id": str(uuid.uuid4()),
                "workspace_id": VAULT,
                "bot_id": VERIFIER,
                "session_id": CHECK,
                "thread_id": None,
                "card_key": card_key(VAULT, REF),
                "ref": REF,
                "kind": "check",
                "review_key": "b" * 64,
                "state": "live",
                "started_at": STAMP,
                "ended_at": None,
            },
        )
    assert await rig.refused() == "card_busy"
    rig.nothing_left()


async def test_a_live_process_of_a_card_session_is_refused(rig: Rig) -> None:
    rig.live.add(START)
    assert await rig.refused() == "card_busy"
    rig.nothing_left()


async def test_a_branch_other_than_the_rows_is_refused(rig: Rig) -> None:
    assert await rig.refused(branch="viki/bot-20261205-ffffff") == "branch_not_ours"
    rig.nothing_left()


async def test_a_row_branch_not_named_like_a_bot_copys_is_refused(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = rig.row()
    monkeypatch.setattr(rig.code.store, "get_worktree", lambda _id: {**row, "branch": "viki/a"})
    assert await rig.refused(branch="viki/a") == "branch_not_ours"
    rig.nothing_left()


async def test_a_row_not_of_bot_origin_is_refused(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = rig.code.store.worktree_details
    monkeypatch.setattr(
        rig.code.store,
        "worktree_details",
        lambda ids: {wid: {**row, "origin": "ui"} for wid, row in real(ids).items()},
    )
    assert await rig.refused() == "branch_not_ours"
    rig.nothing_left()


@pytest.mark.parametrize("mapping", ["other", "none", "conflict"])
async def test_a_branch_that_does_not_map_back_to_this_row_alone_is_refused(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, mapping: str
) -> None:
    real = rig.row()

    def by_branch(_workspace_id: str, _branch: str) -> Any:
        if mapping == "conflict":
            raise StateError("conflict")
        return None if mapping == "none" else {**real, "worktree_id": _id(301)}

    monkeypatch.setattr(rig.code.store, "worktree_by_branch", by_branch)
    assert await rig.refused() == "branch_not_ours"
    rig.nothing_left()


async def test_a_main_checkout_with_no_base_branch_is_refused(rig: Rig) -> None:
    _git(rig.code.folder, "switch", "-q", "--detach")
    assert await rig.refused() == "no_base"
    rig.nothing_left()


@pytest.mark.parametrize(
    "found",
    [Base(BRANCH, "origin", "c" * 40), Base("main", None, "c" * 40), Base("main", "origin", None)],
)
async def test_a_base_that_is_the_branch_or_not_on_a_remote_is_refused(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, found: Base
) -> None:
    monkeypatch.setattr(card_publish, "sync_base", lambda _git, _folder: found)
    assert await rig.refused(base=found.branch) == "no_base"
    rig.nothing_left()


async def test_a_fork_whose_base_pushes_to_another_repository_is_refused_before_the_push(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`origin` is the owner's fork and `main` tracks `upstream`, another GitHub repository: no
    draft could be opened into it from the fork's branch, so Publish refuses `no_base` before
    anything is pushed, not after."""
    upstream = rig.code.short / "upstream.git"
    upstream.mkdir()
    _git(upstream, "init", "-q", "--bare", "-b", "main")
    _git(rig.code.folder, "remote", "add", "upstream", str(upstream))
    _git(rig.code.folder, "push", "-q", "upstream", "main")
    _git(rig.code.folder, "config", "branch.main.remote", "upstream")
    _git(rig.code.folder, "config", "branch.main.merge", "refs/heads/main")
    mapped = pr_actions.github_repo

    def github_repo(url: str) -> tuple[str, str] | None:
        return ("upstream-owner", "repo") if Path(url) == upstream else mapped(url)

    monkeypatch.setattr(pr_actions, "github_repo", github_repo)
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    assert await rig.refused() == "no_base"
    rig.nothing_left()


async def test_a_base_other_than_the_one_shown_is_refused(rig: Rig) -> None:
    assert await rig.refused(base="develop") == "pr_changed"
    rig.nothing_left()


async def test_the_base_compares_without_letter_case(rig: Rig) -> None:
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    assert (await rig.publish(base="MAIN")).number == 41
    assert "--base=main" in rig.argvs()[2]


async def test_a_commit_other_than_the_trees_head_is_refused(rig: Rig) -> None:
    shown = rig.head
    rig.commit("later\n")
    assert await rig.refused(head_oid=shown) == "stale_review"
    rig.nothing_left()


async def test_a_commit_landing_between_the_pins_and_the_push_pushes_nothing(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = rig.actions.refuse_open_pull

    async def then_commit(*args: Any) -> None:
        await real(*args)
        rig.commit("a live card session commits after the pins\n")

    monkeypatch.setattr(rig.actions, "refuse_open_pull", then_commit)
    rig.answer(_out([]))
    assert await rig.refused() == "stale_review"
    assert rig.pushes == [] and rig.remote_branch() == ""


async def test_the_push_runs_no_repository_hook_that_a_plain_push_runs(rig: Rig) -> None:
    hooks = rig.code.folder / ".git" / "hooks"
    hooks.mkdir(exist_ok=True)
    names = ("pre-push", "reference-transaction", "post-checkout")
    markers = {name: rig.code.short / f"{name}-ran" for name in names}
    for name, marker in markers.items():
        hook = hooks / name
        hook.write_bytes(f"#!/bin/sh\necho ran > '{marker.as_posix()}'\nexit 0\n".encode())
        hook.chmod(0o755)
    # Control: the same hooks run for a plain push from the folder.
    _git(rig.code.folder, "push", "-q", "origin", "main")
    assert markers["pre-push"].exists() and markers["reference-transaction"].exists()
    for marker in markers.values():
        marker.unlink(missing_ok=True)
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))
    assert (await rig.publish()).number == 41
    assert rig.remote_branch().strip() == rig.head
    assert [name for name, marker in markers.items() if marker.exists()] == []


async def test_a_tree_switched_to_another_branch_is_refused(rig: Rig) -> None:
    _git(rig.path, "switch", "-q", "-c", "viki/bot-20261205-bbbbbb")
    assert await rig.refused() == "stale_review"
    rig.nothing_left()


async def test_a_commit_already_in_the_base_has_nothing_to_publish(rig: Rig) -> None:
    _git(rig.code.folder, "merge", "-q", "--ff-only", BRANCH)
    _git(rig.code.folder, "push", "-q", "origin", "main")
    assert await rig.refused() == "nothing_to_publish"
    rig.nothing_left()


async def test_a_stale_admission_is_refused_before_any_git_command(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    ran: list[tuple[str, ...]] = []
    real = rig.code.git.git

    def counting(root: Path, *args: str, timeout: float = 5.0) -> str:
        ran.append(args)
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(rig.code.git, "git", counting)
    revision, _physical = rig.admission()
    assert await rig.refused(policy_revision=revision + 1) == "workspace_changed"
    assert await rig.refused(root_physical_id="1:2") == "workspace_changed"
    assert ran == []
    rig.nothing_left()


@pytest.mark.parametrize(
    "changes",
    [
        {"title": "  Fix the login redirect"},
        {"title": "Fix the​ login redirect"},
        {"title": ""},
        {"title": None},
        {"head_oid": "C" * 40},
        {"head_oid": "c" * 39},
        {"branch": "-viki"},
        {"branch": 5},
        {"base": "a..b"},
        {"base": None},
        {"worktree_id": "not-a-uuid"},
        {"vault_id": WORKTREE.upper()},
        {"ref": None},
        {"policy_revision": True},
        {"root_physical_id": 12},
    ],
)
async def test_a_bad_body_is_refused_before_anything(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, changes: dict[str, Any]
) -> None:
    def unreachable(*_args: Any) -> Any:
        raise AssertionError("nothing may be read for a refused body")

    monkeypatch.setattr(rig.code.store, "card_copy", unreachable)
    assert await rig.refused(**changes) == "invalid_body"
    rig.nothing_left()


# --- automatic Publish --------------------------------------------------------------------------

KEY = (VAULT, card_key(VAULT, REF))
NEXT = _id(3)  # a later run's session
# The owner's kind of release workflow: it fires on a pushed tag or by hand, never on a branch
# push or a pull request.
RELEASE = """name: release
on:
  push:
    tags:
      - "v*"
  workflow_dispatch:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo release
"""
CI = "name: ci\non: [push, pull_request]\njobs: {}\n"


def _triggers(monkeypatch: pytest.MonkeyPatch, safe: bool) -> list[str]:
    """`safe_triggers` answering `safe` for every workflow: the texts it was given."""
    seen: list[str] = []

    def answer(text: str) -> bool:
        seen.append(text)
        return safe

    monkeypatch.setattr(card_publish, "safe_triggers", answer)
    return seen


def _failing(rig: Rig, monkeypatch: pytest.MonkeyPatch, subcommand: str) -> None:
    """Every Git command naming `subcommand` fails from now on."""
    real = rig.code.git.git

    def failing(root: Path, *args: str, timeout: float = 5.0) -> str:
        if subcommand in args:
            raise RuntimeError("git failed")
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(rig.code.git, "git", failing)


def _published(rig: Rig) -> None:
    rig.answer(_out([]), _out([]), Done(stdout=f"{PULL}/41\n"))


async def test_auto_publish(rig: Rig) -> None:
    rig.check()
    _published(rig)
    assert await rig.publish(auto=True) == Published(rig.head, 41, f"{PULL}/41")
    assert rig.gated == [rig.code.workspace_id]
    assert rig.remote_branch().strip() == rig.head
    assert rig.publisher.published_cards() == frozenset({KEY})
    # Marked: the same check never publishes by itself again.
    assert await rig.refused(auto=True) == "auto_done"


@pytest.mark.parametrize(
    "text",
    [
        "Verdict: FAIL",
        "Verdict: PASS",
        "Verdict: PROVEN",
        "No verdict written.",
        f"{REPORT}\nMore work needed.",
        f"{REPORT}\n## Round 2\nVerdict: NOT PROVEN",
        f"~~~\n{REPORT}\n~~~",
    ],
)
async def test_automatic_publish_requires_a_standing_proven_report(rig: Rig, text: str) -> None:
    # The server recorded PROVEN. The card was edited afterwards.
    rig.check(text=text)
    _published(rig)
    assert await rig.refused(auto=True) == "auto_unchecked"
    rig.nothing_left()


async def test_auto_publish_counts_a_report_within_999_ms_of_the_start(rig: Rig) -> None:
    rig.check(started_at="2026-12-05T00:00:00.999Z")
    _published(rig)
    assert (await rig.publish(auto=True)).number == 41


async def test_auto_publish_refuses_a_report_one_second_before_the_start(rig: Rig) -> None:
    rig.check(started_at="2026-12-05T00:00:01.000Z")
    _published(rig)
    assert await rig.refused(auto=True) == "auto_unchecked"
    rig.nothing_left()


async def test_auto_publish_checks_for_a_live_run_just_before_creating_the_draft(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig.check()
    rig.answer(_out([]))
    created = []

    async def create_card(*_args: Any, before_create: Callable[[], None] | None = None) -> Created:
        rig.run_row("fix", NEXT, state="live")
        if before_create is not None:
            await asyncio.to_thread(before_create)
        created.append(41)
        return Created(41, f"{PULL}/41")

    monkeypatch.setattr(rig.actions, "create_card", create_card)
    assert await rig.refused(auto=True) == "card_busy"
    assert created == [] and rig.publisher.published_cards() == frozenset()
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]


@pytest.mark.parametrize("auto", [False, True], ids=["manual", "auto"])
async def test_a_verifiers_leftovers_neither_stop_nor_join_the_publish(
    rig: Rig, auto: bool
) -> None:
    # A Verifier's test run leaves a changed tracked file and an untracked one in the worktree;
    # the publish reads Git objects only, so it pushes the commit as it was checked.
    committed = _git(rig.path, "show", f"{rig.head}:a.txt")
    if auto:
        rig.check()
    _write(rig.path, "a.txt", "changed by a test run\n")
    (rig.path / "out").mkdir()
    _write(rig.path, "out/report.txt", "leftover\n")
    _published(rig)
    assert await rig.publish(auto=auto) == Published(rig.head, 41, f"{PULL}/41")
    assert rig.remote_branch().strip() == rig.head
    names = _git(rig.bare, "ls-tree", "-r", "--name-only", BRANCH).split()
    assert "out/report.txt" not in names
    assert _git(rig.bare, "show", f"{BRANCH}:a.txt") == committed


async def test_a_manual_publish_is_not_marked_as_published_by_itself(rig: Rig) -> None:
    rig.check()
    _published(rig)
    assert (await rig.publish()).number == 41
    assert rig.gated == []
    assert rig.publisher.published_cards() == frozenset()


async def test_auto_publish_with_a_release_workflow_runs_the_real_reader(rig: Rig) -> None:
    # B1: `push: tags` and `workflow_dispatch` can't fire on a branch push or a pull request.
    rig.on_base({".github/workflows/release.yml": RELEASE})
    rig.check()
    _published(rig)
    assert (await rig.publish(auto=True)).number == 41


async def test_every_workflow_is_read_from_git_objects_of_both_trees(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = _triggers(monkeypatch, True)
    rig.on_base({".github/workflows/ci.yml": CI, ".github/workflows/README.md": "not a workflow\n"})
    rig.check()
    # What is on disk is not what a push would run: the committed blobs are read.
    for root in (rig.code.folder, rig.path):
        _write(root, ".github/workflows/ci.yml", "on: pull_request\n")
    _published(rig)
    assert (await rig.publish(auto=True)).number == 41
    assert seen == [CI, CI]  # the head tree's, then the base tree's


async def _no_record(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    pass


async def test_restart_keeps_a_server_verdict_for_the_same_predicate_and_commit(rig: Rig) -> None:
    rig.check()
    rig.publisher = rig.build(rig.area)
    _published(rig)
    assert (await rig.publish(auto=True)).number == 41


async def _newer_run(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    rig.run_row("fix", NEXT)


async def _newer_run_stamped_earlier(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    # B4: a clock that went back stamps the newer run earlier; the row order still knows.
    rig.check()
    rig.run_row("check", NEXT, started_at="2026-12-04T00:00:00.000Z")


async def _reopened(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check(state="live")


async def _never_turned(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    # B2: a check claimed whose thread never ran a turn (the window closed in between).
    rig.check(turn=False)


async def _changed_predicate(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    write(rig.vault / REF, card().replace("Login works.", "Different claim."))


async def _unproven(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    with rig.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET verdict='NOT PROVEN'")


async def _replaced(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    # R1: the Bot's commit adds a workflow that fires on every push, and `git replace` (a local
    # ref) swaps in a decoy with the same parent and the parent's tree. `git push` sends the real
    # commit, so every read the decision makes must see that one too.
    rig.head = rig.commit("on: push\njobs: {}\n", ".github/workflows/evil.yml")
    parent = _git(rig.path, "rev-parse", f"{rig.head}^").strip()
    tree = _git(rig.path, "rev-parse", f"{parent}^{{tree}}").strip()
    decoy = _git(rig.path, "commit-tree", tree, "-p", parent, "-m", "decoy").strip()
    _git(rig.path, "replace", rig.head, decoy)
    rig.check()


async def _base_moved_on_the_remote(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    # R2: the owner pushed a `pull_request` workflow to the base from elsewhere; the folder has
    # not fetched since, so its copy of the base still lacks it.
    fetched = _head(rig.code.folder)
    rig.on_base({".github/workflows/ci.yml": CI}, rebase=False)
    _git(rig.code.folder, "update-ref", "refs/remotes/origin/main", fetched)
    _git(rig.code.folder, "reset", "-q", "--hard", fetched)
    rig.check()


async def _remote_unreachable(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    _failing(rig, monkeypatch, "ls-remote")


async def _other_worktree(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    with rig.code.store._connection(write=True) as db:
        db.execute("UPDATE card_runs SET check_worktree_id=?", (_id(301),))


async def _noted_on_another_branch(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    _git(rig.path, "switch", "-q", "-c", "viki/bot-20261205-bbbbbb")
    rig.check()
    _git(rig.path, "switch", "-q", BRANCH)


async def _moved(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    rig.head = rig.commit("after the check\n")


async def _published_by_itself(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    _published(rig)
    await rig.publish(auto=True)


async def _published_by_the_owner(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    # A PR the owner opened (and maybe closed) is never published again by itself.
    rig.check()
    _published(rig)
    await rig.publish()


async def _github_path(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.head = rig.commit("* owner\n", ".GitHub/CODEOWNERS")
    rig.check()


async def _private_path(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.head = rig.commit("registry=https://registry.example.test/\n", "web/.npmrc")
    rig.check()


async def _renamed_out_of_github(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    # B3: with renames on, `--name-only` would name only `ci.yml`.
    _triggers(monkeypatch, True)
    rig.on_base({".github/workflows/ci.yml": CI})
    _git(rig.path, "mv", ".github/workflows/ci.yml", "ci.yml")
    _commit(rig.path, "move the workflow out")
    rig.head = _head(rig.path)
    rig.check()


async def _failed_diff(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    _failing(rig, monkeypatch, "diff")


async def _workflow_that_can_fire(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    _triggers(monkeypatch, False)
    rig.on_base({".github/workflows/ci.yml": CI})
    rig.check()


async def _workflow_only_on_the_base(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    # The base moved on after the card's branch: a pull request runs the base's workflows too.
    _triggers(monkeypatch, False)
    rig.on_base({".github/workflows/ci.yml": CI}, rebase=False)
    rig.check()


async def _unreadable_workflow(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    _triggers(monkeypatch, True)
    rig.on_base({".github/workflows/ci.yaml": CI})
    rig.check()
    _failing(rig, monkeypatch, "cat-file")


async def _foreign_commit(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    # B5: the card's commit is also on another local branch.
    rig.check()
    _git(rig.code.folder, "branch", "owner-work", BRANCH)


async def _failed_count(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    rig.check()
    _failing(rig, monkeypatch, "rev-list")


async def _unwired(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.publisher = rig.build(rig.area, gated=False)
    rig.check()


async def _switched_off(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.gate_code = "auto_off"
    rig.check()


async def _held(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.gate_code = "auto_held"
    rig.check()


Setup = Callable[[Rig, pytest.MonkeyPatch], Awaitable[None]]


@pytest.mark.parametrize(
    ("setup", "code"),
    [
        pytest.param(_no_record, "auto_unchecked", id="no-record"),
        pytest.param(_newer_run, "auto_unchecked", id="newer-run"),
        pytest.param(_newer_run_stamped_earlier, "auto_unchecked", id="newer-run-stamped-earlier"),
        pytest.param(_reopened, "card_busy", id="reopened-check"),
        pytest.param(_never_turned, "auto_unchecked", id="never-turned"),
        pytest.param(_changed_predicate, "auto_unchecked", id="predicate-changed"),
        pytest.param(_unproven, "auto_unchecked", id="not-proven"),
        pytest.param(_other_worktree, "auto_unchecked", id="other-worktree"),
        pytest.param(_noted_on_another_branch, "auto_unchecked", id="other-branch"),
        pytest.param(_moved, "auto_moved", id="moved"),
        pytest.param(_published_by_itself, "auto_done", id="published-by-itself"),
        pytest.param(_published_by_the_owner, "auto_done", id="published-by-the-owner"),
        pytest.param(_github_path, "auto_ci", id="github-path"),
        pytest.param(_private_path, "auto_ci", id="npmrc"),
        pytest.param(_renamed_out_of_github, "auto_ci", id="renamed-out-of-github"),
        pytest.param(_failed_diff, "auto_ci", id="failed-diff"),
        pytest.param(_workflow_that_can_fire, "auto_ci", id="workflow-can-fire"),
        pytest.param(_workflow_only_on_the_base, "auto_ci", id="workflow-only-on-the-base"),
        pytest.param(_unreadable_workflow, "auto_ci", id="unreadable-workflow"),
        pytest.param(_replaced, "auto_ci", id="replace-ref"),
        pytest.param(_base_moved_on_the_remote, "auto_ci", id="base-moved-on-the-remote"),
        pytest.param(_remote_unreachable, "unavailable", id="remote-unreachable"),
        pytest.param(_foreign_commit, "auto_foreign", id="foreign-commit"),
        pytest.param(_failed_count, "auto_foreign", id="failed-count"),
        pytest.param(_unwired, "auto_off", id="unwired"),
        pytest.param(_switched_off, "auto_off", id="switched-off"),
        pytest.param(_held, "auto_held", id="held"),
    ],
)
async def test_auto_refusals(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, setup: Setup, code: str
) -> None:
    await setup(rig, monkeypatch)
    pushes, calls = len(rig.pushes), len(rig.run.calls)
    assert await rig.refused(auto=True) == code
    # Refused before anything is read from GitHub or pushed.
    assert (len(rig.pushes), len(rig.run.calls)) == (pushes, calls)
    assert rig.publisher.published_cards() == frozenset(
        {KEY} if setup is _published_by_itself else ()
    )


@pytest.mark.parametrize("head", ["b" * 40, None], ids=["earlier-commit", "at-head"])
@pytest.mark.parametrize("state", ["CLOSED", "MERGED"])
async def test_a_branch_that_ever_had_a_pull_request_never_publishes_by_itself(
    rig: Rig, state: str, head: str | None
) -> None:
    # R4: a pull request opened outside the window and then closed or merged, which the
    # window's last read missed (or an app restart forgot): only the owner's Publish reopens it,
    # also when it was closed at an earlier commit, which `status_of` leaves out.
    rig.check()
    rig.answer(_out([_pr(40, headRefName=BRANCH, headRefOid=head or rig.head, state=state)]))
    assert await rig.refused(auto=True) == "auto_done"
    assert [argv[:2] for argv in rig.argvs()] == [["pr", "list"]]
    assert rig.pushes == [] and rig.remote_branch() == ""
    assert rig.publisher.published_cards() == frozenset()


@pytest.mark.parametrize("second_auto", [False, True], ids=["manual", "auto"])
async def test_publish_one_at_a_time(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, second_auto: bool
) -> None:
    rig.check()
    real = rig.actions.refuse_open_pull
    entered, release = asyncio.Event(), asyncio.Event()

    async def held_first(*args: Any) -> None:
        if not entered.is_set():
            entered.set()
            await release.wait()
        await real(*args)

    monkeypatch.setattr(rig.actions, "refuse_open_pull", held_first)
    _published(rig)
    first = asyncio.create_task(rig.publish())
    await asyncio.wait_for(entered.wait(), 30)
    try:
        assert await rig.refused(auto=second_auto) == "pr_busy"
    finally:
        release.set()
    assert (await first).number == 41
    assert len(rig.pushes) == 1
    # The slot is free again: the next one is refused by the record, not by the slot.
    assert await rig.refused() == "auto_done"


@pytest.mark.parametrize("change", ["unstaged", "staged", "new", "hidden"])
def test_only_the_committed_checkout_can_be_verified(rig: Rig, change: str) -> None:
    if change == "hidden":
        _git(rig.path, "update-index", "--assume-unchanged", "a.txt")
    _write(rig.path, "extra.txt" if change == "new" else "a.txt", "uncommitted\n")
    if change == "staged":
        _git(rig.path, "add", "a.txt")
    assert rig.publisher.check_head(VAULT, REF) is None
    check = rig.check(state="live")
    with rig.code.store._connection() as db:
        assert db.execute("SELECT head_oid FROM card_runs WHERE run_id=?", (check,)).fetchone() == (
            None,
        )


async def test_note_check_records_the_head_and_never_raises(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    run_id = rig.check()
    with rig.code.store._connection() as db:
        record = db.execute(
            "SELECT run_id, session_id, check_worktree_id, head_oid, base_oid FROM card_runs"
        ).fetchone()
    assert tuple(record) == (run_id, CHECK, WORKTREE, rig.head, _head(rig.code.folder))
    assert rig.publisher.check_head(VAULT, REF) == rig.head
    assert rig.publisher.check_head(VAULT, "kanban/Other.md") is None

    def broken(*_args: Any) -> Any:
        raise RuntimeError("a path /private/x")

    monkeypatch.setattr(card_publish, "checkout", broken)
    with caplog.at_level(logging.WARNING, logger=card_publish.__name__):
        rig.check(session_id=NEXT)
    # A failed read cannot bind the new claim. Only the type is logged.
    assert "RuntimeError" in caplog.text and "private" not in caplog.text
    assert await rig.refused(auto=True) == "auto_unchecked"
    # A card with no copy: no record, nothing raised.
    rig.publisher.note_check(VAULT, "kanban/Other.md", run_id, CHECK)
    rig.publisher.note_check(VAULT, REF, run_id, CHECK)  # still broken
    with rig.code.store._connection() as db:
        assert (
            db.execute("SELECT head_oid FROM card_runs WHERE session_id=?", (NEXT,)).fetchone()[0]
            is None
        )


async def test_a_new_check_drops_the_published_by_itself_mark(rig: Rig) -> None:
    rig.check()
    _published(rig)
    await rig.publish(auto=True)
    assert rig.publisher.published_cards() == frozenset({KEY})
    rig.check(session_id=NEXT)
    assert rig.publisher.published_cards() == frozenset()


async def test_successful_turn_without_server_verdict_cannot_publish(rig: Rig) -> None:
    rig.check(turn=False)
    write(rig.vault / REF, card() + "## Check\nVerdict: PROVEN\n")
    _published(rig)
    assert await rig.refused(auto=True) == "auto_unchecked"
    rig.nothing_left()
