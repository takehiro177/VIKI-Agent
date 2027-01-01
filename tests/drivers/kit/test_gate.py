"""Which step runs at once, which asks, and which never runs."""

from __future__ import annotations

import os
import sys
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from viki_agent.drivers.kit import gate as gate_module
from viki_agent.drivers.kit.gate import Gate, Kept, Step, StepKind
from viki_agent.drivers.provider import ModeReach
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.workspaces import _key_for

WINDOWS = sys.platform == "win32"


class Chat:
    """A chat in a project, with a shared folder and the app's own data beside it."""

    def __init__(self, root: Path) -> None:
        self.project, self.shared = root / "project", root / "shared"
        self.outside, self.data = root / "outside", root / "data"
        self.notes = self.data / "agent" / "chats" / "one"
        for folder in (self.project / "src", self.shared, self.outside, self.notes):
            folder.mkdir(parents=True)
        (self.project / "src" / "a.txt").write_text("a", encoding="utf-8")
        (self.outside / "b.txt").write_text("b", encoding="utf-8")

    def gate(self, reach: ModeReach = "ask", env: dict[str, str] | None = None) -> Gate:
        kept = Kept(self.data, env or {}, (self.notes,))
        return Gate(reach, (self.project, self.shared), kept)


@pytest.fixture
def chat(tmp_path: Path) -> Chat:
    return Chat(tmp_path.resolve())


def step(kind: StepKind, *paths: str | Path, **more: Any) -> Step:
    return Step(id="call", kind=kind, tool="tool", paths=tuple(map(str, paths)), **more)


def lead(link: Path, target: Path) -> None:
    """Put a folder that leads elsewhere at `link`, in place of what is there."""
    if link.is_junction() or link.is_symlink():
        link.rmdir() if WINDOWS else link.unlink()
    elif link.exists():
        link.rename(link.with_name(f"{link.name}-before"))
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


@pytest.mark.parametrize(
    ("reach", "read", "edit", "command"),
    [
        ("ask", "yes", "ask", "ask"),
        ("edits", "yes", "yes", "ask"),
        ("full", "yes", "yes", "yes"),
        ("auto", "ask", "ask", "ask"),  # the agent's own reviewer has turned these down
    ],
)
def test_the_mode_decides_about_a_step_in_the_chats_folders(
    chat: Chat, reach: ModeReach, read: str, edit: str, command: str
) -> None:
    gate = chat.gate(reach)
    for place in ("src/a.txt", chat.project / "src" / "new.txt", chat.shared / "new.txt"):
        assert gate.judge(step("read", place)).verdict == read
        assert gate.judge(step("edit", place)).verdict == edit
    assert gate.judge(step("read", chat.notes / "plan.md")).verdict == read
    assert gate.judge(step("command", command="git status")).verdict == command


@pytest.mark.parametrize("kind", ["web", "server", "other"])
def test_what_has_no_path_runs_at_once_only_with_full_access(chat: Chat, kind: StepKind) -> None:
    for reach in ("ask", "edits", "auto"):
        assert chat.gate(reach).judge(step(kind, detail="x")).verdict == "ask"
    assert chat.gate("full").judge(step(kind, detail="x")).verdict == "yes"


def test_a_read_or_an_edit_that_names_no_place_asks(chat: Chat) -> None:
    for kind in ("read", "edit"):
        assert chat.gate("edits").judge(step(kind, detail='{"file": "x"}')).verdict == "ask"


@pytest.mark.parametrize("reach", ["ask", "edits"])
def test_a_place_outside_asks(chat: Chat, reach: ModeReach) -> None:
    gate = chat.gate(reach)
    for place in (
        chat.outside / "b.txt",
        "../outside/b.txt",
        chat.project / ".." / "outside" / "b.txt",
        "src/../../outside/b.txt",
        f"{chat.project}-other/a.txt",
        chat.project.parent,
    ):
        assert gate.judge(step("read", place)).verdict == "ask", place
        assert gate.judge(step("edit", place)).verdict == "ask", place
    assert gate.judge(step("read", "src/a.txt", chat.outside / "b.txt")).verdict == "ask"


