"""The starts VIKI makes on its own read their item again just before they start: an item the
user closed or deferred (Not useful, Mute, Later) after the cycle committed it, while the cycle
still asked the model about later items, starts no mission, no saved check and no inbox run, and a
deferred one is not remembered as tried; a kind muted or deferred on one item holds the others too.
A model request made after the user changed what may be sent, turned Decision off or removed the key
is not sent. A project overview held by another program for a check asks nothing and starts nothing
again. And an inbox capture dated at the calendar's edge stops no
cycle's detection.

The saved plan test uses the saved actions rig to follow the same item into the next day."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Mapping
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, cast

import pytest

from tests.decision_loop import test_engine_saved as saved
from tests.decision_loop.fakes import (
    WALL,
    FakeCheckHost,
    FakeClock,
    FakeHost,
    FakeInboxHost,
    FakeModel,
    settings_values,
)
from tests.decision_loop.test_detectors import FakeDecisions, workspaces
from tests.decision_loop.test_detectors import settings as detect_settings
from tests.decision_loop.test_detectors import write as write_note
from viki_agent.automation.brief import InboxFacts, TaskFacts, TaskItem, VaultFacts
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import detectors
from viki_agent.decision_loop.agenda import DecisionAgenda
from viki_agent.decision_loop.contracts import (
    LATER,
    Answer,
    CheckFolder,
    CheckLook,
    ChoiceAnswer,
    DecisionSettings,
    ItemRecord,
    MissionRecord,
    ModelReply,
    ModelRequest,
    NoulAnswer,
    PageFacts,
    ScoreAnswer,
    canonical_json,
    item_key,
    parse_settings,
)
from viki_agent.decision_loop.detectors import Observation, detect, gather
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.decision_loop.key_store import DecisionKeyStore
from viki_agent.decision_loop.missions import MissionError, MissionService
from viki_agent.decision_loop.presence import PresenceTracker
from viki_agent.decision_loop.store import DecisionLoopStore
from viki_agent.events import TurnDone, Usage
from viki_agent.state import AppState, Prefs
from viki_agent.vaults.decisions import DecisionService
from viki_agent.vaults.vault import (
    DEADLINE_SECONDS,
    Note,
    ScanResult,
    VaultError,
    VaultService,
)
from viki_agent.workspaces import WorkspaceService

JST = timezone(timedelta(hours=9))
NEW_YORK = timezone(timedelta(hours=-5))
TODAY = date(2026, 10, 21)  # WALL is 18:00 on the 21st in JST
SCOPE = "00000000-0000-4000-8000-0000000000a1"
KEY = "ts-test-key-5d1e8a2f"
TASKS = "10-projects/plan/tasks.md"
HANG_GUARD_S = 30.0  # bounds a wait that settles in milliseconds; it never fires in a healthy run
LOW_USE: Mapping[str, object] = {"status": "allowed", "utilization": 0.1}

STRONG: Mapping[str, Answer] = {
    "goal_link": NoulAnswer(0.95),
    "owner_only": NoulAnswer(0.9),
    "news": NoulAnswer(0.9),
    "actionable": NoulAnswer(0.9),
    "same_as_muted": NoulAnswer(0.0),
    "fits_now": NoulAnswer(0.9),
    "sensitive": NoulAnswer(0.0),
    "importance": ScoreAnswer(3.0, 0.9, {3: 0.9, 2: 0.1}),
    "kind": ChoiceAnswer("ask", 0.9, {"ask": 0.9, "inform": 0.1}),
    "work": ChoiceAnswer("none", 0.9, {"none": 0.9, "prepare": 0.1}),
}
PREPARE: Mapping[str, Answer] = {
    **STRONG,
    "work": ChoiceAnswer("prepare", 0.8, {"prepare": 0.8, "none": 0.2}),
}

GARDEN_APP = "00000000-0000-4000-8000-0000000000f1"
HEAD_A = "a" * 40
GARDEN_CHECKS = ("00000000-0000-4000-8000-0000000000f3", "00000000-0000-4000-8000-0000000000f4")
WAITING = CheckFolder(GARDEN_APP, "garden-app", HEAD_A, "waiting", GARDEN_CHECKS)
CHECKS = item_key("commit_checks", GARDEN_APP, HEAD_A)
LISTED = tuple(
    (f"00-inbox/capture-{n}.md", stamp(WALL - timedelta(hours=1, minutes=n))) for n in range(4)
)
TRIAGE = item_key("inbox_triage", SCOPE, canonical_json([[ref, at] for ref, at in LISTED]))


class Clock(FakeClock):
    """`FakeClock` that marks each wait it starts, so a test can wait for the engine."""

    def __init__(self, changed: asyncio.Event) -> None:
        super().__init__()
        self.changed = changed

    async def wait(self, event: asyncio.Event, seconds: float) -> None:
        self.changed.set()
        await super().wait(event, seconds)


class Model(FakeModel):
    """`FakeModel` that marks each ask it starts. From the `hold_at`-th ask on, asks wait on
    `held`."""

    def __init__(self, changed: asyncio.Event) -> None:
        super().__init__()
        self.changed = changed
        self.hold_at: int | None = None
        self.held = asyncio.Event()

    async def ask(self, request: ModelRequest, *, key: str) -> ModelReply:
        self.changed.set()
        if self.hold_at is not None:
            self.gate = self.held if len(self.requests) + 1 >= self.hold_at else None
        return await super().ask(request, key=key)


class Rig:
    """An engine over a real store, the real cycle and detectors, and fakes for the rest."""

    def __init__(self, tmp_path: Path) -> None:
        self.changed = asyncio.Event()
        self.clock = Clock(self.changed)
        self.state = AppState(tmp_path / "state.json", Prefs()).store
        self.store = DecisionLoopStore(self.state)
        self.agenda = DecisionAgenda(self.state)
        self.keys = DecisionKeyStore(self.state, now=self.clock.wall)
        self.model = Model(self.changed)
        self.host = FakeHost()
        self.values = settings_values(**{"decision.enabled": True})
        self.missions = MissionService(self.state, self.host, self.settings, wall=self.clock.wall)
        self.presence = PresenceTracker(monotonic=self.clock.monotonic)
        self.observation = observation()
        self.checks: FakeCheckHost | None = None
        self.inbox: FakeInboxHost | None = None
        self.engine = self.build()

    def build(self) -> DecisionLoopEngine:
        return DecisionLoopEngine(
            self.store,
            self.agenda,
            self.keys,
            self.model,
            self.missions,
            self.presence,
            self.settings,
            self.gather,
            detectors.detect,
            clock=self.clock,
            attended=lambda: True,
            zone=JST,
            plan_reading=lambda *_: LOW_USE,
            checks=self.checks,
            inbox=self.inbox,
        )

    def settings(self) -> DecisionSettings:
        return parse_settings(self.values)

    def gather(self, page: PageFacts | None, today: date, kanban: bool = False) -> Observation:
        return self.observation if kanban else replace(self.observation, kanban=None)

    async def until(self, ready: Callable[[], object]) -> None:
        async with asyncio.timeout(HANG_GUARD_S):
            while not ready():
                self.changed.clear()
                await self.changed.wait()


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[Rig]:
    rig = Rig(tmp_path)
    yield rig
    await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


def task(text: str) -> TaskItem:
    return TaskItem(ref=TASKS, line=1, text=text, due=TODAY, tags=())


def observation(*items: TaskItem) -> Observation:
    """The active vault workspace with these tasks due today."""
    task_facts = TaskFacts(
        overdue=0,
        today=len(items),
        soon=0,
        items=items,
        files=1,
        files_key="tasks",
        partial=False,
        ticked=(),
    )
    inbox = InboxFacts(count=0, oldest=None, checked=0, undated=0, partial=False, items=())
    return Observation(SCOPE, "vault", VaultFacts(inbox, task_facts), (), (), None, ())


def key_of(text: str, due: date = TODAY) -> str:
    return item_key("tasks_due", TASKS, f"{due.isoformat()} {text}")


def titles(model: FakeModel) -> list[str]:
    found: list[str] = []
    for request in model.requests:
        candidate = request.state.get("candidate")
        assert isinstance(candidate, dict)
        found.append(candidate["title"])
    return found


def close(rig: Rig, key: str, how: str) -> None:
    """What the service leaves of the item once the user presses `how` on it: Not useful or Mute
    dismiss it, Later keeps it open timed at now + `LATER`."""
    if how == "later":
        rig.agenda.set_state(SCOPE, key, "open", WALL, defer_until=WALL + LATER)
    else:
        rig.agenda.set_state(SCOPE, key, "dismissed", WALL)


def close_before_start(rig: Rig, monkeypatch: pytest.MonkeyPatch, key: str, how: str) -> None:
    """The user presses `how` on the item once the cycle committed it, just before the start's
    own item read."""
    real = rig.engine._waits

    async def waits(scope: str, item: str) -> bool:
        if item == key:
            close(rig, key, how)
        return await real(scope, item)

    monkeypatch.setattr(rig.engine, "_waits", waits)


async def ask_of(rig: Rig, title: str) -> None:
    """Let each held ask through until one about `title` is held."""
    while True:
        await rig.until(lambda: rig.model.in_flight == 1)
        if titles(rig.model)[-1] == title:
            return
        asked = len(rig.model.requests)
        release, rig.model.held = rig.model.held, asyncio.Event()
        release.set()
        await rig.until(lambda: len(rig.model.requests) > asked)  # noqa: B023


@pytest.mark.parametrize("how", ["wrong", "later"])
async def test_an_item_closed_mid_cycle_gets_no_chat_from_that_cycle(rig: Rig, how: str) -> None:
    """Task a is committed and listed while the cycle still asks the model about Task b; the user
    presses Not useful (or Later) on it then. The cycle starts no chat for Task a, and a Later is
    not remembered as tried, so the item starts once it is due again."""
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    rig.values["decision.grant.prepare"] = "allowed"
    rig.observation = observation(task("Task a"), task("Task b"))
    rig.model.hold_at = 1  # every ask waits until the test lets it through
    recheck = asyncio.ensure_future(rig.engine.recheck())

    await ask_of(rig, "Task b")
    listed = rig.agenda.item(SCOPE, key_of("Task a"))
    assert listed is not None and (listed.state, listed.timing) == ("open", "now")
    close(rig, key_of("Task a"), how)

    rig.model.held.set()
    await asyncio.wait_for(recheck, HANG_GUARD_S)

    after = rig.agenda.item(SCOPE, key_of("Task a"))
    assert after is not None and after.state == ("open" if how == "later" else "dismissed")
    assert key_of("Task a") not in [mission.item_key for mission in rig.missions.running()]
    assert (SCOPE, key_of("Task a")) not in rig.engine._attempts


def press(rig: Rig, key: str, value: str) -> None:
    """The user presses Stop these ("mute") or Not now ("later") on the item: the label with its
    preference, then the item's state, as the service writes them."""
    found = rig.agenda.item(SCOPE, key)
    assert found is not None
    rig.store.feedback(
        SCOPE,
        episode_id=found.episode_id,
        value=value,
        reason=None,
        source="launcher",
        now=rig.clock.wall(),
    )
    close(rig, key, value)


