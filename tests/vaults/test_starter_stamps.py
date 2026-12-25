from __future__ import annotations

from importlib.resources import files

from viki_agent.vaults.starter import STARTER_VERSION


def test_starter_pages_name_the_version_the_manifest_records() -> None:
    root = files("viki_agent").joinpath("resources", "starter")
    instructions = root.joinpath("AGENTS.template.md").read_text(encoding="utf-8")
    welcome = root.joinpath("Welcome.md").read_text(encoding="utf-8")
    assert f"starter version {STARTER_VERSION} -->" in instructions.splitlines()[0]
    assert f"VIKI starter v{STARTER_VERSION}." in welcome
