"""A card verdict must come from an independent, successful check, on the frozen claim."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from tests.messaging.test_card_claims import _FOLDER, _card_copy, _project
from tests.messaging.test_card_run_watch import drained, envelope
from tests.messaging.test_card_runs import _LATER, _NOW, _STAMP, _binding, _bot, _id
from tests.vaults.test_memory import _harness
from viki_agent.automation import card_body
from viki_agent.automation.card_body import parse_card_body
from viki_agent.messaging import card_claims, card_proof, card_runs
from viki_agent.messaging.bot_team import SEATS
from viki_agent.messaging.card_run_watch import STALL_S, CardRunWatch
from viki_agent.state import AppState, Prefs

REF = "kanban/card.md"
CARD = """---
status: review
---
## Request
Watch the line

## Done when
- [ ] One check
  run: test
- [ ] Two checks
  see: report.md

## Handoff
- 2026-11-28 · engineer · review · this card

## Check
1. PROVEN · ran test · passed
2. PROVEN · opened report · complete
Verdict: PROVEN
"""


@pytest.mark.parametrize(
    "pointer", ["run: test", "see: report.md", "shot: note.png", "src: https://example.test/result"]
)
def test_every_item_needs_typed_evidence(pointer: str) -> None:
    assert card_body.evidence_complete(CARD.replace("run: test", pointer))
    assert card_body.evidence_complete(CARD.replace("run: test", "- " + pointer))
    for missing in ("", "run:  ", "src: not a link", "checked", "<!-- see: claim -->"):
        assert not card_body.evidence_complete(CARD.replace("run: test", missing))
        assert not card_body.evidence_complete(CARD.replace("see: report.md", missing))


def test_protocol_three_verdict() -> None:
    assert parse_card_body(CARD).verdict == "PROVEN"


def test_check_refuses_the_builder_in_the_claim_transaction(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection(write=True) as db:
        builder = _bot(db)
        task, _ = card_claims.claim_task(
            db, bot_id=builder["bot_id"], session_id=_id(), ref=REF, now=_STAMP
        )
        assert card_runs.set_live(db, task, False, _STAMP)
        with pytest.raises(card_runs.CardRunError, match="self_check"):
            card_claims.claim_run(
                db,
                bot_id=builder["bot_id"],
                session_id=_id(),
                ref=REF,
                kind="check",
                review_key="a" * 64,
                now=_STAMP,
            )


@pytest.mark.parametrize("case", ["different_bot", "proven", "stale", "not_proven"])
def test_repair_belongs_to_the_latest_failed_check_and_its_author(
    tmp_path: Path, case: str
) -> None:
    harness = _harness(tmp_path, "ordinary")
    harness.write(REF, CARD.split("## Check")[0].encode())
    with harness.store._connection(write=True) as db:
        writer = _bot(db, workspace_id=harness.wid)
        verifier = _bot(db, workspace_id=harness.wid)
        task, _ = card_claims.claim_task(
            db,
            bot_id=writer["bot_id"],
            session_id=_id(),
            ref=REF,
            now=_STAMP,
            reader=harness.vault,
            require_predicate=True,
        )
        assert card_runs.set_live(db, task, False, _STAMP)
        check, _ = card_claims.claim_run(
            db,
            bot_id=verifier["bot_id"],
            session_id=_id(),
            ref=REF,
            now=_STAMP,
            review_key="f" * 64,
            kind="check",
            reader=harness.vault,
        )
        assert card_runs.set_live(db, check, False, _STAMP)
        card_proof.record(db, check, () if case == "proven" else ("no_evidence",), _STAMP)
        if case == "stale":
            later, _ = card_claims.claim_task(
                db,
                bot_id=writer["bot_id"],
                session_id=_id(),
                ref=REF,
                now=_STAMP,
                reader=harness.vault,
            )
            assert card_runs.set_live(db, later, False, _STAMP)

        def fix() -> tuple[str, bool]:
            return card_claims.claim_run(
                db,
                bot_id=(verifier if case == "different_bot" else writer)["bot_id"],
                session_id=_id(),
                ref=REF,
                now=_STAMP,
                review_key="f" * 64,
                kind="fix",
                reader=harness.vault,
            )

        if case == "not_proven":
            assert not fix()[1]
        else:
            with pytest.raises(card_runs.CardRunError, match="invalid_input"):
                fix()


def test_predicate_freezes_only_request_and_ordered_item_text() -> None:
    key = card_body.proof_key(CARD)
    wrapped = CARD.replace("One check", "One check\n  unless signed")
    assert card_body.proof_key(wrapped) != key
    assert card_body.proof_key(wrapped.replace("run: test", "shot: note.png")) == (
        card_body.proof_key(wrapped)
    )
    assert key and len(key) == 64
    assert (
        card_body.proof_key(CARD.replace("run: test", "see: report").replace("[ ]", "[X]")) == key
    )
    assert card_body.proof_key(CARD.replace("\n", "\r\n")) == key
    for word in ("Watch", "One", "Two"):
        assert card_body.proof_key(CARD.replace(word, "New")) != key
    assert card_body.proof_key("## Done when\n- [ ]  ") is None
    assert card_body.proof_key("## Done when\n- absent") is None
    assert card_body.proof_key("## Done when\n- [x] No request") is None


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("1. PROVEN", "2. PROVEN"),
        ("2. PROVEN", "1. PROVEN"),
        ("2. PROVEN", "2. NOT PROVEN (invented)"),
        ("ran test", ""),
        (" · passed", ""),
        ("Verdict: PROVEN", "Verdict: PASS"),
        ("Verdict: PROVEN", "Verdict: NOT PROVEN"),
        ("2. PROVEN · opened report · complete", ""),
        ("Verdict: PROVEN", "Verdict: PROVEN\nVerdict: PROVEN"),
        ("1. PROVEN", "1. NOT PROVEN (scope_miss)"),
    ],
)
def test_untrusted_check_requires_every_line_and_a_consistent_summary(old: str, new: str) -> None:
    assert card_body.proof_reasons(CARD.replace(old, new), 2) is None


def test_handoff_excludes_legacy_checker_and_takes_only_the_newest_owner_line() -> None:
    author = "- 2000-01-01 · writer · review · this card"
    body = f"## Handoff\n- 2000-01-02 · checker · done · this card\n{author}"
    assert card_body.handoff_key_text(body) == author
    assert card_body.newest_handoff(body) == ("verifier", "done")
    assert not card_body.owner_done(body)
    assert card_body.owner_done(body.replace("checker", "owner"))


_BAD = CARD.replace("2. PROVEN", "2. NOT PROVEN (check_failed)").replace(
    "Verdict: PROVEN", "Verdict: NOT PROVEN"
)


@pytest.mark.parametrize(
    ("case", "reason"),
    [
        ("ok", ""),
        ("code", ""),
        ("other_project", "head_changed"),
        ("missing_evidence", "no_evidence"),
        ("failed_tool", "other"),
        ("failed_turn", "other"),
        ("foreign_tool", "other"),
        ("old_file", "other"),
        ("prewritten", "other"),
        ("invalid", "other"),
        ("ticked", "other"),
        ("handoff", "other"),
        ("no_done", "other"),
        ("forged", "other"),
        ("unbound", "other"),
        ("moved", "head_changed"),
        ("failure", "check_failed"),
        ("reworded", "predicate_changed"),
        ("restart", "other"),
    ],
)
async def test_run_end_reads_its_own_proof_once(tmp_path: Path, case: str, reason: str) -> None:
    harness = _harness(tmp_path, "ordinary")
    original = CARD if case == "prewritten" else CARD.split("## Check")[0]
    if case == "missing_evidence":
        original = original.replace("see: report.md", "")
    code = case in ("code", "moved", "prewritten", "other_project")
    if code:
        original = original.replace("status:", "tags: [project/demo]\nstatus:")
    harness.write(REF, original.encode())
    store, vault, session = harness.store, harness.wid, _id()
    engineer = next(profile for seat, _, profile in SEATS if seat == "engineer")
    with store._connection(write=True) as db:
        author = _bot(db, workspace_id=vault, profile_id=engineer)
        verifier = _bot(db, workspace_id=vault)
        task, _ = card_claims.claim_task(
            db,
            bot_id=author["bot_id"],
            session_id=_id(),
            ref=REF,
            now=_STAMP,
            reader=harness.vault,
            require_predicate=True,
        )
        assert card_runs.set_live(db, task, False, _STAMP)
        if code:
            _project(db)
            db.execute("INSERT INTO projects VALUES (?,?,?)", (_FOLDER, "demo", _STAMP))
            _card_copy(db, author)
        check, _ = card_claims.claim_run(
            db,
            bot_id=verifier["bot_id"],
            session_id=session,
            ref=REF,
            kind="check",
            review_key="a" * 64,
            now=_STAMP,
            reader=harness.vault,
        )
        _binding(db, verifier, session_id=session)
        if case != "unbound":
            db.execute("INSERT INTO session_bot_memory VALUES (?,?)", (session, verifier["bot_id"]))
        if code:
            db.execute(
                "UPDATE card_runs SET check_worktree_id=(SELECT worktree_id FROM worktree_cards), "
                "head_oid=?,base_oid=?,landing_project=? WHERE run_id=?",
                ("a" * 40, "b" * 40, _FOLDER, check),
            )
    source = {
        "invalid": CARD.replace("2. PROVEN", "1. PROVEN"),
        "failure": _BAD,
        "missing_evidence": CARD.replace("see: report.md", ""),
        "reworded": CARD.replace("One check", "Changed"),
    }.get(case, CARD)
    if code:
        tag = "other" if case == "other_project" else "demo"
        source = source.replace("status:", f"tags: [project/{tag}]\nstatus:")
    elif case not in ("failure", "no_done"):
        source = source.replace("status: review", "status: done").replace(
            "## Handoff", "## Handoff\n- 2026-11-29 · verifier · done · this card · proven"
        )
    if case == "prewritten":
        source += "\n"
    if case == "ticked":
        source = source.replace("[ ]", "[x]")
    if case == "handoff":
        source = source.replace(" · proven", " · approved")
    if case == "forged":
        source = source.replace(" · engineer", " · owner")
    harness.write(REF, source.encode())
    modified = _NOW.timestamp() + (-10 if case == "old_file" else 1)
    os.utime(harness.root / REF, (modified, modified))
    watch = CardRunWatch(
        store,
        notify=lambda _w: None,
        now=lambda: _LATER,
        reader=harness.vault,
        check_head=lambda _w, _r: ("c" if case == "moved" else "a") * 40,
    )
    if case == "restart":
        await watch.reconcile()
    else:
        watch.track(session, run_id=check, workspace_id=vault, kind="check")
        watch.observe(session, envelope("turn.started"))
        watch.observe(session, envelope("tool.started", block_id="x"))
        watch.observe(
            session,
            envelope(
                "tool.done",
                block_id="foreign" if case == "foreign_tool" else "x",
                is_error=case == "failed_tool",
            ),
        )
        watch.observe(
            session, envelope("turn.done", status="error" if case == "failed_turn" else "success")
        )
        await drained(watch)
    await watch.close()

    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as db:
        [wire] = card_runs.rows_for_bot(db, verifier["bot_id"])
        assert wire["state"] == "ended" and wire["run_id"] == check
        assert wire["verdict"] == ("NOT PROVEN" if reason else "PROVEN")
        assert wire["reasons"] == ([reason] if reason else [])
        assert wire["proof_key"] == card_body.proof_key(CARD)
        # Removing the Verifier's closing line or changing the underlying inputs
        # must invalidate the claim everywhere, including the decision summary.
        assert not card_proof.proven(db, vault, REF, CARD)
        if case == "ok":
            assert wire["check_context"] == card_body.check_context(CARD)
            assert not card_runs.set_live(db, check, True, _LATER)
            [kept] = card_runs.rows_for_bot(db, verifier["bot_id"])
            assert kept["state"] == "ended" and kept["verdict"] == "PROVEN"
            assert card_proof.proven(db, vault, REF, source)
            assert card_proof.verdict_for(db, vault, REF, source) == "PROVEN"
            assert card_runs.set_live(db, task, True, _LATER)
            assert not card_proof.proven(db, vault, REF, source)
            [current] = card_runs.kanban_runs(db, vault, (REF,))
            assert current["run"]["state"] == "live" and current["run"]["kind"] == "task"
            assert card_runs.set_live(db, task, False, _LATER)
            assert card_proof.proven(db, vault, REF, source)
            for old, new in (
                ("status: done", "status: done\ntags: [project/new]"),
                ("Watch", "Edit"),
                ("report.md", "another.md"),
                ("this card", "new output"),
                ("[ ]", "[x]"),
            ):
                changed = source.replace(old, new)
                assert not card_proof.proven(db, vault, REF, changed)
                assert card_proof.verdict_for(db, vault, REF, changed) is None
        if case == "code":
            assert card_proof.verdict_for(db, vault, REF, source) == "PROVEN"
            assert card_proof.verdict_for(db, vault, REF, source.replace("demo", "new")) is None
            db.execute("UPDATE projects SET slug='new' WHERE workspace_id=?", (_FOLDER,))
            assert card_proof.verdict_for(db, vault, REF, source) is None
            db.execute("DELETE FROM projects WHERE workspace_id=?", (_FOLDER,))
            db.execute("INSERT INTO projects VALUES (?,?,?)", (_id(), "demo", _STAMP))
            assert card_proof.verdict_for(db, vault, REF, source) is None
            [recent] = card_runs.rows_for_bot(db, verifier["bot_id"])
            [kanban] = card_runs.kanban_runs(db, vault, (REF,))
            for view in (recent, kanban["run"]):
                assert view["proof_key"] and "check_context" not in view
            assert not card_proof.proven(db, vault, REF, source)
        if not reason:
            assert card_proof.send_back(db, check, "check_failed", _LATER)
        assert not card_proof.send_back(db, check, "check_failed", _LATER)
        db.execute("DELETE FROM card_runs")
        assert card_proof.reason_counts(db, vault, _STAMP) == [
            {"seat": "engineer", "project": "", "count": 1, "reason": reason or "check_failed"}
        ]
        assert card_proof.reason_counts(db, _id(), _STAMP) == []


async def test_only_silent_unfinished_turns_stall(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    now = 0
    watch = CardRunWatch(store, notify=lambda _wid: None, now=lambda: _STAMP, monotonic=lambda: now)
    watch.track("chat", run_id=_id(), workspace_id=_id(), kind="task")
    watch.observe("chat", envelope("turn.started"))
    assert watch.retained("chat")
    assert not watch.retained("other")
    for kind, fields, end, clear in [
        ("tool.started", {"block_id": "a"}, "tool.done", {"block_id": "a", "is_error": False}),
        ("permission.requested", {"tool_use_id": "x"}, "request.answered", {"tool_use_id": "x"}),
        ("background.changed", {"agents": 1}, "background.changed", {"agents": 0}),
        ("background.changed", {"agents": 0, "shells": [{}]}, "background.changed", {"agents": 0}),
    ]:
        watch.observe("chat", envelope(kind, **fields))
        now += STALL_S
        assert not watch.stalled()
        watch.observe("chat", envelope(end, **clear))
        assert not watch.stalled()
    now += STALL_S
    assert watch.stalled() == ["chat"]
    watch.observe("chat", envelope("message.delta"))
    assert not watch.stalled()
    await watch.close()
    assert not watch.retained("chat")


def test_a_retry_cannot_rewrite_the_first_claim_or_start_without_items(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    with harness.store._connection(write=True) as db:
        bot = _bot(db, workspace_id=harness.wid)

        def claim() -> str:
            return card_claims.claim_task(
                db,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=REF,
                reader=harness.vault,
                require_predicate=True,
                now=_STAMP,
            )[0]

        harness.write(REF, b"## Request\nShip\n")
        with pytest.raises(card_runs.CardRunError, match="no_predicate"):
            claim()
        harness.write(REF, CARD.encode())
        assert card_runs.set_live(db, claim(), False, _STAMP)
        harness.write(REF, CARD.replace("One check", "Changed").encode())
        with pytest.raises(card_runs.CardRunError, match="predicate_changed"):
            claim()
        assert db.execute("SELECT count(*) FROM card_runs").fetchone()[0] == 1


def test_prune_preserves_latest_proof_fix_cap_and_daily_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.messaging.test_card_runs import _seed

    store = AppState(tmp_path / "state.json", Prefs()).store
    monkeypatch.setattr(card_runs, "MAX_CARD_RUNS", 1)
    wid = _id()
    with store._connection(write=True) as db:
        rows = [
            ("check", "a" * 64, None, "b" * 64),
            ("fix", "a" * 64, None, "b" * 64),
            ("check", "c" * 64, None, "b" * 64),
            ("task", None, "ops", None),
            ("routine", None, None, None),
            ("routine", None, None, None),
        ]
        for second, (kind, review_key, auto, proof) in enumerate(rows):
            _seed(
                db,
                workspace_id=wid,
                kind=kind,
                review_key=review_key,
                auto_kind=auto,
                proof_key=proof,
                state="ended",
                started_at=f"2026-11-01T00:00:0{second}.000Z",
                ended_at=_LATER,
            )
        card_runs.prune(db, wid)
        assert [
            tuple(row) for row in db.execute("SELECT kind,review_key FROM card_runs ORDER BY rowid")
        ] == [("fix", "a" * 64), ("check", "c" * 64), ("task", None), ("routine", None)]


async def test_interrupted_review_is_not_a_failure_and_can_be_reclaimed(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    harness.write(REF, CARD.split("## Check")[0].encode())
    watch = CardRunWatch(harness.store, notify=lambda _wid: None, now=lambda: _LATER)
    with harness.store._connection(write=True) as db:
        writer = _bot(db, workspace_id=harness.wid)
        verifier = _bot(db, workspace_id=harness.wid)
        task, _ = card_claims.claim_task(
            db,
            bot_id=writer["bot_id"],
            session_id=_id(),
            ref=REF,
            now=_STAMP,
            reader=harness.vault,
            require_predicate=True,
        )
        assert card_runs.set_live(db, task, False, _STAMP)
    for kind, bot in [("check", verifier), ("fix", writer)]:

        def claim(connection, bot=bot, kind=kind):
            claimed, replay = card_claims.claim_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref=REF,
                now=_STAMP,
                review_key="c" * 64,
                kind="check" if kind == "check" else "fix",
                reader=harness.vault,
            )
            assert not replay
            connection.execute("UPDATE card_runs SET auto_kind=? WHERE run_id=?", (kind, claimed))
            return claimed

        with harness.store._connection(write=True) as db:
            interrupted = claim(db)
        await watch.reconcile()
        with harness.store._connection(write=True) as db:
            assert tuple(
                db.execute(
                    "SELECT state,interrupted,verdict FROM card_runs WHERE run_id=?", (interrupted,)
                ).fetchone()
            ) == ("ended", 1, None)
            assert not card_runs.set_live(db, interrupted, True, _LATER)
            fresh = claim(db)
            assert fresh != interrupted
            assert card_runs.set_live(db, fresh, False, _LATER)
            if kind == "check":
                assert not db.execute("SELECT * FROM card_send_backs").fetchall()
                card_proof.record(db, fresh, ("other",), _LATER)
            else:
                [row] = card_runs.rows_for_bot(db, writer["bot_id"])
                assert row["fixes"] == 1
    await watch.close()


def test_older_hold_survives_the_recent_bot_list_limit(tmp_path: Path) -> None:
    from tests.messaging.test_card_runs import _seed
    from viki_agent.automation.kanban import card_key

    store = AppState(tmp_path / "state.json", Prefs()).store
    vault = _id()
    refs = tuple(f"kanban/{n}.md" for n in range(17))
    with store._connection(write=True) as db:
        verifier = _bot(db, workspace_id=vault)
        for n, ref in enumerate(refs):
            _seed(
                db,
                workspace_id=vault,
                bot_id=verifier["bot_id"],
                ref=ref,
                card_key=card_key(vault, ref),
                kind="check",
                review_key="a" * 64,
                landing="merged" if n else "dependency",
                landing_at=_LATER,
                verdict="PROVEN",
                proof_key="b" * 64,
                head_oid="a" * 40,
                landing_pr=n or None,
                state="ended",
                started_at=_LATER if n else _STAMP,
                ended_at=_LATER,
            )
        recent = card_runs.rows_for_bot(db, verifier["bot_id"])
        assert len(recent) == 16 and all(row["ref"] != refs[0] for row in recent)
        runs = card_runs.kanban_runs(db, vault, refs)
        assert len(runs) == 17
        entry = next(row["run"] for row in runs if row["run"]["ref"] == refs[0])
        assert entry["landing"] == "dependency" and entry["landing_at"] == _LATER
        assert entry["run_id"] and entry["head_oid"] == "a" * 40
        assert card_runs.kanban_runs(db, _id(), refs) == []
        # A later discussion is not a new assignment and must not hide the hold.
        author = _bot(db, workspace_id=vault)
        helper = _bot(db, workspace_id=vault)
        _seed(
            db,
            workspace_id=vault,
            bot_id=author["bot_id"],
            ref=refs[0],
            card_key=card_key(vault, refs[0]),
            kind="routine",
            state="ended",
            ended_at=_LATER,
        )
        [item] = card_runs.kanban_runs(db, vault, (refs[0],))
        assert item["run"] == entry
        assert card_proof.send_back(db, entry["run_id"], "check_failed", _LATER)
        for bot, job in ((author, "retry"), (helper, "ops")):
            _seed(
                db,
                workspace_id=vault,
                bot_id=bot["bot_id"],
                ref=refs[1],
                card_key=card_key(vault, refs[1]),
                kind="task",
                state="ended",
                auto_kind=job,
                ended_at=_LATER,
            )
        [delivery] = card_runs.kanban_runs(db, vault, (refs[1],))
        assert delivery["run"]["auto_kind"] == "ops"
        assert delivery["worker"]["bot_id"] == author["bot_id"]
        assert delivery["worker"]["run"]["auto_kind"] == "retry"


@pytest.mark.parametrize("kind", ["routine", "thread", "interrupted_task"])
def test_preassigned_worker_keeps_the_predicate_and_cannot_self_check(
    tmp_path: Path, kind: str
) -> None:
    from tests.messaging.test_card_runs import _thread_session

    harness = _harness(tmp_path, "ordinary")
    source = CARD.split("## Check")[0].replace(
        "status: review", "status: todo\ntags: [owner/engineer]"
    )
    harness.write(REF, source.encode())
    with harness.store._connection(write=True) as db:
        profile = next(key for seat, _, key in SEATS if seat == "engineer")
        worker = _bot(db, workspace_id=harness.wid, profile_id=profile)
        verifier = _bot(db, workspace_id=harness.wid)
        if kind == "interrupted_task":
            run, _ = card_claims.claim_task(
                db,
                bot_id=worker["bot_id"],
                session_id=_id(),
                ref=REF,
                now=_STAMP,
                reader=harness.vault,
                require_predicate=True,
            )
            db.execute("UPDATE card_runs SET interrupted=1 WHERE run_id=?", (run,))
            assert card_runs.end_live(db, _LATER)
        elif kind == "thread":
            thread, session = _thread_session(db, worker)
            run, _ = card_runs.bind_run(
                db,
                bot_id=worker["bot_id"],
                session_id=session,
                ref=REF,
                kind="thread",
                thread_id=thread,
                now=_STAMP,
                reader=harness.vault,
                seat="engineer",
            )
        else:
            run = card_runs.bind_routine(
                db,
                session_id=_id(),
                workspace_id=harness.wid,
                profile_id=worker["profile_id"],
                ref=REF,
                now=_STAMP,
                reader=harness.vault,
            )
        if kind != "interrupted_task":
            assert run and card_runs.set_live(db, run, False, _STAMP)
        with pytest.raises(card_runs.CardRunError, match="self_check"):
            card_claims.claim_run(
                db,
                bot_id=worker["bot_id"],
                session_id=_id(),
                ref=REF,
                kind="check",
                review_key="a" * 64,
                now=_LATER,
                reader=harness.vault,
            )
        check, _ = card_claims.claim_run(
            db,
            bot_id=verifier["bot_id"],
            session_id=_id(),
            ref=REF,
            kind="check",
            review_key="a" * 64,
            now=_LATER,
            reader=harness.vault,
        )
        assert db.execute("SELECT proof_key FROM card_runs WHERE run_id=?", (check,)).fetchone()[
            0
        ] == card_body.proof_key(CARD)
        assert card_runs.set_live(db, check, False, _LATER)
        card_proof.record(db, check, ("check_failed",), _LATER)
        assert card_proof.reason_counts(db, harness.wid, _STAMP) == [
            {"seat": "engineer", "project": "", "reason": "check_failed", "count": 1}
        ]
        assert card_claims.claim_run(
            db,
            bot_id=worker["bot_id"],
            session_id=_id(),
            ref=REF,
            kind="fix",
            review_key="a" * 64,
            now=_LATER,
            reader=harness.vault,
        )[0]
