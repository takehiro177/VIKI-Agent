"""`worktree_probe.tree_bytes`, `StorageSizes` (the background pass and its cache) and
`StorageReport` (the `GET /api/v2/storage` reply), on real folders in `tmp_path` and fake rows."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from viki_agent.code.projects import MIN_FREE_BYTES
from viki_agent.code.storage_sizes import GIB, StorageReport, StorageSizes
from viki_agent.code.worktree_probe import tree_bytes

HANG_GUARD_S = 30  # bounds a wait on a real worker thread that normally ends in milliseconds
AT = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)
HOME = Path("C:/home/me/work")  # neutral and never touched: only fake measures see it
TREE = HOME / "proj" / "one"


def _link(link: Path, target: Path) -> None:
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


def _file(path: Path, size: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)


def _row(worktree_id: str, path: Path, workspace_id: str = "ws-1") -> dict[str, Any]:
    return {"worktree_id": worktree_id, "workspace_id": workspace_id, "path": str(path)}


class _Store:
    """The one store read a pass makes, recording every call (the walk threads call it)."""

    def __init__(self, *rows: dict[str, Any]) -> None:
        self.rows = list(rows)
        self.states: list[tuple[str, ...]] = []
        self.threads: list[int] = []
        self.fail = False

    def worktrees_in_states(self, states: Sequence[str]) -> list[dict[str, Any]]:
        self.states.append(tuple(states))
        self.threads.append(threading.get_ident())
        if self.fail:
            raise RuntimeError("boom")
        return [dict(row) for row in self.rows]


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class _Measure:
    """A fake walk: the size of each known path, the clock moved on by `step` per call."""

    def __init__(self, sizes: Mapping[Path, int | None], clock: _Clock | None = None) -> None:
        self.sizes = sizes
        self.clock = clock
        self.step = 0.0
        self.calls: list[Path] = []

    def __call__(self, path: Path) -> int | None:
        self.calls.append(path)
        if self.clock is not None:
            self.clock.now += self.step
        return self.sizes[path]


class _Sleeps:
    """Stands in for `asyncio.sleep`: the first `free` calls return at once, later ones wait."""

    def __init__(self, free: int) -> None:
        self.free = free
        self.delays: list[float] = []

    async def __call__(self, delay: float) -> None:
        self.delays.append(delay)
        if len(self.delays) > self.free:
            await asyncio.Event().wait()


def _sizes(
    store: _Store,
    *,
    measure: Callable[[Path], int | None] | None = None,
    home: Path | None = HOME,
    temp: Path = Path("C:/home/me/session-tmp"),
    **kwargs: Any,
) -> StorageSizes:
    options: dict[str, Any] = {"now": lambda: AT, **kwargs}
    if measure is not None:
        options["measure"] = measure
    return StorageSizes(store, work_home=lambda: home, session_temp=temp, **options)


async def _until(check: Callable[[], bool]) -> None:
    end = time.monotonic() + HANG_GUARD_S
    while not check():
        assert time.monotonic() < end, "timed out waiting for the pass"
        await asyncio.sleep(0.001)


async def _pass(sizes: StorageSizes, *, force: bool = True) -> None:
    sizes.nudge(force=force)
    await _until(lambda: not sizes.snapshot().measuring)


# tree_bytes


def test_tree_bytes_sums_the_regular_files_of_a_plain_folder(tmp_path: Path) -> None:
    _file(tmp_path / "a.txt", 10)
    _file(tmp_path / "sub" / "b.txt", 5)

    assert tree_bytes(tmp_path) == 15


def test_tree_bytes_refuses_a_root_that_is_a_link_or_junction(tmp_path: Path) -> None:
    target = tmp_path / "target"
    _file(target / "big.bin", 100)
    link = tmp_path / "link"
    _link(link, target)

    assert tree_bytes(target) == 100
    assert tree_bytes(link) is None


def test_tree_bytes_is_none_for_a_file_a_missing_root_and_an_incomplete_walk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _file(tmp_path / "folder" / "a.txt", 3)
    _file(tmp_path / "file.txt", 3)

    assert tree_bytes(tmp_path / "file.txt") is None
    assert tree_bytes(tmp_path / "missing") is None

    monkeypatch.setattr("viki_agent.code.worktree_probe.MAX_WALK_ENTRIES", 0)
    assert tree_bytes(tmp_path / "folder") is None


@pytest.mark.skipif(sys.platform != "win32", reason="Windows MAX_PATH")
def test_tree_bytes_reads_a_path_past_260_characters(tmp_path: Path) -> None:
    deep = tmp_path / "node_modules" / ("p" * 120) / ("q" * 120) / "lib"
    long_deep = "\\\\?\\" + str(deep)
    os.makedirs(long_deep)
    with open(long_deep + "\\index.js", "wb") as handle:
        handle.write(b"x" * 9)
    _file(tmp_path / "a.txt", 4)
    assert len(str(deep / "index.js")) > 260

    assert tree_bytes(tmp_path) == 13


def test_tree_bytes_does_not_follow_a_link_inside_the_tree(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    _file(outside / "big.bin", 1000)
    tree = tmp_path / "tree"
    _file(tree / "a.txt", 7)
    _link(tree / "out", outside)

    assert tree_bytes(tree) == 7


# StorageSizes: snapshot and the pass


async def test_snapshot_does_no_io_and_never_waits_on_a_pass() -> None:
    store = _Store(_row("a", TREE))
    measure = _Measure({TREE: 4})
    homes: list[int] = []

    def work_home() -> Path | None:
        homes.append(1)
        return HOME

    sizes = StorageSizes(
        store, work_home=work_home, session_temp=Path("C:/home/me/session-tmp"), measure=measure
    )
    empty = sizes.snapshot()
    assert (empty.measured_at, empty.measuring, dict(empty.rows), empty.session_temp) == (
        None,
        False,
        {},
        None,
    )
    assert (store.states, measure.calls, homes) == ([], [], [])

    await _pass(sizes)
    reads, walks, asked = len(store.states), len(measure.calls), len(homes)
    known = [sizes.snapshot() for _ in range(3)][-1]
    assert known.rows["a"].tree_bytes == 4
    assert (len(store.states), len(measure.calls), len(homes)) == (reads, walks, asked)


async def test_a_pass_reads_the_ready_rows_and_measures_one_at_a_time() -> None:
    paths = [HOME / "proj" / name for name in ("one", "two", "three")]
    store = _Store(*(_row(path.name, path) for path in paths))
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()
    lock = threading.Lock()
    live = peak = 0

    def measure(path: Path) -> int | None:
        nonlocal live, peak
        with lock:
            live += 1
            peak = max(peak, live)
        loop.call_soon_threadsafe(started.set)
        release.wait(HANG_GUARD_S)
        with lock:
            live -= 1
        return 1

    sizes = _sizes(store, measure=measure)
    sizes.nudge()
    await asyncio.wait_for(started.wait(), HANG_GUARD_S)
    for _ in range(50):
        await asyncio.sleep(0)
    during = sizes.snapshot()
    assert (during.measuring, dict(during.rows)) == (True, {})
    assert peak == 1
    release.set()
    await _until(lambda: not sizes.snapshot().measuring)

    assert peak == 1
    assert store.states == [("ready",)]
    assert sorted(sizes.snapshot().rows) == ["one", "three", "two"]


async def test_the_first_pass_waits_first_delay_then_repeats_every_interval() -> None:
    store = _Store(_row("a", TREE))
    measure = _Measure({TREE: 1})
    sleeps = _Sleeps(free=0)
    sizes = _sizes(store, measure=measure, sleep=sleeps, first_delay_s=60, interval_s=1800)

    task = asyncio.create_task(sizes.run())
    await _until(lambda: sleeps.delays == [60])
    for _ in range(20):
        await asyncio.sleep(0)
    assert (store.states, measure.calls) == ([], [])
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)

    sleeps = _Sleeps(free=2)
    sizes = _sizes(store, measure=measure, sleep=sleeps, first_delay_s=60, interval_s=1800)
    task = asyncio.create_task(sizes.run())
    await _until(lambda: len(sleeps.delays) >= 3)
    assert sleeps.delays == [60, 1800, 1800]
    assert len(store.states) == 2
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert sizes.snapshot().measuring is False


async def test_a_failed_pass_logs_its_type_and_the_next_pass_still_runs(
    caplog: pytest.LogCaptureFixture,
) -> None:
    store = _Store(_row("a", TREE))
    store.fail = True
    sizes = _sizes(store, measure=_Measure({TREE: 9}), sleep=_Sleeps(free=2))

    with caplog.at_level(logging.WARNING, logger="viki_agent.code.storage_sizes"):
        task = asyncio.create_task(sizes.run())
        await _until(lambda: len(store.states) >= 2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert caplog.text.count("RuntimeError") == 2
    assert "boom" not in caplog.text
    assert dict(sizes.snapshot().rows) == {}

    store.fail = False
    sizes = _sizes(store, measure=_Measure({TREE: 9}))  # the stopped one starts no more passes
    await _pass(sizes)
    assert sizes.snapshot().rows["a"].tree_bytes == 9


async def test_a_pass_past_its_deadline_keeps_the_rows_it_did_not_reach() -> None:
    paths = [HOME / "proj" / name for name in ("one", "two", "three")]
    store = _Store(*(_row(path.name, path) for path in paths))
    clock = _Clock()
    measure = _Measure(dict.fromkeys(paths, 1), clock)
    sizes = _sizes(store, measure=measure, monotonic=clock, pass_deadline_s=10)

    await _pass(sizes)
    assert {name: row.tree_bytes for name, row in sizes.snapshot().rows.items()} == {
        "one": 1,
        "two": 1,
        "three": 1,
    }

    measure.sizes = dict.fromkeys(paths, 2)
    measure.step = 6
    await _pass(sizes)
    assert {name: row.tree_bytes for name, row in sizes.snapshot().rows.items()} == {
        "one": 2,
        "two": 2,
        "three": 1,
    }


async def test_a_row_the_first_pass_did_not_reach_stays_pending() -> None:
    paths = [HOME / "proj" / name for name in ("one", "two")]
    store = _Store(*(_row(path.name, path) for path in paths))
    clock = _Clock()
    measure = _Measure(dict.fromkeys(paths, 1), clock)
    measure.step = 11
    sizes = _sizes(store, measure=measure, monotonic=clock, pass_deadline_s=10)

    await _pass(sizes)

    assert sorted(sizes.snapshot().rows) == ["one"]
    assert measure.calls == [paths[0]]


async def test_rows_that_left_the_ready_state_are_dropped() -> None:
    other = HOME / "proj" / "two"
    store = _Store(_row("one", TREE), _row("two", other))
    sizes = _sizes(store, measure=_Measure({TREE: 1, other: 2}))
    await _pass(sizes)
    assert sorted(sizes.snapshot().rows) == ["one", "two"]

    store.rows = [_row("one", TREE)]
    await _pass(sizes)

    assert sorted(sizes.snapshot().rows) == ["one"]


async def test_a_work_home_tree_gets_its_scratch_measured_and_another_tree_does_not(
    tmp_path: Path,
) -> None:
    home = tmp_path / "home"
    tree = home / "proj" / "one"
    _file(tree / "a.txt", 10)
    _file(home / "proj" / ".scratch" / "one" / "s.txt", 5)
    bare = home / "proj" / "two"
    _file(bare / "a.txt", 3)
    copy = tmp_path / "area" / "bot"
    _file(copy / "a.txt", 7)
    store = _Store(_row("one", tree), _row("two", bare), _row("bot", copy))
    sizes = _sizes(store, home=home)

    await _pass(sizes)

    rows = sizes.snapshot().rows
    assert (rows["one"].tree_bytes, rows["one"].scratch_bytes, rows["one"].complete) == (
        10,
        5,
        True,
    )
    assert (rows["two"].tree_bytes, rows["two"].scratch_bytes, rows["two"].complete) == (3, 0, True)
    assert (rows["bot"].tree_bytes, rows["bot"].scratch_bytes, rows["bot"].complete) == (
        7,
        None,
        True,
    )


async def test_an_unmeasurable_tree_or_scratch_leaves_the_row_incomplete(tmp_path: Path) -> None:
    home = tmp_path / "home"
    tree = home / "proj" / "one"
    _file(tree / "a.txt", 10)
    outside = tmp_path / "outside"
    _file(outside / "big.bin", 100)
    (home / "proj" / ".scratch").mkdir()
    _link(home / "proj" / ".scratch" / "one", outside)
    gone = home / "proj" / "two"
    store = _Store(_row("one", tree), _row("two", gone))
    sizes = _sizes(store, home=home)

    await _pass(sizes)

    rows = sizes.snapshot().rows
    assert (rows["one"].tree_bytes, rows["one"].scratch_bytes, rows["one"].complete) == (
        10,
        None,
        False,
    )
    assert (rows["two"].tree_bytes, rows["two"].complete) == (None, False)


async def test_the_session_temp_root_is_measured_with_its_plain_folders_counted(
    tmp_path: Path,
) -> None:
    temp = tmp_path / "session-tmp"
    _file(temp / "aaaaaaaa" / "x.bin", 8)
    _file(temp / "bbbbbbbb" / "y.bin", 4)
    _file(temp / "stray.txt", 2)
    outside = tmp_path / "outside"
    _file(outside / "z.bin", 50)
    _link(temp / "cccccccc", outside)
    sizes = _sizes(_Store(), temp=temp)

    await _pass(sizes)

    measured = sizes.snapshot().session_temp
    assert measured is not None
    assert (measured.bytes, measured.folders) == (14, 2)


async def test_a_missing_session_temp_root_is_empty_and_a_linked_one_is_unknown(
    tmp_path: Path,
) -> None:
    sizes = _sizes(_Store(), temp=tmp_path / "missing")
    await _pass(sizes)
    measured = sizes.snapshot().session_temp
    assert measured is not None
    assert (measured.bytes, measured.folders) == (0, 0)

    outside = tmp_path / "outside"
    _file(outside / "z.bin", 50)
    link = tmp_path / "link"
    _link(link, outside)
    sizes = _sizes(_Store(), temp=link)
    await _pass(sizes)
    measured = sizes.snapshot().session_temp
    assert measured is not None
    assert measured.bytes is None


# StorageSizes: nudge


async def test_nudges_in_one_tick_coalesce_into_one_pass() -> None:
    store = _Store(_row("a", TREE))
    sizes = _sizes(store, measure=_Measure({TREE: 1}))

    sizes.nudge()
    sizes.nudge()
    sizes.nudge()
    assert sizes.snapshot().measuring is True
    await _until(lambda: not sizes.snapshot().measuring)

    assert len(store.states) == 1


async def test_a_nudge_during_a_running_pass_starts_no_second_one() -> None:
    store = _Store(_row("a", TREE))
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()

    def measure(path: Path) -> int | None:
        loop.call_soon_threadsafe(started.set)
        release.wait(HANG_GUARD_S)
        return 1

    sizes = _sizes(store, measure=measure, min_age_s=0)
    sizes.nudge()
    await asyncio.wait_for(started.wait(), HANG_GUARD_S)
    sizes.nudge()
    sizes.nudge()
    release.set()
    await _until(lambda: not sizes.snapshot().measuring)
    for _ in range(50):
        await asyncio.sleep(0)

    assert len(store.states) == 1
    assert sizes.snapshot().measuring is False


async def test_a_forced_nudge_during_a_pass_runs_one_more_pass_that_sees_the_new_size() -> None:
    store = _Store(_row("a", TREE))
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()
    current = {"bytes": 100}
    running = 0
    peak = 0

    def measure(path: Path) -> int | None:
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        seen = current["bytes"]  # what the walk saw before the deletion
        loop.call_soon_threadsafe(started.set)
        release.wait(HANG_GUARD_S)
        running -= 1
        return seen

    sizes = _sizes(store, measure=measure)
    sizes.nudge()
    await asyncio.wait_for(started.wait(), HANG_GUARD_S)
    current["bytes"] = 1  # a reclaim deleted the folders while the pass walked
    sizes.nudge(force=True)
    sizes.nudge(force=True)
    sizes.nudge(force=True)
    assert len(store.states) == 1
    release.set()
    await _until(lambda: len(store.states) >= 2)
    await _until(lambda: not sizes.snapshot().measuring)
    for _ in range(50):
        await asyncio.sleep(0)

    assert len(store.states) == 2  # three forced nudges, one more pass
    assert peak == 1
    assert sizes.snapshot().rows["a"].tree_bytes == 1


async def test_an_unforced_nudge_during_a_pass_leaves_no_pass_pending() -> None:
    store = _Store(_row("a", TREE))
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()

    def measure(path: Path) -> int | None:
        loop.call_soon_threadsafe(started.set)
        release.wait(HANG_GUARD_S)
        return 1

    sizes = _sizes(store, measure=measure, min_age_s=300)
    sizes.nudge()
    await asyncio.wait_for(started.wait(), HANG_GUARD_S)
    sizes.nudge()
    release.set()
    await _until(lambda: not sizes.snapshot().measuring)
    sizes.nudge()  # inside min_age_s of the pass that just began
    for _ in range(50):
        await asyncio.sleep(0)

    assert len(store.states) == 1
    assert sizes.snapshot().measuring is False


async def test_a_nudge_respects_min_age_unless_forced() -> None:
    store = _Store(_row("a", TREE))
    clock = _Clock()
    sizes = _sizes(store, measure=_Measure({TREE: 1}), monotonic=clock, min_age_s=300)

    await _pass(sizes, force=False)
    assert len(store.states) == 1

    clock.now = 299
    sizes.nudge()
    assert sizes.snapshot().measuring is False

    clock.now = 300
    await _pass(sizes, force=False)
    assert len(store.states) == 2

    clock.now = 301
    await _pass(sizes, force=True)
    assert len(store.states) == 3


async def test_a_nudge_after_the_run_stopped_starts_no_pass() -> None:
    store = _Store(_row("a", TREE))
    sizes = _sizes(store, measure=_Measure({TREE: 1}), sleep=_Sleeps(free=0))
    task = asyncio.create_task(sizes.run())
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)

    sizes.nudge(force=True)
    sizes.nudge()
    for _ in range(50):
        await asyncio.sleep(0)

    assert sizes.snapshot().measuring is False
    assert store.states == []


async def test_a_forced_nudge_pending_when_the_run_stops_starts_no_pass() -> None:
    store = _Store(_row("a", TREE))
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()

    def measure(path: Path) -> int | None:
        loop.call_soon_threadsafe(started.set)
        release.wait(HANG_GUARD_S)
        return 1

    sizes = _sizes(store, measure=measure, sleep=_Sleeps(free=0))
    task = asyncio.create_task(sizes.run())
    await asyncio.sleep(0)
    sizes.nudge()
    await asyncio.wait_for(started.wait(), HANG_GUARD_S)
    sizes.nudge(force=True)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    release.set()
    for _ in range(50):
        await asyncio.sleep(0.001)

    assert len(store.states) == 1
    assert sizes.snapshot().measuring is False


# StorageReport


def _report(
    store: _Store,
    sizes: StorageSizes,
    *,
    home: Path | None = HOME,
    budget_gb: int | None = None,
    free: Callable[[Path], int] = lambda _path: 65498251264,
) -> StorageReport:
    return StorageReport(
        sizes, store, work_home=lambda: home, budget_gb=lambda: budget_gb, free_bytes=free
    )


async def test_the_reply_before_any_pass_is_all_nulls_and_nudges_a_pass() -> None:
    other = Path("C:/home/me/area/bot")
    store = _Store(_row("one", TREE), _row("bot", other, "ws-2"))
    sizes = _sizes(store, measure=_Measure({TREE: 1, other: 1}))

    reply = await _report(store, sizes).answer()

    assert reply == {
        "measured_at": None,
        "measuring": True,
        "work_home": {
            "bytes": None,
            "complete": False,
            "free_bytes": 65498251264,
            "floor_bytes": MIN_FREE_BYTES,
            "budget_bytes": None,
            "over_budget": False,
        },
        "session_temp": {"bytes": None, "folders": 0},
        "worktrees": [
            {
                "worktree_id": "one",
                "workspace_id": "ws-1",
                "in_home": True,
                "tree_bytes": None,
                "scratch_bytes": None,
                "measured_at": None,
                "state": "pending",
            },
            {
                "worktree_id": "bot",
                "workspace_id": "ws-2",
                "in_home": False,
                "tree_bytes": None,
                "scratch_bytes": None,
                "measured_at": None,
                "state": "pending",
            },
        ],
    }
    await _until(lambda: not sizes.snapshot().measuring)
    assert sizes.snapshot().measured_at == AT


async def test_the_reply_after_a_pass_sums_the_work_home_and_warns_over_budget(
    tmp_path: Path,
) -> None:
    home = tmp_path / "home"
    _file(home / "proj" / "one" / "a.bin", 100)
    _file(home / "proj" / ".scratch" / "one" / "s.bin", 20)
    _file(home / "proj" / "two" / "a.bin", 3)
    _file(tmp_path / "temp" / "11111111" / "t.bin", 6)
    copy = tmp_path / "area" / "bot"
    _file(copy / "a.bin", 9)
    store = _Store(_row("one", home / "proj" / "one"), _row("two", home / "proj" / "two"))
    store.rows.append(_row("bot", copy))
    sizes = _sizes(store, home=home, temp=tmp_path / "temp")
    await _pass(sizes)

    reply = await _report(store, sizes, home=home, budget_gb=1).answer()
    await _until(lambda: not sizes.snapshot().measuring)

    assert reply["measured_at"] == "2026-12-05T10:00:00.000Z"
    assert reply["measuring"] is False
    assert reply["work_home"] == {
        "bytes": 123,
        "complete": True,
        "free_bytes": 65498251264,
        "floor_bytes": MIN_FREE_BYTES,
        "budget_bytes": GIB,
        "over_budget": False,
    }
    assert reply["session_temp"] == {"bytes": 6, "folders": 1}
    assert reply["worktrees"] == [
        {
            "worktree_id": "one",
            "workspace_id": "ws-1",
            "in_home": True,
            "tree_bytes": 100,
            "scratch_bytes": 20,
            "measured_at": "2026-12-05T10:00:00.000Z",
            "state": "measured",
        },
        {
            "worktree_id": "two",
            "workspace_id": "ws-1",
            "in_home": True,
            "tree_bytes": 3,
            "scratch_bytes": 0,
            "measured_at": "2026-12-05T10:00:00.000Z",
            "state": "measured",
        },
        {
            "worktree_id": "bot",
            "workspace_id": "ws-1",
            "in_home": False,
            "tree_bytes": 9,
            "scratch_bytes": None,
            "measured_at": "2026-12-05T10:00:00.000Z",
            "state": "measured",
        },
    ]


async def test_over_budget_needs_both_numbers_and_a_total_above_the_budget() -> None:
    store = _Store(_row("one", TREE))
    sizes = _sizes(store, measure=_Measure({TREE: 2 * GIB}))
    await _pass(sizes)

    over = (await _report(store, sizes, budget_gb=1).answer())["work_home"]
    none = (await _report(store, sizes, budget_gb=None).answer())["work_home"]
    roomy = (await _report(store, sizes, budget_gb=3).answer())["work_home"]
    await _until(lambda: not sizes.snapshot().measuring)

    assert (over["bytes"], over["budget_bytes"], over["over_budget"]) == (2 * GIB, GIB, True)
    assert (none["budget_bytes"], none["over_budget"]) == (None, False)
    assert (roomy["budget_bytes"], roomy["over_budget"]) == (3 * GIB, False)


async def test_an_unmeasured_tree_makes_the_total_partial_and_the_row_incomplete() -> None:
    other = HOME / "proj" / "two"
    store = _Store(_row("one", TREE), _row("two", other))
    sizes = _sizes(store, measure=_Measure({TREE: 50, other: None}))
    await _pass(sizes)

    reply = await _report(store, sizes).answer()
    await _until(lambda: not sizes.snapshot().measuring)

    assert reply["work_home"]["bytes"] == 50
    assert reply["work_home"]["complete"] is False
    assert reply["worktrees"][1] == {
        "worktree_id": "two",
        "workspace_id": "ws-1",
        "in_home": True,
        "tree_bytes": None,
        "scratch_bytes": None,
        "measured_at": None,
        "state": "incomplete",
    }


async def test_without_a_usable_work_home_free_space_is_null_and_no_row_is_in_home() -> None:
    store = _Store(_row("one", TREE))
    sizes = _sizes(store, measure=_Measure({TREE: 5}), home=None)
    await _pass(sizes)

    nothing = await _report(store, sizes, home=None).answer()

    def failing(_path: Path) -> int:
        raise OSError("gone")

    unreadable = await _report(store, sizes, free=failing).answer()
    await _until(lambda: not sizes.snapshot().measuring)

    assert nothing["work_home"]["free_bytes"] is None
    assert nothing["work_home"]["bytes"] == 0
    assert nothing["work_home"]["complete"] is True
    assert nothing["worktrees"][0]["in_home"] is False
    assert unreadable["work_home"]["free_bytes"] is None


async def test_the_reply_is_built_off_the_loop_and_carries_no_path(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _file(home / "proj" / "one" / "a.bin", 1)
    store = _Store(_row("one", home / "proj" / "one"))
    sizes = _sizes(store, home=home, temp=tmp_path / "temp")
    await _pass(sizes)
    ours = threading.get_ident()
    seen: list[int] = []

    def free(_path: Path) -> int:
        seen.append(threading.get_ident())
        return 1

    reads = len(store.threads)
    reply = await _report(store, sizes, home=home, free=free).answer()
    await _until(lambda: not sizes.snapshot().measuring)

    assert seen and ours not in seen
    assert ours not in store.threads[reads:]
    text = json.dumps(reply)
    assert str(tmp_path) not in text
    assert tmp_path.name not in text
    assert '"path"' not in text
