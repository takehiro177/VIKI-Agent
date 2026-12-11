"""`SessionManager.create(..., no_tools=True)`: Decision's idea run. Only beside read-only tools,
its spawn carries the one deny-every-tool hook and no new argv element, and a resume keeps both."""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest

from tests.conversations.test_session import Drivers, gated
from viki_agent.drivers.claude import no_tools
from viki_agent.drivers.claude.control import Launch, build_argv
from viki_agent.events import Error


def test_no_tools_without_read_only_tools_is_refused(tmp_path: Path) -> None:
    manager = gated(tmp_path, Drivers())
    session_id = str(uuid.uuid4())
    with pytest.raises(ValueError, match="read-only"):
        manager.create(session_id, no_tools=True)
    assert manager.get(session_id) is None


@pytest.mark.parametrize(
    ("read_only", "hooked"),
    [(True, True), (True, False), (False, False)],
    ids=["no-tools", "read-only", "plain"],
)
async def test_only_a_no_tools_spawn_carries_the_deny_hook(
    tmp_path: Path, read_only: bool, hooked: bool
) -> None:
    drivers = Drivers()
    session_id = str(uuid.uuid4())
    actor = gated(tmp_path, drivers).create(session_id, read_only_tools=read_only, no_tools=hooked)
    assert await actor.send("one")
    (_, launch, _, _) = drivers.made[0]
    assert launch.no_tools is hooked
    assert launch.hooks == (no_tools.hooks() if hooked else None)
    if launch.read_only_tools:
        plain = Launch(session_id, read_only_tools=True)
        assert build_argv(["claude.exe"], launch, mode="default", effort="low") == build_argv(
            ["claude.exe"], plain, mode="default", effort="low"
        )
    await actor.close()


async def test_a_no_tools_session_respawns_with_no_tools(tmp_path: Path) -> None:
    """A dropped process re-arms its session as a resume of the same transcript, keeping
    `no_tools` beside `read_only_tools`, so the next process carries the deny hook again."""
    drivers = Drivers()
    session_id = str(uuid.uuid4())
    actor = gated(tmp_path, drivers).create(session_id, read_only_tools=True, no_tools=True)
    assert await actor.send("one")
    first, _, _, emit = drivers.made[0]
    first.alive = False
    emit(Error(code="crashed", message="", recoverable=True))  # the process is gone
    assert not actor.live

    assert await actor.send("two")

    launches = [launch for _, launch, _, _ in drivers.made]
    assert launches == [
        Launch(session_id, read_only_tools=True, no_tools=True),
        Launch(session_id, resume=True, read_only_tools=True, no_tools=True),
    ]
    assert [launch.hooks for launch in launches] == [no_tools.hooks(), no_tools.hooks()]
    await actor.close()
