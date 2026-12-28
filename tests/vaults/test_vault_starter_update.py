"""Acceptance test for `VaultBootstrap.starter_plan` (plan section 4): a real "viki" vault
pinned at a historical version, with one owner edit and one owner deletion, classified end to
end against the real shipped `starter-history.json` — then "reviewed" to the current version
and re-classified, proving the whole update loop closes.

The vault is built from the real history (`starter.load_history`, not a synthetic `History`,
which `test_starter_update.py` already covers): every version-5 target's own historical text,
with AGENTS.md and CLAUDE.md filled the way `starter.render` fills them. `starter_plan` itself
must never write anything: a tree snapshot before and after each call is asserted equal.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path

import pytest

from tests.app.test_workspaces import COMMAND, OTHER_COMMAND, service_at
from tests.vaults.test_vault_storage import RESOURCES, _dying_mkdir, bootstrap_at, snapshot
from viki_agent import vault_storage
from viki_agent.vault_storage import MANIFEST, VaultBootstrap
from viki_agent.vaults import starter, starter_update
from viki_agent.workspaces import WorkspaceError

HISTORY = starter.load_history(RESOURCES / starter.HISTORY_FILE)
FROM_VERSION = 5

# One of the five skills whose shipped text actually changed between v5 and the current
# version (verified against the real history below): the owner's own edit lands here, so the
# plan must call it "merge", never "replace".
EDITED_SKILL = ".claude/skills/kanban/SKILL.md"
# A template whose shipped text never changed: deleting it must read as "the owner removed it".
DELETED_TEMPLATE = "_templates/area.md"
# Shipped only after v5: absent from a v5 vault by construction, so the plan must offer to
# "add" it.
NEW_SKILL = ".claude/skills/viki-agent/SKILL.md"
WEEKLY = ".claude/skills/weekly/SKILL.md"
OWNER_NOTE = "\n<!-- the owner's own note: not part of any shipped version -->\n"

assert EDITED_SKILL in HISTORY.versions[FROM_VERSION]
assert DELETED_TEMPLATE in HISTORY.versions[FROM_VERSION]
assert NEW_SKILL not in HISTORY.versions[FROM_VERSION]
assert HISTORY.text_at(FROM_VERSION, EDITED_SKILL) != HISTORY.text_at(
    starter.STARTER_VERSION, EDITED_SKILL
)
assert HISTORY.text_at(FROM_VERSION, DELETED_TEMPLATE) == HISTORY.text_at(
    starter.STARTER_VERSION, DELETED_TEMPLATE
)


def _text_at(version: int, target: str, vault_id: str, persona_values: dict[str, str]) -> str:
    """`target`'s own last text at `version`, filled the way `starter.render` fills it."""
    text = HISTORY.text_at(version, target)
    assert text is not None
    if target == "AGENTS.md":
        return starter.fill(text, persona_values)
    if target == "CLAUDE.md":
        return starter.fill_vault_id(text, vault_id)
    return text


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def _drop_later_files(destination: Path, version: int) -> None:
    """`create` writes the current starter, so take out what ships only after `version`."""
    for target in starter.MANAGED:
        if target not in HISTORY.versions[version]:
            destination.joinpath(*target.split("/")).unlink()


def _build_v5_vault(tmp_path: Path) -> tuple[VaultBootstrap, str, Path, str]:
    """A "viki" vault whose every `MANAGED` file is its own v5 text (AGENTS.md and CLAUDE.md
    filled), with a manifest naming version 5 and those files' own hashes, `EDITED_SKILL`
    overwritten with the owner's own text, `DELETED_TEMPLATE` removed, and `NEW_SKILL` and the
    other files that ship only later never written at all."""
    bootstrap = bootstrap_at(tmp_path)
    workspace, _created, _files = bootstrap.create(
        COMMAND, "V5 Vault", None, None, "en", True, template="viki"
    )
    destination = Path(workspace.root.display)
    vault_id = workspace.portable_id
    assert vault_id is not None
    persona_values = starter.StarterFill(
        assistant_name="Aria",
        address="Boss",
        language="English",
        vault_id=vault_id,
        date="2026-01-01",
    ).values()

    manifest_files: dict[str, str] = {}
    for target in HISTORY.versions[FROM_VERSION]:
        text = _text_at(FROM_VERSION, target, vault_id, persona_values)
        _write(destination.joinpath(*target.split("/")), text)
        manifest_files[target] = starter.text_sha(text)

    _drop_later_files(destination, FROM_VERSION)
    edited_path = destination.joinpath(*EDITED_SKILL.split("/"))
    _write(edited_path, edited_path.read_text(encoding="utf-8") + OWNER_NOTE)
    destination.joinpath(*DELETED_TEMPLATE.split("/")).unlink()

    manifest_path = destination / MANIFEST
    document = json.loads(manifest_path.read_text(encoding="utf-8"))
    document["starter"] = {
        "name": starter.STARTER_NAME,
        "version": FROM_VERSION,
        "files": manifest_files,
    }
    _write(manifest_path, json.dumps(document, ensure_ascii=False, indent=2) + "\n")
    return bootstrap, workspace.workspace_id, destination, vault_id


