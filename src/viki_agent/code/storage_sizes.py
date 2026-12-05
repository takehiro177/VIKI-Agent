"""What the work home costs on disk: an in-memory cache filled by one background pass, and the
`GET /api/v2/storage` reply built from it.

`StorageSizes` measures every `ready` worktree (and, for a tree in the work home, its scratch
folder) one at a time, each walk in a worker thread, then the session temp root. `snapshot` only
copies what the last passes found and does no I/O, so the loop can ask at any time. Nothing is
stored: a launch starts with no sizes, and a row not measured yet reads as pending. A pass ends
at `pass_deadline_s`: rows it did not reach keep their last value. `StorageReport.answer` joins
the snapshot with the current rows and numbers and sends no path.
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import stat
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from viki_agent.code.projects import MIN_FREE_BYTES
from viki_agent.code.worktree_probe import tree_bytes

_LOGGER = logging.getLogger(__name__)

GIB = 1024**3
SCRATCH_DIR = ".scratch"  # `<home>/<slug>/.scratch/<name>`, as `WorktreeService` makes it


class _Rows(Protocol):
    """The one store read a pass makes (`SessionStore`)."""

    def worktrees_in_states(self, states: Sequence[str]) -> list[dict[str, Any]]: ...


@dataclass(frozen=True, slots=True)
class RowSize:
    """One worktree as the last pass left it. `scratch_bytes` is None for a tree outside the work
    home, which has no scratch, and for one whose scratch could not be measured (`complete`
    false then, as for an unmeasurable tree)."""

    tree_bytes: int | None
    scratch_bytes: int | None
    measured_at: datetime
    complete: bool


@dataclass(frozen=True, slots=True)
class TempSize:
    bytes: int | None
    folders: int
    measured_at: datetime


@dataclass(frozen=True, slots=True)
class SizesSnapshot:
    """A copy of the cache: `measured_at` is when the last pass ended (None before the first)."""

    measured_at: datetime | None = None
    measuring: bool = False
    rows: Mapping[str, RowSize] = field(default_factory=dict)
    session_temp: TempSize | None = None


class StorageSizes:
    def __init__(
        self,
        store: _Rows,
        *,
        work_home: Callable[[], Path | None],
        session_temp: Path,
        measure: Callable[[Path], int | None] = tree_bytes,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Any] = asyncio.sleep,
        first_delay_s: float = 60,
        interval_s: float = 1800,
        min_age_s: float = 300,
        pass_deadline_s: float = 600,
    ) -> None:
        self._store = store
        self._work_home = work_home
        self._session_temp = session_temp
        self._measure = measure
        self._now = now
        self._monotonic = monotonic
        self._sleep = sleep
        self._first_delay_s = first_delay_s
        self._interval_s = interval_s
        self._min_age_s = min_age_s
        self._pass_deadline_s = pass_deadline_s
        self._rows: dict[str, RowSize] = {}
        self._temp: TempSize | None = None
        self._measured_at: datetime | None = None
        self._running = False
        self._began: float | None = None  # `monotonic()` when the last pass began
        self._nudged: asyncio.Task[None] | None = None
        self._again = False  # a forced nudge came during a pass: one more pass when it ends
        self._stopped = False  # `run` ended: no pass starts any more

    async def run(self) -> None:
        """The periodic passes: the first after `first_delay_s`, then one every `interval_s`.
        Runs until cancelled; a pass that fails logs its type and the next one still runs."""
        try:
            await self._sleep(self._first_delay_s)
            while True:
                if self._begin(force=True):
                    await self._pass()
                await self._sleep(self._interval_s)
        finally:
            self._stopped = True
            self._again = False
            if self._nudged is not None:
                self._nudged.cancel()

    def nudge(self, *, force: bool = False) -> None:
        """Start a pass now, in the background, unless one runs or the last began less than
        `min_age_s` ago (`force` skips the age, never a running pass). A forced nudge during a
        running pass is remembered: when that pass ends, one more starts, so sizes read after a
        change are not older than it (several forced nudges give one). Loop only."""
        if self._begin(force=force):
            self._nudged = asyncio.get_running_loop().create_task(self._pass())
        elif force and self._running:
            self._again = True

    def snapshot(self) -> SizesSnapshot:
        """What the passes know now. Loop only; no I/O."""
        return SizesSnapshot(
            measured_at=self._measured_at,
            measuring=self._running,
            rows=dict(self._rows),
            session_temp=self._temp,
        )

    def _begin(self, *, force: bool) -> bool:
        """Claim the one pass slot, synchronously, so two callers in a tick start one pass."""
        if self._running or self._stopped:
            return False
        now = self._monotonic()
        if not force and self._began is not None and now - self._began < self._min_age_s:
            return False
        self._running = True
        self._began = now
        return True

    async def _pass(self) -> None:
        try:
            await self._measure_all()
        except Exception as exc:  # a failed pass keeps the last values
            _LOGGER.warning("storage size pass failed: %s", type(exc).__name__)
        except asyncio.CancelledError:
            self._again = False
            raise
        finally:
            self._running = False
        again, self._again = self._again, False
        if again and self._begin(force=True):
            self._nudged = asyncio.get_running_loop().create_task(self._pass())

    async def _measure_all(self) -> None:
        began = self._monotonic()

        def late() -> bool:
            return self._monotonic() - began > self._pass_deadline_s

        rows, home = await asyncio.to_thread(self._read)
        for row in rows:
            if late():
                break
            self._rows[row["worktree_id"]] = await asyncio.to_thread(self._row, row, home)
        if not late():
            self._temp = await asyncio.to_thread(self._temp_size)
        ready = {row["worktree_id"] for row in rows}
        for gone in [worktree_id for worktree_id in self._rows if worktree_id not in ready]:
            del self._rows[gone]
        self._measured_at = self._now()

    def _read(self) -> tuple[list[dict[str, Any]], Path | None]:
        return self._store.worktrees_in_states(("ready",)), self._work_home()

    def _row(self, row: dict[str, Any], home: Path | None) -> RowSize:
        tree = Path(row["path"])
        tree_size = self._measure_tree(tree)
        homed = _homed(tree, home)
        scratch = self._size(tree.parent / SCRATCH_DIR / tree.name) if homed else None
        complete = tree_size is not None and (scratch is not None or not homed)
        return RowSize(tree_size, scratch, self._now(), complete)

    def _measure_tree(self, path: Path) -> int | None:
        try:
            return self._measure(path)
        except OSError:
            return None

    def _size(self, path: Path) -> int | None:
        """`path`'s bytes; a folder that is not there is empty (scratch is made on first use)."""
        try:
            os.lstat(path)
        except FileNotFoundError:
            return 0
        except OSError:
            return None
        return self._measure_tree(path)

    def _temp_size(self) -> TempSize:
        folders = 0
        try:
            with os.scandir(self._session_temp) as entries:
                for entry in entries:
                    folders += _plain_folder(entry)
        except OSError:
            pass
        return TempSize(self._size(self._session_temp), folders, self._now())


