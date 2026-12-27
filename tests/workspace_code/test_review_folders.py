"""Which frozen copy each reviewing chat has: made, compared and deleted one after the other."""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_review_copy import OTHER, SESSION, _base_repo, _code_git, _write
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent import protection
from viki_agent.code import review_copy
from viki_agent.code.review_copy import CHANGES, CopyRefused, ReviewCopy
from viki_agent.code.review_folders import ReviewFolders

HANG_GUARD_S = 30


def _folders(tmp_path: Path) -> ReviewFolders:
    (tmp_path / "data").mkdir(exist_ok=True)
    return ReviewFolders(tmp_path / "data" / "review-runs", _code_git(tmp_path))


@needs_git
async def test_what_changed_is_told_for_the_copy_that_was_read(tmp_path: Path) -> None:
    root, copies = _base_repo(tmp_path), _folders(tmp_path)
    assert copies.made_at(SESSION) is None and not await copies.ready(SESSION)

    await copies.make(SESSION, root, None)

    first = copies.made_at(SESSION)
    assert first is not None and await copies.ready(SESSION)
    assert (copies.folder(SESSION) / "a.txt").read_bytes() == b"one\n"
    assert await copies.moved(SESSION, root, first) == []
    _write(root, {"a.txt": "two\n", "new.txt": "new\n"})
    assert await copies.moved(SESSION, root, first) == ["a.txt", "new.txt"]
    (state,) = (tmp_path / "data" / "review-runs").glob("*.json")
    protection.require_private_file(state)  # it holds the names of the user's files

    await copies.make(SESSION, root, None)

    second = copies.made_at(SESSION)
    assert second is not None and second > first
    assert (copies.folder(SESSION) / "a.txt").read_bytes() == b"two\n"
    assert await copies.moved(SESSION, root, first) is None  # not the copy there now
    assert await copies.moved(SESSION, root, second) == []

    copies.closed(SESSION)
    assert not await copies.ready(SESSION)  # at once, for a chat opened again right away
    await copies.close()

    assert not copies.folder(SESSION).exists()
    _write(root, {"a.txt": "three\n"})
    assert await copies.moved(SESSION, root, second) == ["a.txt"]  # still told for this launch
    assert await copies.moved(OTHER, root, second) is None


@needs_git
async def test_a_refused_copy_leaves_the_older_one_and_its_comparison(tmp_path: Path) -> None:
    root, copies = _base_repo(tmp_path), _folders(tmp_path)
    await copies.make(SESSION, root, None)
    made_at = copies.made_at(SESSION)
    assert made_at is not None
    (root / ".git").rename(root / "no-git")

    with pytest.raises(CopyRefused) as refused:
        await copies.make(SESSION, root, None)

    assert refused.value.code == "no_history" and await copies.ready(SESSION)
    assert await copies.moved(SESSION, root, made_at) is None  # Git can't read the folder
    (root / "no-git").rename(root / ".git")
    assert await copies.moved(SESSION, root, made_at) == []


async def test_a_call_that_is_gone_frees_its_copy_only_when_its_work_is_done(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The work runs in a thread, which no cancelled call ends: the next one waits for it."""
    copies = _folders(tmp_path)
    entered, leave = threading.Event(), threading.Event()
    done: list[str] = []

    def make(_git: object, _root: Path, dest: Path, **_kwargs: object) -> ReviewCopy:
        entered.set()
        assert leave.wait(HANG_GUARD_S)
        dest.mkdir(parents=True)
        done.append("made")
        return ReviewCopy("b" * 40, "state", "2026-12-07T11:00:00.000Z", files=1, changed=1)

    monkeypatch.setattr(review_copy, "make", make)
    monkeypatch.setattr(review_copy, "delete", lambda _dest: done.append("deleted"))
    making = asyncio.create_task(copies.make(SESSION, tmp_path, None))
    assert await asyncio.to_thread(entered.wait, HANG_GUARD_S)
    making.cancel()
    with pytest.raises(asyncio.CancelledError):
        await making

    copies.closed(SESSION)
    assert await copies.moved(OTHER, tmp_path, "") is None  # a thread of another chat came by
    assert done == []
    leave.set()
    await copies.close()
    assert done == ["made", "deleted"]
    assert copies.made_at(SESSION) is None  # nor is it taken for the chat's copy later


@needs_git
async def test_the_next_launch_sweeps_what_a_killed_one_left_before_it_copies(
    tmp_path: Path,
) -> None:
    root, killed = _base_repo(tmp_path), _folders(tmp_path)
    await killed.make(SESSION, root, None)
    made_at = killed.made_at(SESSION)
    assert made_at is not None
    runs = tmp_path / "data" / "review-runs"
    (runs / f"{OTHER}.work").mkdir()
    (runs / "kept.txt").write_text("not a copy\n", encoding="utf-8")
    copies = _folders(tmp_path)

    copies.sweep()
    await copies.make(OTHER, root, None)

    assert sorted(path.name for path in runs.iterdir()) == [OTHER, f"{OTHER}.json", "kept.txt"]
    assert (copies.folder(OTHER) / CHANGES).is_file()
    assert await copies.moved(SESSION, root, made_at) is None
    await copies.close()


async def test_a_copy_waits_until_the_sweep_of_its_launch_is_over(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, copies = _base_repo(tmp_path), _folders(tmp_path)
    entered, leave, copying = threading.Event(), threading.Event(), threading.Event()
    sweep = ReviewFolders._sweep  # pyright: ignore[reportPrivateUsage]
    make = review_copy.make

    def held(self: ReviewFolders) -> None:
        entered.set()
        assert leave.wait(30)
        sweep(self)

    def told(*args: Any, **kwargs: Any) -> ReviewCopy:
        copying.set()
        return make(*args, **kwargs)

    monkeypatch.setattr(ReviewFolders, "_sweep", held)
    monkeypatch.setattr(review_copy, "make", told)
    copies.sweep()
    making = asyncio.create_task(copies.make(SESSION, root, None))
    assert await asyncio.to_thread(entered.wait, 30)
    assert not await asyncio.to_thread(copying.wait, 0.5)
    leave.set()
    await making
    assert (copies.folder(SESSION) / CHANGES).is_file()
    await copies.close()


async def test_a_launch_with_nothing_to_sweep_makes_no_folder(tmp_path: Path) -> None:
    copies = _folders(tmp_path)
    copies.sweep()
    await copies.close()
    copies.closed(SESSION)  # an ordinary chat's end
    assert not (tmp_path / "data" / "review-runs").exists()
