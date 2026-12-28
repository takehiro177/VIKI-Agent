"""Chat providers are added in one place: `drivers/roster.py` and the window's table.

Code outside a provider's folder asks the table what a provider can do. It does not compare
against a provider's name, where a third provider would silently take the last branch.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast, get_args

import pytest

from viki_agent import __main__ as launcher
from viki_agent import config, workspaces
from viki_agent.code import git_guard, outside_worktrees
from viki_agent.conversations import artifacts
from viki_agent.drivers import roster
from viki_agent.drivers.claude.control import PERMISSION_MODES
from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.codex import CODEX_MODES
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider, ChatDefaults, Cli, Provider
from viki_agent.vaults import vault

REPO = Path(__file__).resolve().parents[1]

# A comparison with a provider's name: on either side, as a case, or in a tuple, set or list.
_NAME = r"""["'`](?:claude|codex)["'`]"""
COMPARISON = re.compile(
    rf"""(?:[!=]==?|\bin)\s*(?:(?:frozenset|set|tuple)\()?\s*(?:[(\[{{][^)\]}}]*?)?{_NAME}
    |\bcase\s+[(\[]?\s*{_NAME}
    |{_NAME}(?:\s+as\s+const)?\s*[!=]==?
    |{_NAME}\s+(?:not\s+)?in\b
    |\bcase\s+[^:\n]*?\|\s*{_NAME}
    |\.(?:startswith|find|every)\(\s*{_NAME}
    |{_NAME}[^\]]{{0,80}}\][^\n.]{{0,30}}\.(?:includes|has|some|indexOf|find|every)\(""",
    re.VERBOSE,
)

# How many such comparisons each file holds. A number goes down with the code and goes up only for
# a branch the type checker keeps complete (`assert_never`, `unreachableAgent`): a new chat feature
# adds a field to the provider table instead, and every provider answers it there. Some of these
# stay for good, because the thing they name exists for one provider only (Claude Code's own
# catalog, its model connections, unattended routines).
HELD = {
    "frontend/src/App.tsx": 13,
    "frontend/src/clients/media/assetsApi.ts": 1,
    "frontend/src/clients/profiles/nativeAssetsApi.ts": 3,
    "frontend/src/clients/profiles/profileLaunchApi.ts": 2,
    "frontend/src/components/AgentMark/AgentMark.tsx": 1,
    "frontend/src/components/Bots/BotAgent.tsx": 1,
    "frontend/src/components/Bots/BotThreads.tsx": 1,
    "frontend/src/components/Capabilities/InventoryCapabilities.tsx": 3,
    "frontend/src/components/Composer/Composer.tsx": 1,
    "frontend/src/components/Composer/ExcerptChips.tsx": 2,
    "frontend/src/components/Composer/useSlashSkills.ts": 1,
    "frontend/src/components/Conversation/Conversation.tsx": 2,
    "frontend/src/components/Profiles/ProfileSessionReview.tsx": 1,
    "frontend/src/components/Profiles/ProfilesView.tsx": 7,
    "frontend/src/components/Profiles/RunningWork.tsx": 1,
    "frontend/src/components/RightRail/ChatHome.tsx": 1,
    "frontend/src/components/RightRail/SkillsSummary.tsx": 2,
    "frontend/src/components/Settings/ClaudeBotFields.tsx": 3,
    "frontend/src/components/Settings/ModelConnectionsPanel.tsx": 3,
    "frontend/src/state/botThreads.ts": 1,
    "src/viki_agent/automation/routines.py": 1,
    "src/viki_agent/code/outside_worktrees.py": 1,
    "src/viki_agent/code/worker_chats.py": 3,
    "src/viki_agent/conversations/stream_state.py": 1,
    "src/viki_agent/events.py": 1,
    "src/viki_agent/llm/api.py": 1,
    "src/viki_agent/profiles/mcp_config.py": 1,
    "src/viki_agent/profiles/native_assets_api.py": 1,
    "src/viki_agent/profiles/profile_document.py": 2,
    "src/viki_agent/profiles/profile_launch.py": 14,
    "src/viki_agent/server.py": 5,
    "src/viki_agent/session.py": 1,
    "src/viki_agent/storage.py": 1,
}

# A provider this app does not have, to prove a list reads the table.
SAMPLE = Provider(
    id="codex",
    name="Sample",
    home=".sample-agent",
    cli=Cli(
        program="sample",
        npm=None,
        winget=None,
        installers=("sample-win", "sample-posix"),
    ),
    defaults=ChatDefaults(
        mode="chat.sample_mode",
        model="chat.sample_model",
        effort="chat.sample_effort",
        mode_unset="ask",
        mode_unread="ask",
    ),
    worker_modes=None,
    reader_mode=None,
    modes={},
    app_tools=False,
    plan_pause=False,
    watches_bot_chats=False,
    pins_folders=False,
    steers_by_turn=False,
    forks=False,
    own_account=True,
)


def _sources() -> list[Path]:
    backend = REPO / "src" / "viki_agent"
    files = [
        path
        for path in backend.rglob("*.py")
        if path.relative_to(backend).parts[0] not in {"drivers", "resources"}
    ]
    window = REPO / "frontend" / "src"
    for pattern in ("*.ts", "*.tsx"):
        files += [
            path
            for path in window.rglob(pattern)
            if ".test." not in path.name
            and not path.stem.endswith("Harness")
            and path.name != "testShell.ts"
            and path.relative_to(window).parts[0] != "accept"
        ]
    return sorted(files)


def test_each_file_holds_its_number_of_comparisons_with_a_provider_name() -> None:
    found = {
        path.relative_to(REPO).as_posix(): len(COMPARISON.findall(path.read_text(encoding="utf-8")))
        for path in _sources()
    }
    changed = {
        name: f"{HELD.get(name, 0)} -> {found.get(name, 0)}"
        for name in sorted(HELD.keys() | found.keys())
        if HELD.get(name, 0) != found.get(name, 0)
    }
    assert not changed, (
        f"comparisons with a provider's name: {changed}. Fewer: lower the file's number in HELD. "
        "More: add a field to the provider table (drivers/provider.py, or CHAT_CAPABILITIES in "
        "state/chatAgents.ts) and read it, so that every provider answers. If the feature exists "
        "for one provider only, or the type checker keeps the branch complete, raise the number "
        "and say why in the pull request."
    )


def test_the_comparison_pattern_matches_what_it_should() -> None:
    for text in (
        'agent === "codex"',
        "runtime != 'claude'",
        'x not in ("claude", "codex")',
        'x not in (None, "claude")',
        'x in {"codex"}',
        '"codex" === agent',
        '["codex"].includes(agent)',
        '[\n  "claude",\n  "codex",\n].includes(agent)',
        '["codex"].some((id) => id === agent)',
        'new Set(["codex"]).has(agent)',
        'agent in frozenset({"codex"})',
        "agent === `codex`",
        'case "codex":',
        'case ("codex", choice):',
    ):
        assert COMPARISON.search(text), text
    for text in ('provider="codex"', '"claude": claude', 'for agent in ("a", "b"): start("codex")'):
        assert not COMPARISON.search(text), text


@pytest.mark.parametrize("name", ["claude", "codex"])
def test_provider_membership_patterns_and_methods(name: str) -> None:
    for sample in (
        f'"{name}" in x',
        f'["{name}"].find((id) => id === agent)',
        f'["{name}"].every((id) => id !== agent)',
        f'case None | "{name}":',
        f'agent.startswith("{name}")',
        f'agent.find("{name}")',
    ):
        assert COMPARISON.search(sample), sample


def test_session_does_not_name_codex() -> None:
    source = (REPO / "src/viki_agent/session.py").read_text(encoding="utf-8")
    assert "codex" not in source.casefold()


def test_the_table_holds_every_provider_once() -> None:
    assert get_args(AgentProvider) == CHAT_AGENTS
    assert tuple(record.id for record in roster.PROVIDERS) == CHAT_AGENTS
    assert len({record.home for record in roster.PROVIDERS}) == len(CHAT_AGENTS)


def test_every_permission_mode_has_a_reach() -> None:
    assert set(CLAUDE.modes) == PERMISSION_MODES
    assert set(CODEX.modes) == set(CODEX_MODES)


def test_an_unknown_provider_is_refused_never_run_as_claude() -> None:
    with pytest.raises(AssertionError):
        roster.provider("antigravity")  # pyright: ignore[reportArgumentType]


def test_both_sides_name_the_same_providers() -> None:
    protocol = (REPO / "frontend/src/protocol.ts").read_text(encoding="utf-8")
    union = re.search(r"export type AgentProvider = ([^;]+);", protocol)
    assert union and tuple(re.findall(r'"(\w+)"', union.group(1))) == CHAT_AGENTS


@pytest.mark.parametrize("record", roster.PROVIDERS, ids=lambda record: record.id)
def test_both_sides_name_the_same_chat_defaults(record: Provider) -> None:
    source = (REPO / "frontend/src/state/chatAgents.ts").read_text(encoding="utf-8")
    table = source.split("export const CHAT_CAPABILITIES = {", 1)[1].split("} as const", 1)[0]
    row = re.search(rf"^  {record.id}: \{{(.*?)^  \}},", table, re.M | re.S)
    assert row
    for key, expected in {
        "ownAccount": record.own_account,
        "modeUnset": record.defaults.mode_unset,
        "modeUnread": record.defaults.mode_unread,
        "steersByTurn": record.steers_by_turn,
        "fork": record.forks,
    }.items():
        field = re.search(rf"^    {key}: (.+),$", row[1], re.M)
        assert field and json.loads(field[1]) == expected, key
    modes = re.search(r"^    modes: \{(.*?)^    \},", row[1], re.M | re.S)
    assert modes
    reaches = dict(re.findall(r'(\w+): \{\s*reach: "(\w+)"', modes[1]))
    # The CLI also reports "manual" for the menu's "default".
    assert reaches == {mode: reach for mode, reach in record.modes.items() if mode != "manual"}
    defaults = re.search(r"defaults: \{([^}]+)\}", row[1])
    assert defaults
    assert dict(re.findall(r'(\w+): "([^"]+)"', defaults[1])) == {
        "mode": record.defaults.mode,
        "model": record.defaults.model,
        "effort": record.defaults.effort,
    }


def test_only_a_provider_s_folder_spells_its_home() -> None:
    """`.claude` is also where a vault keeps skills, so only the other homes can be searched."""
    others = [record.home for record in roster.PROVIDERS if record.id != "claude"]
    hits = [
        path.relative_to(REPO).as_posix()
        for path in _sources()
        if path.suffix == ".py"
        and any(f'"{home}"' in path.read_text(encoding="utf-8") for home in others)
    ]
    assert not hits, f"read the home from drivers/roster.py: {hits}"


@pytest.mark.parametrize("record", roster.PROVIDERS, ids=lambda record: record.id)
def test_every_fixed_list_protects_each_provider_home(record: Provider) -> None:
    assert record.home in vault.EXCLUDED_DIRS
    assert f"{record.home}/" in workspaces.CODE_EDITOR_REFUSES
    assert artifacts._private(record.home)
    assert f"{record.id}_home" in outside_worktrees._PROTECTED
    assert record.home in git_guard.PROVIDER_HOMES
    # Two copies no import can reach: the window's own check and the release file rules.
    window = (REPO / "frontend/src/state/vaultApi.ts").read_text(encoding="utf-8")
    excluded = re.search(r"const EXCLUDED_DIRS = new Set\(\[([^\]]*)\]\)", window)
    assert excluded and f'"{record.home}"' in excluded.group(1)
    release = json.loads((REPO / "scripts/private-files.json").read_text(encoding="utf-8"))
    assert record.home in release["private_directories"]


def test_the_deny_set_reads_the_table(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(workspaces, "PROVIDERS", (*roster.PROVIDERS, SAMPLE))
    denied = workspaces.denied_roots(
        {}, data_dir=tmp_path / "data", home=tmp_path, install=tmp_path / "app"
    )
    keys = {entry.key for entry in denied}
    for home in (".claude", ".codex", SAMPLE.home):
        assert workspaces.root_key(tmp_path / home) in keys


def test_the_data_folder_stays_out_of_every_provider_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(config, "PROVIDERS", (*roster.PROVIDERS, SAMPLE))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    for home in (".claude", ".codex", SAMPLE.home):
        with pytest.raises(config.ConfigError):
            config.admit_data_dir(tmp_path / home / "state", {})
    assert config.admit_data_dir(tmp_path / "elsewhere", {}) == tmp_path / "elsewhere"


def test_exports_and_restores_stay_out_of_every_provider_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(launcher, "PROVIDERS", (*roster.PROVIDERS, SAMPLE))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    places = SimpleNamespace(list=lambda kind="vault": [], protected_places=lambda: [])
    roots = launcher._denied_roots(
        cast(Any, SimpleNamespace(data_dir=tmp_path / "data", claude_home=tmp_path / "moved")),
        cast(Any, places),
        cast(Any, SimpleNamespace(cwd=tmp_path / "vault")),
    )
    assert {tmp_path / home for home in (".claude", ".codex", SAMPLE.home)} <= set(roots())