@pytest.mark.parametrize("value", ["mute", "later"])
async def test_a_kind_stopped_mid_cycle_holds_the_chat_of_another_item(
    rig: Rig, value: str
) -> None:
    """Tasks a and b are committed while the cycle still asks about Task c; the user presses Stop
    these (or Not now) on Task a. The kind holds, so no chat starts for Task b or c either."""
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    rig.observation = observation(task("Task a"), task("Task b"), task("Task c"))
    rig.model.hold_at = 1
    recheck = asyncio.ensure_future(rig.engine.recheck())
    await ask_of(rig, "Task c")
    press(rig, key_of("Task a"), value)
    rig.model.hold_at = None
    rig.model.held.set()
    await asyncio.wait_for(recheck, HANG_GUARD_S)
    assert rig.missions.running() == []


@pytest.mark.parametrize("held", ["Task a", "Task b"], ids=["before-its-ask", "during-its-ask"])
@pytest.mark.parametrize("value", ["mute", "later"])
async def test_a_press_while_a_check_runs_outlasts_the_items_commit(
    rig: Rig, value: str, held: str
) -> None:
    """Task b is listed from an earlier check. The user presses Stop these or Not now on it while
    the next check asks about Task a, or about Task b itself: the check does not write its own
    timing over the press, and it sends no request about a kind stopped before it."""
    rig.observation = observation(task("Task b"))
    await rig.engine.recheck()  # no key yet: listed by the rules
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    rig.observation = observation(task("Task a"), task("Task b"))
    rig.model.hold_at = 1
    recheck = asyncio.ensure_future(rig.engine.recheck())
    await ask_of(rig, held)
    press(rig, key_of("Task b"), value)
    rig.model.hold_at = None
    rig.model.held.set()
    await asyncio.wait_for(recheck, HANG_GUARD_S)
    found = rig.agenda.item(SCOPE, key_of("Task b"))
    assert found is not None
    if value == "later":
        assert (found.state, found.timing) == ("open", "at")
        assert found.defer_until == stamp(WALL + LATER)
    else:
        assert (found.state, found.level) == ("dismissed", "silent")
        assert ("Task b" in titles(rig.model)) == (held == "Task b")
    assert rig.missions.running() == []


