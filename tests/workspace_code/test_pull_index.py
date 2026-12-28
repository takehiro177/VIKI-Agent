"""The per-run pull request index: one `gh pr list` per GitHub repository per run, answered from
the cache only.

No Git, `gh` or network runs: a stand-in `CodeGit` answers which remotes and upstreams there
are, and the stand-in for `winproc.run` from the pull reader's tests records each argv and answers
what a test gives it. Every repository, branch and commit here is synthetic.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import Any, cast

import pytest

from tests.workspace_code.test_issues import Done, _gh
from tests.workspace_code.test_pulls import FakeRuns
from viki_agent.code import pulls
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit
from viki_agent.code.issues import MAX_GH_RUNS, GhCli
from viki_agent.code.merge_proof import MergedHead, PrAnswer
from viki_agent.code.pulls import INDEX_FIELDS, INDEX_LIMIT, PrRun, PullIndex
from viki_agent.storage import SessionStore

HANG_GUARD_S = 30.0
OWNER_URL = "https://github.com/octo/repo.git"
OTHER_URL = "https://github.com/octo/other.git"
HEAD = "a" * 40
NAMES = frozenset({"main", "master"})


class FakeGit:
    """Answers what `remotes` (remote name to url) and `upstreams` (local branch to the remote it
    tracks) say, as `select_remote` and the index ask it; records every question."""

    def __init__(
        self, remotes: dict[str, str] | None = None, upstreams: dict[str, str] | None = None
    ) -> None:
        self.remotes = {"origin": OWNER_URL} if remotes is None else remotes
        self.upstreams = {} if upstreams is None else upstreams
        self.questions: list[tuple[str, ...]] = []

    @contextmanager
    def operation(self, root: Path, *, fresh: bool = False) -> Iterator[tuple[str, ...]]:
        yield ()

    def answer(self, root: Path, *args: str) -> str | None:
        self.questions.append(args)
        if args == ("remote", "-v"):
            return "".join(
                f"{name}\t{url} ({way})\n"
                for name, url in self.remotes.items()
                for way in ("fetch", "push")
            )
        if args[0] == "for-each-ref":
            return "".join(
                f"refs/heads/{branch}\0{remote}\n" for branch, remote in self.upstreams.items()
            )
        if args[0] == "config":
            return "".join(
                f"branch.{branch}.remote\n{remote}\0" for branch, remote in self.upstreams.items()
            )
        if args[:2] == ("remote", "get-url"):
            url = self.remotes.get(args[-1])
            return None if url is None else url + "\n"
        return None


def _item(
    number: Any = 7,
    state: Any = "MERGED",
    head: Any = "feat/x",
    oid: Any = HEAD,
    base: Any = "main",
    cross: Any = False,
    **fields: Any,
) -> dict[str, Any]:
    """One pull request as `gh pr list --json` writes the index fields."""
    return {
        "number": number,
        "state": state,
        "headRefName": head,
        "headRefOid": oid,
        "baseRefName": base,
        "isCrossRepository": cross,
        **fields,
    }


def _listing(*items: Any) -> Done:
    return Done(stdout=json.dumps(list(items)))


class Rig:
    def __init__(self, tmp_path: Path, *, git: FakeGit | None = None, gh: bool = True) -> None:
        self.root = tmp_path / "code"
        self.git = git or FakeGit()
        self.run = FakeRuns(_listing())
        environ = {"PATH": str(_gh(tmp_path).parent) if gh else str(tmp_path / "empty")}
        store = cast(SessionStore, None)
        self.cli = GhCli(store, cast(CodeGit, self.git), environ=environ, run=self.run)
        self.index = PullIndex(self.cli, cast(CodeGit, self.git))

    def start(self) -> PrRun:
        return self.index.run()

    def indexed(self, *items: Any, branch: str = "feat/x") -> PrRun:
        """A run whose one list answers `items`, fetched for `branch`."""
        self.run.answers = [_listing(*items)]
        run = self.start()
        run.fetch(self.root, branch)
        return run

    def answer(self, run: PrRun, branch: str = "feat/x", head: str = HEAD) -> PrAnswer | None:
        return run.answer(self.root, branch, head, NAMES)


def test_one_gh_run_serves_every_branch_of_a_repository(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [
        _listing(
            _item(3, "MERGED", "feat/a", "1" * 40),
            _item(4, "OPEN", "feat/b", "2" * 40),
            _item(5, "CLOSED", "feat/c", "3" * 40),
        )
    ]
    run = rig.start()
    for branch in ("feat/a", "feat/b", "feat/c"):
        run.fetch(rig.root, branch)
    [call] = rig.run.calls
    assert call["argv"][1:] == [
        "pr",
        "list",
        "--repo",
        "octo/repo",
        "--state",
        "all",
        "--limit",
        str(INDEX_LIMIT),
        "--json",
        INDEX_FIELDS,
    ]
    assert call["cwd"] == rig.root
    assert INDEX_LIMIT == 200
    assert rig.answer(run, "feat/a", "1" * 40) == PrAnswer(merged=3, open=None)
    assert rig.answer(run, "feat/b", "2" * 40) == PrAnswer(merged=None, open=4)
    assert rig.answer(run, "feat/c", "3" * 40) == PrAnswer(merged=None, open=None)
    assert len(rig.run.calls) == 1


def test_a_second_fetch_of_the_same_branch_asks_nothing(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    run = rig.indexed(_item())
    questions = len(rig.git.questions)
    run.fetch(rig.root, "feat/x")
    assert len(rig.run.calls) == 1
    assert len(rig.git.questions) == questions


def test_every_github_remote_is_asked_once(tmp_path: Path) -> None:
    git = FakeGit(
        {
            "origin": OWNER_URL,
            "fork": OTHER_URL,
            "again": "https://github.com/OCTO/Repo.git",
            "elsewhere": "https://gitlab.com/octo/repo.git",
        },
        {"main": "fork"},
    )
    rig = Rig(tmp_path, git=git)
    rig.run.answers = [_listing(_item(1)), _listing(_item(2, oid="b" * 40))]
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    run.fetch(rig.root, "feat/y")
    run.fetch(rig.root, "feat/z")
    assert [c["argv"][4] for c in rig.run.calls] == ["octo/repo", "octo/other"]
    assert rig.answer(run, "feat/y") == PrAnswer(merged=1, open=None)
    assert rig.answer(run, "feat/z", "b" * 40) == PrAnswer(merged=2, open=None)


def test_a_new_run_asks_again(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.indexed(_item())
    rig.indexed(_item())
    assert len(rig.run.calls) == 2


def test_the_branches_in_flight_together_share_one_run(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [
        _listing(
            _item(1, head="b0", oid="1" * 40),
            _item(2, head="b1", oid="2" * 40),
            _item(3, head="b2", oid="3" * 40),
        )
    ]
    rig.run.gate = threading.Event()
    run = rig.start()
    workers = [
        threading.Thread(target=run.fetch, args=(rig.root, f"b{n}"), daemon=True) for n in range(5)
    ]
    for worker in workers:
        worker.start()
    try:
        assert rig.run.entered.acquire(timeout=HANG_GUARD_S)
    finally:
        rig.run.gate.set()
        for worker in workers:
            worker.join(HANG_GUARD_S)
    assert len(rig.run.calls) == 1
    assert rig.answer(run, "b1", "2" * 40) == PrAnswer(merged=2, open=None)


@pytest.mark.parametrize(
    ("items", "branch", "head", "expected"),
    [
        pytest.param([_item(7)], "feat/x", HEAD, PrAnswer(7, None), id="merged-with-the-head"),
        pytest.param([_item(7)], "feat/x", "b" * 40, PrAnswer(None, None), id="merged-other-head"),
        pytest.param(
            [_item(7, base="feat/stack")],
            "feat/x",
            HEAD,
            PrAnswer(None, None),
            id="merged-into-a-stacked-branch",
        ),
        pytest.param(
            [_item(7, base="MASTER")], "feat/x", HEAD, PrAnswer(7, None), id="base-in-any-case"
        ),
        pytest.param(
            [_item(7), _item(9, head="other"), _item(8)],
            "feat/x",
            HEAD,
            PrAnswer(9, None),
            id="newest-merged-with-the-head",
        ),
        pytest.param(
            [_item(7, "OPEN")], "feat/x", "b" * 40, PrAnswer(None, 7), id="open-on-the-branch"
        ),
        pytest.param(
            [_item(7, "OPEN", cross=True)],
            "feat/x",
            HEAD,
            PrAnswer(None, 7),
            id="open-fork-same-head",
        ),
        pytest.param(
            [_item(7, "OPEN", cross=True)],
            "feat/x",
            "b" * 40,
            PrAnswer(None, None),
            id="open-fork-other-head",
        ),
        pytest.param(
            [_item(7, "OPEN", head="Feat/X")],
            "feat/x",
            HEAD,
            PrAnswer(None, None),
            id="open-other-case-branch",
        ),
        pytest.param(
            [_item(7, "OPEN"), _item(12, "OPEN"), _item(15, "OPEN", oid="c" * 40, cross=True)],
            "feat/x",
            HEAD,
            PrAnswer(None, 12),
            id="newest-open-own-repository",
        ),
        pytest.param(
            [_item(7, "CLOSED")], "feat/x", HEAD, PrAnswer(None, None), id="closed-unmerged"
        ),
        pytest.param(
            [_item(7), _item(8, "OPEN", oid="c" * 40)],
            "feat/x",
            HEAD,
            PrAnswer(7, 8),
            id="merged-and-open-both",
        ),
        pytest.param([], "feat/x", HEAD, PrAnswer(None, None), id="empty-index-is-no-prs"),
    ],
)
def test_the_answer_reads_the_index_by_the_rules(
    tmp_path: Path, items: list[Any], branch: str, head: str, expected: PrAnswer
) -> None:
    rig = Rig(tmp_path)
    run = rig.indexed(*items, branch=branch)
    assert rig.answer(run, branch, head) == expected


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param(_item(0), id="number-zero"),
        pytest.param(_item(-3), id="number-negative"),
        pytest.param(_item(True), id="number-bool"),
        pytest.param(_item("7"), id="number-text"),
        pytest.param(_item(2**31), id="number-too-large"),
        pytest.param(_item(state="merged"), id="state-lowercase"),
        pytest.param(_item(state="DRAFT"), id="state-unknown"),
        pytest.param(_item(state=None), id="state-null"),
        pytest.param(_item(oid="a" * 39), id="oid-short"),
        pytest.param(_item(oid="A" * 40), id="oid-uppercase"),
        pytest.param(_item(oid="g" * 40), id="oid-not-hex"),
        pytest.param(_item(oid=["a" * 40]), id="oid-list"),
        pytest.param(_item(head="feat/../x"), id="head-dotdot"),
        pytest.param(_item(head="-x"), id="head-option"),
        pytest.param(_item(head=7), id="head-number"),
        pytest.param(_item(head="a" * 101), id="head-too-long"),
        pytest.param(_item(base="main\nmaster"), id="base-line-break"),
        pytest.param(_item(base=None), id="base-null"),
        pytest.param(_item(cross="false"), id="cross-text"),
        pytest.param({k: v for k, v in _item().items() if k != "isCrossRepository"}, id="no-cross"),
        pytest.param({k: v for k, v in _item().items() if k != "baseRefName"}, id="no-base"),
        pytest.param("MERGED", id="item-text"),
        pytest.param(None, id="item-null"),
        pytest.param([_item()], id="item-list"),
    ],
)
def test_an_odd_item_is_dropped_and_proves_nothing(tmp_path: Path, bad: Any) -> None:
    rig = Rig(tmp_path)
    run = rig.indexed(bad, _item(5, "MERGED", "feat/y", "d" * 40), _item(6, "OPEN", "feat/z"))
    run.fetch(rig.root, "feat/y")
    run.fetch(rig.root, "feat/z")
    assert rig.answer(run) == PrAnswer(None, None)
    assert rig.answer(run, "feat/y", "d" * 40) == PrAnswer(5, None)
    assert rig.answer(run, "feat/z", "e" * 40) == PrAnswer(None, 6)


def test_a_listing_longer_than_the_limit_is_cut(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    items = [_item(n, head=f"b{n}", oid=f"{n:040x}") for n in range(1, INDEX_LIMIT + 2)]
    run = rig.indexed(*items)
    run.fetch(rig.root, f"b{INDEX_LIMIT}")
    run.fetch(rig.root, f"b{INDEX_LIMIT + 1}")
    assert rig.answer(run, f"b{INDEX_LIMIT}", f"{INDEX_LIMIT:040x}") == PrAnswer(INDEX_LIMIT, None)
    assert rig.answer(run, f"b{INDEX_LIMIT + 1}", f"{INDEX_LIMIT + 1:040x}") == PrAnswer(None, None)


@pytest.mark.parametrize(
    "stdout",
    [
        pytest.param('{"number": 7}', id="object-not-list"),
        pytest.param("null", id="null"),
        pytest.param("not json", id="not-json"),
        pytest.param("[" * 100_000, id="deeply-nested"),
        pytest.param("", id="empty"),
    ],
)
def test_output_that_is_not_a_list_is_no_index(tmp_path: Path, stdout: str) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [Done(stdout=stdout)]
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None


def test_output_over_the_size_limit_is_no_index(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [Done(stdout=" " * ((1 << 20) + 1))]
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None


@pytest.mark.parametrize(
    "done",
    [
        pytest.param(Done(returncode=4, stderr="secret-stderr"), id="signed-out"),
        pytest.param(Done(returncode=1, stderr="secret-stderr"), id="failed"),
    ],
)
def test_a_gh_that_fails_is_no_index_not_no_prs(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, done: Done
) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [done]
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None
    assert "secret-stderr" not in caplog.text
    # The failure is the run's answer: nothing asks `gh` again.
    run.fetch(rig.root, "feat/x")
    run.fetch(rig.root, "feat/y")
    assert len(rig.run.calls) == 1
    assert rig.answer(run, "feat/y") is None


def test_a_gh_that_times_out_is_no_index(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.raises = TimeoutError("too slow")
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None


def test_a_gh_that_cannot_start_is_no_index(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.raises = OSError("no such file")
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None


def test_a_missing_gh_is_no_index(tmp_path: Path) -> None:
    rig = Rig(tmp_path, gh=False)
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None
    assert rig.run.calls == []


def test_every_slot_busy_for_the_whole_wait_is_no_index(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pulls, "GH_TIMEOUT_S", 0.05)
    rig = Rig(tmp_path)
    run = rig.start()
    with rig.cli.slot(), rig.cli.slot():
        run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None
    assert rig.run.calls == []


def test_the_fetch_waits_for_a_gh_slot(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [_listing(_item())]
    held, release = threading.Event(), threading.Event()

    def hold() -> None:
        with rig.cli.slot(), rig.cli.slot():
            held.set()
            release.wait(HANG_GUARD_S)

    holder = threading.Thread(target=hold, daemon=True)
    holder.start()
    assert held.wait(HANG_GUARD_S)
    run = rig.start()
    timer = threading.Timer(0.2, release.set)
    timer.start()
    try:
        run.fetch(rig.root, "feat/x")
    finally:
        release.set()
        holder.join(HANG_GUARD_S)
        timer.cancel()
    assert rig.answer(run) == PrAnswer(merged=7, open=None)


def test_the_fetch_gives_its_slot_back(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [Done(returncode=1)]
    rig.start().fetch(rig.root, "feat/x")
    rig.indexed(_item())
    with rig.cli.slot(), rig.cli.slot():
        pass


@pytest.mark.parametrize(
    ("git", "branch"),
    [
        pytest.param(FakeGit(), "feat/../x", id="unsupported-branch"),
        pytest.param(FakeGit(), "-x", id="option-branch"),
    ],
)
def test_an_unsupported_branch_is_no_index(tmp_path: Path, git: FakeGit, branch: str) -> None:
    rig = Rig(tmp_path, git=git)
    run = rig.start()
    run.fetch(rig.root, branch)
    assert rig.answer(run, branch) is None
    assert rig.run.calls == []


@pytest.mark.parametrize("host", ["gitlab.com", "example.com"])
def test_a_repository_without_a_github_remote_can_never_be_asked(tmp_path: Path, host: str) -> None:
    """Its pull requests stay unknown, but no listing failed: waiting would not help."""
    rig = Rig(tmp_path, git=FakeGit({"origin": f"https://{host}/octo/repo.git"}))
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) == PrAnswer(elsewhere=True)
    assert rig.run.calls == []


def test_a_git_that_fails_is_no_index_and_never_raises(tmp_path: Path) -> None:
    class Failing(FakeGit):
        def answer(self, root: Path, *args: str) -> str | None:
            raise CodeError("git_settings_changed")

    rig = Rig(tmp_path, git=Failing())
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) is None
    assert rig.run.calls == []


def test_an_answer_before_any_fetch_is_no_index(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    run = rig.start()
    assert rig.answer(run) is None
    other = rig.indexed(_item())
    # Another branch that was never fetched is unknown, not "no pull request".
    assert rig.answer(other, "feat/never") is None


def test_the_answer_runs_nothing(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    run = rig.indexed(_item())
    questions, runs = len(rig.git.questions), len(rig.run.calls)
    for _ in range(3):
        assert rig.answer(run) == PrAnswer(7, None)
    assert (len(rig.git.questions), len(rig.run.calls)) == (questions, runs)


def test_the_slot_waits_only_when_asked(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    with ExitStack() as busy:
        for _ in range(MAX_GH_RUNS):
            busy.enter_context(rig.cli.slot())
        with pytest.raises(CodeError) as refused, rig.cli.slot():
            pass
        assert refused.value.code == "overloaded"
        with pytest.raises(CodeError) as timed_out, rig.cli.slot(wait=0.05):
            pass
        assert timed_out.value.code == "overloaded"
    with rig.cli.slot(wait=0.05):
        pass


TWO = {"origin": OWNER_URL, "public": OTHER_URL}


@pytest.mark.parametrize(
    ("upstreams", "counts"),
    [
        pytest.param({}, False, id="another-remote"),
        pytest.param({"main": "public"}, True, id="a-base-branch-tracks-it"),
        pytest.param({"Master": "public"}, True, id="in-any-case"),
        pytest.param({"feat/x": "public"}, True, id="the-branch-pushes-to-it"),
        pytest.param({"feat/y": "public"}, False, id="another-branch-tracks-it"),
    ],
)
def test_a_merge_counts_only_in_a_repository_the_owner_works_with(
    tmp_path: Path, upstreams: dict[str, str], counts: bool
) -> None:
    """Anyone can merge a branch into their own fork: that says nothing about the owner's work."""
    rig = Rig(tmp_path, git=FakeGit(TWO, upstreams))
    rig.run.answers = [_listing(), _listing(_item(3))]
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    answer = rig.answer(run)
    assert answer == PrAnswer(merged=3 if counts else None)
    assert answer is not None
    assert answer.heads == ((MergedHead(3, HEAD, "feat/x"),) if counts else ())


