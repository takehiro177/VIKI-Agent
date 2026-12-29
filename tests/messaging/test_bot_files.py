"""`BotFiles`: a Bot's written files, composed from the catalog scan over the chats it lists.

A real `BotService` over a test store (tests/messaging/test_bots.py) and a real `Catalog` over
synthetic transcripts under tmp_path (tests/test_catalog_written.py). Paths are made-up
`C:\\work\\...` or `/work/...` folders; nothing reads a real home.
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path
from typing import Any

import pytest

from tests.messaging.test_bot_threads import _thread
from tests.messaging.test_bots import _attempt, _bind_chat, _bot, _group_member, _id, _routine
from tests.messaging.test_bots import service as service
from tests.test_catalog_budgets import _ticking
from tests.test_catalog_roots import Roots
from tests.test_catalog_written import _put, _use
from viki_agent import catalog as catalog_module
from viki_agent.catalog import Catalog, project_dir
from viki_agent.conversations.session_metadata import SessionMetadataService
from viki_agent.messaging import bot_files, bots
from viki_agent.messaging.bot_files import FILES_LIMIT, BotFiles, place

WINDOWS = sys.platform == "win32"
VAULT = Path("C:/work/vault") if WINDOWS else Path("/work/vault")
CODE = Path("C:/work/code-wt") if WINDOWS else Path("/work/code-wt")
_ROW_KEYS = {"place", "path", "folder", "at", "session_id", "title", "writes"}


def _at(n: int) -> str:
    return f"2026-12-01T10:{n // 60:02d}:{n % 60:02d}.000Z"


def _write(tool_id: str, path: Path | str, n: int) -> dict[str, Any]:
    return _use(tool_id, "Write", str(path), stamp=_at(n))


def _files(
    service: bots.BotService, bot: dict[str, Any], home: Path, roots: dict[str, Path] | None = None
) -> BotFiles:
    catalog = Catalog(home, VAULT)
    if roots:
        catalog.bind_roots(Roots(roots))
    return BotFiles(service, catalog, active_vault=lambda: bot["workspace_id"])


def _titled(service: bots.BotService, bot: dict[str, Any], session_id: str, **patch: Any) -> None:
    with service.store._connection() as connection:  # noqa: SLF001
        canonical_key = connection.execute(
            "SELECT canonical_key FROM workspaces WHERE workspace_id=?", (bot["workspace_id"],)
        ).fetchone()[0]
    scope = hashlib.sha256(canonical_key.encode("utf-8")).hexdigest()
    SessionMetadataService(service.store, scope).patch(session_id, 0, patch)


def _encoded(value: object) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def _row(**values: Any) -> dict[str, Any]:
    return {"folder": None, "writes": 1, **values}


@pytest.fixture
def home(tmp_path: Path) -> Path:
    return tmp_path / "claude"


@pytest.mark.skipif(sys.platform != "win32", reason="Windows path spellings")
def test_places_for_a_windows_vault_and_folder() -> None:
    vault, code = Path(r"C:\work\vault"), Path(r"C:\work\code-wt")

    assert place(r"C:\work\vault\notes\sub\a.md", None, vault) == ("vault", "notes/sub/a.md", None)
    assert place("c:/work/VAULT/notes/a.md", None, vault) == ("vault", "notes/a.md", None)
    assert place(r"notes\a.md", None, vault) == ("vault", "notes/a.md", None)
    assert place(r"C:\work\code-wt\src\main.py", code, vault) == (
        "folder",
        "src/main.py",
        "code-wt",
    )
    assert place(r"C:\elsewhere\x.md", None, vault) == ("outside", r"C:\elsewhere\x.md", None)
    # A folder chat writing into the vault wrote outside its own folder.
    assert place(r"C:\work\vault\a.md", code, vault) == ("outside", r"C:\work\vault\a.md", None)
    # A-4: a path through a private folder is outside, with its raw path.
    private = r"C:\work\vault\.claude\settings.json"
    assert place(private, None, vault) == ("outside", private, None)
    assert place(r"D:\work\vault\a.md", None, vault)[0] == "outside"


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX path spellings")
def test_places_for_a_posix_vault_and_folder() -> None:
    vault, code = Path("/work/vault"), Path("/work/code-wt")

    assert place("/work/vault/notes/sub/a.md", None, vault) == ("vault", "notes/sub/a.md", None)
    assert place("notes/a.md", None, vault) == ("vault", "notes/a.md", None)
    assert place("/work/code-wt/src/main.py", code, vault) == ("folder", "src/main.py", "code-wt")
    assert place("/elsewhere/x.md", None, vault) == ("outside", "/elsewhere/x.md", None)
    assert place("/work/vault/a.md", code, vault) == ("outside", "/work/vault/a.md", None)
    private = "/work/vault/.git/config"
    assert place(private, None, vault) == ("outside", private, None)
    assert place("/work/vault/../x.md", None, vault) == ("outside", "/work/vault/../x.md", None)


def test_a_folder_chats_file_is_named_by_the_folders_last_name_only(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    thread = _thread(service, bot)
    _put(home, bot["chat_session_id"], _write("m1", VAULT / "x.md", 7), root=VAULT)
    _put(
        home,
        thread,
        _write("t1", CODE / "src" / "main.py", 9),
        _write("t2", CODE / "x.md", 7),
        _write("t3", VAULT / "x.md", 5),
        root=CODE,
    )

    answer = _files(service, bot, home, {thread: CODE}).read(bot["bot_id"])

    main: str = bot["chat_session_id"]
    vault_x = _row(place="vault", path="x.md", at=_at(7), session_id=main, title=None)
    code_x = _row(place="folder", path="x.md", folder="code-wt", at=_at(7), session_id=thread)
    assert answer["files"] == [
        _row(place="folder", path="src/main.py", folder="code-wt", at=_at(9), session_id=thread)
        | {"title": ""},
        # Same time and path: session id ascending.
        *(
            [vault_x, code_x | {"title": ""}]
            if main < thread
            else [code_x | {"title": ""}, vault_x]
        ),
        _row(place="outside", path=str(VAULT / "x.md"), at=_at(5), session_id=thread)
        | {"title": ""},
    ]
    # Never the folder's full path: its name only.
    assert not any("work" in str(row[key]) for row in answer["files"][:3] for key in _ROW_KEYS)


def test_one_row_per_file_with_its_newest_write_and_the_summed_count(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    thread = _thread(service, bot)
    _titled(service, bot, thread, title="Source review")
    _put(
        home,
        bot["chat_session_id"],
        _write("m1", VAULT / "notes" / "a.md", 5),
        _write("m2", VAULT / "notes" / "b.md", 3),
        _write("m3", VAULT / "notes" / "a.md", 1),
        root=VAULT,
    )
    # The same file spelled relative: one row with the main chat's.
    _put(home, thread, _write("t1", "notes/a.md", 9), _write("t2", VAULT / "c.md", 9), root=VAULT)

    answer = _files(service, bot, home).read(bot["bot_id"])

    assert answer == {
        "bot_id": bot["bot_id"],
        "files": [
            _row(place="vault", path="c.md", at=_at(9), session_id=thread, title="Source review"),
            _row(
                place="vault",
                path="notes/a.md",
                at=_at(9),
                session_id=thread,
                title="Source review",
                writes=3,
            ),
            _row(
                place="vault",
                path="notes/b.md",
                at=_at(3),
                session_id=bot["chat_session_id"],
                title=None,
            ),
        ],
        "state": "ready",
        "reason": "",
        "agents": [],
        "scanned": 2,
        "total": 2,
    }
    assert all(set(row) == _ROW_KEYS for row in answer["files"])


def test_one_outside_path_written_from_a_vault_chat_and_a_folder_chat_is_one_row(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    thread = _thread(service, bot)
    elsewhere = Path("C:/elsewhere/x.md") if WINDOWS else Path("/elsewhere/x.md")
    # An outside row carries no root on the wire, so the two chats' roots must not split it.
    _put(home, bot["chat_session_id"], _write("m1", elsewhere, 3), root=VAULT)
    _put(home, thread, _write("t1", elsewhere, 8), root=CODE)

    answer = _files(service, bot, home, {thread: CODE}).read(bot["bot_id"])

    assert answer["files"] == [
        _row(place="outside", path=str(elsewhere), at=_at(8), session_id=thread, writes=2)
        | {"title": ""}
    ]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows path spellings")
def test_one_outside_file_spelled_two_ways_is_one_row_showing_the_newest_spelling(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    thread = _thread(service, bot)
    # Separators and drive-letter case name the same file on Windows.
    _put(home, bot["chat_session_id"], _write("m1", "C:/elsewhere/x.md", 3), root=VAULT)
    _put(home, thread, _write("t1", r"c:\elsewhere\x.md", 8), root=CODE)

    answer = _files(service, bot, home, {thread: CODE}).read(bot["bot_id"])

    assert answer["files"] == [
        _row(place="outside", path=r"c:\elsewhere\x.md", at=_at(8), session_id=thread, writes=2)
        | {"title": ""}
    ]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows path spellings")
def test_one_vault_file_spelled_with_two_cases_is_one_row_showing_the_newest_spelling(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    thread = _thread(service, bot)
    _put(home, bot["chat_session_id"], _write("m1", VAULT / "notes" / "a.md", 3), root=VAULT)
    _put(home, thread, _write("t1", "Notes/A.md", 8), root=VAULT)

    answer = _files(service, bot, home).read(bot["bot_id"])

    assert answer["files"] == [
        _row(place="vault", path="Notes/A.md", at=_at(8), session_id=thread, writes=2)
        | {"title": ""}
    ]


@pytest.mark.parametrize(
    ("platform", "same_file"), [("win32", True), ("darwin", True), ("linux", False)]
)
def test_the_merge_key_follows_how_the_platform_compares_names(
    platform: str, same_file: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Windows and macOS ignore case in vault and folder paths; Windows also in the raw path of
    an outside file and in its separators; Linux compares everything exactly. The platform is
    read per call, so this runs on any host."""
    monkeypatch.setattr(sys, "platform", platform)
    key = bot_files._merge_key  # noqa: SLF001

    assert (key("vault", "", "notes/a.md") == key("vault", "", "Notes/A.md")) is same_file
    assert (key("folder", "/w/code", "src/a.md") == key("folder", "/w/code", "SRC/A.md")) is (
        same_file
    )
    assert key("folder", "/w/code", "a.md") != key("folder", "/w/other", "a.md")
    assert key("vault", "", "a.md") != key("folder", "", "a.md")
    outside = key("outside", "", "C:/elsewhere/x.md") == key("outside", "", "c:\\ELSEWHERE\\x.md")
    assert outside is (platform == "win32")