# FX5 N1: `NEW_SKILL` got two shas at v7 itself (commit 1b263798 edited it mid-version, without
# a version bump) -- a vault created from the older one must still be offered the newer text.
assert len(HISTORY.versions[7][NEW_SKILL]) == 2

# What a vault holding v7's own last texts is offered: every managed file whose shipped text
# changed after v7, AGENTS.md aside (only its version-number line changed, and its rules compare
# version-insensitively). v9 added the viki-agent skill's dictation commands; v10 changed
# /kanban's step 2; v23 added the card template's `## Request` section. V25 adds the
# weekly starter check. V30 keeps decisions as notes: the skills, agents and templates below
# look for them, draft them or link them.
CHANGED_SINCE_V7 = frozenset(
    target
    for target in starter.MANAGED
    if target != "AGENTS.md"
    and target in HISTORY.versions[7]
    and HISTORY.text_at(7, target) != HISTORY.text_at(starter.STARTER_VERSION, target)
)
assert {
    EDITED_SKILL,
    NEW_SKILL,
    WEEKLY,
    "_templates/card.md",
    ".claude/agents/curator.md",
    ".claude/agents/librarian.md",
    ".claude/skills/connect/SKILL.md",
    ".claude/skills/daily/SKILL.md",
    ".claude/skills/inbox/SKILL.md",
    ".claude/skills/lint/SKILL.md",
    ".claude/skills/research/SKILL.md",
    ".claude/skills/retro/SKILL.md",
    ".claude/skills/think/SKILL.md",
    "_templates/person.md",
    "_templates/project.md",
    "_templates/weekly.md",
} == CHANGED_SINCE_V7

# Files that ship only after v7, which the plan offers to add: V30's skill and template, and
# V32's verifier agent. It takes the place of the checker agent, whose untouched file goes.
ADDED_SINCE_V7 = frozenset(
    target for target in starter.MANAGED if target not in HISTORY.versions[7]
)
assert {
    ".claude/agents/verifier.md",
    ".claude/skills/decide/SKILL.md",
    "_templates/decision.md",
} == ADDED_SINCE_V7
RETIRED_AGENT = ".claude/agents/checker.md"


def _build_historical_vault(
    tmp_path: Path, skill_text: str | None = None, *, version: int = 7
) -> tuple[VaultBootstrap, str, Path, str]:
    """Build a vault from the last shipped texts at `version` and fingerprint the filled files.
    With `skill_text`, use that variant of `NEW_SKILL` instead of its last historical text."""
    bootstrap = bootstrap_at(tmp_path)
    workspace, _created, _files = bootstrap.create(
        COMMAND, f"V{version} Vault", None, None, "en", True, template="viki"
    )
    destination = Path(workspace.root.display)
    vault_id = workspace.portable_id
    assert vault_id is not None
    persona_values = starter.StarterFill(
        assistant_name="Aria",
        address="Boss",
        language="English",
        vault_id=vault_id,
        date="2026-01-01",
    ).values()

    manifest_files: dict[str, str] = {}
    for target in HISTORY.versions[version]:
        if target == NEW_SKILL and skill_text is not None:
            text = skill_text
        else:
            text = _text_at(version, target, vault_id, persona_values)
        _write(destination.joinpath(*target.split("/")), text)
        manifest_files[target] = starter.text_sha(text)
    _drop_later_files(destination, version)

    manifest_path = destination / MANIFEST
    document = json.loads(manifest_path.read_text(encoding="utf-8"))
    document["starter"] = {
        "name": starter.STARTER_NAME,
        "version": version,
        "files": manifest_files,
    }
    _write(manifest_path, json.dumps(document, ensure_ascii=False, indent=2) + "\n")
    return bootstrap, workspace.workspace_id, destination, vault_id


