"""`merge_proof`: real Git in `tmp_path` for each proof, scripted Git for every way it fails
closed."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import cast

import pytest

from tests.workspace_code.test_code_git import _commit, _git, _repo
from tests.workspace_code.test_code_range import _code_git
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent import winproc
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import GIT_TIMEOUT_S, CodeGit
from viki_agent.code.merge_proof import (
    _DRIVERS,
    MAX_BASES,
    MERGE_TREE_TIMEOUT_S,
    NOT_PROVEN,
    Base,
    Bases,
    NoPrIndex,
    PrAnswer,
    PrIndex,
    Proof,
    candidate_bases,
    prove,
)

BRANCH = "viki/20261203-ab12"
A, B, C, D = "a" * 40, "b" * 40, "c" * 40, "d" * 40
UNUSED = Path("unused")


def _write(root: Path, name: str, text: str) -> None:
    (root / name).write_bytes(text.encode())


def _oid(root: Path, rev: str) -> str:
    return _git(root, "rev-parse", rev).strip()


def _branch(tmp_path: Path, *, conflicting: bool = False) -> Path:
    """`main` with one commit, and `BRANCH` from it with two commits of its own; with
    `conflicting`, `main` then changes the file the branch changed, another way."""
    root = _repo(tmp_path / "repo")
    _write(root, "a.txt", "base\n")
    _commit(root, "base")
    _git(root, "checkout", "-q", "-b", BRANCH)
    _write(root, "b.txt", "feature\n")
    _commit(root, "feature one")
    _write(root, "a.txt", "feature\n")
    _commit(root, "feature two")
    _git(root, "checkout", "-q", "main")
    if conflicting:
        _write(root, "a.txt", "main\n")
        _commit(root, "main's own change")
    return root


class FakeIndex:
    """A `PrIndex` over fixed gh items, answering by the PR rule: the newest merged PR whose
    head is the local head and whose base is a base name, and the newest open PR of the branch.
    It records what `prove` asked."""

    def __init__(self, items: list[dict[str, object]]) -> None:
        self.items = items
        self.asked: list[tuple[str, str, frozenset[str]]] = []
        self.fetched = 0

    def fetch(self, code_root: Path, branch: str) -> None:
        self.fetched += 1

    def answer(
        self, code_root: Path, branch: str, head: str, names: frozenset[str]
    ) -> PrAnswer | None:
        self.asked.append((branch, head, names))
        merged = [
            item
            for item in self.items
            if item["state"] == "MERGED"
            and item["headRefOid"] == head
            and str(item["baseRefName"]).casefold() in names
        ]
        opened = [
            item for item in self.items if item["state"] == "OPEN" and item["headRefName"] == branch
        ]
        return PrAnswer(
            merged=max((int(str(item["number"])) for item in merged), default=None),
            open=max((int(str(item["number"])) for item in opened), default=None),
        )


def _proof(git: CodeGit, root: Path, *, branch: str = BRANCH, pr: PrIndex | None = None) -> Proof:
    bases = candidate_bases(git, root, "main", branch)
    index = NoPrIndex() if pr is None else pr
    head = _oid(root, branch)
    return prove(
        git, root, branch=branch, head=head, bases=bases, pr=index, unpushed=_unique(root, branch)
    )


def _unique(root: Path, branch: str) -> int:
    """`worktree_probe._unpushed`'s count for `branch`, asked at the code root."""
    raw = _git(
        root, "rev-list", "--count", branch, "--not", f"--exclude={branch}", "--branches",
        "--tags", "--remotes",
    )  # fmt: skip
    return int(raw.strip())


@needs_git
def test_a_squash_merged_branch_proves_by_tree_until_the_base_conflicts(tmp_path: Path) -> None:
    root = _branch(tmp_path)
    git = _code_git(tmp_path)
    _git(root, "update-ref", f"refs/remotes/origin/{BRANCH}", _oid(root, BRANCH))  # pushed
    _git(root, "merge", "-q", "--squash", BRANCH)
    _commit(root, "squash")

    proof = _proof(git, root)
    assert proof == Proof(kind="tree", base="refs/heads/main", base_oid=_oid(root, "main"))
    assert proof.merge == "git"

    _write(root, "d.txt", "later\n")
    _commit(root, "an unrelated later commit")
    assert _proof(git, root).kind == "tree"

    _write(root, "b.txt", "rewritten\n")
    _commit(root, "a conflicting later commit")
    assert _proof(git, root) == NOT_PROVEN
    assert NOT_PROVEN.merge is None