class BusyReader(VaultService):
    """A vault whose notes in `busy` another program holds open for writing, and that cannot
    be listed while `lost`."""

    def __init__(self, owner: WorkspaceService) -> None:
        super().__init__(owner)
        self.busy: set[str] = set()
        self.refusal = "target_busy"
        self.lost = False

    def read(self, workspace_id: str, ref: str) -> Note:
        if ref in self.busy:
            raise VaultError(self.refusal)
        return super().read(workspace_id, ref)

    def scan(self, workspace_id: str, *, deadline: float = DEADLINE_SECONDS) -> ScanResult:
        if self.lost:
            raise VaultError("root_unavailable")
        return super().scan(workspace_id, deadline=deadline)


ALPHA, BETA = "10-projects/alpha/alpha.md", "10-projects/beta/beta.md"


def two_projects(rig: Rig, tmp_path: Path) -> tuple[Path, BusyReader]:
    """The rig over a real vault of two active projects and a task due today."""
    vault = tmp_path / "vault"
    for ref, title in ((ALPHA, "Alpha launch"), (BETA, "Beta research")):
        write_note(vault / ref, f"---\ntype: project\nstatus: active\n---\n# {title}\n")
    write_note(vault / TASKS, f"- [ ] Pay the invoice \U0001f4c5 {TODAY.isoformat()}\n")
    owner = workspaces(vault)
    reader = BusyReader(owner)
    decisions = cast(DecisionService, FakeDecisions())

    def real(page: PageFacts | None, today: date, kanban: bool = False) -> Observation:
        return replace(gather(owner, reader, decisions, page, today, kanban), scope=SCOPE)

    rig.gather = real
    rig.engine = rig.build()
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    return vault, reader