@pytest.mark.parametrize("action", ["replace", "merge", "deleted"])
def test_v24_weekly_check_is_offered_without_changing_the_vault(
    tmp_path: Path, action: str
) -> None:
    bootstrap, workspace_id, root, _ = _build_historical_vault(tmp_path, version=24)
    weekly = root / WEEKLY
    if action == "merge":
        _write(weekly, weekly.read_text(encoding="utf-8") + OWNER_NOTE)
    elif action == "deleted":
        weekly.unlink()

    before = snapshot(root)
    plan = bootstrap.starter_plan(workspace_id)
    assert snapshot(root) == before
    assert plan["from_version"] == 24
    items = plan["items"]
    assert isinstance(items, list)
    offers = [item for item in items if item["path"] == WEEKLY]
    if action == "deleted":
        assert not offers
    else:
        assert plan["notify"] is True
        [offer] = offers
        assert offer["action"] == action
        assert "app.starter_version" in offer["diff"]
        assert OWNER_NOTE not in offer["diff"]


def test_v5_vault_plans_replace_merge_add_editor_then_settles_current(tmp_path: Path) -> None:
    bootstrap, workspace_id, destination, vault_id = _build_v5_vault(tmp_path)

    before = snapshot(destination)
    result = bootstrap.starter_plan(workspace_id)
    assert snapshot(destination) == before

    assert result["state"] == "available"
    assert result["from_version"] == FROM_VERSION
    assert result["to_version"] == starter.STARTER_VERSION
    assert result["notify"] is True

    items = result["items"]
    assert isinstance(items, list)
    by_path = {item["path"]: item for item in items}

    changed = {
        target
        for target in HISTORY.versions[FROM_VERSION]
        if HISTORY.text_at(FROM_VERSION, target) != HISTORY.text_at(starter.STARTER_VERSION, target)
    }
    assert by_path[RETIRED_AGENT]["action"] == "remove"
    replaced = changed - {EDITED_SKILL, "AGENTS.md", RETIRED_AGENT}
    assert replaced  # at least the untouched changed skills and the changed agent file

    for target in replaced:
        assert by_path[target]["action"] == "replace", target
        assert by_path[target]["text"] is None

    assert by_path[EDITED_SKILL]["action"] == "merge"
    assert by_path["AGENTS.md"]["action"] == "editor"
    added = ADDED_SINCE_V7 | {NEW_SKILL}
    for target in added:
        assert by_path[target] == {
            "path": target,
            "action": "add",
            "diff": None,
            "text": starter_update._current_text(RESOURCES, target, vault_id),
        }
    assert DELETED_TEMPLATE not in by_path  # the owner deleted it; leave it gone

    unchanged = set(HISTORY.versions[FROM_VERSION]) - changed - {DELETED_TEMPLATE}
    for target in unchanged:
        assert target not in by_path, target
    # .claude/settings.json is MANUAL_FILES, but its v5 and current texts are the same shipped
    # bytes (verified against the real history above the fixtures), so it is one of `unchanged`
    # here rather than a "manual" item; this assertion fails loudly if that ever stops holding.
    assert ".claude/settings.json" in unchanged

    assert set(by_path) == replaced | added | {EDITED_SKILL, "AGENTS.md", RETIRED_AGENT}
    owner_files = {"Welcome.md", "Home.md", "50-maps/Second Brain MOC.md", "system/log.md"}
    assert not (owner_files & set(by_path))

    agents = result["agents"]
    assert isinstance(agents, dict)
    current_agents = starter_update._current_text(RESOURCES, "AGENTS.md", vault_id)
    disk_agents = (destination / "AGENTS.md").read_text(encoding="utf-8")
    persona = starter.persona_split(disk_agents)
    assert persona is not None
    assert agents["proposal"] == starter.splice(current_agents, persona[1])
    assert agents["sha256"] == hashlib.sha256(disk_agents.encode("utf-8")).hexdigest()

    (destination / RETIRED_AGENT).unlink()
    for target in replaced | added:
        current_text = starter_update._current_text(RESOURCES, target, vault_id)
        _write(destination.joinpath(*target.split("/")), current_text)
    _write(destination / "AGENTS.md", agents["proposal"])
    _write(
        destination / starter.RECORD_FILE,
        f"---\nstarter_version: {starter.STARTER_VERSION}\n---\n\nReviewed.\n",
    )

    before = snapshot(destination)
    settled = bootstrap.starter_plan(workspace_id)
    assert snapshot(destination) == before

    assert settled == {
        "state": "current",
        "from_version": starter.STARTER_VERSION,
        "to_version": starter.STARTER_VERSION,
        "notify": False,
        "items": [],
        "agents": None,
    }


