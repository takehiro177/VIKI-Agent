"""Tests with no other home: scrub_fixture.py's joined-delta guard and the four-backslash
home-path form, plus measure_catalog.py's --real promise to print no path.

tests/test_fixtures_clean.py already covers scrub_text/problems/kept_entries against committed
fixtures; this file is for the two scripts' own internals that no fixture exercises.
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path, PurePosixPath
from typing import Any, cast

import pytest

from viki_agent import catalog

TESTS = Path(__file__).parent
REPO = TESTS.parent
sys.path.insert(0, str(REPO / "scripts"))

import measure_catalog  # noqa: E402
import scrub_fixture  # noqa: E402
from scrub_fixture import OWNER, problems, scrub_text  # noqa: E402
from scrub_fixture import main as scrub_main  # noqa: E402


def _stream_event(*, index: int, event: dict[str, object]) -> str:
    return json.dumps({"dir": "out", "frame": {"type": "stream_event", "event": event}})


def test_scrub_main_refuses_a_name_split_across_streamed_deltas(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A CLI stream can split one string across consecutive deltas of the same content block,
    as it once did with a maintainer's username in tests/fixtures/claude/subagent-explore.jsonl
    (lines 17-18). Per-line scrubbing never sees the joined string, so `main()` must reassemble
    each block and refuse to write if the rebuilt text is still on the banned list."""
    # A synthetic, non-generic name: the real account can be a CI runner's generic one
    # (GENERIC_ACCOUNTS), which the banned-list check must not skip here.
    name = "someone"
    monkeypatch.setattr(scrub_fixture, "OWNER", name)
    half = len(name) // 2
    raw = tmp_path / "raw.jsonl"
    dest = tmp_path / "out.jsonl"
    lines = [
        json.dumps({"dir": "in", "frame": {"request": {"subtype": "initialize"}}}),
        _stream_event(index=0, event={"type": "content_block_start", "index": 0}),
        _stream_event(
            index=0,
            event={
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": name[:half]},
            },
        ),
        _stream_event(
            index=0,
            event={
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": name[half:]},
            },
        ),
        _stream_event(index=0, event={"type": "content_block_stop", "index": 0}),
    ]
    raw.write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert scrub_main(raw, dest, tmp_path) == 1
    assert not dest.exists()


def test_scrub_main_refuses_a_name_split_across_streamed_thinking_deltas(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """joined_block_problems must also reassemble thinking_delta pieces (delta["thinking"]), not
    only text_delta and input_json_delta, so a name split over two thinking frames is caught."""
    name = "someone"
    monkeypatch.setattr(scrub_fixture, "OWNER", name)
    half = len(name) // 2
    raw = tmp_path / "raw.jsonl"
    dest = tmp_path / "out.jsonl"
    lines = [
        json.dumps({"dir": "in", "frame": {"request": {"subtype": "initialize"}}}),
        _stream_event(index=0, event={"type": "content_block_start", "index": 0}),
        _stream_event(
            index=0,
            event={
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "thinking_delta", "thinking": name[:half]},
            },
        ),
        _stream_event(
            index=0,
            event={
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "thinking_delta", "thinking": name[half:]},
            },
        ),
        _stream_event(index=0, event={"type": "content_block_stop", "index": 0}),
    ]
    raw.write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert scrub_main(raw, dest, tmp_path) == 1
    assert not dest.exists()


def test_scrub_main_accepts_the_same_name_whole_in_one_thinking_delta(tmp_path: Path) -> None:
    """The companion case: a banned string already whole on one line is scrubbed by the ordinary
    per-line pass before the joined-block check runs, same as a text_delta frame."""
    raw = tmp_path / "raw.jsonl"
    dest = tmp_path / "out.jsonl"
    lines = [
        json.dumps({"dir": "in", "frame": {"request": {"subtype": "initialize"}}}),
        _stream_event(index=0, event={"type": "content_block_start", "index": 0}),
        _stream_event(
            index=0,
            event={
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "thinking_delta", "thinking": f"note about {OWNER}"},
            },
        ),
        _stream_event(index=0, event={"type": "content_block_stop", "index": 0}),
    ]
    raw.write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert scrub_main(raw, dest, tmp_path) == 0
    assert dest.exists()