@needs_git
def test_a_conflicting_merge_reads_not_proven_without_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """A conflict is an expected answer, so the sweep does not log one warning per row."""
    root = _branch(tmp_path)
    git = _code_git(tmp_path)
    _git(root, "update-ref", f"refs/remotes/origin/{BRANCH}", _oid(root, BRANCH))  # pushed
    _git(root, "merge", "-q", "--squash", BRANCH)
    _commit(root, "squash")
    _write(root, "b.txt", "rewritten\n")
    _commit(root, "a conflicting later commit")

    with caplog.at_level("WARNING"):
        assert _proof(git, root) == NOT_PROVEN
    assert not [r for r in caplog.records if "merge-tree" in r.getMessage()]


@needs_git
def test_an_unpushed_squash_merged_branch_is_not_proven_by_tree(tmp_path: Path) -> None:
    """Its commits are on no other ref: deleting the branch would lose them."""
    root = _branch(tmp_path)
    git = _code_git(tmp_path)
    _git(root, "merge", "-q", "--squash", BRANCH)
    _commit(root, "squash")

    assert _unique(root, BRANCH) == 2
    assert _proof(git, root) == NOT_PROVEN


@needs_git
def test_a_reverted_experiment_on_no_other_ref_is_not_proven_by_tree(tmp_path: Path) -> None:
    """Its net diff is empty, so merge-tree gives main's tree, but its two commits live only
    on the branch."""
    root = _repo(tmp_path / "repo")
    _write(root, "a.txt", "base\n")
    _commit(root, "base")
    _git(root, "checkout", "-q", "-b", BRANCH)
    _write(root, "exp.py", "an experiment\n")
    _commit(root, "experiment")
    (root / "exp.py").unlink()
    _commit(root, "revert experiment")
    _git(root, "checkout", "-q", "main")
    _write(root, "z.txt", "unrelated\n")
    _commit(root, "main moves on")
    git = _code_git(tmp_path)
    bases = candidate_bases(git, root, "main", None)
    head = _oid(root, BRANCH)

    assert _unique(root, BRANCH) == 2
    assert _proof(git, root) == NOT_PROVEN
    for unpushed in (None, 1):
        assert (
            prove(
                git, root, branch=BRANCH, head=head, bases=bases, pr=NoPrIndex(), unpushed=unpushed
            )
            == NOT_PROVEN
        )
    tree = prove(git, root, branch=BRANCH, head=head, bases=bases, pr=NoPrIndex(), unpushed=0)
    assert tree.kind == "tree"  # the same commits, held by another ref, would prove


@needs_git
def test_an_ancestor_of_the_remote_base_proves_while_local_main_is_behind(
    tmp_path: Path,
) -> None:
    root = _branch(tmp_path)
    _git(root, "update-ref", "refs/remotes/origin/main", _oid(root, BRANCH))
    _git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")

    assert _proof(_code_git(tmp_path), root) == Proof(
        kind="ancestor", base="refs/remotes/origin/main", base_oid=_oid(root, BRANCH)
    )


@needs_git
def test_a_branch_with_no_commits_of_its_own_proves_by_ancestor(tmp_path: Path) -> None:
    root = _branch(tmp_path)
    _git(root, "branch", "fresh", "main")

    proof = _proof(_code_git(tmp_path), root, branch="fresh")
    assert proof == Proof(kind="ancestor", base="refs/heads/main", base_oid=_oid(root, "main"))


@needs_git
def test_a_branch_with_a_unique_commit_is_not_proven_even_when_pushed(tmp_path: Path) -> None:
    root = _branch(tmp_path)
    git = _code_git(tmp_path)
    assert _proof(git, root) == NOT_PROVEN

    # Pushed but never merged: its own remote-tracking ref is no base.
    _git(root, "update-ref", f"refs/remotes/origin/{BRANCH}", _oid(root, BRANCH))
    assert _proof(git, root) == NOT_PROVEN


