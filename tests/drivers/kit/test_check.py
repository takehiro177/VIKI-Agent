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
    checks.distrust(await checks.admit(trial.cli, "1"), "1")
    trial.unchecked = True
    monkeypatch.setattr(check, "REVISION", check.REVISION + 1)
    with pytest.raises(StartError, match="1.*without"):
        await trial.checks().admit(trial.cli, "1")
    assert len(trial.calls) == 1
    first = await checks.admit(trial.cli, "2")
    trial.path.unlink()
    trial.started.clear()
    trial.release.clear()
    async with asyncio.timeout(HANG_GUARD_S):
        waiting = asyncio.create_task(checks.admit(trial.cli, "2"))
        await trial.started.wait()
        checks.distrust(first, "2")
        trial.release.set()
        with pytest.raises(StartError, match="2.*without"):
            await waiting
    with pytest.raises(StartError, match="2.*without"):
        await trial.checks().admit(trial.cli, "2")
    assert len(trial.calls) == 3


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


async def both_sides(trial: Trial) -> tuple[VersionChecks, str]:
    """A store with one version that failed in a real chat, and one that passed."""
    checks = trial.checks()
    checks.distrust(await checks.admit(trial.cli, "1"), "1")
    return checks, await checks.admit(trial.cli, "2")


@pytest.mark.parametrize("saves", ["the second time", "on closing", "never"])
async def test_a_failure_that_cannot_be_saved_revives_no_pass(
    trial: Trial, monkeypatch: pytest.MonkeyPatch, saves: str
) -> None:
    checks, passed = await both_sides(trial)
    save, tries = check.write, []

    def broken(folder: Path, files: dict[str, str]) -> bool:
        tries.append(files)
        if saves == "never" or len(tries) <= ("the second time", "on closing").index(saves) + 1:
            raise OSError("private path")
        return save(folder, files)

    monkeypatch.setattr(check, "write", broken)
    told = checks.distrust(passed, "2")
    assert ("couldn't save" in told) is (saves != "the second time")
    with pytest.raises(StartError, match="2.*without") as refused:
        await checks.admit(trial.cli, "2")
    assert told in refused.value.message
    with pytest.raises(StartError, match="1.*without"):
        await checks.admit(trial.cli, "1")
    await checks.close()
    monkeypatch.undo()
    tried = len(trial.calls)
    again = trial.checks()  # after a restart
    with pytest.raises(StartError, match="1.*without"):
        await again.admit(trial.cli, "1")
    if saves == "never":  # as the user was told
        await again.admit(trial.cli, "2")
    else:
        with pytest.raises(StartError, match="2.*without"):
            await again.admit(trial.cli, "2")
    assert len(trial.calls) == tried


@pytest.mark.parametrize("found", ["in this launch", "before"])
async def test_a_store_that_cannot_be_read_any_more_loses_no_failure(
    trial: Trial, found: str
) -> None:
    checks, passed = await both_sides(trial)
    if found == "before":
        checks = trial.checks()
        await checks.admit(trial.cli, "2")
    trial.path.write_bytes(b"{")
    assert checks.distrust(passed, "2") == ""
    for version in "12":
        with pytest.raises(StartError, match=f"{version}.*without"):
            await trial.checks().admit(trial.cli, version)


async def test_a_pass_that_cannot_be_saved_admits_no_chat(
    trial: Trial, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args: object) -> None:
        raise OSError("private path")

    monkeypatch.setattr(check, "write", broken)
    with pytest.raises(StartError, match="data folder"):
        await trial.checks().admit(trial.cli, "1")


