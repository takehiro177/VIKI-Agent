"""Run the provider tests again with two more entries in the table."""

import os
import sys
from pathlib import Path

from viki_agent import winproc


def test_a_third_agent_passes_the_same_tests(tmp_path: Path) -> None:
    # PYTEST_ADDOPTS can name the parent's basetemp, which pytest empties on startup.
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("PYTEST_")}
    result = winproc.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-p",
            "tests.providers.third",
            "-p",
            "no:cacheprovider",
            # The ACP sample needs the extra provider table installed by this child.
            "-o",
            "python_files=test_*.py *_test.py acp.py",
            "-k",
            "sample",
            "--basetemp",
            str(tmp_path / "child"),
            "tests/providers",
        ],
        cwd=Path(__file__).resolve().parents[2],
        env=env,
        timeout=540,  # Leave a minute for the parent before pytest's 600 s guard.
    )
    assert result.returncode == 0, result.stdout + result.stderr