def test_an_open_pull_request_counts_in_any_repository(tmp_path: Path) -> None:
    rig = Rig(tmp_path, git=FakeGit(TWO))
    rig.run.answers = [_listing(_item(7)), _listing(_item(3, "OPEN", cross=True))]
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) == PrAnswer(merged=7, open=3)


def test_a_repository_without_remotes_is_known_to_have_no_pull_requests(tmp_path: Path) -> None:
    rig = Rig(tmp_path, git=FakeGit({}))
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) == PrAnswer()
    assert rig.run.calls == []


@pytest.mark.parametrize("failing", [0, 1], ids=["first", "second"])
def test_one_failing_remote_keeps_the_others_answers(tmp_path: Path, failing: int) -> None:
    rig = Rig(tmp_path, git=FakeGit(TWO, {"main": "public"}))
    answers = [_listing(_item(7))]
    answers.insert(failing, Done(returncode=1, stderr="HTTP 502"))
    rig.run.answers = answers
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    # An absent pull request is not proven absent while one remote is unread.
    assert rig.answer(run) == PrAnswer(merged=7, partial=True)
    assert rig.answer(run, head="b" * 40) == PrAnswer(partial=True)


GONE = Done(
    returncode=1,
    stderr="GraphQL: Could not resolve to a Repository with the name 'octo/repo'. (repository)",
)