def test_scrub_main_accepts_the_same_name_whole_in_one_delta(tmp_path: Path) -> None:
    """The companion case: nothing about the joined-block pass should refuse a capture whose
    banned string already sits whole on one line, once scrub_line has replaced it."""
    raw = tmp_path / "raw.jsonl"
    dest = tmp_path / "out.jsonl"
    lines = [
        json.dumps({"dir": "in", "frame": {"request": {"subtype": "initialize"}}}),
        _stream_event(index=0, event={"type": "content_block_start", "index": 0}),
        _stream_event(
            index=0,
            event={
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": f"note about {OWNER}"},
            },
        ),
        _stream_event(index=0, event={"type": "content_block_stop", "index": 0}),
    ]
    raw.write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert scrub_main(raw, dest, tmp_path) == 0
    assert dest.exists()


def test_problems_flags_the_double_escaped_home_path() -> None:
    # partial_json is itself JSON text embedded in the (also JSON) capture line, so a raw path
    # backslash surfaces as four backslash characters, not the one or two the other BANNED
    # entries cover (subagent-explore.jsonl lines 17/39 once slipped past on this gap alone).
    four = "\\" * 4
    text = f'"partial_json": "C:{four}Users{four}"'
    assert problems(text) != []


def test_problems_does_not_flag_a_single_escaped_home_path_as_double() -> None:
    two = "\\" * 2
    text = f'"cwd": "C:{two}Users{two}owner"'
    # already scrubbed to two backslashes; the four-backslash rule must not over-match it
    assert "c:" + "\\" * 4 + "users" not in problems(text)


def test_scrub_text_leaves_a_generic_ci_account_name_alone(monkeypatch: pytest.MonkeyPatch) -> None:
    # A CI runner's account (root, runner, ...) is ordinary English text, not personal data.
    monkeypatch.setattr(scrub_fixture, "OWNER", "runner")
    text = scrub_text(json.dumps({"who": "runner started this build"}), Path.home())
    assert json.loads(text)["who"] == "runner started this build"
    assert problems(text) == []


def test_problems_still_flags_a_non_generic_account_name(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scrub_fixture, "OWNER", "someone")
    assert problems('"who": "someone built this"') == ["someone"]


def test_a_short_account_name_is_not_found_inside_a_word(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scrub_fixture, "OWNER", "ken")
    line = '{"input_tokens": 1, "note": "a broken Kendo stick", "id": "x7ken"}'
    assert problems(line) == []
    assert scrub_text(line, Path.home()) == line


@pytest.mark.parametrize(
    ("text", "scrubbed"),
    [
        ("ken177", "owner177"),
        ("by 7Ken.", "by 7owner."),
        ("/home/ken/notes", "/home/owner/notes"),
        ("-home-ken-notes", "-home-owner-notes"),
        ("by_ken_2", "by_owner_2"),
        ("a line\\nken", "a line\\nowner"),  # an escape in JSON text
    ],
)
def test_a_short_account_name_is_found_at_every_word_border(
    monkeypatch: pytest.MonkeyPatch, text: str, scrubbed: str
) -> None:
    monkeypatch.setattr(scrub_fixture, "OWNER", "ken")
    assert problems(text) == ["ken"]
    assert scrub_text(text, Path("no-such-vault-root")) == scrubbed


@pytest.mark.parametrize(
    "text",
    ["cwd=%2Fken%2Fvault", "C%3A%5Cken", "\\u001b[32mken\\u001b[0m", "\x1b[1;32mken"],
    ids=["slash", "backslash", "colour in JSON", "colour"],
)
def test_a_short_account_name_behind_an_escape_is_refused(
    monkeypatch: pytest.MonkeyPatch, text: str
) -> None:
    monkeypatch.setattr(scrub_fixture, "OWNER", "ken")
    assert problems(text) == ["ken"]


