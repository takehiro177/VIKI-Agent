"""`WorktreeService.finish_merged` on a Kanban card's Bot copy (AC-7): after the window's Merge,
the copy is released when no run of its card is live (`card_busy` otherwise, nothing changed),
then settled remove-only: a tree proven merged goes with its scratch and local branch and its
release finishes (`former`); dirty, unpushed or unproven work stays, released, never archived. A
plain Bot copy still refuses as before. Real Git in synthetic folders, on the release tests' rig
(one CodeGit that knows the store's Bot copies, the folder's baseline saved)."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from tests.messaging.test_bots import _STAMP, _bot
from tests.persistence.test_storage_bot_code import _insert
from tests.workspace_code.test_bot_copy_release import (
    _binding_state,
    _bots,
    _copy,
    _rig,
    _task_session,
)
from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_worktree_finish_merged import OneMerge
from tests.workspace_code.test_worktree_removal import FakeActor
from tests.workspace_code.test_worktree_sweep import Rig, _archive, _branches, push_commit
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    deleted,
    needs_git,
)
from viki_agent.automation.kanban import card_key
from viki_agent.code.merge_proof import NoPrIndex
from viki_agent.code.worktrees import Worktree, WorktreeError

REF = "kanban/Fix login.md"


class Card:
    """A card copy on its rig: the Bot, its Start session and the tree."""

    def __init__(self, rig: Rig, bot: dict[str, Any], start: str, worktree: Worktree) -> None:
        self.rig, self.bot, self.start, self.worktree = rig, bot, start, worktree
        self.vault: str = bot["workspace_id"]
        self.key = card_key(self.vault, REF)

    def run(self, *, state: str) -> None:
        """A check run of the card, as the window's claim writes it."""
        with self.rig.store._connection(write=True) as connection:
            _insert(
                connection,
                "card_runs",
                {
                    "run_id": str(uuid.uuid4()),
                    "workspace_id": self.vault,
                    "bot_id": self.bot["bot_id"],
                    "session_id": str(uuid.uuid4()),
                    "thread_id": None,
                    "card_key": self.key,
                    "ref": REF,
                    "kind": "check",
                    "review_key": "b" * 64,
                    "state": state,
                    "started_at": _STAMP,
                    "ended_at": None if state == "live" else _STAMP,
                },
            )


async def _card(rig: Rig, *, linked: bool = True) -> Card:
    """A hooks-off Bot copy bound to a task session, linked to the card at `REF` as `BotCode`'s
    card insert links it; without `linked`, a plain Bot copy."""
    bot = _bot(_bots(rig))
    start = _task_session(rig, bot, 5)
    worktree = await _copy(rig, bot, session_id=start)
    card = Card(rig, bot, start, worktree)
    if linked:
        with rig.store._connection(write=True) as connection:
            _insert(
                connection,
                "worktree_cards",
                {
                    "worktree_id": worktree.worktree_id,
                    "vault_id": card.vault,
                    "card_ref": REF,
                    "card_key": card.key,
                    "linked_at": _STAMP,
                },
            )
        assert rig.store.is_card_copy(worktree.worktree_id)
    return card


def _head(path: Path, ref: str = "HEAD") -> str:
    return _git(path, "rev-parse", ref).strip()


def _assert_kept(card: Card, branch_head: str, binding: str) -> None:
    """The tree, its row and its branch as `finish_merged` found them, nothing archived, no
    spawn block left, the copy's binding `binding`."""
    rig, worktree = card.rig, card.worktree
    assert Path(worktree.path).is_dir()
    assert rig.state(worktree.worktree_id) == "ready"
    assert _head(rig.repo, f"refs/heads/{worktree.branch}") == branch_head
    assert _archive(rig, worktree.worktree_id) == ""
    assert not rig.roots.blocked(worktree.worktree_id)
    assert _binding_state(rig, worktree) == binding