def test_v7_vault_with_last_v7_texts_is_offered_only_what_changed_since(tmp_path: Path) -> None:
    """FX5 point 7(a): a vault whose every file is v7's own last text, reviewed at v7, is offered
    exactly `CHANGED_SINCE_V7` for replacement and `ADDED_SINCE_V7` as new files, plus a review of
    the changed AGENTS.md rules."""
    bootstrap, workspace_id, destination, _vault_id = _build_historical_vault(tmp_path)
    before = snapshot(destination)
    result = bootstrap.starter_plan(workspace_id)
    assert snapshot(destination) == before

    assert result["state"] == "available"
    assert result["notify"] is True
    # v14 added a rules bullet, so the unedited AGENTS.md is offered the current text.
    agents = result["agents"]
    assert isinstance(agents, dict)
    current_agents = starter_update._current_text(RESOURCES, "AGENTS.md", _vault_id)
    disk_agents = (destination / "AGENTS.md").read_text(encoding="utf-8")
    persona = starter.persona_split(disk_agents)
    assert persona is not None
    assert agents["proposal"] == starter.splice(current_agents, persona[1])
    items = result["items"]
    assert isinstance(items, list)
    assert {item["path"]: item["action"] for item in items} == {
        RETIRED_AGENT: "remove",
        **dict.fromkeys(CHANGED_SINCE_V7, "replace"),
        **dict.fromkeys(ADDED_SINCE_V7, "add"),
        "AGENTS.md": "editor",
    }


def test_v7_vault_with_owner_edited_agents_rules_still_gets_no_merge_for_the_bump(
    tmp_path: Path,
) -> None:
    """R1 round 3 N3: an AGENTS.md whose rules the owner edited takes the merge path only when
    the merge base's rules actually differ; v7's last template differs from the current one only
    by the version number on line 1, which the comparison ignores, so the bump alone offers no
    merge and the owner's edit is left untouched. What changed since v7 is still offered, as for
    an unedited v7 vault."""
    bootstrap, workspace_id, destination, _vault_id = _build_historical_vault(tmp_path)
    agents = destination / "AGENTS.md"
    _write(agents, agents.read_text(encoding="utf-8") + "\n- My own rule, added by the owner.\n")
    before = snapshot(destination)
    result = bootstrap.starter_plan(workspace_id)
    assert snapshot(destination) == before

    assert result["state"] == "available"
    # v14 added a rules bullet, so the owner's edited AGENTS.md now takes the merge path.
    items = result["items"]
    assert isinstance(items, list)
    assert {item["path"]: item["action"] for item in items} == {
        RETIRED_AGENT: "remove",
        **dict.fromkeys(CHANGED_SINCE_V7, "replace"),
        **dict.fromkeys(ADDED_SINCE_V7, "add"),
        "AGENTS.md": "merge",
    }


