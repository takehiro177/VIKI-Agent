"""Trial only: print the test files of one shard, balanced by measured seconds per file."""

import json
import statistics
import subprocess
import sys
from pathlib import Path

shard, total = int(sys.argv[1]), int(sys.argv[2])
weights = json.loads(Path(__file__).with_name("weights.json").read_text())
files = subprocess.check_output(["git", "ls-files", "tests"], text=True).split()
files = [f for f in files if Path(f).match("test_*.py") or Path(f).match("*_test.py")]
default = statistics.median(weights.values())
bins: list[list[str]] = [[] for _ in range(total)]
loads = [0.0] * total
for name in sorted(files, key=lambda f: (-weights.get(f, default), f)):
    i = loads.index(min(loads))
    bins[i].append(name)
    loads[i] += weights.get(name, default)
print("\n".join(sorted(bins[shard])))