def _homed(tree: Path, home: Path | None) -> bool:
    """Whether `tree` is `<home>/<project folder>/<name>`, by its path alone."""
    return home is not None and tree.parent.parent == home


def _plain_folder(entry: os.DirEntry[str]) -> bool:
    try:
        info = entry.stat(follow_symlinks=False)
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) and not getattr(info, "st_file_attributes", 0) & getattr(
        stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0
    )


def _free(path: Path) -> int:
    return shutil.disk_usage(path).free


def _stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class StorageReport:
    """The `GET /api/v2/storage` answer: the cache joined with the live rows and numbers."""

    def __init__(
        self,
        sizes: StorageSizes,
        store: _Rows,
        *,
        work_home: Callable[[], Path | None],
        budget_gb: Callable[[], int | None],
        free_bytes: Callable[[Path], int] = _free,
        floor: int = MIN_FREE_BYTES,
    ) -> None:
        self._sizes = sizes
        self._store = store
        self._work_home = work_home
        self._budget_gb = budget_gb
        self._free_bytes = free_bytes
        self._floor = floor

    async def answer(self) -> dict[str, Any]:
        """The reply, built off the loop. Asking also nudges a pass, so a panel left open sees
        fresh numbers; the sizes it holds are those of the passes so far."""
        self._sizes.nudge()
        return await asyncio.to_thread(self._build, self._sizes.snapshot())

    def _build(self, snapshot: SizesSnapshot) -> dict[str, Any]:
        rows = self._store.worktrees_in_states(("ready",))
        home = self._work_home()
        budget_gb = self._budget_gb()
        worktrees: list[dict[str, Any]] = []
        total = counted = 0
        complete = snapshot.measured_at is not None
        for row in rows:
            homed = _homed(Path(row["path"]), home)
            size = snapshot.rows.get(row["worktree_id"])
            usable = (
                size is not None and size.complete and (size.scratch_bytes is not None or not homed)
            )
            if homed and not usable:
                complete = False
            if homed and size is not None and usable:
                total += (size.tree_bytes or 0) + (size.scratch_bytes or 0)
                counted += 1
            state = "measured" if usable else "pending" if size is None else "incomplete"
            worktrees.append(_row_json(row, homed, size if usable else None, state))
        bytes_ = total if counted or complete else None
        budget = None if budget_gb is None else budget_gb * GIB
        temp = snapshot.session_temp
        return {
            "measured_at": None if snapshot.measured_at is None else _stamp(snapshot.measured_at),
            "measuring": snapshot.measuring,
            "work_home": {
                "bytes": bytes_,
                "complete": complete,
                "free_bytes": self._free(home),
                "floor_bytes": self._floor,
                "budget_bytes": budget,
                "over_budget": bytes_ is not None and budget is not None and bytes_ > budget,
            },
            "session_temp": {
                "bytes": None if temp is None else temp.bytes,
                "folders": 0 if temp is None else temp.folders,
            },
            "worktrees": worktrees,
        }

    def _free(self, home: Path | None) -> int | None:
        if home is None:
            return None
        try:
            return self._free_bytes(home)
        except OSError:
            return None


def _row_json(row: dict[str, Any], homed: bool, size: RowSize | None, state: str) -> dict[str, Any]:
    return {
        "worktree_id": row["worktree_id"],
        "workspace_id": row["workspace_id"],
        "in_home": homed,
        "tree_bytes": None if size is None else size.tree_bytes,
        "scratch_bytes": None if size is None else size.scratch_bytes,
        "measured_at": None if size is None else _stamp(size.measured_at),
        "state": state,
    }
