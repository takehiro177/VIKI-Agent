"""Only the six runner files may start a process, however the start is spelled.

`tests/test_winproc.py` scans the text of `src/` and `scripts/` for a list of names. This guard
reads the syntax tree instead, so a start is found through an import alias, a name imported from
`os`, a dynamic import of a process module, a name passed on as a value, and the Windows calls
reached through ctypes.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

REPO = Path(__file__).parents[1]
TREES = (REPO / "src", REPO / "scripts")

# The files hard rule 2 allows to start a process. The same six paths as
# `tests/test_winproc.py::MAY_SPAWN`; the first test below keeps the two lists equal.
_MAY_START = frozenset(
    {
        "src/viki_agent/winproc.py",
        "scripts/check.py",
        "scripts/e2e_server.py",
        "scripts/compile.py",
        "scripts/compiled_smoke_app.py",
        "scripts/linux_check.py",
    }
)

type Hit = tuple[int, str]

# Dotted names that start a process: the name itself or anything under it.
_BANNED = (
    "subprocess",
    "multiprocessing",
    "webbrowser",
    "os.system",
    "os.popen",
    "os.startfile",
    "os.fork",
    "os.forkpty",
    "os.posix_spawn",
    "os.posix_spawnp",
    "pty.spawn",
    "pty.fork",
    "concurrent.futures.ProcessPoolExecutor",
    "concurrent.futures.process",
    "_posixsubprocess",
    "asyncio.create_subprocess_exec",
    "asyncio.create_subprocess_shell",
    "_winapi.CreateProcess",
)
# `os.spawn*` and `os.exec*` are a family of names.
_BANNED_OS_FAMILIES = ("spawn", "exec")
# A Windows call reached through ctypes: any part of the dotted name that begins with one of these.
_WINDOWS_CALLS = ("CreateProcess", "ShellExecute", "WinExec")
# Modules a dynamic import must not load.
_BANNED_MODULES = frozenset(
    {"subprocess", "multiprocessing", "webbrowser", "_winapi", "_posixsubprocess"}
)
_DYNAMIC_IMPORTS = frozenset({"importlib.import_module", "__import__", "builtins.__import__"})
_GETATTR = frozenset({"getattr", "builtins.getattr"})


def _is_banned(dotted: str) -> bool:
    parts = dotted.split(".")
    if parts[0] in ("nt", "posix"):  # the modules `os` re-exports
        parts[0] = "os"
        dotted = ".".join(parts)
    return (
        any(dotted == name or dotted.startswith(f"{name}.") for name in _BANNED)
        or (len(parts) == 2 and parts[0] == "os" and parts[1].startswith(_BANNED_OS_FAMILIES))
        or any(part.startswith(_WINDOWS_CALLS) for part in parts)
    )


def _aliases(tree: ast.AST) -> dict[str, str]:
    """Each name an import binds, mapped to what it stands for: `import os as o` gives
    `o -> os`, `from os import fork as f` gives `f -> os.fork`."""
    found: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                found[alias.asname or root] = alias.name if alias.asname else root
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            for alias in node.names:
                found[alias.asname or alias.name] = f"{node.module}.{alias.name}"
    return found


def _dotted(node: ast.expr, aliases: dict[str, str]) -> str | None:
    """`a.b.c` as a dotted name with its first part resolved through the imports, or None when
    the chain does not start at a plain name."""
    parts: list[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if not isinstance(node, ast.Name):
        return None
    parts.append(aliases.get(node.id, node.id))
    return ".".join(reversed(parts))


def _flagged(source: str) -> list[Hit]:
    """Every process start in `source` as (line, resolved name): a name or attribute that
    resolves to a banned one, called or not, an import of one, and a dynamic import of a process
    module."""
    tree = ast.parse(source)
    aliases = _aliases(tree)
    inner = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Attribute)}
    hits: set[Hit] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            hits.update((node.lineno, a.name) for a in node.names if _is_banned(a.name))
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            named = (f"{node.module}.{a.name}" for a in node.names)
            hits.update((node.lineno, name) for name in (node.module, *named) if _is_banned(name))
        elif isinstance(node, ast.Name | ast.Attribute) and id(node) not in inner:
            if isinstance(node, ast.Name) and not isinstance(node.ctx, ast.Load):
                continue
            if (name := _dotted(node, aliases)) and _is_banned(name):
                hits.add((node.lineno, name))
        if (
            isinstance(node, ast.Call)
            and (called := _dotted(node.func, aliases)) in _DYNAMIC_IMPORTS
            and node.args
            and isinstance(module := node.args[0], ast.Constant)
            and isinstance(module.value, str)
            and (module.value.split(".")[0] in _BANNED_MODULES or _is_banned(module.value))
        ):
            hits.add((node.lineno, f"{called}({module.value!r})"))
        if (
            isinstance(node, ast.Call)
            and _dotted(node.func, aliases) in _GETATTR
            and len(node.args) >= 2
            and isinstance(attr := node.args[1], ast.Constant)
            and isinstance(attr.value, str)
            and (target := _dotted(node.args[0], aliases))
            and _is_banned(name := f"{target}.{attr.value}")
        ):
            hits.add((node.lineno, name))
    return sorted(hits)


def _offenders() -> list[tuple[str, int, str]]:
    return [
        (rel, line, name)
        for tree in TREES
        for path in sorted(tree.rglob("*.py"))
        if (rel := path.relative_to(REPO).as_posix()) not in _MAY_START
        for line, name in _flagged(path.read_text(encoding="utf-8"))
    ]


PLANTED = {
    "os.fork": "import os\nos.fork()",
    "os.forkpty": "import os\nos.forkpty()",
    "os.posix_spawn": "import os\nos.posix_spawn('x', ['x'], {})",
    "os.posix_spawnp": "import os\nos.posix_spawnp('x', ['x'], {})",
    "os.spawnl": "import os\nos.spawnl(os.P_NOWAIT, 'x', 'x')",
    "os.execv": "import os\nos.execv('x', ['x'])",
    "os.system": "import os\nos.system('x')",
    "os.popen": "import os\nos.popen('x')",
    "pty.spawn": "import pty\npty.spawn(['x'])",
    "ProcessPoolExecutor": "import concurrent.futures\nconcurrent.futures.ProcessPoolExecutor()",
    "multiprocessing.Process": "import multiprocessing\nmultiprocessing.Process(target=print)",
    "from os import fork as f": "from os import fork as f\nf()",
    "import os as o": "import os as o\no.posix_spawn('x', ['x'], {})",
    "importlib.import_module": "import importlib\nimportlib.import_module('subprocess')",
    "__import__": "__import__('subprocess')",
    "ctypes CreateProcessW": (
        "import ctypes\n"
        "ctypes.windll.kernel32.CreateProcessW(None, 'x', None, None, 0, 0, None, None, 0, 0)"
    ),
    "_winapi.CreateProcess": (
        "import _winapi\n_winapi.CreateProcess(None, 'x', None, None, 0, 0, None, None, None)"
    ),
    "asyncio.create_subprocess_exec": (
        "import asyncio\n\nasync def run() -> None:\n    await asyncio.create_subprocess_exec('x')"
    ),
    "import concurrent.futures.process": "import concurrent.futures.process",
    "from concurrent.futures import process": "from concurrent.futures import process",
    "from concurrent.futures.process import ProcessPoolExecutor": (
        "from concurrent.futures.process import ProcessPoolExecutor\nProcessPoolExecutor()"
    ),
    "import _posixsubprocess": "import _posixsubprocess",
    "_posixsubprocess.fork_exec": "import _posixsubprocess\n_posixsubprocess.fork_exec()",
    "getattr(os, 'system')": "import os\ngetattr(os, 'system')('x')",
}

HARMLESS = {
    "a path join": "import os\nos.path.join('a', 'b')",
    "a thread pool": "from concurrent.futures import ThreadPoolExecutor\nThreadPoolExecutor()",
    "event names in strings": "EVENTS = ('subprocess.Popen', 'os.system', 'os.fork')",
    "a comment": "# multiprocessing is refused too\nx = 1",
    "a local variable of the same name": "subprocess = None",
    "a thread": "import asyncio\nasyncio.to_thread(print)",
}


def test_may_start_equals_winproc_may_spawn() -> None:
    tree = ast.parse((REPO / "tests" / "test_winproc.py").read_text(encoding="utf-8"))
    value = next(
        node.value
        for node in tree.body
        if isinstance(node, ast.Assign)
        and any(isinstance(t, ast.Name) and t.id == "MAY_SPAWN" for t in node.targets)
    )
    assert frozenset(ast.literal_eval(value)) == _MAY_START


@pytest.mark.parametrize("source", PLANTED.values(), ids=PLANTED.keys())
def test_every_spelling_of_a_process_start_is_flagged(source: str) -> None:
    assert _flagged(source)


@pytest.mark.parametrize("source", HARMLESS.values(), ids=HARMLESS.keys())
def test_code_that_starts_nothing_is_not_flagged(source: str) -> None:
    assert _flagged(source) == []


def test_no_file_outside_the_six_starts_a_process() -> None:
    assert _offenders() == []


def test_the_six_runner_files_are_the_ones_that_start_processes() -> None:
    """The guard is not empty: with no file allowed, the six runners are what it lists."""
    listed = {
        path.relative_to(REPO).as_posix()
        for tree in TREES
        for path in tree.rglob("*.py")
        if _flagged(path.read_text(encoding="utf-8"))
    }
    assert listed == _MAY_START
