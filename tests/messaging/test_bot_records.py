"""Approved Bot records stay in app data and have their own local review hashes."""

from __future__ import annotations

import asyncio
import hashlib
import os
import stat
import uuid
from pathlib import Path
from typing import Any, cast

import pytest

from tests.vaults.test_memory import CREATED, STAMP, Harness, _harness
from viki_agent.messaging import bot_records
from viki_agent.messaging.bot_fence import MSG_DATA_WRITE, FenceRoots, fence_reason
from viki_agent.messaging.bot_records import AppRecords, BotRecordWriter, app_records, records_area
from viki_agent.vaults.memory import MemoryList, MemoryService, MemoryServiceError, Written, reviews
from viki_agent.vaults.memory_record import MAX_RECORD_BYTES, SessionSource
from viki_agent.vaults.vault import VaultError
from viki_agent.vaults.vault_publication import PublicationError, PublicationOutcome
from viki_agent.workspaces import WorkspaceService

MID = "e175c39a-84d5-43d6-84af-6b357a999dd5"
REF = f"memory/{MID}.md"
BOT = "bot:edb42a93-0585-4fd1-b1eb-4ebad60c0513"
SESSION = "50a678d9-d1b8-46bc-85d6-c6b3852f35cf"
CLAIM = "Check the issue first."


@pytest.fixture
def harness(tmp_path: Path) -> Harness:
    h = _harness(tmp_path, "protected", memory=False)
    h.spaces.get(h.wid).persistent = True
    (tmp_path / "data").mkdir()
    return h


def _records(h: Harness) -> AppRecords:
    return app_records(
        cast(WorkspaceService, h.spaces), h.store, h.root.parent / "data", h.proposals
    )


async def _add(records: MemoryService, h: Harness) -> Written:
    return await records.write_approved(
        h.wid,
        *h.admission(),
        memory_id=MID,
        kind="assistant",
        claim=CLAIM,
        sources=(SessionSource(SESSION),),
        creator=BOT,
    )