def test_a_percent_encoded_address_is_refused() -> None:
    encoded = FOREIGN_MAIL.replace("@", "%40")
    assert problems(f"to={encoded}&x=1") == [FOREIGN_MAIL]


def test_an_account_name_of_six_letters_is_found_inside_a_word(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(scrub_fixture, "OWNER", "marlow")
    assert problems("xmarlowx") == ["marlow"]
    assert scrub_text("xmarlowx", Path("no-such-vault-root")) == "xownerx"


SURNAME = "Smithee"  # a stand-in private word
FOREIGN_MAIL = "someone@" + "corp.test"


@pytest.mark.parametrize("nested", [False, True], ids=["text", "json-in-json"])
@pytest.mark.parametrize(
    ("word", "text", "scrubbed"),
    [
        (SURNAME, f"Author:\n{SURNAME}", "Author:\nOwner"),
        (SURNAME, f"name\t{SURNAME}\r\n", "name\tOwner\r\n"),
        (SURNAME, f"\x1b{SURNAME}", "\x1bOwner"),
        (SURNAME, f"by_{SURNAME}_2", "by_Owner_2"),
        (SURNAME, f"担当{SURNAME}さん", "担当Ownerさん"),
        ("山田", "山田さんのメモ", "Ownerさんのメモ"),
    ],
)
def test_scrub_text_finds_a_private_word_at_every_word_edge(
    monkeypatch: pytest.MonkeyPatch, word: str, text: str, scrubbed: str, nested: bool
) -> None:
    monkeypatch.setattr(scrub_fixture, "PRIVATE_WORDS", {word: "Owner"})

    def packed(value: str) -> str:
        inner = json.dumps({"text": value}, ensure_ascii=False) if nested else value
        return json.dumps({"partial_json": inner}, ensure_ascii=False)

    assert problems(packed(text)) == [word]
    assert scrub_text(packed(text), Path.home()) == packed(scrubbed)


def test_a_private_word_inside_a_longer_word_is_left_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(scrub_fixture, "PRIVATE_WORDS", {SURNAME: "Owner"})
    for text in (f"x{SURNAME}", f"{SURNAME}s", f"7{SURNAME}", f"{SURNAME}7"):
        assert problems(text) == []


@pytest.mark.parametrize(
    ("word", "spelled"),
    [
        ("岸辺", "\\u5cb8\\u8fba"),
        ("岸辺", "\\\\\\\\u5CB8\\\\\\\\u8FBA"),  # JSON text inside JSON text inside JSON text
        ("𠮟咤", "\\ud842\\udf9f\\u54a4"),  # a character of two escapes
        ("ガガ", "\u30ab\u3099" * 2),  # as macOS spells a file name
        (SURNAME, "Ｓｍｉｔｈｅｅ"),  # noqa: RUF001 - full width is the point
    ],
    ids=["escaped", "escaped twice more", "surrogate pair", "decomposed", "full width"],
)
def test_a_private_word_spelled_another_way_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, word: str, spelled: str
) -> None:
    monkeypatch.setattr(scrub_fixture, "PRIVATE_WORDS", {word: "Owner"})
    assert problems(f"by {spelled}, today") == [word]
    raw, dest = tmp_path / "raw.jsonl", tmp_path / "out.jsonl"
    # Streamed inside a tool's input, so the line's own JSON escaping hides it once more.
    start = json.dumps({"dir": "in", "frame": {"request": {"subtype": "initialize"}}})
    delta = {"type": "input_json_delta", "partial_json": json.dumps({"by": "@"})}
    event = {"type": "content_block_delta", "index": 0, "delta": delta}
    said = _stream_event(index=0, event=event).replace("@", spelled.replace("\\", "\\\\"))
    raw.write_text(f"{start}\n{said}\n", encoding="utf-8")
    assert scrub_main(raw, dest, tmp_path) == 1
    assert not dest.exists()


def test_a_private_word_written_plainly_is_counted_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scrub_fixture, "PRIVATE_WORDS", {SURNAME: "Owner"})
    assert problems(f"{SURNAME} \\u00e9") == [SURNAME]
    assert problems(f"{SURNAME} \\u0053mithee") == [SURNAME, SURNAME]