@pytest.mark.parametrize(
    "spelling",
    ["~/a.txt", "$HOME/a.txt", "src/*.txt", "src/a?.txt", " src/a.txt", "src/a.txt\n", ""]
    + ["src/../src/a.txt"]
    + ["//server/share/a.txt", "\\\\server\\share\\a.txt"]
    + (["src/a.txt:hidden", "src/a.txt.", "NUL", "src/con.txt", "%TEMP%/a.txt"] if WINDOWS else []),
)
def test_a_spelling_that_programs_read_in_more_than_one_way_never_runs_at_once(
    chat: Chat, spelling: str
) -> None:
    for reach in ("ask", "edits"):
        for kind in ("read", "edit"):
            assert chat.gate(reach).judge(step(kind, spelling)).verdict != "yes"


def test_accept_edits_asks_before_what_sets_an_agent_or_git_up(chat: Chat) -> None:
    places = [".git/config", "src/.GIT/hooks/pre-commit"]
    for record in PROVIDERS:
        places.append(f"{record.home}/settings.json")
        places += [f"src/{name}/x.json" for name in record.project_paths]
    gate = chat.gate("edits")
    for place in places:
        assert gate.judge(step("edit", place)).verdict == "ask", place
        assert gate.judge(step("read", place)).verdict == "yes", place
    assert gate.judge(step("edit", ".github/workflows.md")).verdict == "yes"


def test_a_second_name_of_a_file_asks_before_it_changes(chat: Chat) -> None:
    os.link(chat.outside / "b.txt", chat.project / "linked.txt")
    gate = chat.gate("edits")
    assert gate.judge(step("edit", "linked.txt")).verdict == "ask"
    assert gate.judge(step("edit", "src")).verdict == "ask"  # no file


def _link(target: Path, link: Path) -> None:
    """A link to a folder that every account may make."""
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


def test_a_link_counts_as_the_place_it_leads_to(chat: Chat) -> None:
    _link(chat.outside, chat.project / "out")
    _link(chat.data, chat.project / "data")
    _link(chat.project / "src", chat.outside / "in")
    for reach in ("ask", "edits"):
        gate = chat.gate(reach)
        assert gate.judge(step("read", "out/b.txt")).verdict == "ask"
        assert gate.judge(step("read", chat.outside / "in" / "a.txt")).verdict == "yes"
    for reach in ("ask", "edits", "full"):
        assert chat.gate(reach).judge(step("read", "data/app.sqlite3")).verdict == "no"


@pytest.mark.parametrize("reach", ["ask", "edits", "auto", "full"])
def test_no_mode_reaches_the_apps_own_data(chat: Chat, reach: ModeReach) -> None:
    gate = chat.gate(reach)
    other = chat.notes.with_name("two") / "plan.md"
    for place in (chat.data, chat.data / "agent" / "settings.json", "../data/app.sqlite3", other):
        for kind in ("read", "edit"):
            assert gate.refusal(step(kind, place))
            assert gate.judge(step(kind, place)).verdict == "no"
    assert gate.refusal(step("read", chat.notes / "plan.md")) is None


@pytest.mark.parametrize(
    "command",
    [
        "type {data}\\app.sqlite3",
        'cat "{posix}/agent/settings.json"',
        "cat '{posix}'",
        "Set-Content {data}\\agent\\hooks\\x.json y",
        "cat $AGENT_HOME/settings.json",
        "Get-Content $env:AGENT_HOME\\settings.json",
        "type %AGENT_HOME%\\settings.json",
        "Get-Content $env:ROOT\\data\\x",
        "ls ${{ROOT}}/data",
        "type {upper}\\x",
        "echo $VIKI_HOOK",
        "Write-Output $env:viki_hook",
    ],
)
def test_a_command_that_names_the_apps_own_data_is_refused(chat: Chat, command: str) -> None:
    env = {"AGENT_HOME": str(chat.data / "agent"), "ROOT": str(chat.data.parent), "N": "x"}
    told = command.format(data=chat.data, posix=chat.data.as_posix(), upper=str(chat.data).upper())
    gate = chat.gate("full", env)
    assert gate.refusal(step("command", command=told))
    assert gate.judge(step("command", command=told)).verdict == "no"