@needs_git
async def test_a_proven_merge_releases_the_card_copy_and_removes_it(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    card = await _card(rig)
    card.run(state="ended")  # a check that passed: its run is over
    worktree = card.worktree
    head = push_commit(rig, worktree)

    decision = await rig.service.finish_merged(
        worktree.worktree_id, OneMerge(worktree.branch, head)
    )

    assert (decision.worktree_id, decision.action, decision.reason) == (
        worktree.worktree_id,
        "remove",
        "merged",
    )
    assert rig.state(worktree.worktree_id) == "removed"
    assert not Path(worktree.path).exists()
    assert worktree.branch not in _branches(rig)
    assert _archive(rig, worktree.worktree_id) == ""
    assert _binding_state(rig, worktree) == "former"
    assert not rig.roots.blocked(worktree.worktree_id)
    await deleted(rig.service)
    assert list(rig.area.iterdir()) == []


def _dirty(card: Card) -> None:
    (Path(card.worktree.path) / "a.txt").write_text("edited, not committed\n", encoding="utf-8")


def _unpushed(card: Card) -> None:
    tree = Path(card.worktree.path)
    (tree / "later.txt").write_text("only here\n", encoding="utf-8")
    _commit(tree, "later")


KEEPS: list[tuple[str, Callable[[Card], None], bool, str]] = [
    ("dirty", _dirty, True, "dirty"),
    ("unpushed", _unpushed, True, "unpushed"),
    ("unproven", lambda _card: None, False, "not_merged"),
]


@needs_git
@pytest.mark.parametrize(
    ("change", "known", "reason"),
    [(change, known, reason) for _id, change, known, reason in KEEPS],
    ids=[name for name, *_rest in KEEPS],
)
async def test_unproven_work_stays_released_and_is_never_archived(
    tmp_path: Path, change: Callable[[Card], None], known: bool, reason: str
) -> None:
    rig = _rig(tmp_path)
    card = await _card(rig)
    worktree = card.worktree
    head = push_commit(rig, worktree)
    change(card)
    branch_head = _head(Path(worktree.path))
    prs = OneMerge(worktree.branch, head) if known else NoPrIndex()

    decision = await rig.service.finish_merged(worktree.worktree_id, prs)

    assert (decision.worktree_id, decision.action, decision.reason) == (
        worktree.worktree_id,
        "keep",
        reason,
    )
    _assert_kept(card, branch_head, "released")
    if change is _dirty:
        text = (Path(worktree.path) / "a.txt").read_text(encoding="utf-8")
        assert text == "edited, not committed\n"


LIVE = ["live_run", "live_driver", "live_chat"]


@needs_git
@pytest.mark.parametrize("live", LIVE)
async def test_a_live_card_keeps_its_copy_bound_and_untouched(tmp_path: Path, live: str) -> None:
    """A live check run of the card, a driver still running in the copy (`in_use`) or the
    Start chat's live process: `card_busy`, and nothing is released or removed."""
    busy: set[str] = set()
    actors: dict[str, FakeActor] = {}
    rig = _rig(tmp_path, in_use=busy.__contains__, actor=actors.get)
    card = await _card(rig)
    worktree = card.worktree
    head = push_commit(rig, worktree)
    if live == "live_run":
        card.run(state="live")
    elif live == "live_driver":
        busy.add(worktree.worktree_id)
    else:
        actors[card.start] = FakeActor(live=True)

    with pytest.raises(WorktreeError) as refused:
        await rig.service.finish_merged(worktree.worktree_id, OneMerge(worktree.branch, head))

    assert refused.value.code == "card_busy"
    _assert_kept(card, head, "bound")


@needs_git
async def test_a_plain_bot_copy_still_refuses(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    card = await _card(rig, linked=False)
    worktree = card.worktree
    head = push_commit(rig, worktree)

    with pytest.raises(WorktreeError) as refused:
        await rig.service.finish_merged(worktree.worktree_id, OneMerge(worktree.branch, head))

    assert refused.value.code == "bot_copy_root"
    _assert_kept(card, head, "bound")
