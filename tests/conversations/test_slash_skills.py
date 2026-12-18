"""The composer can discover skills before the first send in its own folder."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from starlette.testclient import TestClient

from tests.conversations.test_codex_sessions import _client, _open, _ready_tree
from tests.profiles.test_profile_launch_api import AUTH, BASE, TOKEN, Rig, authed, ident
from viki_agent import session
from viki_agent.accounts import ClaudeAccounts
from viki_agent.conversations.codex import CodexConversations
from viki_agent.server import create_app


def _skill(folder: Path, name: str, description: str) -> None:
    path = folder / "skills" / name / "SKILL.md"
    path.parent.mkdir(parents=True)
    path.write_text(
        f"---\nname: {name}\ndescription: {description}\n---\nPrivate instructions.",
        encoding="utf-8",
    )


def _menu(sid: str, agent: str = "claude") -> str:
    return f"/api/v2/sessions/{sid}/inventory?skills={agent}"


def test_first_slash_reads_claude_skills_without_starting_a_chat(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    _skill(rig.vault / ".claude", "weekly", "Review notes")
    _skill(rig.home, "weekly", "Duplicate")
    _skill(rig.home, "organize", "Sort files")
    _skill(rig.home, "two words", "Invalid token")
    _skill(rig.home, "internal", "Hidden\nuser-invocable: false")
    with _client(rig) as client:
        assert client.get(_menu(sid)).status_code == 401
        foreign = {**AUTH, "Origin": "https://bad.example"}
        assert client.get(_menu(sid), headers=foreign).status_code == 403
        result = client.get(_menu(sid), headers=AUTH)
        assert result.status_code == 200
        assert result.headers["cache-control"] == "no-store"
        assert sorted(result.json()["skills"]) == ["organize", "weekly"]
        assert "Review notes" in result.text and "Duplicate" not in result.text
        assert "Private instructions" not in result.text and str(tmp_path) not in result.text
        assert client.get(_menu(sid).split("?")[0], headers=AUTH).status_code == 404
    assert not rig.drivers and rig.state.store.get(sid) is None


def test_claude_skills_follow_the_chosen_or_inherited_account(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    sid, account = ident(), ident()
    other = tmp_path / "other"
    _skill(other, "work", "Work")
    _skill(rig.home, "personal", "Personal")
    accounts = ClaudeAccounts(
        rig.home,
        [{"id": account, "label": "Work", "folder": str(other)}],
        picks=lambda: {f"workspace:{rig.workspace_id}": account},
    )
    manager = rig.manager()
    app = create_app(
        config=rig.config,
        token=TOKEN,
        manager=manager,
        catalog=rig.catalog,
        static_dir=None,
        workspaces=rig.workspaces,
        accounts=accounts,
    )
    with TestClient(app, base_url=BASE) as client:
        url = _menu(sid)
        assert client.get(url, headers=AUTH).json()["skills"] == ["work"]
        assert client.get(url + "&account=default", headers=AUTH).json()["skills"] == ["personal"]
        assert client.get(url + f"&account={ident()}", headers=AUTH).status_code == 409
        assert client.get(url + "&account=../private", headers=AUTH).status_code == 400
        manager.choose_account(sid, "default")
        manager.create(sid)
        assert client.get(url, headers=AUTH).json()["skills"] == ["personal"]
        assert client.get(url + f"&account={account}", headers=AUTH).status_code == 409
        reopened = ident()
        monkeypatch.setattr(rig.catalog, "transcript_home", lambda _: rig.home)
        assert client.get(_menu(reopened), headers=AUTH).json()["skills"] == ["personal"]
    assert not rig.drivers


def test_project_preview_and_worktree_use_only_their_own_skills(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    _skill(rig.vault / ".claude", "vault", "Vault")
    project = tmp_path / "project"
    project.mkdir()
    row, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
    choice = f"&project_id={row.workspace_id}"
    with _client(rig) as client:
        assert client.get(_menu(sid) + choice, headers=AUTH).status_code == 409
        rig.workspaces.set_policy(ident(), row.workspace_id, row.policy_revision, "ordinary", [])
        _skill(project / ".claude", "project", "Project")
        assert client.get(_menu(sid) + choice, headers=AUTH).json()["skills"] == ["project"]
        assert rig.state.store.get_session_root(sid) is None
        tree = tmp_path / "tree"
        tree_id = _ready_tree(rig, row.workspace_id, tree)
        _skill(tree / ".claude", "checkout", "Checkout")
        rig.state.store.put_session_root(
            {
                "session_id": sid,
                "workspace_id": row.workspace_id,
                "worktree_id": tree_id,
                "display_root": str(tree),
                "created_at": session.now_iso(),
            }
        )
        assert client.get(_menu(sid) + choice, headers=AUTH).status_code == 409
        assert client.get(_menu(sid), headers=AUTH).json()["skills"] == ["checkout"]
        rig.state.store.update_worktree_state(tree_id, "ready", "removing", session.now_iso())
        assert client.get(_menu(sid), headers=AUTH).status_code == 409


def test_codex_draft_and_open_chat_before_launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    preview = AsyncMock(return_value={"skills": ["daily"]})
    monkeypatch.setattr(CodexConversations, "preview_skills", preview)
    with _client(rig) as client, authed(client) as ws:
        for query in ["codex&path=other", "codex&skills=claude", "other", "codex&project_id=bad"]:
            assert client.get(_menu(sid, query), headers=AUTH).status_code == 400
        preview.assert_not_awaited()
        assert client.get(_menu(sid, "codex"), headers=AUTH).json()["skills"] == ["daily"]
        preview.assert_awaited_once_with(rig.vault)
        assert rig.state.store.codex_session(sid) is None
        _open(ws, sid, provider="codex")
        assert client.get(_menu(sid), headers=AUTH).status_code == 409
        assert client.get(_menu(sid, "codex"), headers=AUTH).json()["skills"] == ["daily"]
        assert preview.await_count == 2

        async def replace_root(_cwd: Path) -> dict[str, object]:
            rig.vault.rename(tmp_path / "original")
            rig.vault.mkdir()
            return {"skills": ["stale"]}

        preview.side_effect = replace_root
        stale = client.get(_menu(sid, "codex"), headers=AUTH)
        assert stale.status_code == 409 and "stale" not in stale.text
        assert client.get(_menu(sid, "codex"), headers=AUTH).status_code == 409
        assert preview.await_count == 3