def _changelog(root: Path, *, attribute: str, setup: Callable[[Path], object]) -> None:
    """`main` and a pushed `BRANCH` that both add an entry to `CHANGELOG.md`, the branch's own
    on no base; `setup` configures the repository, and `attribute` is committed as its
    `.gitattributes` first when not empty."""
    setup(root)
    if attribute:
        _write(root, ".gitattributes", attribute)
    _write(root, "CHANGELOG.md", "v1\n")
    _commit(root, "base")
    _git(root, "checkout", "-q", "-b", BRANCH)
    _write(root, "CHANGELOG.md", "v1\n- the branch's own entry\n")
    _commit(root, "branch work")
    _git(root, "update-ref", f"refs/remotes/origin/{BRANCH}", _oid(root, BRANCH))  # pushed
    _git(root, "checkout", "-q", "main")
    _write(root, "CHANGELOG.md", "v1\n- main's entry\n")
    _commit(root, "main moves on")
    assert "branch's own entry" not in _git(root, "show", "main:CHANGELOG.md")
    assert _unique(root, BRANCH) == 0


@needs_git
def test_a_merge_ours_driver_never_proves_unmerged_work_by_tree(tmp_path: Path) -> None:
    """The "keep our CHANGELOG" recipe drops the branch's side, so merge-tree gives the base's
    own tree: that is no proof."""
    root = _repo(tmp_path / "repo")
    _changelog(
        root,
        attribute="CHANGELOG.md merge=ours\n",
        setup=lambda root: _git(root, "config", "merge.ours.driver", "true"),
    )
    assert _proof(_code_git(tmp_path), root) == NOT_PROVEN


def _attributes_in(where: str, marker: Path) -> tuple[str, Callable[[Path], None]]:
    """A driver that writes `marker`, named for `CHANGELOG.md` from `where`."""
    line = "CHANGELOG.md merge=mark\n"

    def setup(root: Path) -> None:
        _git(root, "config", "merge.mark.driver", f"echo ran >'{marker.as_posix()}'")
        if where == "info":
            (root / ".git" / "info").mkdir(exist_ok=True)
            _write(root / ".git" / "info", "attributes", line)
        elif where == "attributes_file":
            _write(root.parent, "attributes", line)
            _git(root, "config", "core.attributesFile", (root.parent / "attributes").as_posix())
        elif where == "merge_default":
            _git(root, "config", "merge.default", "mark")

    return (line if where == "gitattributes" else ""), setup


@needs_git
@pytest.mark.parametrize("where", ["gitattributes", "info", "attributes_file", "merge_default"])
def test_prove_starts_no_merge_driver_program(tmp_path: Path, where: str) -> None:
    """A configured driver, named from any attribute source (or `merge.default`), is never
    started by the proof, and the tree proof does not count."""
    root = _repo(tmp_path / "repo")
    marker = tmp_path / "marker"
    attribute, setup = _attributes_in(where, marker)
    _changelog(root, attribute=attribute, setup=setup)

    assert _proof(_code_git(tmp_path), root) == NOT_PROVEN
    assert not marker.exists()


@needs_git
def test_a_squash_merged_branch_still_proves_by_tree_with_a_built_in_driver(
    tmp_path: Path,
) -> None:
    """`merge=union` and `merge=binary` name built-in drivers, which start no program."""
    root = _branch(tmp_path)
    _write(root, ".gitattributes", "a.txt merge=union\nb.txt merge=binary\n")
    _commit(root, "attributes")
    git = _code_git(tmp_path)
    _git(root, "update-ref", f"refs/remotes/origin/{BRANCH}", _oid(root, BRANCH))  # pushed
    _git(root, "merge", "-q", "--squash", BRANCH)
    _commit(root, "squash")

    assert _proof(git, root).kind == "tree"


