"""Whether an agent is signed in, which models it has, and its own sign-in."""

from __future__ import annotations

import asyncio
import sys
import threading
from collections.abc import AsyncIterator
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any

import pytest

from tests import fake_acp
from viki_agent import protection
from viki_agent.drivers.account import AccountStatus
from viki_agent.drivers.acp import account as account_module
from viki_agent.drivers.acp.account import AcpAccount
from viki_agent.drivers.acp.dialect import AUTH_REQUIRED
from viki_agent.drivers.acp.driver import MSG_SILENT
from viki_agent.drivers.copilot.dialect import COPILOT_AGENT, CopilotDialect
from viki_agent.drivers.kit.home import PrivateHome
from viki_agent.drivers.kit.hook import hook_argv
from viki_agent.drivers.kit.rpc import Rpc
from viki_agent.events import CodexModelOption

HANG_GUARD_S = 30
SESSION = "0f61e587-6bc6-4705-bec7-4a2137125b23"
SIGNED_OUT = {"session/new": [{"error": {"code": AUTH_REQUIRED, "message": "Sign in"}}]}


def settings(model: str, *levels: str) -> dict[str, Any]:
    """A session's settings while `model` runs, with the thinking levels of that one alone."""
    models = [{"value": name, "name": name.title()} for name in ("auto", "small", "large")]
    found: list[dict[str, Any]] = [
        {"id": "model", "category": "model", "currentValue": model, "options": models}
    ]
    if levels:
        listed = [{"value": level} for level in levels]
        found.append(
            {"id": "e", "category": "thought_level", "currentValue": levels[0], "options": listed}
        )
    return {"configOptions": found}


SIGNED_IN = {
    "session/new": [{"reply": {"sessionId": SESSION, **settings("auto")}}],
    "session/set_config_option": [
        [{"reply": settings("auto")}],
        [{"reply": settings("small", "low", "high")}],
        [{"error": {"code": -32602, "message": "Not in your plan"}}],
    ],
}


class Rig:
    def __init__(self, data: Path) -> None:
        protection.create_private_directory(data)
        self.data = data
        self.exe: Path | None = Path(sys.executable)
        self.calls: list[str] = []
        self.made: list[AcpAccount] = []

    def account(self, script: fake_acp.Frame | None = None, *, sign_in: str = "") -> AcpAccount:
        """An account whose program is the scripted agent, or `sign_in` as Python code."""

        class Scripted(CopilotDialect):
            agent = replace(
                COPILOT_AGENT,
                arguments=fake_acp.arguments(script or {}),
                sign_in=("-I", "-S", "-c", sign_in),
            )

        account = AcpAccount(Scripted, lambda: self.exe, self.data)
        self.made.append(account)
        return account


@pytest.fixture
async def rig(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Rig]:
    made = Rig(tmp_path / "data")
    call = Rpc.call

    async def noted(self: Rpc, method: str, *args: Any, **options: Any) -> Any:
        made.calls.append(method)
        return await call(self, method, *args, **options)

    monkeypatch.setattr(Rpc, "call", noted)
    yield made
    for account in made.made:
        await account.close()


async def read(account: AcpAccount) -> AccountStatus:
    async with asyncio.timeout(HANG_GUARD_S):
        return await account.status()


async def test_no_session_opens_while_nobody_is_signed_in(rig: Rig) -> None:
    account = rig.account(SIGNED_OUT)
    status = await read(account)
    assert (status.state, status.version, status.models) == ("signed_out", "1.0.129", [])
    assert account.known == status
    assert await account.limits() is None


@pytest.mark.parametrize(
    ("script", "told"), [(SIGNED_IN, [(Path(sys.executable), "1.0.129")]), (SIGNED_OUT, [])]
)
async def test_a_program_that_is_ready_is_told_on(
    rig: Rig, script: fake_acp.Frame, told: list[tuple[Path, str]]
) -> None:
    account = rig.account(script)
    heard: list[tuple[Path, str]] = []
    account.on_ready = lambda program, version: heard.append((program, version))
    await read(account)
    assert heard == told