@pytest.mark.parametrize(
    "options", [{"process": 2}, {"keep_types": frozenset({"users"})}], ids=["process", "types"]
)
def test_scrub_main_never_empties_a_fixture(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], options: dict[str, Any]
) -> None:
    raw, dest = tmp_path / "raw.jsonl", tmp_path / "out.jsonl"
    raw.write_text(
        json.dumps({"dir": "in", "type": "user", "frame": {"request": {"subtype": "initialize"}}}),
        encoding="utf-8",
    )
    dest.write_bytes(b"the committed fixture\n")
    assert scrub_main(raw, dest, tmp_path, **options) == 1
    assert dest.read_bytes() == b"the committed fixture\n"
    assert "no line is left" in capsys.readouterr().err


def test_scrub_main_keeps_a_line_that_holds_a_unicode_line_separator(tmp_path: Path) -> None:
    raw, dest = tmp_path / "raw.jsonl", tmp_path / "out.jsonl"
    texts = ["one\u2028two", "three\u0085four"]
    rows: list[dict[str, Any]] = [
        {"dir": "in", "frame": {"request": {"subtype": "initialize"}}},
        *({"dir": "out", "frame": {"type": "assistant", "text": text}} for text in texts),
    ]
    raw.write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8"
    )
    assert scrub_main(raw, dest, tmp_path) == 0
    kept = [json.loads(line) for line in dest.read_text(encoding="utf-8").split("\n") if line]
    assert [row["frame"]["text"] for row in kept if "text" in row["frame"]] == texts


def test_the_project_slug_of_a_folder_with_japanese_letters_is_scrubbed(tmp_path: Path) -> None:
    vault = tmp_path / "山 é"
    slug = catalog.project_dir(tmp_path, vault).name
    assert scrub_text(f"projects/{slug}/r1.jsonl", vault) == "projects/%VAULT-SLUG%/r1.jsonl"


@pytest.mark.parametrize("before", ["\n", "\t", "\x1b", " "])
def test_an_address_after_an_escape_is_scrubbed_and_the_line_stays_json(before: str) -> None:
    said = {"text": f"To:{before}{FOREIGN_MAIL}"}
    # A tool call's input arrives as JSON text inside a JSON line.
    for line, read in ((json.dumps(said), json.loads), (json.dumps(json.dumps(said)), _twice)):
        assert problems(line) == [FOREIGN_MAIL]
        text = scrub_text(line, Path.home())
        assert read(text) == {"text": f"To:{before}owner@example.com"}
        assert problems(text) == []


def _twice(line: str) -> object:
    return json.loads(json.loads(line))


@pytest.mark.parametrize("name", ["jane", "uda", "u1", "usha", "a.b"])
def test_an_address_after_a_plain_backslash_is_scrubbed_in_full(name: str) -> None:
    mail = f"{name}@{FOREIGN_MAIL.partition('@')[2]}"
    raw = f"CORP\\{mail}"
    for text in (raw, json.dumps(raw)):
        assert problems(text) == [mail]
        assert mail.partition("@")[0] not in scrub_text(text, Path.home())


def test_problems_flags_a_project_slug_at_the_start_of_a_line() -> None:
    slug = "C--" + "Users-"
    assert problems(json.dumps({"text": f"folder:\n{slug}someone-notes"})) == [slug]


def test_path_forms_on_posix_has_no_backslash_variants() -> None:
    # Windows-hosted test exercising the POSIX branch: a path with no backslash to escape.
    home = PurePosixPath("/home/someone")
    assert scrub_fixture._path_forms(home, "HOME", "linux") == [  # noqa: SLF001 - the fn under test
        ("/home/someone", "%HOME%"),
        ("-home-someone", "%HOME-SLUG%"),
    ]


def test_slug_path_posix_flags_a_project_slug_naming_another_account() -> None:
    # Built from parts, never as one literal, so the guard scanning this file does not trip on it.
    other = "projects/" + "-home-" + "someone-notes"
    assert problems(f'"{other}"') != []