def test_v7_vault_with_the_first_v7_skill_text_offers_that_replace_too(tmp_path: Path) -> None:
    """FX5 point 7(b), N1's own scenario: a vault created early in v7 -- before commit
    1b263798 edited `.claude/skills/viki-agent/SKILL.md` mid-version -- must still be offered
    that edit, even though both texts predate STARTER_VERSION. It comes beside what changed
    since v7."""
    first_sha = HISTORY.versions[7][NEW_SKILL][0]
    first_text = HISTORY.texts[first_sha]
    bootstrap, workspace_id, destination, _vault_id = _build_historical_vault(
        tmp_path, skill_text=first_text
    )
    before = snapshot(destination)
    result = bootstrap.starter_plan(workspace_id)
    assert snapshot(destination) == before

    assert result["state"] == "available"
    assert result["notify"] is True
    items = result["items"]
    assert isinstance(items, list)
    assert {item["path"]: item["action"] for item in items} == {
        RETIRED_AGENT: "remove",
        **dict.fromkeys(CHANGED_SINCE_V7 | {NEW_SKILL}, "replace"),
        **dict.fromkeys(ADDED_SINCE_V7, "add"),
        "AGENTS.md": "editor",
    }


@pytest.mark.parametrize("edited", [False, True])
@pytest.mark.parametrize("version", [26, 27, 28, 29, 30])
def test_a_recent_vault_updates_and_keeps_a_checker_the_owner_edited(
    tmp_path: Path, version: int, edited: bool
) -> None:
    bootstrap, workspace_id, root, vault_id = _build_historical_vault(tmp_path, version=version)
    checker = root / RETIRED_AGENT
    if edited:
        _write(checker, checker.read_text(encoding="utf-8") + OWNER_NOTE)
    plan = bootstrap.starter_plan(workspace_id)
    assert (plan["state"], plan["from_version"]) == ("available", version)
    items, agents = plan["items"], plan["agents"]
    assert isinstance(items, list) and isinstance(agents, dict)
    actions = {item["path"]: item["action"] for item in items}
    assert actions.pop("AGENTS.md") == "editor"
    assert actions.pop(RETIRED_AGENT, None) == (None if edited else "remove")
    assert actions[".claude/agents/verifier.md"] == "add"
    assert set(actions.values()) == {"add", "replace"}

    for target in actions:
        _write(root / target, starter_update._current_text(RESOURCES, target, vault_id))
    if not edited:
        checker.unlink()
    _write(root / "AGENTS.md", agents["proposal"])
    record = f"---\nstarter_version: {starter.STARTER_VERSION}\n---\n\nReviewed.\n"
    _write(root / starter.RECORD_FILE, record)
    settled = bootstrap.starter_plan(workspace_id)
    assert (settled["state"], settled["items"]) == ("current", [])
    assert checker.exists() is edited


def test_a_starter_vault_registered_through_open_still_plans(tmp_path: Path) -> None:
    """F8: a vault registered through Open (bootstrap "none" — opened on another machine,
    restored, or re-added) must still learn of starter updates; only a reservation still
    "pending" gives the empty "none" plan."""
    creating = bootstrap_at(tmp_path, service_at(tmp_path))
    workspace, _created, _files = creating.create(
        COMMAND, "Fresh Vault", None, None, "en", True, template="viki"
    )
    destination = Path(workspace.root.display)

    # A different registry (another machine's, or this one's after a restore) that never ran
    # `create`: registering the same real folder through Open leaves `bootstrap == "none"`.
    opener = service_at(tmp_path / "other-machine")
    opened, _reused = opener.register_existing(OTHER_COMMAND, str(destination))
    assert opened.bootstrap == "none"
    opened_bootstrap = bootstrap_at(tmp_path, opener)

    before = snapshot(destination)
    plan = opened_bootstrap.starter_plan(opened.workspace_id)
    assert snapshot(destination) == before

    assert plan["state"] != "none"
    assert plan["state"] == "current"  # a fresh v8 vault, nothing to classify as changed


def test_a_pending_bootstrap_still_plans_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """F8: unlike "none" and "complete", a bootstrap reserved but never finished ("pending")
    has no vault on disk to read yet, so it still gives the empty "none" plan."""
    service = service_at(tmp_path)
    bootstrap = bootstrap_at(tmp_path, service)
    parents = tmp_path / "parents"
    parents.mkdir()
    destination = parents / "Dying Vault"

    monkeypatch.setattr(vault_storage, "_mkdir", _dying_mkdir(destination))
    with pytest.raises(WorkspaceError):
        bootstrap.create(COMMAND, "Dying Vault", str(parents), None, "en", True, template="viki")
    monkeypatch.undo()

    pending = service.by_command(COMMAND)
    assert pending is not None and pending.bootstrap == "pending"
    assert bootstrap.starter_plan(pending.workspace_id) == starter_update.empty_plan("none", None)