async def test_the_models_come_with_their_levels_and_without_what_the_plan_refuses(
    rig: Rig,
) -> None:
    account = rig.account(SIGNED_IN)
    status = await read(account)
    assert status.state == "ready" and account.known == status
    models = [model for model in status.models if isinstance(model, CodexModelOption)]
    assert [(m.value, m.label, m.is_default, tuple(m.reasoning_efforts)) for m in models] == [
        ("auto", "Auto", True, ()),
        ("small", "Small", False, ("low", "high")),
    ]
    assert rig.calls.count("session/set_config_option") == 3
    # The same program with the same list is not asked about each one again.
    assert (await read(account)).models == status.models
    assert rig.calls.count("session/set_config_option") == 3
    assert rig.calls.count("session/new") == 2


@pytest.mark.parametrize(
    "there",
    ["", SESSION.upper(), SESSION],
    ids=["a new chat", "a chat of before", "one in other letters"],
)
async def test_a_check_leaves_nothing_of_its_own_and_takes_nothing_else(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, there: str
) -> None:
    home = rig.data / "copilot"
    notes = home / "session-state" / SESSION.upper()
    other = home / "session-state" / "a-chat"
    opened = {"sessionId": notes.name, **settings("auto")}
    account = rig.account({**SIGNED_IN, "session/new": [{"reply": opened}]})
    await read(account)  # makes the private folder
    before = [other, *([notes.with_name(there)] if there else [])]
    for folder in before:
        folder.mkdir(parents=True)
    call = Rpc.call

    async def opens(self: Rpc, method: str, *args: Any, **options: Any) -> Any:
        answer = await call(self, method, *args, **options)
        if method == "session/new":
            notes.mkdir(exist_ok=True)
        return answer

    monkeypatch.setattr(Rpc, "call", opens)
    await read(account)
    assert all(folder.is_dir() for folder in before)
    assert there or not notes.exists()
    assert not (home / "no-project").exists()


async def test_a_check_changes_none_of_a_chats_settings(rig: Rig) -> None:
    account = rig.account(SIGNED_IN)
    await read(account)
    home = PrivateHome(rig.data, "copilot", COPILOT_AGENT.unwanted_settings)
    dialect = CopilotDialect(account._dialect.launch)
    files = dialect.settings_files(hook_argv(dialect.hook_answer("no", MSG_SILENT)))
    assert home.restore(files) is False


async def test_a_private_folder_that_is_a_link_loses_nothing(rig: Rig, tmp_path: Path) -> None:
    elsewhere = tmp_path / "elsewhere"
    (elsewhere / "no-project").mkdir(parents=True)
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(elsewhere), str(rig.data / "copilot"))
    else:
        (rig.data / "copilot").symlink_to(elsewhere, target_is_directory=True)
    account = rig.account(SIGNED_IN)
    assert (await read(account)).state == "unavailable"
    assert await account.begin() == "start_failed"
    assert rig.calls == [] and [path.name for path in elsewhere.iterdir()] == ["no-project"]


@pytest.mark.parametrize(
    ("script", "state"),
    [
        ({"initialize": [{"reply": {"agentInfo": {"version": "1.0.126"}}}]}, "outdated"),
        ({"initialize": [{"reply": {"agentInfo": {"version": "new"}}}]}, "outdated"),
        ({"initialize": [{"die": True}]}, "unavailable"),
        ({"session/new": [{"error": {"code": -32603, "message": "x"}}]}, "unavailable"),
        ({"session/new": [{"send": {"result": "x", "id": "odd"}}]}, "unavailable"),
    ],
)
async def test_an_answer_that_settles_nothing_is_not_remembered(
    rig: Rig, script: fake_acp.Frame, state: str
) -> None:
    account = rig.account(script)
    assert (await read(account)).state == state
    assert account.known is None


