"""Reading every Claude account's home: the chat list, transcript lookup and search merge each
home's project for the vault, the default first, and the running-session registry and links
between chats read each home's `sessions` folder."""

from __future__ import annotations

import json
import tempfile
import uuid
from pathlib import Path

from tests.test_catalog import _assistant, _user, _write
from viki_agent.catalog import Catalog, project_dir
from viki_agent.conversations.between_chats import _socket_map
from viki_agent.session import _registry


def ident() -> str:
    return str(uuid.uuid4())


def _homes(tmp_path: Path) -> tuple[Path, Path, Path]:
    # A short folder: a transcript's path repeats the vault's path, which must stay under
    # Windows MAX_PATH even beneath pytest's default basetemp.
    short = Path(tempfile.mkdtemp(dir=tmp_path.parent, prefix="b"))
    vault = short / "vault"
    vault.mkdir()
    return vault, short / "home", short / "work"


def _chat(folder: Path, session_id: str, text: str) -> None:
    user = ident()
    _write(folder, session_id, [_user(user, None, text, 1), _assistant(ident(), user, "ok", 2)])


def test_the_list_lookup_and_search_cover_every_home(tmp_path: Path) -> None:
    vault, home, work = _homes(tmp_path)
    first, second = ident(), ident()
    _chat(project_dir(home, vault), first, "plain notes")
    _chat(project_dir(work, vault), second, "quarterly zebra plan")
    catalog = Catalog(home, vault, (work,))

    listing = catalog.list_sessions()
    assert listing.state == "ready"
    assert {row.session_id for row in listing.sessions} == {first, second}
    assert catalog.transcript_path(second) == project_dir(work, vault) / f"{second}.jsonl"
    assert (catalog.transcript_home(first), catalog.transcript_home(second)) == (home, work)
    assert catalog.transcript_home(ident()) is None
    assert {hit.session_id for hit in catalog.search("zebra")} == {second}


def test_the_default_home_wins_a_transcript_both_homes_hold(tmp_path: Path) -> None:
    vault, home, work = _homes(tmp_path)
    both = ident()
    _chat(project_dir(home, vault), both, "default copy")
    _chat(project_dir(work, vault), both, "work copy")
    catalog = Catalog(home, vault, (work,))
    assert [row.session_id for row in catalog.sessions()] == [both]
    assert catalog.transcript_home(both) == home
    assert catalog.transcript_path(both) == project_dir(home, vault) / f"{both}.jsonl"


def test_one_home_reads_as_before(tmp_path: Path) -> None:
    vault, home, work = _homes(tmp_path)
    only = ident()
    _chat(project_dir(work, vault), only, "elsewhere")
    catalog = Catalog(home, vault)
    assert catalog.homes == (home,)
    assert catalog.sessions() == [] and not catalog.exists(only)


def _entry(home: Path, name: str, **fields: object) -> None:
    (home / "sessions").mkdir(parents=True, exist_ok=True)
    (home / "sessions" / name).write_text(json.dumps({"pid": 4242, **fields}), encoding="utf-8")


def test_the_registry_and_chat_links_read_every_homes_sessions_folder(tmp_path: Path) -> None:
    home, work = tmp_path / "home", tmp_path / "work"
    first, second = ident(), ident()
    _entry(home, "a.json", sessionId=first, messagingSocketPath="/sock-a")
    _entry(work, "b.json", sessionId=second, messagingSocketPath="/sock-b")
    assert [entry["sessionId"] for entry in _registry(home, work)] == [first, second]
    assert _socket_map(home, work) == {"/sock-a": first, "/sock-b": second}
    assert [entry["sessionId"] for entry in _registry(home)] == [first]
