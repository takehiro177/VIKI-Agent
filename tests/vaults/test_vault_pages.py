"""The vault's note pages use the ordinary note admission and a separate read budget."""

from __future__ import annotations

import asyncio
import hashlib
import os
import sys
import threading
from dataclasses import replace
from pathlib import Path

import httpx
import pytest
from starlette.testclient import TestClient

from tests.vaults.test_vault import service
from tests.vaults.test_vault_api import AUTH, ORIGIN, _app
from viki_agent.text_pages import PAGE_BYTES, SNIFF_BYTES
from viki_agent.vaults import vault as module
from viki_agent.vaults import vault_api
from viki_agent.vaults.vault import MAX_NOTE_BYTES, VaultError

HANG_GUARD_S = 30
PAGES = "/api/v2/vaults/w/note-pages"
NOTES = "/api/v2/vaults/w/notes"
VERSION = "X-Viki-Note-Version"
# The page cuts go through multi-byte characters.
BODY = "\u00e9\u884c\U0001f600\r\n".encode() * 240_000 + b"latest\r\n"


def test_read_only_pages_tile_an_oversized_markdown_note(tmp_path: Path) -> None:
    note = tmp_path / "nested" / "plan.markdown"
    note.parent.mkdir()
    note.write_bytes(BODY)
    initial = note.stat()
    ref = "nested/plan.markdown"
    vault = service(tmp_path)
    with TestClient(_app(vault)) as client:
        with pytest.raises(VaultError, match="note_too_large"):
            vault.read("w", ref)
        whole = client.get(f"{NOTES}/{ref}", headers=AUTH)
        assert (whole.status_code, whole.json()["error"]["code"]) == (413, "note_too_large")
        assert vault.metadata("w", [ref]).items[0].state == "unreadable"
        version = client.head(f"{PAGES}/{ref}", headers=AUTH).headers[VERSION]
        end = len(BODY)
        texts = []
        for index in range(3):
            query = f"?before={end}" if index else ""
            response = client.get(f"{PAGES}/{ref}{query}", headers={**AUTH, "Origin": ORIGIN})
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            assert response.headers[VERSION] == version
            page = response.json()
            assert set(page) == {"size", "start", "end", "text", "reason"}
            assert page["reason"] is None
            assert page["size"] == len(BODY) and page["end"] == end
            assert 0 < end - page["start"] < PAGE_BYTES  # nominal cuts split UTF-8 characters
            assert page["text"] == BODY[page["start"] : end].decode()
            texts.append(page["text"])
            end = page["start"]
        assert end == 0 and "".join(reversed(texts)) == BODY.decode()
        assert client.put(f"{PAGES}/{ref}", headers=AUTH).status_code == 405
    assert note.read_bytes() == BODY
    assert note.stat().st_mtime_ns == initial.st_mtime_ns


def test_head_reads_no_content_and_a_page_reads_one_window_after_the_sniff(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "big.md").write_bytes(BODY)
    reads: list[tuple[int, int]] = []
    real = module._read_page_bytes

    def spy(handle: int, offset: int, n: int) -> bytes:
        reads.append((offset, n))
        return real(handle, offset, n)

    monkeypatch.setattr(module, "_read_page_bytes", spy)
    vault = service(tmp_path)

    def forbidden(*args: object, **kwargs: object) -> None:
        pytest.fail("page request did a full read or directory scan")

    monkeypatch.setattr(vault, "_read_stamped", forbidden)
    monkeypatch.setattr(vault, "_scan_root", forbidden)
    with TestClient(_app(vault)) as client:
        url = f"{PAGES}/big.md"
        head = client.head(url, headers=AUTH)
        assert head.status_code == 200 and not head.content and not reads
        assert head.headers["cache-control"] == "no-store"
        for before in (0, 1, PAGE_BYTES + 7, len(BODY) - 3, 2**53):
            reads.clear()
            response = client.get(f"{url}?before={before}", headers=AUTH)
            assert response.status_code == 200
            assert reads[0] == (0, SNIFF_BYTES)
            assert len(reads) == 2 and reads[1][1] <= PAGE_BYTES + 1