def test_a_tie_on_the_newest_write_credits_the_chat_listed_first(
    service: bots.BotService, home: Path
) -> None:
    """Rows are taken in chat order and a later write replaces a row only when it is newer, so
    the chat listed first keeps a tie."""
    bot = _bot(service)
    first = "00000000-0000-4000-8000-000000000000"  # sorts before any main chat id
    _bind_chat(service, {**bot, "chat_session_id": first})
    _put(home, first, _write("t1", VAULT / "x.md", 4), root=VAULT)
    _put(home, bot["chat_session_id"], _write("m1", VAULT / "x.md", 4), root=VAULT)

    [row] = _files(service, bot, home).read(bot["bot_id"])["files"]

    assert (row["session_id"], row["title"], row["writes"]) == (bot["chat_session_id"], None, 2)


def test_the_newest_100_files_are_kept_and_the_answer_says_row_cap(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    writes = [_write(f"m{n}", VAULT / f"f{n:03d}.md", n) for n in range(FILES_LIMIT + 1)]
    _put(home, bot["chat_session_id"], *writes, root=VAULT)

    answer = _files(service, bot, home).read(bot["bot_id"])

    assert len(answer["files"]) == FILES_LIMIT == 100
    assert [row["path"] for row in answer["files"]] == [f"f{n:03d}.md" for n in range(100, 0, -1)]
    assert (answer["state"], answer["reason"]) == ("partial", "row_cap")


def test_the_answer_is_trimmed_from_the_oldest_row_to_the_response_budget(
    service: bots.BotService, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bot = _bot(service)
    long = "あ" * 200  # multi-byte, so the budget must count UTF-8 bytes
    writes = [_write(f"m{n}", VAULT / f"{long}{n}.md", n) for n in range(5)]
    _put(home, bot["chat_session_id"], *writes, root=VAULT)
    files = _files(service, bot, home)
    whole = files.read(bot["bot_id"])
    assert (whole["reason"], len(whole["files"])) == ("", 5)

    three = {**whole, "files": whole["files"][:3], "state": "partial", "reason": "response_budget"}
    monkeypatch.setattr(bot_files, "MAX_RESPONSE", _encoded(three))
    assert files.read(bot["bot_id"]) == three

    monkeypatch.setattr(bot_files, "MAX_RESPONSE", _encoded(three) - 1)
    assert files.read(bot["bot_id"]) == {**three, "files": whole["files"][:2]}


def test_the_reason_is_the_first_that_applies(
    service: bots.BotService, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """cancelled, time_budget, scan_budget, chat_cap, file_budget, row_cap, response_budget,
    read_failed, agent_chats."""
    bot = _bot(service)
    threads = [_thread(service, bot) for _ in range(2)]
    writes = [_write(f"m{n}", VAULT / f"f{n:03d}.md", n) for n in range(FILES_LIMIT + 1)]
    _put(home, bot["chat_session_id"], *writes, root=VAULT)
    for n, thread in enumerate(threads):
        _put(home, thread, _write(f"t{n}", VAULT / f"t{n}.md", 200), root=VAULT)
    files = _files(service, bot, home)

    def reason(**kwargs: Any) -> str:
        return files.read(bot["bot_id"], **kwargs)["reason"]

    small = _encoded(files.read(bot["bot_id"])) // 2
    monkeypatch.setattr(bot_files, "MAX_RESPONSE", small)
    assert reason() == "row_cap"  # over 100 rows and over the response budget

    # A chat that cannot be read ranks below the response budget.
    stat = catalog_module._stat_for_read  # noqa: SLF001
    locked = project_dir(home, VAULT) / f"{threads[0]}.jsonl"
    monkeypatch.setattr(
        catalog_module, "_stat_for_read", lambda p: "unreadable" if p == locked else stat(p)
    )
    monkeypatch.setattr(bot_files, "FILES_LIMIT", 1_000)
    assert reason() == "response_budget"
    monkeypatch.setattr(bot_files, "MAX_RESPONSE", 1 << 30)
    assert reason() == "read_failed"

    monkeypatch.setattr(bots, "MAX_BOT_THREADS", 1)
    assert reason() == "chat_cap"
    monkeypatch.setattr(catalog_module, "SEARCH_DEADLINE_S", 0.05)
    assert reason(clock=_ticking(0.03)) == "time_budget"
    answer = files.read(bot["bot_id"], lambda: True, clock=_ticking(0.03))
    assert answer == {
        "bot_id": bot["bot_id"],
        "files": [],
        "state": "partial",
        "reason": "cancelled",
        "agents": [],
        "scanned": 0,
        "total": 2,
    }


def test_the_file_budget_outranks_the_row_cap(
    service: bots.BotService, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bot = _bot(service)
    # The tail window drops the cut first line, so one more write than the cap needs.
    writes = [_write(f"m{n}", VAULT / f"f{n:03d}.md", n) for n in range(FILES_LIMIT + 2)]
    written = _put(home, bot["chat_session_id"], *writes, root=VAULT)
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", written.stat().st_size - 1)
    monkeypatch.setattr(catalog_module, "TAIL_WINDOW_BYTES", written.stat().st_size - 1)

    answer = _files(service, bot, home).read(bot["bot_id"])

    assert (answer["state"], answer["reason"], len(answer["files"])) == (
        "partial",
        "file_budget",
        100,
    )


def test_the_main_chat_and_listed_threads_are_read_but_not_runs_or_shared_thread_turns(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    _bind_chat(service, bot)
    thread, archived = _thread(service, bot), _thread(service, bot)
    _titled(service, bot, archived, title="Old work", archived=True)
    attempt = _attempt(service, _routine(service, bot))
    run = attempt.session_id
    _bind_chat(service, {**bot, "chat_session_id": run})
    member = _thread(service, bot)
    _group_member(service, bot, member)
    for n, sid in enumerate([bot["chat_session_id"], thread, archived, run, member]):
        _put(home, sid, _write(f"w{n}", VAULT / f"{n}.md", n), root=VAULT)

    answer = _files(service, bot, home).read(bot["bot_id"])

    listed = {row["session_id"]: row["title"] for row in answer["files"]}
    assert listed == {bot["chat_session_id"]: None, thread: "", archived: "Old work"}
    assert (answer["state"], answer["scanned"], answer["total"]) == ("ready", 3, 3)


def test_a_codex_chat_is_left_out_and_named(
    service: bots.BotService, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bot = _bot(service)
    thread = _thread(service, bot)
    _put(home, bot["chat_session_id"], _write("m1", VAULT / "a.md", 1), root=VAULT)
    with service.store._connection(write=True) as connection:  # noqa: SLF001
        connection.execute(
            "INSERT INTO provider_sessions(session_id,provider,scope,rooted,created_at) "
            "VALUES (?,'codex',?,0,?)",
            (thread, "0" * 64, _at(1)),
        )

    answer = _files(service, bot, home).read(bot["bot_id"])

    assert [row["path"] for row in answer["files"]] == ["a.md"]
    assert (answer["state"], answer["reason"]) == ("partial", "agent_chats")
    assert answer["agents"] == ["codex"]
    assert (answer["scanned"], answer["total"]) == (1, 1)

    # It is always true of this Bot, so a chat that cannot be read is told first.
    monkeypatch.setattr(catalog_module, "_stat_for_read", lambda _path: "unreadable")
    failed = _files(service, bot, home).read(bot["bot_id"])
    assert failed["reason"] == "read_failed"
    assert failed["agents"] == ["codex"]


def test_a_cancelled_scan_still_names_each_excluded_agent_once(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    threads = [_thread(service, bot) for _ in range(2)]
    with service.store._connection(write=True) as connection:  # noqa: SLF001
        connection.executemany(
            "INSERT INTO provider_sessions(session_id,provider,scope,rooted,created_at) "
            "VALUES (?,'codex',?,0,?)",
            [(thread, "0" * 64, _at(1)) for thread in threads],
        )

    answer = _files(service, bot, home).read(bot["bot_id"], lambda: True)
    assert answer["reason"] == "cancelled"
    assert answer["agents"] == ["codex"]
    assert (answer["scanned"], answer["total"]) == (0, 1)


def test_more_threads_than_listed_says_chat_cap(
    service: bots.BotService, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bot = _bot(service)
    for n in range(3):
        _put(home, _thread(service, bot), _write(f"t{n}", VAULT / f"{n}.md", n), root=VAULT)
    monkeypatch.setattr(bots, "MAX_BOT_THREADS", 2)

    answer = _files(service, bot, home).read(bot["bot_id"])

    assert (answer["state"], answer["reason"], answer["total"]) == ("partial", "chat_cap", 3)
    assert len(answer["files"]) == 2


def test_an_unprepared_main_chat_is_skipped_and_the_answer_is_ready(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)

    assert _files(service, bot, home).read(bot["bot_id"]) == {
        "bot_id": bot["bot_id"],
        "files": [],
        "state": "ready",
        "reason": "",
        "agents": [],
        "scanned": 0,
        "total": 1,
    }


def test_a_bot_of_another_vault_or_an_unknown_bot_is_refused(
    service: bots.BotService, home: Path
) -> None:
    bot = _bot(service)
    _put(home, bot["chat_session_id"], _write("m1", VAULT / "a.md", 1), root=VAULT)
    other = BotFiles(service, Catalog(home, VAULT), active_vault=lambda: _id())

    with pytest.raises(bots.BotError) as refused:
        other.read(bot["bot_id"])
    assert refused.value.code == "workspace_restart_required"
    with pytest.raises(bots.BotError) as unknown:
        _files(service, bot, home).read(_id())
    assert unknown.value.code == "not_found"