async def plan_ended(rig: Rig) -> int:
    """Run the check that starts the task's chat, end that chat, and let its report settle;
    answer how many requests that took."""
    await rig.engine.recheck()
    (mission,) = rig.missions.running()
    rig.host.actors[mission.session_id].emit(TurnDone(status="success", usage=Usage()))
    await rig.engine.recheck()
    await rig.engine.recheck()
    return len(rig.model.requests)


@pytest.mark.parametrize("why", ["busy", "lost"])
async def test_a_project_unread_for_one_check_asks_and_starts_nothing_again(
    rig: Rig, tmp_path: Path, why: str
) -> None:
    """While another program holds an overview open, or the vault cannot be listed, the
    check keeps the goals the last one read, so the task keeps its state."""
    _vault, reader = two_projects(rig, tmp_path)
    asked = await plan_ended(rig)
    if why == "busy":
        reader.busy = {ALPHA}
    else:
        reader.lost = True
    await rig.engine.recheck()
    reader.busy, reader.lost = set(), False
    await rig.engine.recheck()
    assert len(rig.model.requests) == asked
    assert len([call for call in rig.host.calls if call[0] == "create"]) == 1


@pytest.mark.parametrize("why", ["done", "gone", "private"])
async def test_a_project_that_is_no_goal_any_more_leaves_the_request(
    rig: Rig, tmp_path: Path, why: str
) -> None:
    """An overview that is no longer active, is gone, or may no longer be read is not kept."""
    vault, reader = two_projects(rig, tmp_path)
    asked = await plan_ended(rig)
    if why == "done":
        write_note(vault / ALPHA, "---\ntype: project\nstatus: done\n---\n# Alpha launch\n")
    elif why == "gone":
        (vault / ALPHA).unlink()
    else:
        reader.busy, reader.refusal = {ALPHA}, "private_path"
    rig.clock.advance(60)
    await rig.engine.recheck()
    assert len(rig.model.requests) > asked
    owner_part = rig.model.requests[-1].state["owner"]
    assert isinstance(owner_part, dict) and owner_part["goals"] == ["Beta research"]


