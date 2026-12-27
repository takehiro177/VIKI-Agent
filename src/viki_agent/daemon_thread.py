"""Blocking work that a closing app must not wait for, such as a deletion the next launch finishes.

The end of the loop joins every `asyncio.to_thread` worker, and the interpreter's exit every
thread that is not a daemon: a folder of many files would keep a closed app running and its
single-instance lock held, so starting it again would fail."""

from __future__ import annotations

import asyncio
import contextvars
import threading
from collections.abc import Callable
from concurrent.futures import Future


def in_daemon_thread[T](work: Callable[[], T]) -> asyncio.Future[T]:
    """Start `work` in a daemon thread, in a copy of this context, and answer its end. Cancelling
    the answer, as a stop does, leaves `work` running until the process ends."""
    done: Future[T] = Future()
    done.set_running_or_notify_cancel()  # a cancelled answer must not cancel this one

    def run() -> None:
        try:
            result = work()
        except BaseException as exc:
            done.set_exception(exc)
        else:
            done.set_result(result)

    context = contextvars.copy_context()
    threading.Thread(target=context.run, args=(run,), name="viki-daemon", daemon=True).start()
    return asyncio.wrap_future(done)
