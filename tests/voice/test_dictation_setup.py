"""DictationSetup: the status rows, the one-install-at-a-time refusal, and cancel and close
against GPU-free PackInstallers spawning tests/fake_pack_setup.py, plus the lock and closed
races against fake installers."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from tests.voice.test_voice_pack_install import FAKE, HANG_GUARD_S, Recorder, _lines_env
from viki_agent import compiled, winproc
from viki_agent.voice import voice_models, voice_pack
from viki_agent.voice.dictation_setup import DictationSetup
from viki_agent.voice.voice_pack_install import SETUP_SCRIPT, PackInstaller, PackRefused

SMALL, TURBO = voice_models.IN_APP_MODELS
_HELD = [json.dumps({"type": "progress", "step": "model", "done": 1, "total": 2})]


def _setup(data_dir: Path, recorder: Recorder) -> DictationSetup:
    return DictationSetup(
        {
            model: PackInstaller(
                data_dir,
                script=FAKE,
                spawn=recorder,
                is_installed=lambda _: False,
                action=("dictation", "--model", model),
                gpu=False,
            )
            for model in voice_models.IN_APP_MODELS
        },
        data_dir,
    )


async def _poll(
    setup: DictationSetup, cond: Callable[[list[dict[str, Any]]], bool]
) -> list[dict[str, Any]]:
    async with asyncio.timeout(HANG_GUARD_S):
        while True:
            rows = (await setup.status())["models"]
            if cond(rows):
                return rows
            await asyncio.sleep(0.01)


class FakeInstaller:
    """An `_Installer` whose status() and close() can be held mid-flight."""

    def __init__(self) -> None:
        self.state = "not_installed"
        self.installs = 0
        self.refuse: str | None = None
        self.status_hold: asyncio.Event | None = None
        self.status_entered = asyncio.Event()
        self.close_hold: asyncio.Event | None = None
        self.close_entered = asyncio.Event()

    async def status(self) -> dict[str, Any]:
        self.status_entered.set()
        if self.status_hold is not None:
            await self.status_hold.wait()
        return {"state": self.state, "reason": None, "error": None, "progress": None, "gpu": None}

    async def install(self, *, repair: bool = False) -> None:
        if self.refuse is not None:
            raise PackRefused(self.refuse)
        self.installs += 1
        self.state = "installing"

    async def cancel(self) -> None:
        if self.state == "installing":
            self.state = "install_failed"

    async def close(self) -> None:
        self.close_entered.set()
        if self.close_hold is not None:
            await self.close_hold.wait()


# --- status and create -----------------------------------------------------------------------


async def test_status_lists_every_in_app_model_with_its_own_install_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def present(directory: Path, files: tuple[voice_models.PinnedFile, ...]) -> bool:
        turbo = voice_models.model_dir(tmp_path, TURBO), voice_models.model_files(TURBO)
        return (directory, files) == turbo

    monkeypatch.setattr(voice_models, "present", present)
    monkeypatch.setattr(voice_pack, "free_bytes", lambda d: 123 if d == tmp_path else None)
    setup = DictationSetup.create(tmp_path)
    try:
        status = await setup.status()
    finally:
        await setup.close()

    assert [row["model"] for row in status["models"]] == list(voice_models.IN_APP_MODELS)
    assert status == {
        "models": [
            {
                "model": "small-q8_0",
                "state": "not_installed",
                "error": None,
                "progress": None,
                "download_bytes": 265_349_705,
            },
            {
                "model": "large-v3-turbo-q8_0",
                "state": "installed",
                "error": None,
                "progress": None,
                "download_bytes": 875_073_173,
            },
        ],
        "free_bytes": 123,
    }


@pytest.mark.parametrize("model", voice_models.IN_APP_MODELS)
async def test_create_runs_the_setup_childs_dictation_action(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, model: str
) -> None:
    calls: list[tuple[str, list[str], Path]] = []

    def worker_argv(name: str, args: list[str], *, python: str, script: Path) -> list[str]:
        calls.append((name, list(args), script))
        raise LookupError  # stop before any spawn

    monkeypatch.setattr(compiled, "worker_argv", worker_argv)
    setup = DictationSetup.create(tmp_path)
    try:
        with pytest.raises(LookupError):
            await setup.install(model)
    finally:
        await setup.close()
    args = ["dictation", "--model", model, "--data", str(tmp_path)]
    assert calls == [("voice-pack-setup", args, SETUP_SCRIPT)]


# --- one install at a time, cancel and close against real children ---------------------------


async def test_a_second_install_is_refused_and_cancel_kills_the_child(tmp_path: Path) -> None:
    recorder = Recorder(_lines_env(_HELD, hold=True))
    setup = _setup(tmp_path, recorder)
    try:
        status = await setup.install(SMALL)
        assert [row["state"] for row in status["models"]] == ["installing", "not_installed"]
        rows = await _poll(setup, lambda rows: rows[0]["progress"] is not None)
        assert rows[0]["progress"] == {"step": "model", "done": 1, "total": 2}

        for model in (SMALL, TURBO):
            with pytest.raises(PackRefused) as caught:
                await setup.install(model)
            assert caught.value.code == "dictation_busy"
        assert len(recorder.calls) == 1
        pid = recorder.children[0].pid

        status = await setup.cancel()
        assert status["models"][0] == {
            "model": SMALL,
            "state": "install_failed",
            "error": "cancelled",
            "progress": None,
            "download_bytes": 265_349_705,
        }
        assert winproc.process_start_time(pid) is None

        recorder.extra_env = _lines_env([json.dumps({"type": "error", "code": "network"})])
        await setup.install(TURBO)  # nothing installing now: another model may start
        rows = await _poll(setup, lambda rows: rows[1]["state"] != "installing")
        assert (rows[1]["state"], rows[1]["error"]) == ("install_failed", "network")
    finally:
        await setup.close()


async def test_close_kills_a_running_install_and_refuses_later_ones(tmp_path: Path) -> None:
    recorder = Recorder(_lines_env(_HELD, hold=True))
    setup = _setup(tmp_path, recorder)
    await setup.install(TURBO)
    pid = recorder.children[0].pid

    await setup.close()

    assert winproc.process_start_time(pid) is None
    rows = (await setup.status())["models"]
    assert (rows[1]["state"], rows[1]["error"]) == ("install_failed", "cancelled")
    for model in (SMALL, TURBO):
        with pytest.raises(PackRefused) as caught:
            await setup.install(model)
        assert caught.value.code == "dictation_busy"
    assert len(recorder.calls) == 1


# --- the lock and the closed flag, against fake installers -----------------------------------


async def test_an_installer_refusal_is_dictation_busy(tmp_path: Path) -> None:
    small, turbo = FakeInstaller(), FakeInstaller()
    small.refuse = "pack_busy"
    setup = DictationSetup({SMALL: small, TURBO: turbo}, tmp_path)

    with pytest.raises(PackRefused) as caught:
        await setup.install(SMALL)
    assert caught.value.code == "dictation_busy"


async def test_cancel_while_an_install_starts_ends_that_install(tmp_path: Path) -> None:
    small, turbo = FakeInstaller(), FakeInstaller()
    turbo.status_hold = asyncio.Event()
    setup = DictationSetup({SMALL: small, TURBO: turbo}, tmp_path)
    installing = asyncio.create_task(setup.install(SMALL))
    cancelling: asyncio.Task[dict[str, Any]] | None = None
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            await turbo.status_entered.wait()  # install is inside the lock, before its spawn
            cancelling = asyncio.create_task(setup.cancel())
            for _ in range(3):
                await asyncio.sleep(0)  # let the cancel run as far as it can
            turbo.status_hold.set()
            await installing
            status = await cancelling
    finally:
        turbo.status_hold.set()
        await asyncio.gather(
            installing, *([cancelling] if cancelling else []), return_exceptions=True
        )
    assert (small.installs, small.state) == (1, "install_failed")
    assert status["models"][0]["state"] == "install_failed"


async def test_close_during_an_install_check_refuses_it_before_any_spawn(tmp_path: Path) -> None:
    small, turbo = FakeInstaller(), FakeInstaller()
    small.status_hold, small.close_hold = asyncio.Event(), asyncio.Event()
    setup = DictationSetup({SMALL: small, TURBO: turbo}, tmp_path)
    installing = asyncio.create_task(setup.install(TURBO))
    closing = asyncio.create_task(setup.close())
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            await small.status_entered.wait()
            await small.close_entered.wait()  # closed, but TURBO's installer not closed yet
            small.status_hold.set()
            with pytest.raises(PackRefused) as caught:
                await installing
            small.close_hold.set()
            await closing
    finally:
        small.status_hold.set()
        small.close_hold.set()
        await asyncio.gather(installing, closing, return_exceptions=True)
    assert caught.value.code == "dictation_busy"
    assert turbo.installs == 0
