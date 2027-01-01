"""Keep the provider checklist in CONTRIBUTING.md in step with both sides of the app."""

import ast
import json
import re
import tomllib
from dataclasses import fields
from fnmatch import fnmatchcase
from pathlib import Path
from typing import get_args, get_type_hints, is_protocol

from tests.drivers.agents import Gap
from viki_agent import catalog, events
from viki_agent.drivers import base
from viki_agent.drivers.account import AccountStatus
from viki_agent.drivers.own_chats import OwnStart
from viki_agent.drivers.provider import CHAT_AGENTS, BotLaunch, ChatDefaults, Provider

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "src/viki_agent"
WINDOW = ROOT / "frontend/src"
GUIDE = ROOT / "CONTRIBUTING.md"
ROW = (
    (WINDOW / "state/chatAgents.ts")
    .read_text(encoding="utf-8")
    .split("export interface AgentRow {", 1)[1]
    .split("\n}", 1)[0]
)
ROW_KEYS = set(re.findall(r"^  (\w+)\??:", ROW, re.M))


def _references() -> set[str]:
    text = GUIDE.read_text(encoding="utf-8")
    _, heading, rest = text.partition("## Add a chat provider\n")
    assert heading, "Missing Add a chat provider in CONTRIBUTING.md"
    section = rest.split("\n## ", 1)[0]
    return set(re.findall(r"`([^`\n]+)`", section))


def _functions(path: Path) -> set[str]:
    return {
        item.name
        for item in ast.parse(path.read_text(encoding="utf-8")).body
        if isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef)
    }


def _tests(folder: str) -> set[str]:
    return {
        name
        for path in (ROOT / folder).rglob("test_*.py")
        for name in _functions(path)
        if name.startswith("test_")
    }


def test_the_guide_names_every_answer() -> None:
    records = {
        f.name for model in (Provider, BotLaunch, ChatDefaults, OwnStart) for f in fields(model)
    }
    protocols = {
        name
        for name, value in vars(base).items()
        if is_protocol(value) and value not in (base.AgentDriver, base.ChatProvider)
    }
    factories = _functions(SERVER / "drivers/setup.py")
    required = records | protocols | ROW_KEYS | factories | _tests("tests/providers")
    missing = required - _references()
    assert not missing, f"Add to the chat provider guide in backticks: {sorted(missing)}"


def _python_names(path: Path) -> set[str]:
    """Declarations in a module and its classes, excluding function bodies and imports."""
    names: set[str] = set()

    def declarations(body: list[ast.stmt]) -> None:
        for node in body:
            if isinstance(node, ast.ClassDef):
                names.add(node.name)
                declarations(node.body)
            elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                names.add(node.name)
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                names.add(node.target.id)
            elif isinstance(node, ast.Assign):
                names.update(target.id for target in node.targets if isinstance(target, ast.Name))

    declarations(ast.parse(path.read_text(encoding="utf-8")).body)
    return names


def _path(ref: str) -> Path:
    if "<id>" in ref:
        candidates = [SERVER / ref.replace("<id>", agent) for agent in CHAT_AGENTS]
    else:
        candidates = [root / ref for root in (ROOT, SERVER, WINDOW)]
        if "/" not in ref:
            candidates.extend(SERVER / "drivers" / agent / ref for agent in CHAT_AGENTS)
    path = next((p for p in candidates if p.exists()), None)
    assert path is not None, f"Missing path in chat provider guide: {ref}"
    return path


def test_the_guide_names_nothing_that_is_gone() -> None:
    refs = {ref for ref in _references() if not ref.startswith(("uv run ", "npm --prefix "))}
    tests = _tests("tests/providers") | _tests("tests/drivers")
    tests.update(_functions(ROOT / "tests/test_provider_seams.py"))
    names = {"None", "null", "<id>", str(events.RateLimit.resets_at)}
    names.update(get_args(events.ErrorCode))
    names.update(get_args(get_type_hints(AccountStatus)["state"]))
    transport = (SERVER / "drivers/codex/transport.py").read_text(encoding="utf-8")
    names.update(re.findall(r'env\["(\w+)"\]', transport))
    names.update(get_args(catalog._ChainStatus))
    names.update(get_args(Gap))
    names.update(
        tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["scripts"]
    )
    names.update(json.loads((ROOT / "scripts/private-files.json").read_text(encoding="utf-8")))
    names.update(ROW_KEYS)
    names.update(re.findall(r'"(\w+)"', ROW))
    names.update(_python_names(SERVER / "events.py"))
    keys: set[str] = set()
    paths = {ref for ref in refs if ref.endswith(("/", ".py", ".ts", ".tsx", ".json", ".md"))}
    for ref in paths:
        path = _path(ref)
        if path.suffix == ".py" and (
            ref.startswith("drivers/")
            or ref
            in ("tests/conftest.py", "tests/drivers/agents.py", "tests/drivers/test_contract.py")
        ):
            names.update(_python_names(path))
        if path.suffix in (".ts", ".tsx"):
            text = path.read_text(encoding="utf-8")
            names.update(re.findall(r"\b(?:const|interface|type) (\w+)", text))
            if ref.startswith("i18n/"):
                keys.update(re.findall(r'^    "([^"]+)":', text, re.M))

    def exists(ref: str) -> bool:
        if ref.startswith("test_"):
            return ref in tests
        return ref in names or any(fnmatchcase(key, ref.replace("<id>", "*")) for key in keys)

    gone = {ref for ref in refs - paths if not exists(ref)}
    assert not gone, f"Stale chat provider references: {sorted(gone)}"