# ---- the settings and the key are read again before each request ---------------------------------


CHANGES: Mapping[str, Mapping[str, object]] = {
    "never-send": {"decision.never_send": ["10-projects/plan/"]},
    "level": {"decision.send_level": "titles"},
    "decisions-off": {"decision.watch.decisions": False},
    "off": {"decision.enabled": False},
    "paused": {"decision.paused_until": stamp(WALL + timedelta(hours=1))},
    "cap": {"decision.daily_cap_usd": 0.1},
    "key-removed": {},
    "key-replaced": {},
}


def change(rig: Rig, name: str) -> None:
    rig.values.update(CHANGES[name])
    if name == "key-removed":
        rig.keys.remove()
    elif name == "key-replaced":
        rig.keys.save(f"{KEY}-new")


@pytest.mark.parametrize("name", list(CHANGES))
async def test_a_change_saved_during_a_check_holds_its_next_requests(rig: Rig, name: str) -> None:
    """The user changes what may be sent, or stops the spending, while Task a's request is on its
    way. Neither its shadow request nor Task b's is sent, and once the change is undone the next
    check asks Task b."""
    rig.keys.save(KEY)
    rig.values["decision.shadow"] = "latest"
    rig.model.answers = {**STRONG, "importance": ScoreAnswer(0.0, 0.9, {0: 1.0})}
    before = dict(rig.values)
    if name == "cap":
        rig.store.add_spend(SCOPE, TODAY.isoformat(), 150_000, WALL)
    rig.observation = observation(task("Task a"), task("Task b"))
    rig.model.hold_at = 1
    recheck = asyncio.ensure_future(rig.engine.recheck())
    await rig.until(lambda: rig.model.in_flight == 1)
    change(rig, name)
    rig.model.hold_at = None
    rig.model.held.set()
    await asyncio.wait_for(recheck, HANG_GUARD_S)
    assert titles(rig.model) == ["Task a"]

    rig.values.clear()
    rig.values.update(before)
    rig.keys.save(KEY)
    await rig.engine.recheck()
    assert "Task b" in titles(rig.model)