def _many_refs(tmp_path: Path) -> Path:
    """Base and non-base refs of every kind: `refs/remotes/origin/HEAD` names `trunk`, which
    holds `main`; `origin/master` is a tag, not a commit."""
    root = _branch(tmp_path)
    main = _oid(root, "main")
    _git(root, "branch", "other", main)
    _git(root, "tag", "-a", "v1", "-m", "v1", main)
    _git(root, "update-ref", "refs/remotes/origin/main", _oid(root, "main"))
    _git(root, "update-ref", "refs/remotes/origin/trunk", _oid(root, BRANCH))
    _git(root, "update-ref", "refs/remotes/upstream/Main", main)
    _git(root, "update-ref", f"refs/remotes/origin/{BRANCH}", _oid(root, BRANCH))
    _git(root, "update-ref", "refs/remotes/origin/master", _oid(root, "v1"))
    _git(root, "update-ref", "refs/tags/main", main)
    _git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
    return root


@needs_git
def test_the_base_candidates_come_from_the_repository(tmp_path: Path) -> None:
    root = _many_refs(tmp_path)

    bases = candidate_bases(_code_git(tmp_path), root, "main", BRANCH)

    assert bases.names == frozenset({"main", "master", "trunk"})
    assert [base.ref for base in bases.refs] == [
        "refs/remotes/origin/main",
        "refs/remotes/origin/trunk",
        "refs/remotes/upstream/Main",
        "refs/heads/main",
    ]
    for base in bases.refs:
        assert (base.oid, base.tree) == (_oid(root, base.ref), _oid(root, f"{base.ref}^{{tree}}"))


@needs_git
@pytest.mark.parametrize("branch", ["main", "MAIN", "Trunk"], ids=["main", "upper", "remote"])
def test_a_branch_named_as_a_base_has_no_own_ref_as_base_and_is_never_proven(
    tmp_path: Path, branch: str
) -> None:
    root = _many_refs(tmp_path)
    git = _code_git(tmp_path)

    bases = candidate_bases(git, root, "main", branch)

    assert all(not base.ref.casefold().endswith("/" + branch.casefold()) for base in bases.refs)
    head = _oid(root, "main")  # an ancestor of every base
    proof = prove(git, root, branch=branch, head=head, bases=bases, pr=NoPrIndex(), unpushed=0)
    assert proof == NOT_PROVEN


@needs_git
def test_prove_skips_the_branchs_own_refs_whatever_the_caller_passes(tmp_path: Path) -> None:
    root = _branch(tmp_path)
    git = _code_git(tmp_path)
    head, tree = _oid(root, BRANCH), _oid(root, f"{BRANCH}^{{tree}}")
    _git(root, "update-ref", f"refs/remotes/origin/{BRANCH}", head)
    own = Bases(
        names=frozenset({"main", "master"}),
        refs=(
            Base(f"refs/heads/{BRANCH}", head, tree),
            Base(f"refs/remotes/origin/{BRANCH.upper()}", head, tree),
        ),
    )

    proof = prove(git, root, branch=BRANCH, head=head, bases=own, pr=NoPrIndex(), unpushed=0)
    assert proof == NOT_PROVEN


def _item(number: int, state: str, head: str, base: str = "main") -> dict[str, object]:
    return {
        "number": number,
        "state": state,
        "headRefName": BRANCH,
        "headRefOid": head,
        "baseRefName": base,
    }


@needs_git
@pytest.mark.parametrize(
    ("items", "expected"),
    [
        ([("merged", "same", "main")], Proof(kind="pr", pr_number=7, pr_merged=True)),
        ([("merged", "same", "MAIN")], Proof(kind="pr", pr_number=7, pr_merged=True)),
        ([("merged", "other", "main")], NOT_PROVEN),
        ([("merged", "same", "develop")], NOT_PROVEN),
        ([("open", "same", "main")], Proof(pr_number=7, pr_open=True)),
        (
            [("merged", "same", "main"), ("open", "same", "main")],
            Proof(kind="pr", pr_number=7, pr_open=True, pr_merged=True),
        ),
        ([], NOT_PROVEN),
    ],
    ids=[
        "merged-same-head-into-main",
        "merged-into-main-any-case",
        "merged-other-head",
        "merged-into-a-feature-branch",
        "open",
        "merged-and-open",
        "no-pr",
    ],
)
def test_only_the_pr_rule_proves_a_conflicting_branch(
    tmp_path: Path, items: list[tuple[str, str, str]], expected: Proof
) -> None:
    root = _branch(tmp_path, conflicting=True)
    git = _code_git(tmp_path)
    head = _oid(root, BRANCH)
    states = {"merged": "MERGED", "open": "OPEN"}
    index = FakeIndex(
        [
            _item(7 + at, states[state], head if which == "same" else D, base)
            for at, (state, which, base) in enumerate(items)
        ]
    )
    proof = _proof(git, root, pr=index)

    assert proof == expected
    assert proof.merge == ("pr" if expected.kind else None)
    assert index.fetched == 0  # `prove` reads the cache only
    assert index.asked == [(BRANCH, head, frozenset({"main", "master"}))]


