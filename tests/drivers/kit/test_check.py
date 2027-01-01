"""A release is checked once, until the program or the check changes."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest

from viki_agent import protection
from viki_agent.drivers.base import StartError
from viki_agent.drivers.kit import check
from viki_agent.drivers.kit.check import CheckResult, VersionChecks

HANG_GUARD_S = 30


class Trial:
    def __init__(self, root: Path) -> None:
        self.cli = root / "agent"
        self.cli.write_bytes(b"one")
        self.path = root / "data" / "checks.json"
        protection.create_private_directory(self.path.parent)
        self.calls: list[tuple[Path, str]] = []
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()
        self.cancelled = False
        self.unchecked: bool | None = False
        self.result = CheckResult("passed")

    async def run(self, cli: Path, version: str) -> CheckResult:
        self.calls.append((cli, version))
        self.started.set()
        try:
            await self.release.wait()
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        return self.result

    def checks(self) -> VersionChecks:
        return VersionChecks(self.path, self.run, lambda: self.unchecked)


@pytest.fixture
def trial(tmp_path: Path) -> Trial:
    return Trial(tmp_path)


async def test_concurrent_chats_share_and_one_can_leave(trial: Trial) -> None:
    trial.release.clear()
    checks = trial.checks()
    async with asyncio.timeout(HANG_GUARD_S):
        first = asyncio.create_task(checks.admit(trial.cli, "1"))
        second = asyncio.create_task(checks.admit(trial.cli, "1"))
        await trial.started.wait()
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        trial.release.set()
        await second
    assert not trial.cancelled
    assert trial.calls == [(trial.cli, "1")]


async def test_exit_ends_even_an_orphaned_check(trial: Trial) -> None:
    trial.release.clear()
    checks = trial.checks()
    async with asyncio.timeout(HANG_GUARD_S):
        wait = asyncio.create_task(checks.admit(trial.cli, "1"))
        await trial.started.wait()
        wait.cancel()
        with pytest.raises(asyncio.CancelledError):
            await wait
        await checks.close()
        await checks.close()
    assert trial.cancelled and not trial.path.exists()
    with pytest.raises(StartError, match="closing"):
        await checks.admit(trial.cli, "1")


async def test_a_chat_that_waits_hears_that_the_app_closes(trial: Trial) -> None:
    trial.release.clear()
    checks = trial.checks()
    async with asyncio.timeout(HANG_GUARD_S):
        waiting = asyncio.create_task(checks.admit(trial.cli, "1"))
        await trial.started.wait()
        await checks.close()
        with pytest.raises(StartError, match="closing"):
            await waiting
    assert not trial.path.exists()


async def test_a_version_is_checked_before_a_chat_needs_it(trial: Trial) -> None:
    trial.release.clear()
    checks = trial.checks()
    async with asyncio.timeout(HANG_GUARD_S):
        for _ in range(2):
            checks.expect(trial.cli, "1")
        await trial.started.wait()
        waiting = asyncio.create_task(checks.admit(trial.cli, "1"))
        trial.release.set()
        await waiting
    assert len(trial.calls) == 1


async def test_a_check_ahead_that_got_no_answer_is_left_to_the_next_chat(trial: Trial) -> None:
    trial.result = CheckResult("untried", "The model did not answer.")
    checks = trial.checks()
    async with asyncio.timeout(HANG_GUARD_S):
        for _ in range(2):
            checks.expect(trial.cli, "1")
            await asyncio.gather(*checks._early.values())
        assert len(trial.calls) == 1
        with pytest.raises(StartError, match="did not answer"):
            await checks.admit(trial.cli, "1")
    assert len(trial.calls) == 2


async def test_exit_ends_a_check_ahead(trial: Trial) -> None:
    trial.release.clear()
    checks = trial.checks()
    async with asyncio.timeout(HANG_GUARD_S):
        checks.expect(trial.cli, "1")
        await trial.started.wait()
        await checks.close()
    assert trial.cancelled and all(task.done() for task in checks._early.values())


async def test_a_new_trial_takes_back_what_an_old_one_found(
    trial: Trial, monkeypatch: pytest.MonkeyPatch
) -> None:
    trial.result = CheckResult("failed", "A refused edit ran.")
    for _ in range(2):
        with pytest.raises(StartError, match="refused edit"):
            await trial.checks().admit(trial.cli, "1")
    assert len(trial.calls) == 1
    monkeypatch.setattr(check, "REVISION", check.REVISION + 1)
    trial.result = CheckResult("passed")
    for _ in range(2):
        await trial.checks().admit(trial.cli, "1")
    assert len(trial.calls) == 2


async def test_private_store_remembers_file_version_and_revision(
    trial: Trial, monkeypatch: pytest.MonkeyPatch
) -> None:
    cli = trial.cli
    await trial.checks().admit(cli, "1")
    protection.require_private_file(trial.path)
    assert str(cli.parent).encode() not in trial.path.read_bytes()
    await trial.checks().admit(cli, "1")
    assert len(trial.calls) == 1
    await trial.checks().admit(cli, "2")
    await trial.checks().admit(cli, "1")
    stamp = cli.stat().st_mtime_ns + 10**9
    os.utime(cli, ns=(stamp, stamp))
    await trial.checks().admit(cli, "1")
    cli.write_bytes(b"different")
    os.utime(cli, ns=(stamp, stamp))
    await trial.checks().admit(cli, "1")
    other = cli.with_name("other")
    other.write_bytes(cli.read_bytes())
    os.utime(other, ns=(stamp, stamp))
    await trial.checks().admit(other, "1")
    monkeypatch.setattr(check, "REVISION", check.REVISION + 1)
    await trial.checks().admit(other, "1")
    assert trial.calls == [
        (cli, "1"),
        (cli, "2"),
        (cli, "1"),
        (cli, "1"),
        (other, "1"),
        (other, "1"),
    ]


@pytest.mark.parametrize("result", [CheckResult("passed"), CheckResult("failed", "A step ran.")])
async def test_update_during_check_discards_its_answer(trial: Trial, result: CheckResult) -> None:
    trial.result = result
    trial.unchecked = True
    trial.release.clear()
    checks = trial.checks()
    async with asyncio.timeout(HANG_GUARD_S):
        waiting = asyncio.create_task(checks.admit(trial.cli, "1"))
        await trial.started.wait()
        trial.cli.write_bytes(b"replacement")
        trial.release.set()
        with pytest.raises(StartError, match="changed"):
            await waiting
    assert not trial.path.exists()
    trial.result = CheckResult("passed")
    await checks.admit(trial.cli, "1")
    assert len(trial.calls) == 2


async def test_only_unfinished_checks_can_be_skipped_and_are_retried(trial: Trial) -> None:
    checks = trial.checks()
    trial.result = CheckResult("untried", "The model did not answer.")
    for value in (False, None):
        trial.unchecked = value
        with pytest.raises(StartError, match="model.*Use versions that could not be checked"):
            await checks.admit(trial.cli, "1")
    trial.unchecked = True
    await checks.admit(trial.cli, "1")
    assert not trial.path.exists()
    trial.result = CheckResult("passed")
    await checks.admit(trial.cli, "1")
    assert len(trial.calls) == 4
    trial.result = CheckResult("failed", "A refused edit ran.")
    for _ in range(2):
        with pytest.raises(StartError, match="2.*refused edit.*passed was 1"):
            await trial.checks().admit(trial.cli, "2")
    assert len(trial.calls) == 5


async def test_distrust_wins_over_an_earlier_and_a_later_pass(
    trial: Trial, monkeypatch: pytest.MonkeyPatch
) -> None:
    checks = trial.checks()
    await checks.admit(trial.cli, "1")
    checks.distrust(trial.cli, "1", "sensitive tool name")
    trial.unchecked = True
    monkeypatch.setattr(check, "REVISION", check.REVISION + 1)
    with pytest.raises(StartError, match="1.*without"):
        await trial.checks().admit(trial.cli, "1")
    assert b"sensitive" not in trial.path.read_bytes()
    assert len(trial.calls) == 1
    trial.started.clear()
    trial.release.clear()
    async with asyncio.timeout(HANG_GUARD_S):
        waiting = asyncio.create_task(checks.admit(trial.cli, "2"))
        await trial.started.wait()
        checks.distrust(trial.cli, "2", "tool")
        trial.release.set()
        with pytest.raises(StartError, match="2.*without"):
            await waiting
    with pytest.raises(StartError, match="2.*without"):
        await trial.checks().admit(trial.cli, "2")
    assert len(trial.calls) == 2


@pytest.mark.parametrize(
    "broken",
    [b"{", b"[]", b'{"key":null}', b"x" * (check.MAX_BYTES + 1)],
    ids=["partial", "list", "entry", "overlong"],
)
async def test_unreadable_store_may_hold_a_failure(trial: Trial, broken: bytes) -> None:
    trial.path.write_bytes(broken)
    trial.unchecked = True
    with pytest.raises(StartError, match="data folder"):
        await trial.checks().admit(trial.cli, "2")
    assert not trial.calls and trial.path.read_bytes() == broken


async def test_storage_failure_cannot_interrupt_distrust_or_revive_a_pass(
    trial: Trial, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args: object) -> None:
        raise OSError("private path")

    checks = trial.checks()
    await checks.admit(trial.cli, "1")
    monkeypatch.setattr(check, "write", broken)
    with pytest.raises(StartError, match="data folder"):
        await checks.admit(trial.cli, "2")
    checks.distrust(trial.cli, "1", "tool")
    with pytest.raises(StartError, match="1.*without permission"):
        await checks.admit(trial.cli, "1")
    assert "1" in (checks.withdrawn(trial.cli, "1") or "")
    monkeypatch.undo()
    tried = len(trial.calls)  # after a restart the pass of before counts no more
    await trial.checks().admit(trial.cli, "1")
    assert len(trial.calls) == tried + 1


async def test_a_running_chat_can_ask_whether_its_version_still_passes(trial: Trial) -> None:
    checks = trial.checks()
    await checks.admit(trial.cli, "1")
    await checks.admit(trial.cli, "2")
    assert checks.withdrawn(trial.cli, "1") is None
    trial.cli.unlink()  # an update can have taken the program away since
    checks.distrust(trial.cli, "1", "tool")
    assert checks.withdrawn(trial.cli, "1") and checks.withdrawn(trial.cli, "2") is None