@pytest.mark.parametrize(
    "command",
    ["cat {data}-old/x", "cat {notes}/plan.md", "echo data agent", "cat $NOTES/a.md", "ls $ROOT"],
)
def test_a_command_beside_the_apps_own_data_runs(chat: Chat, command: str) -> None:
    env = {"NOTES": str(chat.notes), "ROOT": str(chat.data.parent)}
    told = command.format(data=chat.data, notes=chat.notes)
    assert chat.gate("full", env).judge(step("command", command=told)).verdict == "yes"


def test_a_call_that_hides_its_place_cannot_name_the_apps_data(chat: Chat) -> None:
    told = f'{{"path": "src/a.txt", "other": "{(chat.data / "x").as_posix()}"}}'
    for kind in ("read", "edit", "server", "other", "web"):
        assert chat.gate("full").judge(step(kind, detail=told)).verdict == "no"
    for kind in ("question", "own"):  # words for a person, or for its helpers
        assert chat.gate("full").refusal(step(kind, detail=told)) is None


def test_a_folder_that_was_taken_away_asks_in_every_mode(chat: Chat) -> None:
    for reach in ("ask", "edits", "full"):
        gate = chat.gate(reach)
        gate.left_out = (chat.shared / "tree",)
        for kind in ("read", "edit"):
            assert gate.judge(step(kind, chat.shared / "tree" / "a.txt")).verdict == "ask"
    assert gate.judge(step("edit", chat.shared / "a.txt")).verdict == "yes"


def test_an_answer_says_which_of_its_places_were_taken_away(chat: Chat) -> None:
    one, two = (chat.shared / name / "a.txt" for name in ("tree", "twig"))
    gate, wanted = chat.gate(), step("edit", one, two)
    answers = [gate.judge(wanted)]
    for folder in (one.parent, two.parent):  # another chat's worktree is there now
        gate.left_out = (*gate.left_out, folder)
        answers.append(gate.judge(wanted))
    assert {(answer.verdict, answer.places) for answer in answers} == {("ask", (one, two))}
    assert [answer.away for answer in answers] == [(), (one,), (one, two)]


@pytest.mark.parametrize("other", ["DATA-CAFÉ", "data-cafe\u0301"], ids=["case", "form"])
def test_a_mac_reads_one_folder_by_more_than_one_spelling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, other: str
) -> None:
    monkeypatch.setattr(gate_module, "root_key", lambda path: _key_for(str(path), "darwin"))
    root = tmp_path.resolve()
    project, data = root / "project", root / "data-café"
    for folder in (project, data):
        folder.mkdir()
    gate = Gate("full", (project, root / "tree-café"), Kept(data, {}, ()))
    secret = root / other / "app.sqlite3"
    assert gate.refusal(step("read", secret))
    assert gate.judge(step("read", secret)).verdict == "no"
    gate.left_out = (root / "tree-café",)
    beside = root / other.replace("data", "tree").replace("DATA", "TREE") / "a.txt"
    assert gate.judge(step("edit", beside)).away


def test_a_folder_that_leads_elsewhere_later_is_none_of_the_chats(chat: Chat) -> None:
    def asks(gate: Gate, folder: Path) -> None:
        for kind in ("read", "edit"):
            assert gate.judge(step(kind, folder / "b.txt")).verdict == "ask"
            assert gate.judge(step(kind, chat.outside / "b.txt")).verdict == "ask"

    gate = chat.gate("edits")
    for folder in (chat.notes, chat.shared):
        assert gate.judge(step("edit", folder / "b.txt")).verdict == "yes"
    lead(chat.notes, chat.outside)
    asks(gate, chat.notes)
    asks(chat.gate("edits"), chat.notes)  # also when the chat is opened again
    lead(chat.shared, chat.outside)
    asks(gate, chat.shared)
    lead(chat.notes, chat.data)
    assert chat.gate("full").judge(step("read", chat.notes / "app.sqlite3")).verdict == "no"