@needs_git
@pytest.mark.parametrize("state", ["MERGED", "OPEN"], ids=["merged-pr", "open-pr"])
def test_a_git_proof_still_carries_the_pr(tmp_path: Path, state: str) -> None:
    root = _branch(tmp_path)
    _git(root, "merge", "-q", "--ff-only", BRANCH)
    index = FakeIndex([_item(7, state, _oid(root, BRANCH))])

    proof = _proof(_code_git(tmp_path), root, pr=index)

    merged = state == "MERGED"
    assert proof == Proof(
        kind="ancestor",
        pr_number=7,
        pr_open=not merged,
        pr_merged=merged,
        base="refs/heads/main",
        base_oid=_oid(root, "main"),
    )
    assert proof.merge == ("pr" if merged else "git")


class BadIndex:
    """An index whose answer is not a well-formed `PrAnswer`, or that raises."""

    def __init__(self, answer: object) -> None:
        self._answer = answer

    def fetch(self, code_root: Path, branch: str) -> None:
        raise AssertionError("prove never fetches")

    def answer(self, code_root: Path, branch: str, head: str, names: frozenset[str]) -> object:
        if isinstance(self._answer, Exception):
            raise self._answer
        return self._answer


# Scripted Git: each call answered by its subcommand.
Answer = str | Exception | Callable[[tuple[str, ...]], str]
HEAD_LINE = f"refs/heads/main\0commit\0{A}\0{B}\0"
NO_DRIVERS = "viki.asked\n1\0"


def _script(monkeypatch: pytest.MonkeyPatch, **answers: Answer) -> list[tuple[str, ...]]:
    """`config` (the merge-driver question) answers no driver unless given."""
    answers.setdefault("config", NO_DRIVERS)
    calls: list[tuple[str, ...]] = []

    def fake(
        _self: CodeGit,
        _root: Path,
        *args: str,
        timeout: float = GIT_TIMEOUT_S,
        index: Path | None = None,
    ) -> str:
        calls.append((*args, f"timeout={timeout}"))
        answer = answers[args[2 if args[0] == "-c" else 0].replace("-", "_")]
        if isinstance(answer, Exception):
            raise answer
        return answer if isinstance(answer, str) else answer(args)

    monkeypatch.setattr(CodeGit, "git", fake)
    return calls


def _scripted(git: CodeGit, pr: PrIndex | None = None, unpushed: int | None = 0) -> Proof:
    bases = candidate_bases(git, UNUSED, "main", BRANCH)
    return prove(
        git, UNUSED, branch=BRANCH, head=C, bases=bases, pr=pr or NoPrIndex(), unpushed=unpushed
    )


def test_the_scripted_tree_proof_holds_with_well_formed_answers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _script(
        monkeypatch,
        for_each_ref=HEAD_LINE + "\n",
        merge_base=RuntimeError("exit 1"),
        merge_tree=B + "\n",
    )

    assert _scripted(_code_git(tmp_path)) == Proof(kind="tree", base="refs/heads/main", base_oid=A)
    assert calls[1][:4] == ("merge-base", "--is-ancestor", C, A)
    assert calls[2][:6] == ("-c", "viki.asked=1", "config", "-z", "--get-regexp", _DRIVERS)
    assert calls[3] == ("merge-tree", "--write-tree", A, C, f"timeout={MERGE_TREE_TIMEOUT_S}")