async def test_a_change_saved_while_a_request_waits_for_its_slot_holds_it(rig: Rig) -> None:
    """Two key tests hold every slot, so Task a's request waits; the user adds its folder to Never
    send meanwhile. The request that gets the next free slot is not sent."""
    rig.keys.save(KEY)
    rig.observation = observation(task("Task a"))
    rig.model.hold_at = 1
    tests = [asyncio.ensure_future(rig.engine.test_key()) for _ in range(2)]
    await rig.until(lambda: rig.model.in_flight == 2)
    rig.engine.start()
    await rig.until(lambda: rig.clock.pending == 1)  # the request, waiting for a slot
    change(rig, "never-send")
    rig.model.held.set()
    for test in tests:
        await asyncio.wait_for(test, HANG_GUARD_S)
    await rig.until(lambda: rig.agenda.item(SCOPE, key_of("Task a")) is not None)
    await rig.engine.stop()
    assert "Task a" not in titles(rig.model)


saved_rig = saved.rig
install = saved.install


async def test_a_saved_plan_refused_at_the_daily_limit_starts_the_next_day(
    saved_rig: saved.SavedRig, install: Callable[..., None], monkeypatch: pytest.MonkeyPatch
) -> None:
    record = saved.plan()
    install(record)
    saved_rig.values["decision.limit.drafts"] = 1
    saved_rig.saved_first = True  # the plan wins the overlap with the built-in Chat failed
    saved_rig.failed((1, 2 * 24 * 60))  # old enough to keep the same wait wording tomorrow
    start = saved_rig.missions.start
    asked: list[tuple[str, str | None]] = []
    refused: list[str] = []

    async def counted(scope: str, item: ItemRecord, work: str, **options: Any) -> MissionRecord:
        asked.append((item.item_key, item.state_hash))
        if len(asked) == 1:
            # The owner uses the last place just after the cycle counted today's drafts.
            at = stamp(saved_rig.clock.wall())
            owner = saved.chat_id(900), SCOPE, saved.chat_id(901)
            with saved_rig.state._connection(write=True) as connection:
                connection.execute(
                    "INSERT INTO decision_missions (mission_id,scope,session_id,item_key,work,"
                    "state,reason,body,created_at,updated_at,deadline_at,finished_at) "
                    "VALUES (?,?,?,?,'prepare','done','',?,?,?,?,?)",
                    (*owner, "ab" * 32, b"xx", at, at, at, at),
                )
        try:
            return await start(scope, item, work, **options)
        except MissionError as error:
            refused.append(error.code)
            raise

    monkeypatch.setattr(saved_rig.missions, "start", counted)
    await saved_rig.recheck()
    (row,) = saved.items_of(saved_rig, record.name)
    assert row["state"] == "open" and refused == ["limit"]
    assert saved.started(saved_rig, record.name) == []

    saved_rig.clock.advance(24 * saved.HOUR)
    await saved_rig.recheck()
    assert asked == [(row["item_key"], row["state_hash"])] * 2
    (mission,) = saved.started(saved_rig, record.name)
    assert mission.item_key == row["item_key"]


