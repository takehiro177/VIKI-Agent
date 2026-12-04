"""The agent surface's card link: `POST worktrees` with `card` names the Kanban card a new worktree
serves, a ref in the launch's active vault checked before any folder is made, and every worktree
row a chat reads carries the tree's `card`.

The vault is the rig's real active vault folder, read by the surface's own `VaultService`; the
worktree service is the recording stand-in of `test_agent_api_worktrees`."""

from __future__ import annotations

import os
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_agent_api import Rig, code
from tests.app.test_agent_api_projects import rig_with, tree
from tests.app.test_agent_api_worktrees import Trees, new_body, post, trusted_rig
from viki_agent.app import agent_api
from viki_agent.code.worktrees import CardLink
from viki_agent.vaults.vault import ScanResult, VaultError, VaultService

REF = "kanban/Fix login loop.md"


def card_file(tmp_path: Path, tags: str = "[owner/research]", ref: str = REF) -> Path:
    """A card in the rig's active vault (`tmp_path/vault`), with its path."""
    path = tmp_path / "vault" / ref
    path.parent.mkdir(parents=True, exist_ok=True)
    # The extended-length prefix lets a path past MAX_PATH be written on Windows.
    target = Path("\\\\?\\" + str(path)) if os.name == "nt" else path
    target.write_bytes(f"---\nstatus: todo\ntags: {tags}\n---\n\n# Fix login loop\n".encode())
    return path


def nothing_made(rig: Rig, fake: Trees, work: Path) -> bool:
    return fake.calls == [] and not work.exists() and rig.journal() == [] and rig.held() == []


def test_new_with_a_card_links_the_tree_to_it_and_leaves_the_card_as_it_was(
    tmp_path: Path,
) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    path = card_file(tmp_path, "[owner/research, project/demo-app]")
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    response = post(rig, "worktrees", new_body(card=REF))
    assert response.status_code == 201
    assert response.json()["worktree"]["card"] == {"vault_id": rig.workspace_id, "ref": REF}
    [call] = fake.calls_of("create_named")
    assert call[-1] == CardLink(rig.workspace_id, REF)
    assert (path.read_bytes(), path.stat().st_mtime_ns) == before


def test_a_card_without_project_tags_links_too(tmp_path: Path) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    card_file(tmp_path)
    assert post(rig, "worktrees", new_body(card=REF)).status_code == 201
    assert fake.calls_of("create_named")[0][-1] == CardLink(rig.workspace_id, REF)


def test_new_without_a_card_links_none(tmp_path: Path) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    response = post(rig, "worktrees", new_body())
    assert response.status_code == 201
    assert response.json()["worktree"]["card"] is None
    assert fake.calls_of("create_named")[0][-1] is None


@pytest.mark.parametrize("card", [5, ["kanban/a.md"], {"ref": REF}, True])
def test_a_card_that_is_not_a_string_is_refused_before_anything(tmp_path: Path, card: Any) -> None:
    rig, fake, _workspace_id, work = trusted_rig(tmp_path)
    assert code(post(rig, "worktrees", new_body(card=card))) == (400, "invalid_input")
    assert nothing_made(rig, fake, work)


@pytest.mark.parametrize(
    ("ref", "tags", "refusal", "on_disk"),
    [
        # On disk at the odd name, so only `card_nameable` stands between it and a link.
        pytest.param("kanban/Fix​ login loop.md", "[]", "card_not_found", True, id="invisible"),
        pytest.param("kanban/" + "a" * 196 + ".md", "[]", "card_not_found", True, id="over-cap"),
        pytest.param("notes/Fix login loop.md", "[]", "card_not_found", False, id="not-kanban"),
        pytest.param("kanban/Missing.md", "[]", "card_not_found", False, id="missing"),
        pytest.param(
            "kanban/fix login loop.md", "[]", "card_not_found", False, id="other-spelling"
        ),
        pytest.param(REF, "[project/other]", "card_other_project", False, id="other-project"),
    ],
)
def test_a_card_refusal_makes_no_folder_and_no_tree(
    tmp_path: Path, ref: str, tags: str, refusal: str, on_disk: bool
) -> None:
    rig, fake, _workspace_id, work = trusted_rig(tmp_path)
    card_file(tmp_path, tags)
    if on_disk:
        card_file(tmp_path, tags, ref)
    response = post(rig, "worktrees", new_body(card=ref))
    status, message = agent_api._REFUSALS[refusal]
    assert code(response) == (status, refusal)
    assert response.json()["error"]["message"] == message
    assert nothing_made(rig, fake, work)


def test_the_refusals_are_the_designed_ones() -> None:
    assert {key: agent_api._REFUSALS[key] for key in ("card_not_found", "card_other_project")} == {
        "card_not_found": (404, "That isn't a card on Kanban in this vault."),
        "card_other_project": (409, "That card's project tags name another project."),
    }
    assert agent_api._REFUSALS["vault_unavailable"] == (
        409,
        "VIKI Agent can't read the vault's Kanban just now.",
    )


def test_an_unreadable_vault_is_vault_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig, fake, _workspace_id, work = trusted_rig(tmp_path)
    card_file(tmp_path)

    def failing(_self: VaultService, _workspace_id: str, **_kwargs: Any) -> ScanResult:
        raise VaultError("root_unavailable")

    monkeypatch.setattr(VaultService, "scan", failing)
    assert code(post(rig, "worktrees", new_body(card=REF))) == (409, "vault_unavailable")
    assert nothing_made(rig, fake, work)


@pytest.mark.parametrize("active", ["chat_only", "code"])
def test_an_active_workspace_that_is_no_vault_is_vault_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, active: str
) -> None:
    rig, fake, _workspace_id, work = trusted_rig(tmp_path)
    card_file(tmp_path)
    resolved = rig.workspaces.resolve_active()
    if active == "chat_only":
        resolved = replace(resolved, chat_only=True)
    else:
        resolved = replace(resolved, workspace=replace(resolved.workspace, kind="code"))
    monkeypatch.setattr(rig.workspaces, "resolve_active", lambda: resolved)
    assert code(post(rig, "worktrees", new_body(card=REF))) == (409, "vault_unavailable")
    assert nothing_made(rig, fake, work)


def test_the_request_s_own_fields_and_trust_are_checked_before_the_card(tmp_path: Path) -> None:
    rig, fake, _workspace_id, work = trusted_rig(tmp_path)
    bad_name = post(rig, "worktrees", new_body(name="Bad Name", card="kanban/Missing.md"))
    assert code(bad_name) == (400, "invalid_name")
    assert nothing_made(rig, fake, work)
    (tmp_path / "untrusted").mkdir()
    untrusted_fake = Trees()
    untrusted, _id, untrusted_work, _root = rig_with(tmp_path / "untrusted", untrusted_fake)
    refused = post(untrusted, "worktrees", new_body(card="kanban/Missing.md"))
    assert code(refused) == (409, "trust_required")
    assert nothing_made(untrusted, untrusted_fake, untrusted_work)


def test_worktree_rows_a_chat_reads_carry_the_card(tmp_path: Path) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    link = CardLink(rig.workspace_id, REF)
    fake.rows = [
        replace(tree("linked", workspace_id), card=link),
        tree("plain", workspace_id),
    ]
    wanted = {"linked": {"vault_id": rig.workspace_id, "ref": REF}, "plain": None}
    listed = rig.send("GET", "worktrees").json()["worktrees"]
    assert {row["name"]: row["card"] for row in listed} == wanted
    shown = rig.send("GET", "projects/demo-app").json()["worktrees"]
    assert {row["name"]: row["card"] for row in shown} == wanted