@pytest.mark.parametrize(
    "config",
    [
        "viki.asked\n1\0merge.ours.driver\ntrue\0",
        "viki.asked\n1\0merge.Mark.driver\n\0",
        RuntimeError("exit 3: bad config"),
        winproc.subprocess.TimeoutExpired(["git"], GIT_TIMEOUT_S),
        CodeError("git_unavailable"),
        "",
        "viki.asked\n1",
        "merge.ours.driver\ntrue\0",
    ],
    ids=[
        "driver",
        "empty-driver",
        "failed",
        "timeout",
        "unavailable",
        "empty",
        "unterminated",
        "unanswered",
    ],
)
def test_no_merge_tree_runs_where_a_merge_driver_is_set_or_unread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, config: Answer
) -> None:
    calls = _script(
        monkeypatch,
        for_each_ref=HEAD_LINE + "\n",
        merge_base=RuntimeError("exit 1"),
        config=config,
        merge_tree=B + "\n",  # would prove, were it asked
    )

    assert _scripted(_code_git(tmp_path)) == NOT_PROVEN
    assert "merge-tree" not in [call[0] for call in calls]


@pytest.mark.parametrize("unpushed", [None, 1, -1], ids=["unread", "one", "negative"])
def test_no_tree_proof_runs_unless_the_branch_has_no_commit_of_its_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, unpushed: int | None
) -> None:
    calls = _script(
        monkeypatch,
        for_each_ref=HEAD_LINE + "\n",
        merge_base=RuntimeError("exit 1"),
        merge_tree=B + "\n",  # would prove, were it asked
    )

    assert _scripted(_code_git(tmp_path), unpushed=unpushed) == NOT_PROVEN
    assert [call[0] for call in calls] == ["for-each-ref", "merge-base"]


@pytest.mark.parametrize(
    "merge_tree",
    [
        RuntimeError("exit 129: unknown option `write-tree'"),
        RuntimeError("exit 1: CONFLICT"),
        winproc.subprocess.TimeoutExpired(["git"], MERGE_TREE_TIMEOUT_S),
        CodeError("git_unavailable"),
        "",
        "\n",
        D + "\n",
        f"{B} \n",
        "error\n" + B + "\n",
    ],
    ids=[
        "old-git",
        "conflict",
        "timeout",
        "unavailable",
        "empty",
        "blank-line",
        "other-tree",
        "trailing-space",
        "tree-not-first",
    ],
)
def test_a_failed_or_odd_merge_tree_is_not_proven(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, merge_tree: Answer
) -> None:
    _script(
        monkeypatch,
        for_each_ref=HEAD_LINE + "\n",
        merge_base=RuntimeError("exit 1"),
        merge_tree=merge_tree,
    )

    assert _scripted(_code_git(tmp_path)) == NOT_PROVEN


@pytest.mark.parametrize(
    "merge_base",
    [
        winproc.subprocess.TimeoutExpired(["git"], GIT_TIMEOUT_S),
        RuntimeError("exit 128: bad object"),
    ],
    ids=["timeout", "bad-object"],
)
def test_a_failed_ancestor_check_is_not_proven(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, merge_base: Answer
) -> None:
    _script(
        monkeypatch,
        for_each_ref=HEAD_LINE + "\n",
        merge_base=merge_base,
        merge_tree=RuntimeError("exit 1: CONFLICT"),
    )

    assert _scripted(_code_git(tmp_path)) == NOT_PROVEN


@pytest.mark.parametrize(
    "for_each_ref",
    [
        "",
        RuntimeError("exit 128"),
        winproc.subprocess.TimeoutExpired(["git"], GIT_TIMEOUT_S),
        f"refs/heads/main\0commit\0{A}\0{B}\n",
        f"refs/heads/main\0commit\0{A}\0{B}\0\0extra\n",
        f"refs/heads/main\0commit\0{A[:-1]}\0{B}\0\n",
        f"refs/heads/main\0commit\0{A}\0\0\n",
        f"refs/heads/main\0commit\0{A.upper()}\0{B}\0\n",
        f"refs/tags/main\0commit\0{A}\0{B}\0\n",
        HEAD_LINE,
        HEAD_LINE + "\n\n",
        f"refs/heads/main\0tag\0{A}\0\0\n",
        f"refs/heads/main\0commit\0{A}\0{B}\0refs/heads/trunk\n",
    ],
    ids=[
        "no-refs",
        "failed",
        "timeout",
        "missing-field",
        "extra-field",
        "short-oid",
        "no-tree",
        "upper-oid",
        "outside-heads-and-remotes",
        "unterminated",
        "blank-line",
        "tag-object",
        "symref",
    ],
)
def test_no_readable_base_is_not_proven(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, for_each_ref: Answer
) -> None:
    calls = _script(
        monkeypatch,
        for_each_ref=for_each_ref,
        merge_base="",  # would prove, were it asked
        merge_tree=B + "\n",
    )

    bases = candidate_bases(_code_git(tmp_path), UNUSED, "main", BRANCH)

    assert bases.refs == ()
    assert (
        prove(
            _code_git(tmp_path),
            UNUSED,
            branch=BRANCH,
            head=C,
            bases=bases,
            pr=NoPrIndex(),
            unpushed=0,
        )
        == NOT_PROVEN
    )
    assert [call[0] for call in calls] == ["for-each-ref"]


