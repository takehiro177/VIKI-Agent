"""Blocking work a stop does not wait for."""

from __future__ import annotations

import asyncio
import contextvars
import threading

import pytest

from viki_agent.daemon_thread import in_daemon_thread

HANG_GUARD_S = 30


async def test_the_answer_is_what_the_work_returned_or_raised_in_this_context() -> None:
    marked: contextvars.ContextVar[str] = contextvars.ContextVar("marked")
    marked.set("here")
    assert await in_daemon_thread(marked.get) == "here"

    def fail() -> None:
        raise OSError("synthetic")

    with pytest.raises(OSError, match="synthetic"):
        await in_daemon_thread(fail)


@pytest.mark.parametrize("waited", [False, True])
def test_the_end_of_the_loop_leaves_the_work_running(waited: bool) -> None:
    release, ended = threading.Event(), threading.Event()
    threads: list[threading.Thread] = []

    def work() -> None:
        threads.append(threading.current_thread())
        release.wait(HANG_GUARD_S)
        ended.set()

    async def start() -> None:
        answer = in_daemon_thread(work)
        if waited:  # the task that waits is cancelled, as at a stop
            waiting = asyncio.create_task(asyncio.wait_for(answer, HANG_GUARD_S))
            await asyncio.sleep(0)
            waiting.cancel()
            await asyncio.gather(waiting, return_exceptions=True)

    try:
        asyncio.run(start())  # joins every `asyncio.to_thread` worker
        assert not ended.is_set()
    finally:
        release.set()
    assert ended.wait(HANG_GUARD_S)
    assert threads[0].daemon  # nor does the interpreter's exit wait for it
