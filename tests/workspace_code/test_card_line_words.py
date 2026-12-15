"""Every refusal code a card-line route can answer has words in the window.

`card_line_api.STATUS` is the codes the Start, Publish and Release routes answer. The window words
a code from `kanban.refusal.<code>` in `frontend/src/i18n/kanban.ts`, else
`projects.refusal.<code>` in `projects.ts`, else the generic "That did not work" line. A code that
reads as the generic line hides what the owner can do next, so a new code needs words, or a line in
`NEVER_ON_THE_CARD` that says why it cannot reach a card.
"""

from __future__ import annotations

import re
from pathlib import Path

from viki_agent.code.card_line_api import STATUS

I18N = Path(__file__).parent.parent.parent / "frontend" / "src" / "i18n"

# Codes that live in `STATUS` only because it spreads the pull request, commit, integrate and file
# routes' maps. No card-line service raises them, so a card never shows one.
_INHERITED = "inherited from the commit, integrate or file routes' maps; no card route raises it"
NEVER_ON_THE_CARD: dict[str, str] = {
    **dict.fromkeys(
        (
            "commit_refused",
            "detached_target",
            "dirty_target",
            "invalid_message",
            "invalid_path",
            "merge_failed",
            "not_a_file",
            "not_fast_forward",
            "private_path",
            "too_many_paths",
            "unrelated_staged",
            "unsupported_change",
            "unsupported_path",
            "up_to_date",
            "not_repository_root",
        ),
        _INHERITED,
    ),
    "invalid_query": "the window sends no query string on these routes",
    "too_large": "the three bodies are fixed-shape and far below the size limit",
}


def _worded() -> set[str]:
    kanban = (I18N / "kanban.ts").read_text(encoding="utf-8")
    projects = (I18N / "projects.ts").read_text(encoding="utf-8")
    return set(re.findall(r'"kanban\.refusal\.([a-z_]+)"', kanban)) | set(
        re.findall(r'"projects\.refusal\.([a-z_]+)"', projects)
    )


def test_every_card_line_refusal_code_has_window_words() -> None:
    worded = _worded()
    unworded = sorted(
        code for code in STATUS if code not in worded and code not in NEVER_ON_THE_CARD
    )
    assert unworded == [], (
        "add kanban.refusal.<code> to frontend/src/i18n/kanban.ts (and the code to "
        "CARD_LINE_REFUSALS), or list the code in NEVER_ON_THE_CARD with its reason"
    )


def test_the_allowlist_holds_only_unworded_codes_the_routes_still_name() -> None:
    worded = _worded()
    assert sorted(code for code in NEVER_ON_THE_CARD if code not in STATUS) == []
    assert sorted(code for code in NEVER_ON_THE_CARD if code in worded) == []


def test_an_automatic_starts_codes_answer_409() -> None:
    for code in (
        "auto_off",
        "auto_vault_off",
        "auto_held",
        "auto_full",
        "card_started",
        "card_seat",
        "auto_budget",
        "retry_early",
        "retry_used",
        "ops_busy",
        "ops_capped",
        "ops_given",
        "owner_stopped",
    ):
        assert STATUS[code] == 409, code


def test_an_automatic_publishs_codes_answer_409_and_are_worded() -> None:
    """The window's automatic publish shows these on the card, so none is in the allowlist."""
    worded = _worded()
    for code in ("auto_unchecked", "auto_moved", "auto_done", "auto_ci", "auto_foreign"):
        assert STATUS.get(code) == 409, code
        assert code in worded and code not in NEVER_ON_THE_CARD, code


def test_the_codes_the_owner_can_fix_are_worded() -> None:
    worded = _worded()
    for code in ("card_worktree_stuck", "card_cleaning", "push_unknown", "main_chat", "limit"):
        assert code in worded, code