def test_plan_at_a_pre_public_manifest_version_merges_without_raising(tmp_path: Path) -> None:
    """FX6 point 3: the shipped history now starts at version 4 (v1-v3 were private-prototype
    only), so a vault whose manifest still names an older version (2) must still plan without
    raising: the owner-edited file gets `merge` with no base (`diff` None) rather than a lookup
    error, since `History.text_at` and every version lookup in `starter_update.py` return None
    for a version the history never recorded."""
    vault_id = "22222222-2222-4222-8222-222222222222"
    target = EDITED_SKILL
    current_text = starter_update._current_text(RESOURCES, target, vault_id)
    _write(tmp_path.joinpath(*target.split("/")), current_text + OWNER_NOTE)
    document = {
        "vault_id": vault_id,
        "starter": {"name": starter.STARTER_NAME, "version": 2, "files": {}},
    }
    result = starter_update.plan(tmp_path, document, HISTORY, RESOURCES)
    items = result["items"]
    assert isinstance(items, list)
    by_path = {item["path"]: item for item in items}
    assert by_path[target] == {
        "path": target,
        "action": "merge",
        "diff": None,
        "text": current_text,
    }


def test_a_vault_folder_replaced_by_a_copy_plans_none(tmp_path: Path) -> None:
    """F11: a probe from the reviewer — rename the vault folder away, then copy it back to the
    same path. The path still holds a byte-identical starter vault, so a plan that merely reads
    `Path(workspace.root.display)` would classify it as before; but its identity (the thing
    `WorkspaceService.current_root` re-checks, the same way every other vault reader does)
    is now a different folder, so the registration no longer resolves and the plan must be
    "none", not whatever the copy's bytes would otherwise classify as."""
    service = service_at(tmp_path)
    bootstrap = bootstrap_at(tmp_path, service)
    workspace, _created, _files = bootstrap.create(
        COMMAND, "Swapped Vault", None, None, "en", True, template="viki"
    )
    destination = Path(workspace.root.display)
    assert service.current_root(workspace) is not None

    moved_away = tmp_path / "moved-away"
    destination.rename(moved_away)
    shutil.copytree(moved_away, destination)  # a new folder, same path, same bytes
    assert service.current_root(workspace) is None  # identity no longer matches

    before = snapshot(destination)
    plan = bootstrap.starter_plan(workspace.workspace_id)
    assert snapshot(destination) == before

    assert plan == starter_update.empty_plan("none", None)


# A hand-built vault: no starter record, planned from a base version the caller names.

PERSON = "_templates/person.md"
BASE = 31
OLD_PERSON = next(
    HISTORY.texts[sha]
    for sha in sorted(HISTORY.shipped(PERSON))
    if HISTORY.texts[sha] != HISTORY.text_at(BASE, PERSON)
)
assert HISTORY.text_at(BASE, PERSON) == HISTORY.text_at(starter.STARTER_VERSION, PERSON)
CHANGED_SINCE_BASE = frozenset(
    target
    for target in starter.MANAGED
    if target != "AGENTS.md"
    and HISTORY.text_at(BASE, target) != HISTORY.text_at(starter.STARTER_VERSION, target)
)
assert CHANGED_SINCE_BASE
# Shipped at `BASE` and no longer today: offered for removal.
RETIRED_SINCE_BASE = frozenset(HISTORY.versions[BASE]) - frozenset(starter.FILES)


def _build_hand_built_vault(tmp_path: Path) -> tuple[VaultBootstrap, str, Path, str]:
    """A vault holding version `BASE`'s files and no `.viki` folder, with its own AGENTS.md and
    one template still at an older shipped text."""
    bootstrap, workspace_id, destination, vault_id = _build_historical_vault(tmp_path, version=BASE)
    shutil.rmtree(destination / ".viki")
    _write(destination / "AGENTS.md", "# My own rules\n")
    _write(destination.joinpath(*PERSON.split("/")), OLD_PERSON)
    return bootstrap, workspace_id, destination, vault_id