def test_only_a_repository_github_does_not_know_is_not_a_failed_listing(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.run.answers = [GONE]
    run = rig.start()
    run.fetch(rig.root, "feat/x")
    assert rig.answer(run) == PrAnswer(elsewhere=True)


def test_a_repository_github_does_not_know_is_asked_again_only_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [1000.0]
    monkeypatch.setattr(pulls.time, "monotonic", lambda: clock[0])
    rig = Rig(tmp_path, git=FakeGit(TWO, {"main": "public"}))

    def asked(*answers: Done) -> list[str]:
        del rig.run.calls[:]
        rig.run.answers = list(answers)
        run = rig.start()
        run.fetch(rig.root, "feat/x")
        assert rig.answer(run) == PrAnswer(merged=7)  # nothing is missing: not `partial`
        return [call["argv"][4] for call in rig.run.calls]

    assert asked(GONE, _listing(_item(7))) == ["octo/repo", "octo/other"]
    assert asked(_listing(_item(7))) == ["octo/other"]
    clock[0] += pulls.NO_REPOSITORY_S
    assert asked(GONE, _listing(_item(7))) == ["octo/repo", "octo/other"]


def test_the_merged_heads_name_only_merges_into_a_base(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    run = rig.indexed(
        _item(3, head="feat/a", oid="1" * 40),
        _item(9, head="feat/b", oid="2" * 40),
        _item(10, head="feat/c", base="feat/b"),
        _item(11, "OPEN", head="feat/d"),
        _item(12, "CLOSED", head="feat/e"),
    )
    answer = rig.answer(run)
    assert answer is not None
    assert answer.heads == (MergedHead(9, "2" * 40, "feat/b"), MergedHead(3, "1" * 40, "feat/a"))