@pytest.mark.parametrize("how", ["wrong", "later"])
async def test_a_check_item_closed_before_its_start_runs_no_check(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    """Under Allowed, the waiting folder's item is committed open; the user closes or defers it
    before the start: no check starts."""
    rig.values["decision.grant.check"] = "allowed"
    host = FakeCheckHost(CheckLook((WAITING,)))
    rig.checks = host
    rig.engine = rig.build()
    close_before_start(rig, monkeypatch, CHECKS, how)
    await rig.engine.recheck()
    found = rig.agenda.item(SCOPE, CHECKS)
    assert found is not None and found.state == ("open" if how == "later" else "dismissed")
    assert [call for call in host.calls if call[0] == "start"] == []


@pytest.mark.parametrize("how", ["wrong", "later"])
async def test_an_inbox_item_closed_before_its_start_runs_nothing(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    """Under Allowed (the default), the waiting inbox's item is committed open; the user closes
    or defers it before the start: no suggestion run starts."""
    host = FakeInboxHost()
    rig.inbox = host
    obs = observation()
    assert obs.vault is not None
    inbox = replace(obs.vault.inbox, count=len(LISTED), checked=len(LISTED))
    rig.observation = replace(obs, vault=replace(obs.vault, inbox=inbox), inbox_listed=LISTED)
    rig.engine = rig.build()
    close_before_start(rig, monkeypatch, TRIAGE, how)
    await rig.engine.recheck()
    found = rig.agenda.item(SCOPE, TRIAGE)
    assert found is not None and found.state == ("open" if how == "later" else "dismissed")
    assert [call for call in host.calls if call[0] == "start"] == []


@pytest.mark.parametrize("paused", [False, True], ids=["control", "paused"])
@pytest.mark.parametrize("path", ["mission", "check", "inbox"])
async def test_a_pause_saved_during_the_item_read_holds_the_start(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, path: str, paused: bool
) -> None:
    """The user pauses Decision (a mission: presses Stop all, which `MissionService.start` does
    not read itself) while the start's item read is in its worker thread: the start's own gate
    comes after it, so nothing starts. Without that the same start runs."""
    if path == "mission":
        rig.keys.save(KEY)
        rig.model.answers = dict(PREPARE)
        rig.values["decision.grant.prepare"] = "allowed"
        rig.observation = observation(task("Task a"))
    elif path == "check":
        rig.values["decision.grant.check"] = "allowed"
        rig.checks = FakeCheckHost(CheckLook((WAITING,)))
    else:
        rig.inbox = FakeInboxHost()
        obs = observation()
        assert obs.vault is not None
        inbox = replace(obs.vault.inbox, count=len(LISTED), checked=len(LISTED))
        rig.observation = replace(obs, vault=replace(obs.vault, inbox=inbox), inbox_listed=LISTED)
    rig.engine = rig.build()
    real = rig.engine._waits

    async def waits(scope: str, key: str) -> bool:
        if paused and path == "mission":
            rig.engine.note_stop_all()
        elif paused:
            rig.values["decision.paused_until"] = stamp(WALL + timedelta(hours=1))
        return await real(scope, key)

    monkeypatch.setattr(rig.engine, "_waits", waits)
    await rig.engine.recheck()
    if path == "mission":
        started = len(rig.missions.running())
    else:
        host = rig.checks if path == "check" else rig.inbox
        assert host is not None
        started = len([call for call in host.calls if call[0] == "start"])
    assert started == (0 if paused else 1)


@pytest.mark.parametrize(
    ("captured", "zone"),
    [
        ("9999-12-31T20:00:00Z", JST),  # a far-future typo, read in Japan
        ("0001-01-01T00:00:00Z", NEW_YORK),  # a year-one typo, read west of UTC
    ],
)
def test_an_edge_year_capture_does_not_stop_detect(
    tmp_path: Path, captured: str, zone: timezone
) -> None:
    """One inbox capture whose `captured:` has no day in the user's zone still lists the inbox
    item: detection goes on."""
    vault = tmp_path / "vault"
    write_note(vault / "00-inbox" / "clip.md", f"---\ncaptured: {captured}\n---\nbody\n")
    now = datetime(2026, 12, 9, 9, 0, tzinfo=zone)
    owner = workspaces(vault)
    obs = gather(
        owner, VaultService(owner), cast(DecisionService, FakeDecisions()), None, now.date()
    )
    assert obs.vault is not None and obs.vault.inbox.oldest is not None
    found = detect(obs, detect_settings(), (), now)
    assert any(candidate.type == "inbox" for candidate in found)