async def test_a_program_that_hangs_is_ended(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(account_module, "START_TIMEOUT_S", 1.0)
    assert (await read(rig.account({"session/new": [{"hang": True}]}))).state == "unavailable"


async def test_without_the_program_nothing_starts(rig: Rig) -> None:
    rig.exe = None
    account = rig.account()
    assert (await read(account)).state == "missing"
    assert await account.begin() == "provider_unavailable"
    assert rig.calls == [] and "provider_unavailable" in account.refusals


async def test_a_hook_above_the_data_folder_starts_no_program(rig: Rig) -> None:
    hook = rig.data.parent / ".github" / "hooks" / "x.json"
    hook.parent.mkdir(parents=True)
    hook.write_text("{}", encoding="utf-8")
    status = await read(rig.account(SIGNED_IN))
    assert rig.calls == [] and asdict(status) == asdict(AccountStatus("unavailable")) | {
        "reason": "settings",
        "config_path": str(hook),
    }


async def test_a_settings_file_of_someone_else_is_named(rig: Rig) -> None:
    account = rig.account(SIGNED_IN)
    await read(account)
    mine = rig.data / "copilot" / "hooks" / "mine.json"
    mine.write_text("{}", encoding="utf-8")
    status = asdict(await read(account))
    assert status["state"] == "unavailable"
    assert (status["reason"], status["config_path"]) == ("settings", str(mine))
    assert account.known is None
    mine.unlink()
    assert (await read(account)).state == "ready"


async def test_callers_share_a_check_and_one_can_leave(rig: Rig) -> None:
    account = rig.account(SIGNED_OUT)
    first, second = (asyncio.create_task(account.status()) for _ in range(2))
    await asyncio.sleep(0)
    first.cancel()
    async with asyncio.timeout(HANG_GUARD_S):
        assert (await second).state == "signed_out"
    assert rig.calls.count("initialize") == 1


@pytest.mark.parametrize(
    ("ends", "failed"), [("raise SystemExit(0)", False), ("raise SystemExit(1)", True)]
)
async def test_the_agents_own_sign_in_says_how_it_went(rig: Rig, ends: str, failed: bool) -> None:
    account = rig.account(SIGNED_OUT, sign_in=ends)
    await read(account)
    assert await account.begin() is None
    assert account.known is None  # another account may sign in
    async with asyncio.timeout(HANG_GUARD_S):
        while (status := await account.status()).login_pending:
            await asyncio.sleep(0.01)
    assert status.login_failed is failed
    assert not (rig.data / "copilot" / "no-project").exists()


async def test_one_sign_in_at_a_time_and_leaving_it_is_no_failure(rig: Rig) -> None:
    account = rig.account(SIGNED_OUT, sign_in="import time; time.sleep(60)")
    assert await account.begin("work") == "invalid_query"
    async with asyncio.timeout(HANG_GUARD_S):
        assert await account.begin() is None
        assert await account.begin() == "overloaded"
        assert (await account.status()).login_pending
        await account.cancel()
        status = await account.status()
    assert not status.login_pending and not status.login_failed


async def test_a_sign_in_that_is_left_before_it_begins_leaves_nothing_open(rig: Rig) -> None:
    account = rig.account(SIGNED_OUT, sign_in="import time; time.sleep(60)")
    async with asyncio.timeout(HANG_GUARD_S):
        beginning = asyncio.create_task(account.begin())
        await asyncio.sleep(0)  # the sign-in is due, and has not run yet
        assert account._login is not None
        await account.cancel()
        assert await beginning == "start_failed"
        status = await account.status()
    assert not status.login_pending and not status.login_failed


async def test_the_next_sign_in_waits_until_the_last_one_has_cleared_up(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    account = rig.account(SIGNED_OUT, sign_in="raise SystemExit(0)")
    clear, clearing, hold = account._clear, threading.Event(), threading.Event()

    def slow() -> None:
        clearing.set()
        assert hold.wait(HANG_GUARD_S)
        clear()

    monkeypatch.setattr(account, "_clear", slow)
    async with asyncio.timeout(HANG_GUARD_S):
        assert await account.begin() is None
        await asyncio.to_thread(clearing.wait, HANG_GUARD_S)
        assert await account.begin() == "overloaded"
        hold.set()
        while account._login is not None:
            await asyncio.sleep(0.005)


async def test_no_sign_in_starts_while_a_check_runs(rig: Rig) -> None:
    account = rig.account({"session/new": [{"hang": True}]}, sign_in="raise SystemExit(0)")
    checking = asyncio.create_task(account.status())
    async with asyncio.timeout(HANG_GUARD_S):
        while "session/new" not in rig.calls:
            await asyncio.sleep(0.005)
        assert await account.begin() == "overloaded"
    assert account._login is None
    for task in (checking, account._probe):
        assert task is not None
        task.cancel()
    await asyncio.gather(checking, account._probe, return_exceptions=True)  # type: ignore[arg-type]


async def test_a_closed_account_starts_nothing(rig: Rig) -> None:
    account = rig.account(SIGNED_IN)
    await read(account)
    await account.close()
    rig.calls.clear()
    assert (await account.status()).state == "unavailable"
    assert await account.begin() == "start_failed"
    assert account.known is None and rig.calls == []
