"""Run the app's signed-out permission check on an installed release."""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path
from time import monotonic

from viki_agent.drivers.acp.rehearsal import TrialRow, rehearse
from viki_agent.drivers.copilot.dialect import CopilotDialect

DIALECTS = {CopilotDialect.agent.record.id: CopilotDialect}


def show(row: TrialRow) -> None:
    stage = "resume" if row.resumed else "new"
    print(f"{row.mode:13} {stage:6} {row.step:24} {row.seconds:5.2f}s  {row.seen}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("agent", choices=DIALECTS)
    parser.add_argument("--cli", required=True, type=Path)
    args = parser.parse_args()
    start = monotonic()
    result = asyncio.run(rehearse(DIALECTS[args.agent], args.cli, report=show))
    print(f"{result.state} in {monotonic() - start:.2f}s  {result.reason}")
    return 0 if result.state == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
