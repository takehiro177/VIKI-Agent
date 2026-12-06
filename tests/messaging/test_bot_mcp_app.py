"""A Bot with a server of its own starts through the whole app: fenced, gated, in every vault.

The pieces have their own tests (the launch rule, the fence and its MCP gate, the spawn guard).
This one runs them as the app wires them, from the Bot's chat route to the driver's launch, so
the guard that refuses an unfenced Bot session is shown to let a real one through.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from tests.profiles.test_profile_launch import _server, with_servers
from tests.profiles.test_profile_launch_api import WRITE
from tests.workspace_code.test_bot_code_server import Stack, errors, ident
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.messaging.bot_fence import (
    GUARD_MATCHER,
    MCP_MATCHER,
    TAINT_MATCHER,
    WRITE_MATCHER,
)
from viki_agent.profiles.service import ProfileService

pytestmark = needs_git


@pytest.fixture
async def stack(tmp_path: Path) -> AsyncIterator[Stack]:
    # The deny list is what the real entry point passes; with it the app builds Bot learning.
    built = Stack(tmp_path, denied_roots=lambda: ())
    try:
        async with built.app.router.lifespan_context(built.app), built.client:
            yield built
    finally:
        for driver in built.drivers:
            driver.close_gate.set()


@pytest.mark.parametrize("policy", ["ordinary", "protected", "existing_readonly"])
async def test_a_bot_with_its_own_server_starts_fenced_and_gated(stack: Stack, policy: str) -> None:
    stack.sql("UPDATE workspaces SET policy=? WHERE workspace_id=?", policy, stack.workspace_id)
    profile_id = stack.profiles[0]
    ProfileService(stack.store).revise(profile_id, ident(), 1, with_servers(_server()))
    created = await stack.client.post(
        "/api/v2/bots",
        headers=WRITE,
        json={
            "bot_id": ident(),
            "profile_id": profile_id,
            "workspace_id": stack.workspace_id,
            "expected_profile_revision": 2,
        },
    )
    assert created.status_code == 201, created.text
    preview = await stack.chat(created.json()["bot"])

    sent, actor = await stack.send(preview["session_id"])

    assert errors(actor) == [] and sent
    launch = stack.drivers[-1].launch
    assert launch.mcp_config and launch.bot_memory_settings
    assert launch.hooks is not None
    assert [matcher.matcher for matcher in launch.hooks["PreToolUse"]] == [
        TAINT_MATCHER,
        WRITE_MATCHER,
        MCP_MATCHER,
        GUARD_MATCHER,
    ]
