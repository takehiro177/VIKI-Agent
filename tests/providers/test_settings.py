"""Chat choices, limits and installed CLIs as the window sees them."""

from functools import partial
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_codex_sessions import _mutate
from tests.profiles.test_profile_launch_api import AUTH, HANG_GUARD_S, authed, ident, recv
from tests.providers.sample import MODELS
from tests.providers.stage import Stage, event, opened, sent
from viki_agent import server
from viki_agent.app.cli_updates import CliUpdates
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.drivers.setup import provider_cli
from viki_agent.events import CodexModelOption


@pytest.fixture
def stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Stage:
    return Stage(tmp_path, monkeypatch)


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_its_cli_is_found_and_updated(
    stage: Stage, agent: AgentProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    cli = provider(agent).cli
    exe = stage.rig.vault / cli.program
    fetched: list[str] = []

    async def latest(package: str) -> str:
        fetched.append(package)
        return "2.0.0"

    updates = CliUpdates(
        readiness=stage.rig.readiness,
        chat_cli=None,
        version=lambda argv: "1.0.0" if tuple(argv) == (str(exe),) else "",
        check_latest=lambda: True,
        fetch=latest,
    )
    for adapter in updates._clis.values():
        monkeypatch.setattr(adapter, "find", lambda: None)
    monkeypatch.setattr(updates._clis[agent], "find", lambda: exe)
    monkeypatch.setattr(server, "create_app", partial(server.create_app, cli_updates=updates))
    with stage.client() as client:
        response = client.get("/api/v2/cli-updates", headers=AUTH)
        assert response.status_code == 200
        (row,) = (item for item in response.json()["agents"] if item["id"] == agent)
        assert row["version"] == "1.0.0"
        assert (row["plan"], row["command"]) == ("update", f"{cli.program} update")
        assert fetched == ([] if cli.npm is None else [cli.npm])
        assert row["latest"] == ("" if cli.npm is None else "2.0.0")


@pytest.mark.parametrize("agent", [a for a in CHAT_AGENTS if provider(a).own_account])
def test_no_test_finds_a_real_cli(agent: AgentProvider) -> None:
    cli = provider_cli(agent, may_spawn=lambda: True, observe_version=lambda _: None, chat_cli=None)
    assert cli.find() is None


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_a_new_chat_starts_from_its_settings(stage: Stage, agent: AgentProvider) -> None:
    record = provider(agent)
    defaults = record.defaults
    rig = stage.rig
    rig.state.bind_defaults(rig.settings.chat_defaults)
    with stage.client() as client, authed(client) as ws:
        if defaults.mode_unset is not None:
            assert opened(ws, agent)["data"]["mode"] == defaults.mode_unset
        for mode in record.modes:
            revision = rig.settings.import_snapshot().revision
            rig.settings.patch(ident(), revision, {defaults.mode: mode})
            chat = opened(ws, agent)
            frames = sent(ws, chat, "Hello")
            assert event(ws, frames, "turn.done")["data"]["status"] == "success"
            assert stage.drivers[chat["session_id"]].mode == mode

        if defaults.mode_unread is not None:
            with rig.state.store._connection(write=True) as db:
                db.execute("UPDATE settings SET document=? WHERE scope='app'", ("not json",))
            assert rig.settings.import_snapshot().reason == "corrupt"
            assert opened(ws, agent)["data"]["mode"] == defaults.mode_unread


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_mode_model_and_level_follow_the_table(stage: Stage, agent: AgentProvider) -> None:
    record = provider(agent)
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        sid = chat["session_id"]

        def pick(field: str, value: str) -> dict[str, Any]:
            frames = _mutate(ws, chat, f"session.set_{field}", **{field: value})
            return frames[-1]["data"]

        def turn() -> None:
            frames = sent(ws, chat, "Continue")
            assert event(ws, frames, "turn.done")["data"]["status"] == "success"

        turn()
        first = stage.drivers[sid]
        mode = next(m for m in record.modes if m != first.mode)
        assert pick("mode", "unlisted") == {"status": "rejected", "reason": "invalid_mode"}
        applied = {"status": "applied", "reason": ""}
        native = {"status": "unknown", "reason": "native_unconfirmed"}
        assert pick("mode", mode) == (applied if record.mode_restarts else native)
        turn()
        assert stage.drivers[sid].mode == mode
        assert (stage.drivers[sid] is not first) == record.mode_restarts

        model = MODELS[1]
        assert isinstance(model, CodexModelOption)
        assert pick("model", model.value) == (applied if record.own_account else native)
        if record.own_account:
            assert pick("model", "unlisted") == {"status": "rejected", "reason": "invalid_model"}
        # The first model offers low, the selected one does not. Native levels are global.
        invalid = "low" if record.own_account else "unlisted"
        assert pick("effort", invalid) == {"status": "rejected", "reason": "invalid_effort"}
        level = model.reasoning_efforts[-1]
        assert pick("effort", level) == applied
        turn()
        changed = stage.drivers[sid]
        assert (changed.model, changed.effort) == (model.value, level)


@pytest.mark.parametrize("agent", CHAT_AGENTS)
def test_a_usage_limit_names_its_reset(stage: Stage, agent: AgentProvider) -> None:
    with stage.client() as client, authed(client) as ws:
        chat = opened(ws, agent)
        frames = sent(ws, chat, "limit")
        while not any(frame["type"] == "turn.done" for frame in frames):
            frames.append(recv(ws, HANG_GUARD_S))
        cards = [f for f in frames if f["type"] in ("rate_limit", "error", "turn.done")]
        limit, error, end = cards
        assert [f["type"] for f in cards] == ["rate_limit", "error", "turn.done"]
        assert limit["data"] == {
            "status": "rejected",
            "kind": "five_hour",
            "resets_at": 2_000_000_000,
        }
        assert error["data"]["code"] == "usage_limit"
        assert end["data"]["status"] == "error"