def test_stamp_tracks_same_size_edits_and_crossing_the_whole_note_limit(tmp_path: Path) -> None:
    path = tmp_path / "n.md"
    raw = b"\xef\xbb\xbf# Plan\r\n"
    path.write_bytes(raw)
    with TestClient(_app(service(tmp_path))) as client:
        first = client.get(f"{NOTES}/n.md", headers=AUTH)
        assert first.json()["note"]["sha256"] == hashlib.sha256(raw).hexdigest()
        assert first.json()["note"]["source"] == raw.decode()
        version = first.headers[VERSION]
        assert version == client.head(f"{PAGES}/n.md", headers=AUTH).headers[VERSION]
        assert version == client.get(f"{PAGES}/n.md", headers=AUTH).headers[VERSION]
        path.write_bytes(b"x" * len(raw))
        when = path.stat().st_mtime_ns + 2_000_000_000
        os.utime(path, ns=(when, when))
        changed = client.head(f"{PAGES}/n.md", headers=AUTH).headers[VERSION]
        assert changed != version
        path.write_bytes(b"x" * (MAX_NOTE_BYTES + 1))
        large = client.get(f"{PAGES}/n.md", headers=AUTH).headers[VERSION]
        assert large != changed
        path.write_bytes(raw)
        assert client.head(f"{PAGES}/n.md", headers=AUTH).headers[VERSION] != large


@pytest.mark.parametrize(
    ("content", "reason"),
    [(b"x\x00y", "binary"), (b"\xff\xfe#\x00", "unsupported_encoding")],
)
def test_non_text_returns_only_a_reason(tmp_path: Path, content: bytes, reason: str) -> None:
    (tmp_path / "big.md").write_bytes(content + BODY)
    with TestClient(_app(service(tmp_path))) as client:
        response = client.get(f"{PAGES}/big.md", headers=AUTH)
    assert response.json() == {
        "size": len(content) + len(BODY),
        "start": 0,
        "end": 0,
        "text": None,
        "reason": reason,
    }


def test_page_and_head_keep_note_admission_and_exclude_bot_memory(tmp_path: Path) -> None:
    (tmp_path / "source.md").write_bytes(b"words")
    (tmp_path / "other.md").hardlink_to(tmp_path / "source.md")
    (tmp_path / "folder.md").mkdir()
    (tmp_path / "bot-memory").mkdir()
    (tmp_path / "bot-memory" / "n.md").write_bytes(b"ordinary read stays available")
    vault = service(tmp_path)
    with TestClient(_app(vault)) as client:
        for ref in ("other.md", "folder.md", "gone.md", "n.txt", ".viki/n.md", "x//n.md"):
            whole = client.get(f"{NOTES}/{ref}", headers=AUTH)
            page = client.get(f"{PAGES}/{ref}", headers=AUTH)
            assert page.status_code == whole.status_code >= 400
            assert page.json()["error"]["code"] == whole.json()["error"]["code"]
            assert client.head(f"{PAGES}/{ref}", headers=AUTH).status_code == whole.status_code
        assert client.get(f"{NOTES}/bot-memory/n.md", headers=AUTH).status_code == 200
        for method in (client.get, client.head):
            assert method(f"{PAGES}/bot-memory/n.md", headers=AUTH).status_code == 404


def test_page_rechecks_the_registered_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "n.md").write_bytes(b"words")
    vault = service(tmp_path)
    stale = replace(vault._root("w"), physical_id="0:0")
    monkeypatch.setattr(vault, "_root", lambda _: stale)
    with TestClient(_app(vault)) as client:
        for method in (client.get, client.head):
            assert method(f"{PAGES}/n.md", headers=AUTH).status_code == 503


@pytest.mark.skipif(sys.platform != "win32", reason="Win32 share modes")
def test_a_writer_holds_off_pages_and_version_checks_until_close(tmp_path: Path) -> None:
    note = tmp_path / "n.md"
    note.write_bytes(BODY)
    with TestClient(_app(service(tmp_path))) as client:
        with note.open("r+b"):
            for method in (client.get, client.head):
                assert method(f"{PAGES}/n.md", headers=AUTH).status_code == 423
        assert client.head(f"{PAGES}/n.md", headers=AUTH).status_code == 200


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX descriptor walk")
def test_pages_and_versions_refuse_a_link_in_the_note_path(tmp_path: Path) -> None:
    folder = tmp_path / "notes"
    folder.mkdir()
    (folder / "n.md").write_bytes(BODY)
    (tmp_path / "linked").symlink_to(folder, target_is_directory=True)
    (tmp_path / "link.md").symlink_to(folder / "n.md")
    with TestClient(_app(service(tmp_path))) as client:
        for ref in ("linked/n.md", "link.md"):
            for method in (client.get, client.head):
                assert method(f"{PAGES}/{ref}", headers=AUTH).status_code == 400