async def test_lookup_reads_one_record_with_its_own_review(
    harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    h = harness
    records = _records(h)
    for reader in (records, h.service):
        monkeypatch.setattr(reader, "list", lambda _: pytest.fail("no whole-store listing"))
        assert reader.lookup(h.wid, MID) is None
        with pytest.raises(MemoryServiceError, match="invalid_request"):
            reader.lookup(h.wid, "../other")
    written = await _add(records, h)
    item = records.lookup(h.wid, MID)
    assert item is not None and item.state == "active" and item.sha256 == written.sha256
    h.write(REF, (records_area(h.root.parent / "data", h.wid) / REF).read_bytes())
    copied = h.service.lookup(h.wid, MID)
    assert copied is not None and copied.state == "pending"
    assert h.service.lookup(h.wid, str(uuid.uuid4())) is None
    await records.retire(h.wid, MID, item.sha256, *h.admission())
    retired = records.lookup(h.wid, MID)
    assert retired is not None and retired.state == "retired"


@pytest.mark.parametrize("operation", ["retire", "correct"])
async def test_restoring_an_old_app_record_requires_fresh_approval(
    harness: Harness, operation: str
) -> None:
    h = harness
    records = _records(h)
    written = await _add(records, h)
    path = records_area(h.root.parent / "data", h.wid) / REF
    original = path.read_bytes()
    expected = {MID: "pending"}
    if operation == "correct":
        corrected = await records.correct(
            h.wid, MID, written.sha256, "Start with the issue summary.", *h.admission()
        )
        expected[corrected.record.memory_id] = "active"
    else:
        await records.retire(h.wid, MID, written.sha256, *h.admission())
    path.write_bytes(original)
    assert {item.fields.id: item.state for item in _records(h).list(h.wid).items} == expected


async def test_lookup_distinguishes_refusals_from_absence(harness: Harness) -> None:
    h = harness
    records = _records(h)
    (h.root / "memory").write_bytes(b"not a directory")
    with pytest.raises(MemoryServiceError, match="unsafe_path"):
        h.service.lookup(h.wid, MID)
    await _add(records, h)
    path = records_area(h.root.parent / "data", h.wid) / REF
    path.write_bytes(path.read_bytes().replace(MID.encode(), str(uuid.uuid4()).encode()))
    with pytest.raises(MemoryServiceError, match="invalid_record") as error:
        records.lookup(h.wid, MID)
    assert error.value.extra == {"reason": "bad_id"}
    path.write_bytes(b"unrelated text")
    with pytest.raises(MemoryServiceError, match="invalid_record"):
        records.lookup(h.wid, MID)


@pytest.mark.parametrize("policy", ["protected", "existing_readonly"])
async def test_create_replay_and_retire_through_a_policy_change(
    tmp_path: Path, harness: Harness, policy: str
) -> None:
    h = harness
    workspace = h.spaces.get(h.wid)
    workspace.policy = policy
    data = tmp_path / "data"
    records = _records(h)
    assert records.list(h.wid) == MemoryList((), (), False)
    assert not (data / "bot-records").exists()
    written = await _add(records, h)
    area = data / "bot-records" / h.wid
    path = area / REF
    assert path.is_file()
    assert hashlib.sha256(path.read_bytes()).hexdigest() == written.sha256
    assert not reviews(h.store, h.wid)
    replay = await _add(_records(h), h)
    assert replay.sha256 == written.sha256 and replay.operation_id is None
    (item,) = records.list(h.wid).items
    assert (item.state, item.fields.creator, item.claim) == ("active", BOT, CLAIM)
    workspace.policy = "ordinary"
    workspace.policy_revision += 1
    await records.retire(h.wid, MID, item.sha256, *h.admission())
    assert records.list(h.wid).items[0].state == "retired"
    with pytest.raises(MemoryServiceError, match="conflict"):
        await _add(records, h)
    assert not list(h.root.iterdir())


async def test_review_is_local_to_the_area_and_the_exact_approved_record(harness: Harness) -> None:
    h = harness
    records = _records(h)
    await _add(records, h)
    path = records_area(h.root.parent / "data", h.wid) / REF
    original = path.read_bytes()
    h.write(REF, original)
    assert h.states()[MID] != "active"
    for old, new in ((CLAIM, "Another claim."), (BOT, f"bot:{uuid.uuid4()}"), (SESSION, MID)):
        path.write_bytes(original.replace(old.encode(), new.encode()))
        with pytest.raises(MemoryServiceError, match="conflict"):
            await _add(records, h)
        assert records.list(h.wid).items[0].state != "active"
    path.write_bytes(original)
    assert records.list(h.wid).items[0].state == "active"


async def test_ordinary_vault_retry_checks_the_claim_and_previous_review(harness: Harness) -> None:
    h = harness
    h.spaces.get(h.wid).policy = "ordinary"
    written = await _add(h.service, h)
    original = h.path(MID).read_bytes()
    for altered in (
        original.replace(CLAIM.encode(), b"Unapproved claim."),
        original.replace(STAMP.encode(), CREATED.encode()),
    ):
        h.write(REF, altered)
        with pytest.raises(MemoryServiceError, match="conflict"):
            await _add(h.service, h)
        assert h.path(MID).read_bytes() == altered
        assert reviews(h.store, h.wid)[MID][0] == written.sha256
        assert h.states()[MID] == "pending"
    h.write(REF, original)
    assert (await _add(h.service, h)).operation_id is None


async def test_cut_before_review_only_recovers_the_approved_content(
    harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    h = harness
    records = _records(h)
    monkeypatch.setattr(records, "_review", lambda *args: None)
    await _add(records, h)
    path = records_area(h.root.parent / "data", h.wid) / REF
    original = path.read_bytes()
    path.write_bytes(original.replace(CLAIM.encode(), b"An unrelated claim."))
    with pytest.raises(MemoryServiceError, match="conflict"):
        await _add(_records(h), h)
    assert records.list(h.wid).items[0].state != "active"
    path.write_bytes(original)
    replay = await _add(_records(h), h)
    assert replay.operation_id is None and records.list(h.wid).items[0].state == "active"


async def _publish(
    h: Harness, content: bytes, expected: str | None = None, ref: str = REF
) -> PublicationOutcome:
    writer = BotRecordWriter(cast(WorkspaceService, h.spaces), h.root.parent / "data")
    return await writer.save(
        h.wid,
        *h.admission(),
        ref,
        content,
        expected_sha256=expected,
        create_folders=expected is None,
    )


async def test_creates_are_exclusive_and_only_one_replacement_wins(harness: Harness) -> None:
    h = harness
    original = b"one"
    expected = hashlib.sha256(original).hexdigest()
    assert (await _publish(h, original)).status == "saved"
    assert (await _publish(h, b"new")).status == "conflict"
    assert (await _publish(h, b"new", "a" * 64)).status == "conflict"
    area = records_area(h.root.parent / "data", h.wid)
    path = area / REF
    assert path.read_bytes() == original
    results = await asyncio.gather(_publish(h, b"two", expected), _publish(h, b"three", expected))
    assert sorted(result.status for result in results) == ["conflict", "saved"]
    assert path.read_bytes() in (b"two", b"three")
    assert list(path.parent.iterdir()) == [path]
    if os.name != "nt":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        for level in (area.parent, area, path.parent):
            assert stat.S_IMODE(level.stat().st_mode) == 0o700


async def test_validate_refs_size_and_digest_before_creating_anything(harness: Harness) -> None:
    h = harness
    data = h.root.parent / "data"
    with pytest.raises(VaultError, match="unknown_workspace"):
        records_area(data, "../other")
    for ref in (MID, f"{MID}.md", f"../{REF}", REF.upper(), REF + "/x", f"memory/../{REF}"):
        with pytest.raises(PublicationError, match="invalid_publication"):
            await _publish(h, b"record", ref=ref)
    with pytest.raises(PublicationError, match="invalid_publication"):
        await _publish(h, b"x" * (MAX_RECORD_BYTES + 1))
    with pytest.raises(PublicationError, match="invalid_publication"):
        await _publish(h, b"record", "wrong")
    assert not (data / "bot-records").exists()


async def test_stale_admission_does_not_create_folders(tmp_path: Path, harness: Harness) -> None:
    h = harness
    data = tmp_path / "data"
    writer = BotRecordWriter(cast(WorkspaceService, h.spaces), data)
    revision, physical_id = h.admission()
    for policy, root in ((revision - 1, physical_id), (revision, "another-root")):
        with pytest.raises(PublicationError, match="stale_revision"):
            await writer.save(
                h.wid, policy, root, REF, b"record", expected_sha256=None, create_folders=True
            )
    h.spaces.get(h.wid).persistent = False
    with pytest.raises(PublicationError, match="stale_revision"):
        await _publish(h, b"record")
    assert not (data / "bot-records").exists()


@pytest.mark.parametrize("replace", [False, True])
async def test_swapping_a_checked_parent_cannot_redirect_a_save(
    tmp_path: Path, harness: Harness, monkeypatch: pytest.MonkeyPatch, replace: bool
) -> None:
    h = harness
    path = records_area(tmp_path / "data", h.wid) / REF
    path.parent.mkdir(parents=True)
    before = b"original"
    expected = None
    if replace:
        path.write_bytes(before)
        expected = hashlib.sha256(before).hexdigest()
    held = path.parent.with_name("held")
    publish = bot_records._publish

    def swap(*args: Any, **kwargs: Any) -> PublicationOutcome:
        try:
            path.parent.rename(held)
        except PermissionError:
            assert os.name == "nt"  # the open folder handle blocks rename
        else:
            if os.name == "nt":
                path.parent.mkdir()  # a different directory at the same name
            else:
                path.parent.symlink_to(h.root, target_is_directory=True)
            if replace:
                path.write_bytes(before)
        return publish(*args, **kwargs)

    monkeypatch.setattr(bot_records, "_publish", swap)
    assert (await _publish(h, b"new", expected)).status == "saved"
    if held.exists():
        assert (held / path.name).read_bytes() == b"new"
        assert (path.read_bytes() == before) if replace else not path.exists()
    else:
        assert path.read_bytes() == b"new"


def _windows_link_info(monkeypatch: pytest.MonkeyPatch, path: Path) -> None:
    """Exercise a junction or hard link even on Windows runners that forbid creating them."""
    lstat = Path.lstat
    info = list(lstat(path))
    if path.is_dir():
        attributes = stat.FILE_ATTRIBUTE_REPARSE_POINT
    else:
        attributes = 0
        info[stat.ST_NLINK] = 2
    linked = os.stat_result(info, {"st_file_attributes": attributes})
    monkeypatch.setattr(Path, "lstat", lambda p: linked if p == path else lstat(p))


@pytest.mark.parametrize("depth", [0, 1, 2])
async def test_refuse_a_link_at_each_folder(
    tmp_path: Path, harness: Harness, depth: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    h = harness
    area = records_area(tmp_path / "data", h.wid)
    link = (area.parent, area, area / "memory")[depth]
    link.parent.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        link.mkdir()
        _windows_link_info(monkeypatch, link)
    else:
        link.symlink_to(h.root, target_is_directory=True)
    with pytest.raises(MemoryServiceError, match="unsafe_path"):
        _records(h).list(h.wid)
    with pytest.raises(MemoryServiceError, match="unsafe_path"):
        _records(h).lookup(h.wid, MID)
    with pytest.raises(MemoryServiceError, match="unsafe_path"):
        await _add(_records(h), h)
    assert not list(link.iterdir())
    assert not list(h.root.iterdir())


async def test_refuse_a_hardlinked_target(
    tmp_path: Path, harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    h = harness
    path = records_area(tmp_path / "data", h.wid) / REF
    path.parent.mkdir(parents=True)
    original = h.root / "owner.md"
    original.write_bytes(b"owned")
    if os.name == "nt":
        path.write_bytes(b"owned")
        _windows_link_info(monkeypatch, path)
    else:
        path.hardlink_to(original)
    with pytest.raises(PublicationError, match="unsafe_path"):
        await _publish(h, b"other", hashlib.sha256(b"owned").hexdigest())
    assert path.read_bytes() == original.read_bytes() == b"owned"


def test_the_bot_write_fence_covers_records(tmp_path: Path, harness: Harness) -> None:
    data = tmp_path / "data"
    roots = FenceRoots(harness.root, harness.root, data / "bot-memory")
    target = records_area(data, harness.wid) / REF
    assert fence_reason("Write", {"file_path": str(target)}, roots, tainted=False) == MSG_DATA_WRITE