def test_slug_path_posix_passes_the_owner_slug() -> None:
    owned = "projects/" + "-home-" + "owner-notes"
    assert problems(f'"{owned}"') == []


# Made-up ids, joined at run time so the guard scanning this file never sees a synced folder whole.
SYNCED_IDS = "12345678-1234-4123-8123-123456789abc" + "_" + "87654321-4321-4321-8321-cba987654321"


def _synced_path(separator: str) -> str:
    return separator.join(["%HOME%", ".claude", "plugins", "syn" + "ced", SYNCED_IDS, "a-plugin"])


@pytest.mark.parametrize("separator", ["\\" * 2, "\\" * 4, "/"])
def test_scrub_text_replaces_a_synced_plugin_folders_account_ids(separator: str) -> None:
    # Claude Code names a claude.ai-synced plugin's folder after the account's ids (2.1.281's
    # system/init `plugins` list): the same identity BY_KEY replaces in the account block.
    text = scrub_text(json.dumps({"path": "x"}).replace("x", _synced_path(separator)), Path.home())
    assert SYNCED_IDS not in text
    assert scrub_fixture.SYNCED_PLACEHOLDER in text
    assert problems(text) == []


def test_problems_flags_an_unscrubbed_synced_plugin_folder() -> None:
    assert problems('"path": "' + _synced_path("\\" * 2) + '"') != []


def test_scrub_main_redacts_mcp_status_env_headers_and_a_foreign_url(tmp_path: Path) -> None:
    """A synthetic `mcp_status` reply: a stdio server's `config.env` (2.1.281's stdio rows carry
    `command` and `args`, never `env`), an http server's `config.headers` and that server's
    `config.url` all carry secret-shaped values that scrub_line's per-key pass never sees (they are
    not in BY_KEY). An app server (`source: dynamic`, name starting `viki_`) keeps its url; the
    other servers are redacted (the next tests cover an app server's args and the two ways a
    server can fail to be an app one)."""
    token = "ghp_" + "Z" * 36
    bearer = "Bearer " + "q" * 50  # long enough to trip BEARER_TOKEN's 20-char floor
    foreign_url = "https://mcp.example.com/mcp"
    app_url = "https://app-owned.example.com/keep"
    status_reply = {
        "dir": "out",
        "frame": {
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": "req_6_x",
                "response": {
                    "mcpServers": [
                        {
                            "name": "viki_echo",
                            "status": "connected",
                            "source": "dynamic",
                            "config": {"type": "http", "url": app_url},
                        },
                        {
                            "name": "github",
                            "status": "connected",
                            "config": {
                                "type": "stdio",
                                "command": "npx",
                                "args": ["--yes", token],
                                "env": {"TOKEN": token},
                            },
                        },
                        {
                            "name": "remote",
                            "status": "connected",
                            "config": {
                                "type": "http",
                                "url": foreign_url,
                                "headers": {"Authorization": bearer},
                            },
                        },
                    ]
                },
            },
        },
    }
    raw = tmp_path / "raw.jsonl"
    dest = tmp_path / "out.jsonl"
    lines = [
        json.dumps({"dir": "in", "frame": {"request": {"subtype": "initialize"}}}),
        json.dumps(status_reply),
    ]
    raw.write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert scrub_main(raw, dest, tmp_path) == 0
    text = dest.read_text(encoding="utf-8")
    assert token not in text  # neither the env value nor the args entry that repeats it
    assert bearer not in text
    assert foreign_url not in text
    assert app_url in text  # the app server's url is kept: source dynamic, name viki_
    assert problems(json.dumps(status_reply)) != []


def test_redact_mcp_entry_keeps_an_app_servers_args() -> None:
    """The committed fixture's one entry (source `dynamic`, name `viki_echo`) is a stdio server
    whose `config.args` must survive a re-scrub unchanged."""
    entry = {
        "name": "viki_echo",
        "source": "dynamic",
        "config": {"type": "stdio", "command": "python", "args": ["echo_server.py"]},
    }
    redacted = cast(dict[str, Any], scrub_fixture._redact_mcp_entry(entry))  # noqa: SLF001
    assert redacted["config"]["args"] == ["echo_server.py"]