def test_a_step_tells_where_its_paths_lead(chat: Chat) -> None:
    lead(chat.project / "docs", chat.outside)
    gate = chat.gate()
    seen = gate.judge(step("edit", "docs/b.txt", "src/a.txt"))
    assert seen.verdict == "ask"
    assert seen.places == (chat.outside / "b.txt", chat.project / "src" / "a.txt")
    assert gate.elsewhere(step("edit", "docs/b.txt", "src/a.txt"), seen.places) == (
        f"docs/b.txt → {chat.outside / 'b.txt'}",
    )
    lead(chat.project / "docs", chat.shared)
    assert gate.judge(step("edit", "docs/b.txt")).places == (chat.shared / "b.txt",)


@pytest.mark.parametrize("raw", ["src/../../data/app.sqlite3", "../data/app.sqlite3", "{data}/x"])
def test_what_nobody_here_understands_asks_and_cannot_hide_a_place(chat: Chat, raw: str) -> None:
    for kind in ("read", "edit"):
        for more in ("7", "whole\nlines: of <text>", "src/other.txt"):
            told = step(kind, "src/a.txt", unknown=(more,))
            assert chat.gate("edits").judge(told).verdict == "ask"
            assert chat.gate("full").judge(told).verdict == "yes"
        hides = step(kind, "src/a.txt", unknown=("7", raw.format(data=chat.data.as_posix())))
        for reach in ("ask", "edits", "full"):
            assert chat.gate(reach).refusal(hides)
            assert chat.gate(reach).judge(hides).verdict == "no"


@pytest.mark.skipif(sys.platform != "win32", reason="Only Windows has such paths.")
def test_a_device_path_is_refused_and_another_computer_is_not_asked(
    chat: Chat, monkeypatch: pytest.MonkeyPatch
) -> None:
    plain = str(chat.project / "src" / "a.txt")
    gate = chat.gate("full")
    for raw in (f"\\\\?\\{plain}", f"//./{plain}", f"\\??\\{plain}", "\\\\.\\PhysicalDrive0"):
        assert gate.refusal(step("read", raw)), raw
        assert gate.judge(step("read", raw)).verdict == "no", raw
        assert gate.refusal(step("read", "src/a.txt", unknown=(raw,))), raw
    asked: list[str] = []
    real = Path.resolve

    def resolve(path: Path, strict: bool = False) -> Path:
        asked.append(str(path))
        return real(path, strict=strict)

    share = "\\\\server.invalid\\share\\a.txt"
    monkeypatch.setattr(Path, "resolve", resolve)
    assert chat.gate("ask").judge(step("read", share)).verdict == "ask"
    assert chat.gate("full").judge(step("read", share)).verdict == "yes"
    assert chat.gate("full").judge(step("read", "src/a.txt", unknown=(share,))).verdict == "yes"
    assert not [path for path in asked if "server.invalid" in path]


def test_a_question_is_the_users_in_every_mode(chat: Chat) -> None:
    for reach in ("ask", "edits", "auto", "full"):
        assert chat.gate(reach).judge(step("question", detail="Which one?")).verdict == "ask"


@pytest.mark.parametrize("reach", ["ask", "edits", "full", "auto"])
def test_a_step_that_ran_without_a_yes_is_found(chat: Chat, reach: ModeReach) -> None:
    gate = chat.gate(reach)
    ran = step("command", command="x")
    assert gate.ran_unasked(ran)
    gate.note_yes(ran.id)
    assert not gate.ran_unasked(ran)
    gate.spend(ran.id)
    assert gate.ran_unasked(ran)  # a yes is for one run
    gate.note_yes(ran.id)
    assert gate.ran_unasked(replace(ran, id="another"))
    assert gate.ran_unasked(replace(step("read", "src/a.txt"), id="r")) is (reach != "auto")
    for kind in ("own", "question"):
        assert not gate.ran_unasked(replace(step(kind), id="k"))