def test_page_discards_bytes_if_file_changed_during_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "n.md").write_bytes(BODY)
    original = module._read_page_bytes
    name = "_prefix_stamp" if sys.platform == "win32" else "_posix_prefix_stamp"
    stamp = getattr(module, name)
    read = False

    def read_bytes(handle: int, offset: int, n: int) -> bytes:
        nonlocal read
        read = True
        return original(handle, offset, n)

    def changed(*args, **kwargs):
        before = stamp(*args, **kwargs)
        return (*before[:-1], before[-1] + 1) if read and not kwargs.get("directory") else before

    monkeypatch.setattr(module, "_read_page_bytes", read_bytes)
    monkeypatch.setattr(module, name, changed)
    with TestClient(_app(service(tmp_path))) as client:
        response = client.get(f"{PAGES}/n.md", headers=AUTH)
    assert response.status_code == 503 and response.json()["error"]["code"] == "changed"


def test_ordinary_inspection_refuses_an_inconsistent_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "n.md").write_text("One version", encoding="utf-8")
    name = "_prefix_stamp" if sys.platform == "win32" else "_posix_prefix_stamp"
    stamp = getattr(module, name)
    observed = 0

    def changed(*args, **kwargs):
        nonlocal observed
        before = stamp(*args, **kwargs)
        if kwargs.get("directory"):
            return before
        observed += 1
        return (*before[:-1], before[-1] + 1) if observed > 1 else before

    monkeypatch.setattr(module, name, changed)
    with TestClient(_app(service(tmp_path))) as client:
        response = client.get(f"{NOTES}/n.md", headers=AUTH)
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "changed"
    assert VERSION not in response.headers


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX descriptor reads")
def test_ordinary_inspection_discards_a_note_rewritten_between_chunks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "n.md"
    count = 128 * 1024
    path.write_bytes(b"a" * count)
    original = path.stat()
    read = os.read
    rewritten = False

    def rewrite_during_read(fd: int, n: int) -> bytes:
        nonlocal rewritten
        part = read(fd, n)
        if not rewritten and os.path.samestat(os.fstat(fd), original):
            assert 0 < len(part) < count
            rewritten = True
            path.write_bytes(b"b" * count)
            newer = original.st_mtime_ns + 2_000_000_000
            os.utime(path, ns=(newer, newer))
        return part

    monkeypatch.setattr(os, "read", rewrite_during_read)
    with pytest.raises(VaultError) as caught:
        service(tmp_path).inspect("w", "n.md")
    assert rewritten and caught.value.code == "changed"


def test_pages_and_stamp_share_auth_origin_and_query_rules(tmp_path: Path) -> None:
    (tmp_path / "n.md").write_bytes(b"text")
    with TestClient(_app(service(tmp_path))) as client:
        url = f"{PAGES}/n.md"
        for method in (client.get, client.head):
            denied = method(url)
            assert denied.status_code == 401 and denied.headers["cache-control"] == "no-store"
            assert (
                method(url, headers={**AUTH, "Origin": "https://other.invalid"}).status_code == 403
            )
            for query in (
                "x=1",
                "before=",
                "before=-1",
                "before=1.1",
                "before=%31",
                "before=1&before=2",
                "before=1&x=2",
                "before=9007199254740993",
            ):
                refused = method(f"{url}?{query}", headers=AUTH)
                assert refused.status_code == 400 and VERSION not in refused.headers


async def test_cancelled_workers_keep_page_slots_but_leave_room_for_entries(tmp_path: Path) -> None:
    started = threading.Semaphore(0)
    release = threading.Event()
    (tmp_path / "n.md").write_bytes(b"x")

    class SlowService:
        def read_page(self, *args: object):
            started.release()
            assert release.wait(HANG_GUARD_S)
            return service(tmp_path).read_page("w", "n.md")

        def scan(self, workspace: str):
            return service(tmp_path).scan(workspace)

    workers: set[asyncio.Task[object]] = set()
    transport = httpx.ASGITransport(app=_app(SlowService(), workers))
    url = f"{PAGES}/n.md"
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        requests = [asyncio.create_task(client.get(url, headers=AUTH)) for _ in range(2)]
        try:
            for _ in requests:
                assert await asyncio.to_thread(started.acquire, True, HANG_GUARD_S)
            requests[0].cancel()
            with pytest.raises(asyncio.CancelledError):
                await requests[0]
            assert len(workers) == 2
            for send in (client.get, client.head):
                third = await send(url, headers=AUTH)
                assert third.status_code == 429 and third.headers["cache-control"] == "no-store"
            assert (await client.get("/api/v2/vaults/w/entries", headers=AUTH)).status_code == 200
        finally:
            release.set()
            await asyncio.gather(*workers)
        assert (await requests[1]).status_code == 200
        assert not workers
        assert (await client.get(url, headers=AUTH)).status_code == 200


def test_note_pages_are_owner_only() -> None:
    path = "/api/v2/vaults/{workspace_id}/note-pages/{ref:path}"
    assert {("GET", path), ("HEAD", path)} == vault_api.OWNER_GATES
    assert vault_api.MAX_PAGE_REQUESTS == 2