async def test_a_program_that_is_gone_by_then_still_fails_alone(trial: Trial) -> None:
    checks = trial.checks()
    first, _second = await checks.admit(trial.cli, "1"), await checks.admit(trial.cli, "2")
    stamp, held = trial.cli.stat(), trial.cli.read_bytes()
    trial.cli.unlink()  # an update took it away
    checks.distrust(first, "1")
    trial.cli.write_bytes(held)
    os.utime(trial.cli, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
    for asked in (checks, trial.checks()):
        await asked.admit(trial.cli, "2")
        with pytest.raises(StartError, match="1.*without"):
            await asked.admit(trial.cli, "1")
    assert len(trial.calls) == 2


async def test_every_chat_of_a_version_hears_at_once_that_it_lost_its_pass(trial: Trial) -> None:
    checks = trial.checks()
    first, second = await checks.admit(trial.cli, "1"), await checks.admit(trial.cli, "2")
    heard: list[str] = []
    stays = checks.watch(first, lambda why: heard.append(f"a: {why}"))
    checks.watch(first, lambda why: heard.append(f"b: {why}"))
    checks.watch(second, lambda why: heard.append(f"c: {why}"))
    checks.watch(first, lambda why: heard.append(f"d: {why}"))()  # closed before
    checks.distrust(first, "1")
    assert [words[:12] for words in heard] == ["a: Version 1", "b: Version 1"]
    stays()  # a chat closes after it was told
    checks.distrust(first, "1")
    assert len(heard) == 2
    with pytest.raises(StartError, match="1.*without"):
        checks.watch(first, heard.append)  # one that was let in and has only now opened


async def test_a_check_that_fails_later_ends_the_chats_that_run_without_one(trial: Trial) -> None:
    checks = trial.checks()
    trial.unchecked, trial.result = True, CheckResult("untried", "The model did not answer.")
    heard: list[str] = []
    leave = checks.watch(await checks.admit(trial.cli, "1"), heard.append)
    other = await checks.admit(trial.cli, "2")
    checks.watch(other, heard.append)
    trial.result = CheckResult("failed", "A refused edit ran.")
    with pytest.raises(StartError, match="refused edit"):
        await checks.admit(trial.cli, "1")
    assert len(heard) == 1 and "Version 1" in heard[0] and "refused edit" in heard[0]
    leave()
    assert list(checks._chats) == [other]


@pytest.mark.parametrize("breaks", ["_read", "write"])
async def test_a_check_that_fails_later_counts_whatever_the_disk_does(
    trial: Trial, monkeypatch: pytest.MonkeyPatch, breaks: str
) -> None:
    def broken(*args: object) -> None:
        raise OSError("private path")

    async def breaking(cli: Path, version: str) -> CheckResult:
        monkeypatch.setattr(check, breaks, broken)
        return CheckResult("failed", "A refused edit ran.")

    trial.unchecked, trial.result = True, CheckResult("untried", "The model did not answer.")
    checks = trial.checks()
    heard: list[str] = []
    checks.watch(await checks.admit(trial.cli, "1"), heard.append)
    monkeypatch.setattr(checks, "_trial", breaking)
    with pytest.raises(StartError, match="refused edit") as refused:
        await checks.admit(trial.cli, "1")
    assert len(heard) == 1 and "refused edit" in heard[0]
    assert ("couldn't save" in refused.value.message) is (breaks == "write")
    monkeypatch.undo()  # the disk is well again by the end
    await checks.close()
    with pytest.raises(StartError, match="refused edit"):
        await trial.checks().admit(trial.cli, "1")


async def test_a_trial_that_fails_changes_nothing_about_what_a_chat_saw(trial: Trial) -> None:
    checks = trial.checks()
    first = await checks.admit(trial.cli, "1")
    checks.distrust(first, "1")
    checks._keep(first, check._Entry("1", check.REVISION, "A refused edit ran."))
    assert checks._kept[first] == check._Entry("1", check.SEEN, check.MSG_UNASKED)


async def test_nothing_is_kept_of_a_chat_that_closed(trial: Trial) -> None:
    checks = trial.checks()
    leave = checks.watch(await checks.admit(trial.cli, "1"), lambda why: None)
    leave()
    leave()
    assert checks._chats == {}
