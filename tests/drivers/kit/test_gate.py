"""Which step runs at once, which asks, and which never runs."""

from __future__ import annotations

import os
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from viki_agent.drivers.kit.gate import Gate, Kept, Step, StepKind
from viki_agent.drivers.provider import ModeReach
from viki_agent.drivers.roster import PROVIDERS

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
        folders = (self.project, self.shared, self.notes)
        return Gate(reach, folders, Kept(self.data, env or {}, (self.notes,)))


@pytest.fixture
def chat(tmp_path: Path) -> Chat:
    return Chat(tmp_path.resolve())


def step(kind: StepKind, *paths: str | Path, **more: str) -> Step:
    return Step(id="call", kind=kind, tool="tool", paths=tuple(map(str, paths)), **more)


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
        assert gate.judge(step("read", place)) == read
        assert gate.judge(step("edit", place)) == edit
    assert gate.judge(step("read", chat.notes / "plan.md")) == read
    assert gate.judge(step("command", command="git status")) == command


@pytest.mark.parametrize("kind", ["web", "server", "other"])
def test_what_has_no_path_runs_at_once_only_with_full_access(chat: Chat, kind: StepKind) -> None:
    for reach in ("ask", "edits", "auto"):
        assert chat.gate(reach).judge(step(kind, detail="x")) == "ask"
    assert chat.gate("full").judge(step(kind, detail="x")) == "yes"


def test_a_read_or_an_edit_that_names_no_place_asks(chat: Chat) -> None:
    for kind in ("read", "edit"):
        assert chat.gate("edits").judge(step(kind, detail='{"file": "x"}')) == "ask"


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
        assert gate.judge(step("read", place)) == "ask", place
        assert gate.judge(step("edit", place)) == "ask", place
    assert gate.judge(step("read", "src/a.txt", chat.outside / "b.txt")) == "ask"


@pytest.mark.parametrize(
    "spelling",
    ["~/a.txt", "$HOME/a.txt", "src/*.txt", "src/a?.txt", " src/a.txt", "src/a.txt\n", ""]
    + ["//server/share/a.txt", "\\\\server\\share\\a.txt"]
    + (["src/a.txt:hidden", "src/a.txt.", "NUL", "src/con.txt", "%TEMP%/a.txt"] if WINDOWS else []),
)
def test_a_spelling_that_programs_read_in_more_than_one_way_never_runs_at_once(
    chat: Chat, spelling: str
) -> None:
    for reach in ("ask", "edits"):
        for kind in ("read", "edit"):
            assert chat.gate(reach).judge(step(kind, spelling)) != "yes"


def test_accept_edits_asks_before_what_sets_an_agent_or_git_up(chat: Chat) -> None:
    places = [".git/config", "src/.GIT/hooks/pre-commit"]
    for record in PROVIDERS:
        places.append(f"{record.home}/settings.json")
        places += [f"src/{name}/x.json" for name in record.project_paths]
    gate = chat.gate("edits")
    for place in places:
        assert gate.judge(step("edit", place)) == "ask", place
        assert gate.judge(step("read", place)) == "yes", place
    assert gate.judge(step("edit", ".github/workflows.md")) == "yes"


def test_a_second_name_of_a_file_asks_before_it_changes(chat: Chat) -> None:
    os.link(chat.outside / "b.txt", chat.project / "linked.txt")
    gate = chat.gate("edits")
    assert gate.judge(step("edit", "linked.txt")) == "ask"
    assert gate.judge(step("edit", "src")) == "ask"  # no file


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
        assert gate.judge(step("read", "out/b.txt")) == "ask"
        assert gate.judge(step("read", chat.outside / "in" / "a.txt")) == "yes"
    for reach in ("ask", "edits", "full"):
        assert chat.gate(reach).judge(step("read", "data/app.sqlite3")) == "no"


@pytest.mark.parametrize("reach", ["ask", "edits", "auto", "full"])
def test_no_mode_reaches_the_apps_own_data(chat: Chat, reach: ModeReach) -> None:
    gate = chat.gate(reach)
    other = chat.notes.with_name("two") / "plan.md"
    for place in (chat.data, chat.data / "agent" / "settings.json", "../data/app.sqlite3", other):
        for kind in ("read", "edit"):
            assert gate.refusal(step(kind, place))
            assert gate.judge(step(kind, place)) == "no"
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
    ],
)
def test_a_command_that_names_the_apps_own_data_is_refused(chat: Chat, command: str) -> None:
    env = {"AGENT_HOME": str(chat.data / "agent"), "ROOT": str(chat.data.parent), "N": "x"}
    told = command.format(data=chat.data, posix=chat.data.as_posix(), upper=str(chat.data).upper())
    gate = chat.gate("full", env)
    assert gate.refusal(step("command", command=told))
    assert gate.judge(step("command", command=told)) == "no"


@pytest.mark.parametrize(
    "command",
    ["cat {data}-old/x", "cat {notes}/plan.md", "echo data agent", "cat $NOTES/a.md", "ls $ROOT"],
)
def test_a_command_beside_the_apps_own_data_runs(chat: Chat, command: str) -> None:
    env = {"NOTES": str(chat.notes), "ROOT": str(chat.data.parent)}
    told = command.format(data=chat.data, notes=chat.notes)
    assert chat.gate("full", env).judge(step("command", command=told)) == "yes"


def test_a_call_that_hides_its_place_cannot_name_the_apps_data(chat: Chat) -> None:
    told = f'{{"path": "src/a.txt", "other": "{(chat.data / "x").as_posix()}"}}'
    for kind in ("read", "edit", "server", "other", "web"):
        assert chat.gate("full").judge(step(kind, detail=told)) == "no"
    for kind in ("question", "own"):  # words for a person, or for its helpers
        assert chat.gate("full").refusal(step(kind, detail=told)) is None


def test_a_folder_that_was_taken_away_asks_in_every_mode(chat: Chat) -> None:
    for reach in ("ask", "edits", "full"):
        gate = chat.gate(reach)
        gate.left_out = (chat.shared / "tree",)
        for kind in ("read", "edit"):
            assert gate.judge(step(kind, chat.shared / "tree" / "a.txt")) == "ask"
    assert gate.judge(step("edit", chat.shared / "a.txt")) == "yes"


def test_a_question_is_the_users_in_every_mode(chat: Chat) -> None:
    for reach in ("ask", "edits", "auto", "full"):
        assert chat.gate(reach).judge(step("question", detail="Which one?")) == "ask"


@pytest.mark.parametrize("reach", ["ask", "edits", "full", "auto"])
def test_a_step_that_ran_without_a_yes_is_found(chat: Chat, reach: ModeReach) -> None:
    gate = chat.gate(reach)
    ran = step("command", command="x")
    assert gate.ran_unasked(ran)
    gate.note_yes(ran.id)
    assert not gate.ran_unasked(ran)
    assert gate.ran_unasked(replace(ran, id="another"))
    assert gate.ran_unasked(replace(step("read", "src/a.txt"), id="r")) is (reach != "auto")
    for kind in ("own", "question"):
        assert not gate.ran_unasked(replace(step(kind), id="k"))