def test_bases_are_capped_remote_first_and_checked_once_per_commit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    remotes = "".join(
        f"refs/remotes/r{at}/main\0commit\0{A}\0{B}\0\n" for at in range(MAX_BASES + 2)
    )
    calls = _script(
        monkeypatch,
        for_each_ref=HEAD_LINE + "\n" + remotes,
        merge_base=RuntimeError("exit 1"),
        merge_tree=RuntimeError("exit 1: CONFLICT"),
    )
    git = _code_git(tmp_path)

    bases = candidate_bases(git, UNUSED, "main", BRANCH)

    assert len(bases.refs) == MAX_BASES
    assert [base.ref for base in bases.refs] == sorted(
        f"refs/remotes/r{at}/main" for at in range(MAX_BASES + 2)
    )[:MAX_BASES]
    proof = prove(git, UNUSED, branch=BRANCH, head=C, bases=bases, pr=NoPrIndex(), unpushed=0)
    assert proof == NOT_PROVEN
    assert [call[0] for call in calls[1:]] == ["merge-base", "-c", "merge-tree"]  # one commit


@pytest.mark.parametrize(
    "head",
    ["", "HEAD", "--all", C[:-1], C.upper()],
    ids=["empty", "ref", "option", "short", "upper"],
)
def test_a_head_that_is_no_commit_id_is_not_proven_without_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, head: str
) -> None:
    calls = _script(monkeypatch, merge_base="", merge_tree=B + "\n")
    bases = Bases(frozenset({"main"}), (Base("refs/heads/main", A, B),))
    index = FakeIndex([_item(7, "MERGED", head)])

    proof = prove(
        _code_git(tmp_path), UNUSED, branch=BRANCH, head=head, bases=bases, pr=index, unpushed=0
    )

    assert proof == NOT_PROVEN
    assert calls == []
    assert index.asked == []


@pytest.mark.parametrize(
    "answer",
    [
        PrAnswer(merged=True, open=None),
        PrAnswer(merged=0, open=None),
        PrAnswer(merged=-3, open=None),
        PrAnswer(merged=cast(int, "7"), open=None),
        {"merged": 7},
        ValueError("broken cache"),
    ],
    ids=["bool", "zero", "negative", "text", "not-an-answer", "raises"],
)
def test_an_odd_pr_answer_proves_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, answer: object
) -> None:
    _script(
        monkeypatch,
        for_each_ref=HEAD_LINE + "\n",
        merge_base=RuntimeError("exit 1"),
        merge_tree=RuntimeError("exit 1: CONFLICT"),
    )

    assert _scripted(_code_git(tmp_path), cast(PrIndex, BadIndex(answer))) == NOT_PROVEN


@pytest.mark.parametrize(
    "step",
    ["for_each_ref", "merge_base", "config", "merge_tree"],
    ids=["refs", "ancestor", "drivers", "tree"],
)
def test_a_settings_refusal_propagates(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    answers: dict[str, Answer] = {
        "for_each_ref": HEAD_LINE + "\n",
        "merge_base": RuntimeError("exit 1"),
        "merge_tree": RuntimeError("exit 1"),
    }
    answers[step] = CodeError("git_settings_changed")
    _script(monkeypatch, **answers)

    with pytest.raises(CodeError) as raised:
        _scripted(_code_git(tmp_path))
    assert raised.value.code == "git_settings_changed"