def _record(destination: Path, version: int) -> None:
    _write(destination / starter.RECORD_FILE, f"---\nstarter_version: {version}\n---\n")


def _paths(result: dict[str, object]) -> set[str]:
    items = result["items"]
    assert isinstance(items, list)
    return {item["path"] for item in items}


def test_hand_built_vault_is_offered_only_what_changed_since_the_base(tmp_path: Path) -> None:
    bootstrap, workspace_id, destination, _vault_id = _build_hand_built_vault(tmp_path)
    before = snapshot(destination)
    result = bootstrap.starter_plan(workspace_id, base=BASE)
    assert snapshot(destination) == before

    paths = _paths(result)
    assert PERSON not in paths
    assert paths == CHANGED_SINCE_BASE | RETIRED_SINCE_BASE | {"AGENTS.md"}
    assert result["hand_built"] is True
    assert (result["state"], result["notify"], result["from_version"]) == ("available", True, BASE)
    assert bootstrap.starter_plan(workspace_id) == starter_update.empty_plan("none", None)


def test_hand_built_review_record_beats_the_base(tmp_path: Path) -> None:
    bootstrap, workspace_id, destination, _vault_id = _build_hand_built_vault(tmp_path)
    _record(destination, starter.STARTER_VERSION)
    settled = bootstrap.starter_plan(workspace_id, base=BASE)
    assert settled["items"] == []
    assert (settled["state"], settled["notify"]) == ("current", False)
    assert settled["from_version"] == starter.STARTER_VERSION

    _record(destination, BASE - 1)
    assert bootstrap.starter_plan(workspace_id, base=BASE)["from_version"] == BASE - 1
    assert bootstrap.starter_plan(workspace_id, base=BASE - 2)["from_version"] == BASE - 1

    _record(destination, starter.STARTER_VERSION + 1)
    assert bootstrap.starter_plan(workspace_id, base=BASE)["state"] == "newer"


def test_hand_built_base_outside_the_shipped_versions(tmp_path: Path) -> None:
    bootstrap, workspace_id, destination, _vault_id = _build_hand_built_vault(tmp_path)
    newer = bootstrap.starter_plan(workspace_id, base=starter.STARTER_VERSION + 1)
    assert (newer["state"], newer["items"], newer["hand_built"]) == ("newer", [], True)

    destination.joinpath(*DELETED_TEMPLATE.split("/")).unlink()
    oldest = bootstrap.starter_plan(workspace_id, base=1)
    items = oldest["items"]
    assert isinstance(items, list)
    by_path = {item["path"]: item for item in items}
    assert by_path[DELETED_TEMPLATE]["action"] == "add"
    assert by_path[DELETED_TEMPLATE]["text"]


@pytest.mark.parametrize(
    ("manifest", "planned"),
    [
        ('{"vault_id": "x"}', True),
        ('{"starter": {"name": "other"}}', False),
        ('{"starter": null}', False),
        ("not json", False),
    ],
)
def test_hand_built_base_needs_a_manifest_without_a_starter_key(
    tmp_path: Path, manifest: str, planned: bool
) -> None:
    bootstrap, workspace_id, destination, _vault_id = _build_hand_built_vault(tmp_path)
    _write(destination / MANIFEST, manifest)
    result = bootstrap.starter_plan(workspace_id, base=BASE)
    assert ("hand_built" in result) is planned
    assert (result["state"] != "none") is planned


def test_a_starter_record_ignores_the_base(tmp_path: Path) -> None:
    bootstrap, workspace_id, _destination, _vault_id = _build_historical_vault(tmp_path)
    assert bootstrap.starter_plan(workspace_id, base=BASE) == bootstrap.starter_plan(workspace_id)


def test_hand_built_base_never_plans_past_an_oversized_manifest(
    tmp_path: Path,
) -> None:
    bootstrap, workspace_id, destination, _vault_id = _build_hand_built_vault(tmp_path)
    _write(destination / MANIFEST, "{}" + " " * (64 * 1024))
    assert bootstrap.starter_plan(workspace_id, base=BASE) == starter_update.empty_plan(
        "none", None
    )
