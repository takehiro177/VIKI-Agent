"""The Kanban card a chat's named worktree serves (`create_named(card=...)`, `CardLink`,
`WorktreeView.card`): one link row for the made tree, none left behind by `ref_not_found`,
`branch_exists` or a failed add, the card on `view` and `views` (None without one, read in one
`worktree_cards` call for all trees), and a removed then restored tree keeping it. All against
real repositories in `tmp_path`, with the rig of `test_worktree_home.py`."""

from __future__ import annotations

from pathlib import Path

import pytest

from tests.workspace_code.test_code_git import _git
from tests.workspace_code.test_worktree_home import OWNER, Home, _home, needs_git
from tests.workspace_code.test_worktree_home_cleanup import (
    OLD,
    _age,
    _restore,
    _verdicts,
)
from tests.workspace_code.test_worktree_home_cleanup import (
    _home as _cleanup_home,
)
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent.automation.kanban import card_key
from viki_agent.code.worktrees import CardLink, Worktree, WorktreeError, WorktreeView
from viki_agent.storage import SessionStore

VAULT = "22222222-2222-4222-8222-222222222222"
REF = "kanban/Fix the parser.md"
CARD = CardLink(VAULT, REF)


def _links(store: SessionStore) -> list[tuple[str, str, str, str, str]]:
    """Every link row, whatever its worktree, as stored."""
    with store._connection() as connection:  # pyright: ignore[reportPrivateUsage]
        return [
            tuple(row)
            for row in connection.execute(
                "SELECT worktree_id,vault_id,card_ref,card_key,linked_at FROM worktree_cards "
                "ORDER BY worktree_id"
            ).fetchall()
        ]


async def _make(
    home: Home,
    name: str = "proof-1",
    *,
    card: CardLink | None = CARD,
    base: str | None = None,
    branch: str | None = None,
) -> Worktree:
    workspace = home.rig.workspaces.get(home.rig.workspace_id, kind="code")
    return await home.rig.service.create_named(
        home.rig.workspace_id,
        workspace.policy_revision,
        workspace.root.physical_id,
        home.folder,
        home.scratch_root,
        name,
        base=base,
        branch=branch,
        purpose="",
        owner_session=OWNER,
        card=card,
    )


async def _refusal(home: Home, **kwargs: object) -> str:
    with pytest.raises(WorktreeError) as refused:
        await _make(home, **kwargs)  # type: ignore[arg-type]
    return refused.value.code


@needs_git
async def test_create_named_with_a_card_leaves_exactly_one_link_for_the_tree(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    other = await _make(home, "plain-1", card=None)

    made = await _make(home, "proof-1")

    assert _links(home.rig.store) == [
        (made.worktree_id, VAULT, REF, card_key(VAULT, REF), made.created_at)
    ]
    assert home.rig.store.worktree_cards([made.worktree_id, other.worktree_id]) == {
        made.worktree_id: {"vault_id": VAULT, "card_ref": REF, "card_key": card_key(VAULT, REF)}
    }


@needs_git
async def test_create_named_without_a_card_writes_no_link(tmp_path: Path) -> None:
    home = _home(tmp_path)
    await _make(home, card=None)
    assert _links(home.rig.store) == []


@needs_git
async def test_ref_not_found_leaves_no_link(tmp_path: Path) -> None:
    home = _home(tmp_path)
    assert await _refusal(home, base="nope") == "ref_not_found"
    assert home.rows() == [] and _links(home.rig.store) == []


@needs_git
async def test_branch_exists_leaves_no_link(tmp_path: Path) -> None:
    home = _home(tmp_path)
    _git(home.root, "branch", "taken")
    assert await _refusal(home, branch="taken") == "branch_exists"
    assert home.rows() == [] and _links(home.rig.store) == []


@needs_git
async def test_a_failed_add_leaves_no_link(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = _home(tmp_path)
    real = home.rig.git.git

    def failing(root: Path, *args: str, timeout: float = 5.0) -> str:
        if "add" in args and "worktree" in args:
            raise RuntimeError("git worktree add failed")
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(home.rig.git, "git", failing)
    assert await _refusal(home) == "git_failed"
    home.assert_untouched()
    assert _links(home.rig.store) == []


@needs_git
async def test_view_and_views_carry_the_card_and_none_without_one(tmp_path: Path) -> None:
    home = _home(tmp_path)
    plain = await _make(home, "plain-1", card=None)
    linked = await _make(home, "proof-1")
    service = home.rig.service

    one, two = service.view(linked.worktree_id), service.view(plain.worktree_id)
    assert one is not None and one.card == CARD
    assert two is not None and two.card is None
    views, truncated = service.views()
    assert not truncated
    assert {view.worktree_id: view.card for view in views} == {
        linked.worktree_id: CARD,
        plain.worktree_id: None,
    }


@needs_git
async def test_views_read_the_cards_of_all_trees_in_one_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    for index in range(3):
        await _make(home, f"proof-{index}", card=CardLink(VAULT, f"kanban/card-{index}.md"))
    store = home.rig.store
    real = store.worktree_cards
    calls: list[int] = []

    def counting(worktree_ids: list[str]) -> object:
        calls.append(len(worktree_ids))
        return real(worktree_ids)

    monkeypatch.setattr(store, "worktree_cards", counting)

    views, _ = home.rig.service.views()

    assert calls == [3]
    assert sorted(view.card.ref for view in views if view.card) == [
        "kanban/card-0.md",
        "kanban/card-1.md",
        "kanban/card-2.md",
    ]


@needs_git
async def test_a_removed_then_restored_tree_keeps_its_card(tmp_path: Path) -> None:
    home = _cleanup_home(tmp_path)
    workspace = home.rig.workspaces.get(home.rig.workspace_id, kind="code")
    made = await home.rig.service.create_named(
        home.rig.workspace_id,
        workspace.policy_revision,
        workspace.root.physical_id,
        home.folder,
        home.scratch_root,
        "proof-1",
        base=None,
        branch=None,
        purpose="",
        owner_session=OWNER,
        card=CARD,
    )
    tree = Path(made.path)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(tree, OLD)
    assert _verdicts(await home.rig.service.sweep()) == {made.worktree_id: ("archive", "dirty")}
    assert home.rig.state(made.worktree_id) == "removed"
    removed = home.rig.service.view(made.worktree_id)
    assert removed is not None and removed.state == "removed" and removed.card == CARD

    await _restore(home, made)

    restored = home.rig.service.view(made.worktree_id)
    assert restored is not None and restored.state == "ready" and restored.card == CARD
    assert len(_links(home.rig.store)) == 1
    assert [view.card for view in home.rig.service.views()[0]] == [CARD]


def test_card_link_is_frozen_and_the_view_field_defaults_to_none() -> None:
    with pytest.raises(AttributeError):
        CARD.ref = "x"  # type: ignore[misc]
    fields = WorktreeView.__dataclass_fields__
    assert list(fields)[-1] == "card" and fields["card"].default is None