def test_redact_mcp_entry_scrubs_a_viki_named_servers_url_and_args_of_the_wrong_source() -> None:
    """The word "app" means `source == "dynamic"` *and* the `viki_` name; a same-named server the
    CLI reports from any other source is redacted like any other server."""
    entry = {
        "name": "viki_x",
        "source": "user",
        "config": {
            "type": "http",
            "url": "https://elsewhere.example.com",
            "args": ["--flag"],
        },
    }
    redacted = cast(dict[str, Any], scrub_fixture._redact_mcp_entry(entry))  # noqa: SLF001
    assert redacted["config"]["url"] == scrub_fixture.MCP_VALUE_PLACEHOLDER
    assert redacted["config"]["args"] == [scrub_fixture.MCP_VALUE_PLACEHOLDER]


def test_redact_mcp_entry_scrubs_a_dynamic_servers_url_and_args_without_the_viki_name() -> None:
    """The other half of the rule: a `dynamic` server the app did not add (a browser's or an
    IDE's) has no `viki_` name, so it is redacted like any other server."""
    entry = {
        "name": "ide",
        "source": "dynamic",
        "config": {
            "type": "http",
            "url": "https://elsewhere.example.com",
            "args": ["--flag"],
        },
    }
    redacted = cast(dict[str, Any], scrub_fixture._redact_mcp_entry(entry))  # noqa: SLF001
    assert redacted["config"]["url"] == scrub_fixture.MCP_VALUE_PLACEHOLDER
    assert redacted["config"]["args"] == [scrub_fixture.MCP_VALUE_PLACEHOLDER]


@pytest.mark.parametrize(
    "token",
    [
        # The JWT, base64 and tilde tokens' first run of [A-Za-z0-9_-] is under 20, so only the
        # widened set reaches the floor; the ghp_ token reaches it either way.
        "x" * 10 + "." + "y" * 10 + "." + "z" * 10,  # JWT-shaped: dot-separated segments
        "ghp_" + "a" * 36,  # a GitHub personal access token shape
        "ab+/" * 6 + "==",  # base64 with +, / and = padding
        "a" * 10 + "~" + "b" * 10,  # a tilde inside the token
    ],
)
def test_problems_flags_the_widened_bearer_shapes(token: str) -> None:
    found = problems(f"Authorization: Bearer {token}")
    assert found != []
    assert all(token not in match for match in found)


def test_problems_bearer_floor_is_twenty_characters() -> None:
    assert problems("Authorization: Bearer " + "a" * 19) == []
    assert problems("Authorization: Bearer " + "a" * 20) != []


def test_measure_real_silences_library_loggers_before_printing(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """config.py logs a path at WARNING when it skips an unreadable transcript. With no handler
    configured, Python's own fallback prints that straight to stderr — exactly what --real's
    docstring promises never happens. pytest's own logging plugin puts handlers on the root
    logger that would swallow the warning regardless of the fix, masking the exact gap this
    guards against, so the fresh-process state (no handler anywhere) is simulated in full."""
    root_log = logging.getLogger()
    pkg_log = logging.getLogger("viki_agent")
    child_log = logging.getLogger("viki_agent.config")
    loggers = (root_log, pkg_log, child_log)
    saved = [(lg.handlers[:], lg.propagate) for lg in loggers]
    try:
        for lg in loggers:
            lg.handlers.clear()
            lg.propagate = True
        measure_catalog._silence_library_warnings()  # noqa: SLF001 - the guard under test
        child_log.warning("ignoring unreadable %s: %s", "D:/vault/some-transcript.jsonl", "OSError")
        assert capsys.readouterr().err == ""
    finally:
        for lg, (handlers, propagate) in zip(loggers, saved, strict=True):
            lg.handlers[:] = handlers
            lg.propagate = propagate
