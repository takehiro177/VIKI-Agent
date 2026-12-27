"""Read-only text pages through the project's HTTP routes and real temporary folders."""

from __future__ import annotations

import asyncio
import os
import threading
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.testclient import TestClient

from tests.workspace_code.test_code_api import AUTH, ORIGIN, _error, _plain
from viki_agent import osfs
from viki_agent.code import code_api
from viki_agent.text_pages import PAGE_BYTES, SNIFF_BYTES, TextPage

HANG_GUARD_S = 30
ALLOWED = {**AUTH, "Origin": ORIGIN}
PAGE = "file-page?path=a.txt"


def test_large_file_opens_in_bounded_pages_without_edit_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = _plain(tmp_path, trust=False)
    path = env.root / "dir" / "a & b.txt"
    data = b"\xef\xbb\xbfhead\r\n" + "\N{EURO SIGN}".encode() * (2 * PAGE_BYTES // 3) + b"!"
    path.write_bytes(data)
    modified = path.stat().st_mtime_ns
    calls: list[tuple[int, int]] = []
    read = osfs.read_regular

    def spy(target: str, limit: int, **kwargs: Any) -> bytes:
        if target == osfs.long_path(path.resolve()):
            calls.append((kwargs["offset"], limit))
        return read(target, limit, **kwargs)

    monkeypatch.setattr(osfs, "read_regular", spy)
    query = "?path=dir%2Fa%20%26%20b.txt"
    with TestClient(env.app()) as client:
        preview = client.get(env.url("file" + query), headers=AUTH).json()
        assert preview["reason"] == "too_large" and preview["sha256"] is None
        assert not calls
        url = env.url("file-page" + query)
        pages = []
        for _ in range(3):
            end = pages[-1]["start"] if pages else len(data)
            response = client.get(url + (f"&before={end}" if pages else ""), headers=AUTH)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            body = response.json()
            assert set(body) == {"size", "start", "end", "text", "reason"}
            assert (body["size"], body["end"], body["reason"]) == (len(data), end, None)
            start = max(0, end - PAGE_BYTES)
            assert calls == [(0, SNIFF_BYTES), (start, min(len(data), end + 4) - start)]
            calls.clear()
            pages.append(body)
        assert pages[-1]["start"] == 0
        assert "".join(p["text"] for p in reversed(pages)) == data.decode("utf-8-sig")
        assert client.put(url, headers=ALLOWED).status_code == 405
    assert path.stat().st_mtime_ns == modified and path.read_bytes() == data


@pytest.mark.parametrize(
    ("head", "reason"),
    [
        (b"a\x00", "binary"),
        (b"\xff\xfe", "unsupported_encoding"),
        (b"\xfe\xff", "unsupported_encoding"),
    ],
)
def test_no_text_for_binary_or_utf16_even_with_an_ascii_tail(
    tmp_path: Path, head: bytes, reason: str
) -> None:
    env = _plain(tmp_path)
    data = head + b"x" * PAGE_BYTES
    (env.root / "a.txt").write_bytes(data)
    with TestClient(env.app()) as client:
        response = client.get(env.url(PAGE), headers=ALLOWED)
    assert response.status_code == 200
    assert response.json() == {
        "size": len(data),
        "start": 0,
        "end": 0,
        "text": None,
        "reason": reason,
    }


@pytest.mark.parametrize("stage", ["prefix", "window"])
@pytest.mark.parametrize("rewrite", ["grow", "reencode"])
def test_rewriting_a_file_during_a_page_read_discards_the_page(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, stage: str, rewrite: str
) -> None:
    env = _plain(tmp_path)
    path = env.root / "a.txt"
    size = PAGE_BYTES + 10
    path.write_bytes(b"a" * size)
    original = path.stat()
    if rewrite == "grow":
        # The old end would cut through this final character.
        new = b"x" * (size - 1) + "\N{EURO SIGN}".encode()
    else:
        new = b"\xff\xfe" + b"F\x00" * ((size - 2) // 2)
    read = osfs.read_regular
    rewritten = False

    def rewrite_once(target: str, limit: int, **kwargs: Any) -> bytes:
        nonlocal rewritten
        data = read(target, limit, **kwargs)
        if (
            target == osfs.long_path(path.resolve())
            and not rewritten
            and (limit == SNIFF_BYTES) == (stage == "prefix")
        ):
            path.write_bytes(new)
            # Make a same-length edit visible even on a coarse clock.
            modified = original.st_mtime_ns + (0 if rewrite == "grow" else 2_000_000_000)
            os.utime(path, ns=(modified, modified))
            assert os.path.samestat(original, path.stat())
            rewritten = True
        return data

    monkeypatch.setattr(osfs, "read_regular", rewrite_once)
    with TestClient(env.app()) as client:
        response = client.get(env.url(PAGE), headers=ALLOWED)
        assert rewritten
        _error(response, 503, "unavailable", env)
        assert response.headers["cache-control"] == "no-store"
        retry = client.get(env.url(PAGE), headers=ALLOWED)
        assert retry.status_code == 200
        body = retry.json()
        assert body["size"] == len(new)
        if rewrite == "grow":
            assert body["end"] == len(new)
            assert body["text"].endswith("\N{EURO SIGN}")
        else:
            assert body["text"] is None and body["reason"] == "unsupported_encoding"


def test_page_checks_window_authentication_workspace_and_file(tmp_path: Path) -> None:
    env = _plain(tmp_path)
    with TestClient(env.app()) as client:
        for url, headers, status, code in [
            (env.url(PAGE), {}, 401, "unauthorized"),
            (env.url(PAGE), {"Authorization": "Bearer other"}, 401, "unauthorized"),
            (env.url(PAGE), {**AUTH, "Origin": "https://other.invalid"}, 403, "forbidden_origin"),
            (env.url(PAGE, str(uuid.uuid4())), ALLOWED, 404, "unknown_workspace"),
            (env.url(PAGE, "invalid"), ALLOWED, 404, "unknown_workspace"),
            (env.url("file-page?path=dir"), AUTH, 400, "not_a_file"),
            (env.url("file-page?path=.npmrc"), AUTH, 403, "private_path"),
            (env.url("file-page?path=..%2Fx"), AUTH, 400, "invalid_path"),
            (env.url("file-page?path=gone"), AUTH, 404, "not_found"),
        ]:
            response = client.get(url, headers=headers)
            _error(response, status, code, env)
            assert response.headers["cache-control"] == "no-store"
        env.root.rename(tmp_path / "moved")
        env.root.mkdir()
        (env.root / "a.txt").write_bytes(b"other folder")
        _error(client.get(env.url(PAGE), headers=AUTH), 409, "root_unavailable", env)


def test_page_takes_only_path_and_optional_decimal_before(tmp_path: Path) -> None:
    env = _plain(tmp_path)
    with TestClient(env.app()) as client:
        for query in [
            "",
            "before=1",
            "path",
            "path=%ZZ",
            "path=%FF",
            "path=a.txt&extra=1",
            "path=a.txt&path=a.txt",
            "path=a.txt&before=1&before=2",
            "path=a.txt&before",
            "path=a.txt&before=",
            "path=a.txt&before=-1",
            "path=a.txt&before=1.5",
            "path=a.txt&before=%31",
            f"path=a.txt&before={2**53 + 1}",
            "path=" + "x" * code_api.MAX_QUERY_BYTES,
        ]:
            response = client.get(env.url(f"file-page?{query}"), headers=AUTH)
            _error(response, 400, "invalid_query", env)
        for end in (0, 1, 2**53):
            response = client.get(env.url(f"file-page?before={end}&path=a.txt"), headers=ALLOWED)
            assert response.json()["text"] == "hello\n"[:end]


async def test_page_capacity_is_held_until_the_worker_finishes_even_if_the_caller_leaves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = _plain(tmp_path)
    release = threading.Event()
    entered = asyncio.Queue[None]()
    loop = asyncio.get_running_loop()
    read = env.files.read_page

    def waiting(workspace_id: str, ref: str, before: int | None) -> TextPage:
        loop.call_soon_threadsafe(entered.put_nowait, None)
        assert release.wait(HANG_GUARD_S)
        return read(workspace_id, ref, before)

    monkeypatch.setattr(env.files, "read_page", waiting)
    workers: set[asyncio.Task[object]] = set()
    transport = httpx.ASGITransport(app=env.app(workers))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        url = env.url(PAGE)
        calls = [asyncio.create_task(client.get(url, headers=AUTH)) for _ in range(2)]
        try:
            async with asyncio.timeout(HANG_GUARD_S):
                for _ in calls:
                    await entered.get()
                assert (
                    await client.get(env.url("file?path=a.txt"), headers=AUTH)
                ).status_code == 200
                calls[0].cancel()
                with pytest.raises(asyncio.CancelledError):
                    await calls[0]
                assert len(workers) == 2
                busy = await client.get(url, headers=AUTH)
                _error(busy, 429, "overloaded", env)
                assert busy.headers["cache-control"] == "no-store"
        finally:
            release.set()
        async with asyncio.timeout(HANG_GUARD_S):
            await asyncio.gather(*workers)
            assert (await calls[1]).status_code == 200
            assert not workers
            assert (await client.get(url, headers=AUTH)).status_code == 200


def test_only_the_window_gets_file_pages() -> None:
    assert {("GET", "/api/v2/code/{workspace_id}/file-page")} == code_api.OWNER_GATES
