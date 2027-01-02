"""JSON-RPC 2.0 over a program's own pipes: one JSON value a line, with requests both ways.

An `Rpc` owns one process and everything it starts. It hands over each frame in the order it came,
bounds sizes and times, and says once that the process is gone. What a frame means is the caller's.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import suppress
from functools import partial
from pathlib import Path
from typing import Any, Literal

from viki_agent import winproc
from viki_agent.api_json import unique_object

CHUNK = 64 * 1024
MAX_FRAME = 16 * 1024 * 1024
CALL_TIMEOUT_S = 30.0
WRITE_TIMEOUT_S = 30.0  # a program that reads takes the largest frame in far less
CLOSE_GRACE_S = 3.0
UNSUPPORTED = -32601

Object = dict[str, Any]
Id = int | str
Fault = Literal["missing", "closed", "timeout", "protocol", "refused"]


class RpcError(Exception):
    """Why a request has no answer. `code` and `said` are the agent's own words when it refused:
    for a driver to read, never for the log or the user."""

    def __init__(self, reason: Fault, *, code: int | None = None, said: str = "") -> None:
        super().__init__(reason)
        self.reason: Fault = reason
        self.code = code
        self.said = said


def encoded(frame: Object) -> bytes:
    """One frame as it goes over the pipe. Raises `RpcError` when there is no such frame, or when
    it is too long for one."""
    try:
        text = json.dumps(
            {"jsonrpc": "2.0", **frame}, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        )
    except ValueError, TypeError, RecursionError:
        raise RpcError("protocol") from None
    # Some programs end a line at these two as well.
    text = text.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    data = text.encode("utf-8", "replace")
    if len(data) > MAX_FRAME:
        raise RpcError("protocol")
    return data


# Gets a request's answer in its place among the other frames.
Then = Callable[[Object | RpcError], None]
# The answer to the agent's own request, now or later; None for one this app does not know.
Serve = Callable[[Id, str, Object], Object | Awaitable[Object] | None]


class Rpc:
    def __init__(
        self,
        *,
        on_notification: Callable[[str, Object], Awaitable[None] | None],
        on_request: Serve | None = None,
        on_exit: Callable[[], None] | None = None,
        frame_limit: int = MAX_FRAME,
    ) -> None:
        self._on_notification = on_notification
        self._on_request = on_request
        self._on_exit = on_exit
        self._frame_limit = frame_limit
        self._child: winproc.Child | None = None
        self._reader: asyncio.Task[None] | None = None
        self._reaper: asyncio.Task[None] | None = None
        self._closer: asyncio.Task[None] | None = None
        self._spawning = asyncio.Lock()
        self._writing = asyncio.Lock()
        self._asked: dict[int, Then] = {}
        self._serving: dict[Id, asyncio.Task[None]] = {}
        self._last_id = 0
        self._closing = False
        self._ended = False

    @property
    def active(self) -> bool:
        return (
            not self._closing
            and not self._ended
            and self._child is not None
            and self._child.process.returncode is None
        )

    @property
    def pid(self) -> int | None:
        return self._child.pid if self._child is not None else None

    async def start(self, argv: Sequence[str], *, cwd: Path, env: Mapping[str, str]) -> None:
        async with self._spawning:
            if self._child is not None or self._closing:
                raise RpcError("closed")
            try:
                self._child = await winproc.spawn(list(argv), cwd=cwd, env=dict(env))
            except OSError, ValueError:
                raise RpcError("missing") from None
            self._reader = asyncio.create_task(self._read(self._child))

    async def ask(self, method: str, params: Object, then: Then) -> None:
        """Write a request. `then` is called exactly once, unless this raises: then it never is."""
        self._last_id += 1
        request_id = self._last_id
        self._asked[request_id] = then
        try:
            await self._write({"id": request_id, "method": method, "params": params})
        except BaseException as exc:
            # The process can end while the frame is on its way, and `then` was told of it.
            told = self._asked.pop(request_id, None) is None
            if not (told and isinstance(exc, RpcError)):
                raise

    async def call(
        self, method: str, params: Object | None = None, *, timeout_s: float = CALL_TIMEOUT_S
    ) -> Object:
        answer: asyncio.Future[Object] = asyncio.get_running_loop().create_future()

        def settle(result: Object | RpcError) -> None:
            if answer.done():
                return
            if isinstance(result, RpcError):
                answer.set_exception(result)
            else:
                answer.set_result(result)

        try:
            async with asyncio.timeout(timeout_s):
                await self.ask(method, params or {}, settle)
                return await answer
        except TimeoutError:
            raise RpcError("timeout") from None
        finally:
            if answer.done() and not answer.cancelled():
                answer.exception()  # a broken pipe can race the agent's own answer

    async def notify(self, method: str, params: Object) -> None:
        await self._write({"method": method, "params": params})

    async def _write(self, frame: Object) -> None:
        child = self._child
        if not self.active or child is None or child.process.stdin is None:
            raise RpcError("closed")
        data, stdin = encoded(frame), child.process.stdin
        try:
            async with asyncio.timeout(WRITE_TIMEOUT_S), self._writing:
                if not self.active or stdin.is_closing():
                    raise RpcError("closed")
                stdin.write(data + b"\n")
                await stdin.drain()
        except TimeoutError:
            # It no longer reads. Half a frame can be on its way, so nothing could follow it.
            with suppress(OSError):
                child.kill_tree()
            raise RpcError("closed") from None
        except OSError, RuntimeError:
            raise RpcError("closed") from None

    async def _serve(self, request_id: Id, answer: Object | Awaitable[Object] | None) -> None:
        try:
            result = await answer if isinstance(answer, Awaitable) else answer
            reply = (
                {"result": result}
                if result is not None
                else {"error": {"code": UNSUPPORTED, "message": "Request is unsupported."}}
            )
            await self._write({"id": request_id, **reply})
        except Exception:
            # The agent waits for an answer it will not get. Let the reader end the process.
            if self.active and self._child is not None and self._child.process.stdin is not None:
                self._child.process.stdin.close()

    async def _take(self, line: bytes) -> None:
        if len(line) > self._frame_limit:
            raise RpcError("protocol")
        if not line.strip():
            return
        try:
            frame = json.loads(line.decode("utf-8"), object_pairs_hook=unique_object)
        except ValueError, RecursionError:
            raise RpcError("protocol") from None
        if not isinstance(frame, dict):
            raise RpcError("protocol")
        method, request_id = frame.get("method"), frame.get("id")
        if isinstance(method, str):
            params = frame.get("params") or {}
            if not isinstance(params, dict):
                raise RpcError("protocol")
            if "id" not in frame:
                pending = self._on_notification(method, params)
                if pending is not None:
                    await pending
                return
            if not (isinstance(request_id, str) or type(request_id) is int):
                raise RpcError("protocol")
            if self._closing:
                return  # the agent's input is closed, and only its output is still read
            if request_id in self._serving:
                raise RpcError("protocol")
            answer = self._on_request(request_id, method, params) if self._on_request else None
            task = asyncio.create_task(self._serve(request_id, answer))
            self._serving[request_id] = task
            task.add_done_callback(partial(self._served, request_id))
            return
        if type(request_id) is not int:
            raise RpcError("protocol")
        then = self._asked.pop(request_id, None)
        if then is None:
            return
        result, failure = frame.get("result"), frame.get("error")
        if isinstance(failure, dict):
            code, said = failure.get("code"), failure.get("message")
            then(
                RpcError(
                    "refused",
                    code=code if type(code) is int else None,
                    said=said if isinstance(said, str) else "",
                )
            )
        elif "error" not in frame and (result is None or isinstance(result, dict)):
            then(result or {})
        else:
            then(RpcError("protocol"))
            raise RpcError("protocol")

    def _served(self, request_id: Id, task: asyncio.Task[None]) -> None:
        if self._serving.get(request_id) is task:
            del self._serving[request_id]

    async def _read(self, child: winproc.Child) -> None:
        process = child.process
        stderr = asyncio.create_task(self._discard(process.stderr))
        reason: Fault = "closed"
        try:
            stdout = process.stdout
            if stdout is None:
                raise RpcError("closed")
            partly = bytearray()
            while True:
                try:
                    chunk = await asyncio.wait_for(stdout.read(CHUNK), 1.0)
                except TimeoutError:
                    if process.returncode is not None:
                        break
                    continue
                if not chunk:
                    await self._take(bytes(partly))
                    break
                lines = chunk.split(b"\n")
                for line in lines[:-1]:
                    if partly:
                        line = bytes(partly) + line
                        partly.clear()
                    await self._take(line)
                partly.extend(lines[-1])
                if len(partly) > self._frame_limit:
                    raise RpcError("protocol")
                await asyncio.sleep(0)  # let Stop and the windows run between full buffers
        except RpcError as exc:
            reason = exc.reason
        except OSError:
            pass
        except Exception:
            reason = "protocol"  # a handler that raised must end the process too
        finally:
            self._ended = True
            for task in tuple(self._serving.values()):
                task.cancel()
            asked, self._asked = self._asked, {}
            for then in asked.values():
                with suppress(Exception):
                    then(RpcError(reason))
            try:
                if not self._closing and self._on_exit is not None:
                    with suppress(Exception):
                        self._on_exit()
            finally:
                self._reaper = asyncio.create_task(self._reap(child, stderr))
                await asyncio.shield(self._reaper)

    @staticmethod
    async def _discard(reader: asyncio.StreamReader | None) -> None:
        if reader is not None:
            while await reader.read(CHUNK):
                await asyncio.sleep(0)

    async def _reap(self, child: winproc.Child, stderr: asyncio.Task[None]) -> None:
        """Let the process and its pipes settle, then end whatever it left running."""
        process = child.process
        stdin = process.stdin
        if stdin is not None:
            stdin.close()
        tasks = {
            stderr,
            asyncio.create_task(process.wait()),
            asyncio.create_task(self._discard(process.stdout)),
        }
        if isinstance(stdin, asyncio.StreamWriter):
            tasks.add(asyncio.create_task(stdin.wait_closed()))
        try:
            _, pending = await asyncio.wait(tasks, timeout=CLOSE_GRACE_S)
            with suppress(OSError):
                child.kill_tree()
            if pending:
                await asyncio.wait(pending, timeout=CLOSE_GRACE_S)
        finally:
            child.release()
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _shutdown(self) -> None:
        async with self._spawning:
            child, reader = self._child, self._reader
        if child is None or reader is None:
            return
        if child.process.stdin is not None:
            child.process.stdin.close()
        try:
            await asyncio.wait_for(asyncio.shield(reader), CLOSE_GRACE_S)
        except TimeoutError:
            if not self._ended:
                with suppress(OSError):
                    child.kill_tree()
            try:
                await asyncio.wait_for(asyncio.shield(reader), CLOSE_GRACE_S)
            except TimeoutError:
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)
        if self._reaper is not None:
            await asyncio.shield(self._reaper)

    async def close(self) -> None:
        if self._closer is None:
            self._closing = True
            self._closer = asyncio.create_task(self._shutdown())
        await asyncio.shield(self._closer)
