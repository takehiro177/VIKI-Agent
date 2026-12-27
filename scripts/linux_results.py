"""Read a Linux suite's copied ``/out`` and compare the head's result with the base's.

``scripts/linux_check.py`` copies each container's ``/out`` directory to
``runs/<stamp>/<side>-<suite>/`` and hands that path to :func:`suite_failures` as ``out``.
The result is a :class:`Failures`: the ids a suite's first attempt showed failing, and the ids
a serial rerun inside the same container still shows failing
— for most steps a subset of ``first``, but a vitest rerun replays whole files (``scripts/linux/
run.sh``'s ``check_unit_rerun``/``e2e_e2e_rerun``), so it can fail an id the first run passed;
``still`` then holds that id too, even though it is absent from ``first``.
:attr:`Failures.confirmed` (``first & still``) is the ids that failed on both of a suite's runs:
the only ones a head can add as new. :func:`compare` turns a head ``Failures`` and an optional
base ``Failures`` into a :class:`Verdict` of new, known and flaky ids, where an id the base fails
on either its first run or its rerun counts as the base's::

    failed = head.first | head.still
    new    = head.confirmed - (base.first | base.still)
    known  = failed & (base.first | base.still)
    flaky  = failed - head.confirmed - (base.first | base.still)

A head id failing on only one of its two runs passed the other one, so it can only be known (the
base shares it, on either of its own runs) or flaky (the base does not), never new — only a
:attr:`~Failures.confirmed` id, one that failed both of the head's runs, can be new.

A plain step (lint, typecheck, build, setup, desktop's own test/smoke/e2e, package's and
compile's steps) has no sub-breakdown: its id is ``<suite> <step>`` and never leaves ``still``,
because it is never rerun. Three steps do have a breakdown and can change an id's standing on
rerun: a suite's ``python`` step (``<suite> python: <check.py label>`` and, for the pytest label,
``<suite> <pytest node id>``, from the copied ``lastfailed`` caches, whose rerun replays only
``first``'s ids) and ``check``'s ``unit`` / ``e2e``'s ``e2e`` steps (``<suite> <relpath> >
<fullName>``, from the vitest json reports, where ``still`` need not be a subset of ``first``).

A report that a failing step should produce, but that is missing, unreadable (including a
byte no UTF-8 decoder accepts), empty or otherwise unusable, never reads as a pass:
:func:`suite_failures` falls back to a marker id (``<suite> <step>: failed with no test listed``,
or ``<suite> python: no result line`` when even ``python.log``'s result line cannot be read) so the
step still counts as failed. A missing, malformed or incomplete ``out/steps.jsonl`` raises
:class:`ResultsError`, since it cannot establish which suite steps ran.

A suite that ran past its time limit (``scripts/linux_check.py``'s ``SUITE_LIMIT_S``) never
produces a report at all; :func:`timeout_id` is the marker standing in for it, and
:func:`is_timeout_id` tells :func:`compare` to always treat that marker as new while it is still
failing, never as known or flaky, even when the base's own run times out too and so happens to
produce the identical marker: a base run can never tell us the head would have passed given more
time.

A suite whose ``setup`` step failed never ran its tests either: ``<suite> setup`` is then its
only id. :func:`did_not_run` recognizes both markers, and :func:`compare` treats the setup one
the same way as the timeout one: new while it is still failing, even when the base's setup
fails too, because a base that could not be set up says nothing about the tests the head never
ran. ``scripts/linux_check.py`` refuses a base result holding either marker instead of comparing
against it or caching it.

A rerun clears an id only when the id passed in it. A pytest stage that did not exit 1 (an
internal error, a kill; the ``check`` suite reads the code from ``pytest-exit.txt``) earns no rerun
credit and adds ``<suite> python: pytest did not end with test failures``, which counts as new like
a :func:`plain_step`. A tree whose ``check.py`` leaves no such record earns none either and adds
``<suite> python: pytest left no exit code``. ``scripts/linux_check.py`` refuses a base that
:func:`ended_early`, since it may never have run the test the head fails.

A step that failed without naming one test is no evidence about any test either: a pytest stage
killed at its time limit and a collection that crashed on an import both leave the same
``<suite> python: failed with no test listed``, and Vitest's unhandled-errors banner (errors no
test owns, which its report does not record) leaves ``<suite> <step>: unhandled errors`` beside
the failed tests' own ids, with no credit for a passing rerun. :func:`named_no_test` recognizes
those step markers, and :func:`no_evidence` joins them with the two above: :func:`compare` counts
every such id as new while it is still failing, never as known or flaky, and
``scripts/linux_check.py`` refuses a base result holding one. The other steps of that suite did
run, so their ids are compared as usual.

A plain step lists no test, so main failing it says nothing about why the head fails it:
:func:`plain_step` recognizes its id (and a ``<suite> python: <label>`` such as ruff or pyright),
and :func:`compare` counts one as new while it is still failing, even when the base fails the same
id. It is not :func:`no_evidence`: a base that fails a plain step is still a base to compare the
suite's named tests with.

A browser file that did not finish (its worker died) is failing until its own rerun finishes it.
Vitest's report gives such a file the status ``passed`` with a ``pending`` test, or no entry at
all; ``scripts/linux/run.sh`` lists the files with no entry in ``e2e-unfinished.txt``.

Stdlib only; every file is read as UTF-8.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from check import PYTEST_EXIT, rerun_skipped

_TMP_WORK_PREFIX = "/tmp/work/"

# What ``scripts/check.py`` reads in a Vitest log (``UNHANDLED_ERRORS`` and ``DEAD_WORKER``): the
# banner Vitest prints for errors no test owns, and the line it prints for a worker that died.
# The container's log keeps Vitest's colour codes, which can sit around the count.
_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_UNHANDLED_ERRORS = re.compile(r"Vitest caught (\d+) unhandled errors? during the test run")
_DEAD_WORKER = re.compile(
    r"Worker exited unexpectedly .* while running test file (\S.*?)\s*$", re.MULTILINE
)

# (suite, step) pairs whose report is a vitest json file. Every other failing step is
# generic: an id of its own, with no further breakdown (desktop's own "e2e" step included, since
# unlike the "e2e" suite's "e2e" step it runs with no reporter and writes no json).
_VITEST_STEPS: dict[tuple[str, str], tuple[str, str]] = {
    ("check", "unit"): ("unit.json", "unit-rerun.json"),
    ("e2e", "e2e"): ("e2e.json", "e2e-rerun.json"),
}

# Mandatory steps in scripts/linux/run.sh order; reruns may immediately follow their own step.
_SUITE_STEPS = {
    "check": ("setup", "python", "lint", "docs", "typecheck", "unit", "build"),
    "e2e": ("setup", "e2e"),
    "desktop": ("setup", "lint", "test", "smoke", "e2e"),
    "package": ("setup", "dist", "packaged-test"),
    "compile": ("setup", "compile", "worker-smoke", "app-smoke"),
    "oldgit": ("setup", "python"),
}
_RERUN_STEPS = {
    "check": ("python-rerun", "unit-rerun"),
    "e2e": ("e2e-rerun",),
    "oldgit": ("python-rerun",),
}

_NO_RESULT_LINE = "python: no result line"
_NO_TEST_LISTED = "failed with no test listed"
# Reads as a `plain_step`: new while the head fails it, whatever main does.
_ENDED_EARLY = "pytest did not end with test failures"
_NO_EXIT_CODE = "pytest left no exit code"
_UNHANDLED = "unhandled errors"

_TIMEOUT_INFIX = ": timed out after "
_TIMEOUT_SUFFIX = " min"

# A failed setup's id, in the plain-step form suite_failures builds; it is always the suite's
# only id, since _read_steps accepts no step after a failed setup.
_SETUP_IDS = frozenset(f"{suite} setup" for suite in _SUITE_STEPS)

# Every id a step with a breakdown falls back to when it failed without naming a test, in the
# forms _python_failures and _vitest_failures build. Exact ids, not a suffix test: a vitest id
# embeds a test's own name, which may end in anything.
_PYTHON_SUITES = tuple(suite for suite, steps in _SUITE_STEPS.items() if "python" in steps)
_NO_TEST_IDS = frozenset(
    [f"{suite} {_NO_RESULT_LINE}" for suite in _PYTHON_SUITES]
    + [f"{suite} python: {_NO_TEST_LISTED}" for suite in _PYTHON_SUITES]
    + [f"{suite} {step}: {_NO_TEST_LISTED}" for suite, step in _VITEST_STEPS]
    + [f"{suite} {step}: {_UNHANDLED}" for suite, step in _VITEST_STEPS]
)

# The base cache version: 2 added rerun-only failures; 3 requires complete suite step reports;
# 4 drops the files that could hold a base whose setup failed or that timed out; 5 drops the
# ones that could hold a base step that failed without naming a test; 6 drops the ones that could
# hold a base whose pytest ended early.
CACHE_VERSION = 6


class ResultsError(Exception):
    """``out/steps.jsonl`` is missing, malformed or does not establish a complete suite."""


@dataclass(frozen=True)
class Failures:
    """The ids a suite's copied ``/out`` showed failing: on the first try, and after a rerun."""

    first: frozenset[str]
    still: frozenset[str]

    @property
    def confirmed(self) -> frozenset[str]:
        """``first & still``: the ids that failed on the first run and were not cleared by the
        rerun. An id ``still`` holds that ``first`` does not (a vitest rerun can fail an id the
        first run passed) is never confirmed; :func:`compare` still weighs it, as known or
        flaky, just never as new."""
        return self.first & self.still


@dataclass(frozen=True)
class Verdict:
    """``compare``'s result: ids new on the head, known to the base too, or flaky on the head."""

    new: frozenset[str]
    known: frozenset[str]
    flaky: frozenset[str]


def suite_failures(suite: str, out: Path) -> Failures:
    """The ``Failures`` a suite's copied ``/out`` directory shows, by the module docstring's id
    rules. Raises :class:`ResultsError` when ``out/steps.jsonl`` is invalid or incomplete; a
    missing or unusable per-step report fails closed into a marker id instead, so one broken
    report does not stop the rest of the comparison."""
    first: set[str] = set()
    still: set[str] = set()
    for step in _read_steps(suite, out):
        name = step["step"]
        if not isinstance(name, str):
            raise ResultsError(f"{out / 'steps.jsonl'}: step name is not a string: {name!r}")
        if name.endswith("-rerun"):
            continue  # a rerun's own exit code is not a failure; only its report feeds `still`
        if step["exit"] == 0:
            continue
        if name == "python":
            step_first, step_still = _python_failures(suite, out, step["exit"])
        elif (suite, name) in _VITEST_STEPS:
            first_name, rerun_name = _VITEST_STEPS[suite, name]
            step_first, step_still = _vitest_failures(suite, name, out, first_name, rerun_name)
        else:
            marker = f"{suite} {name}"
            step_first, step_still = {marker}, {marker}
        first |= step_first
        still |= step_still
    return Failures(first=frozenset(first), still=frozenset(still))


def timeout_id(suite: str, minutes: int) -> str:
    """The marker id standing in for a suite that ran past its time limit on one side
    (``<suite>: timed out after <minutes> min``). :func:`is_timeout_id` recognizes exactly what
    this builds."""
    return f"{suite}{_TIMEOUT_INFIX}{minutes}{_TIMEOUT_SUFFIX}"


def is_timeout_id(id_: str) -> bool:
    """Whether ``id_`` is a :func:`timeout_id` marker. :func:`compare` uses this so a timeout id
    is never known or flaky, even when both sides time out on the same suite and so produce the
    identical marker."""
    return _TIMEOUT_INFIX in id_ and id_.endswith(_TIMEOUT_SUFFIX)


def did_not_run(id_: str) -> bool:
    """Whether ``id_`` stands for a suite that never ran its tests on one side: a
    :func:`timeout_id` marker, or ``<suite> setup``, the id of a failed setup step. Neither is
    evidence about any test, so :func:`compare` never counts one as known or flaky, and
    ``scripts/linux_check.py`` neither runs a base for one nor accepts a base holding one."""
    return is_timeout_id(id_) or id_ in _SETUP_IDS


def named_no_test(id_: str) -> bool:
    """Whether ``id_`` is the marker of a step that failed without naming one test: a ``python``
    step with no result line or no failing node id, a vitest step whose report is missing,
    unreadable or lists nothing failed, or a vitest step whose log shows unhandled errors. The
    suite's other steps did run, so this is not :func:`did_not_run`; but two such markers say
    nothing about each other, because whatever stopped the step (a time limit, a kill, a crash
    before the first test) leaves the same id."""
    return id_ in _NO_TEST_IDS


def no_evidence(id_: str) -> bool:
    """Whether ``id_`` is a marker that tells nothing about any test: :func:`did_not_run` or
    :func:`named_no_test`. :func:`compare` never counts one as known or flaky, and
    ``scripts/linux_check.py`` neither runs a base for one nor accepts a base holding one."""
    return did_not_run(id_) or named_no_test(id_)


def ended_early(id_: str) -> bool:
    """Whether ``id_`` says that a suite's pytest stopped before it had run every test."""
    return id_.endswith(f" python: {_ENDED_EARLY}")


def plain_step(id_: str) -> bool:
    """Whether ``id_`` is the id of a step that lists no test: ``<suite> <step>`` for a step with
    no breakdown (not ``setup``, which is :func:`did_not_run`), or ``<suite> python: <label>`` for
    a non-pytest label of a suite's ``python`` step (ruff, pyright). Nothing about the id tells
    whether the head and the base fail it for the same reason."""
    suite, _, rest = id_.partition(" ")
    steps = _SUITE_STEPS.get(suite)
    if steps is None:
        return False
    if rest.startswith("python: "):
        return "python" in steps
    return rest in steps and rest not in ("setup", "python") and (suite, rest) not in _VITEST_STEPS


def compare(head: Failures, base: Failures | None) -> Verdict:
    """The compare rule, including for an id failing on only one of the head's two runs
    (a vitest rerun replays whole files, so it can fail an id the first run passed, or the id can
    be cleared by the rerun): only :attr:`Failures.confirmed` ids, which failed on both
    of the head's runs, can count as new. With no base, there is nothing to compare: every
    confirmed id counts as new, and every other failing id (``head.first | head.still``, minus the
    confirmed ones) counts as flaky.

    The base's failure set is ``base.first | base.still``, not ``base.first`` alone: an id main
    passed first and failed only on its rerun still means main shares the failure, so a head id
    failing on only one of its two runs is known when the base shares it this way too, and flaky,
    never new, when the base does not.

    A :func:`no_evidence` marker (a timeout, a failed setup, or a step that failed without
    naming a test) and a :func:`plain_step` id are exempt from ``known`` and ``flaky``: while one
    is still failing on the head it always counts as new, never known, even when the base's own
    run produces the identical id string. When main fails a step that lists no test and the head
    also fails it, compare the two logs by hand."""
    base_failed = (base.first | base.still) if base is not None else frozenset()
    failed = head.first | head.still
    new = head.confirmed - base_failed
    known = failed & base_failed
    flaky = failed - head.confirmed - base_failed
    blind = frozenset(id_ for id_ in head.first if no_evidence(id_) or plain_step(id_))
    return Verdict(
        new=new | (blind & head.still),
        known=known - blind,
        flaky=flaky - blind,
    )


def to_json(failures: Failures) -> dict[str, object]:
    """``failures`` as the sorted, versioned structure the base cache file stores."""
    return {
        "version": CACHE_VERSION,
        "first": sorted(failures.first),
        "still": sorted(failures.still),
    }


def from_json(data: dict[str, object]) -> Failures:
    """The inverse of :func:`to_json`. Raises :class:`ResultsError` for any other version, or a
    cache whose ``first``/``still`` are not lists."""
    if data.get("version") != CACHE_VERSION:
        raise ResultsError(f"unsupported base cache version: {data.get('version')!r}")
    first = data.get("first")
    still = data.get("still")
    if not isinstance(first, list) or not isinstance(still, list):
        raise ResultsError(f"malformed base cache, first/still are not lists: {data!r}")
    return Failures(first=frozenset(first), still=frozenset(still))


def _read_steps(suite: str, out: Path) -> list[dict[str, object]]:
    path = out / "steps.jsonl"
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise ResultsError(f"missing steps.jsonl: {path}") from exc
    steps: list[dict[str, object]] = []
    names: list[str] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ResultsError(f"{path}:{lineno}: not JSON: {line!r}") from exc
        if not isinstance(record, dict) or "step" not in record or "exit" not in record:
            raise ResultsError(f"{path}:{lineno}: not a step record: {line!r}")
        name, exit_code = record["step"], record["exit"]
        if not isinstance(name, str) or name in names:
            raise ResultsError(f"{path}:{lineno}: invalid or duplicate step: {name!r}")
        if type(exit_code) is not int or not 0 <= exit_code <= 255:
            raise ResultsError(f"{path}:{lineno}: invalid shell exit code: {exit_code!r}")
        if name.endswith("-rerun") and (
            name not in _RERUN_STEPS.get(suite, ()) or not names or names[-1] != name[:-6]
        ):
            raise ResultsError(f"{path}:{lineno}: unexpected rerun: {name!r}")
        names.append(name)
        steps.append(record)
    expected = _SUITE_STEPS.get(suite)
    if expected is None:
        raise ResultsError(f"unknown suite: {suite!r}")
    if steps and names[0] == "setup" and steps[0]["exit"] != 0:
        expected = ("setup",)
    if tuple(name for name in names if not name.endswith("-rerun")) != expected:
        raise ResultsError(f"{path}: incomplete or unexpected {suite} steps: {names!r}")
    return steps


def _read_json_object(path: Path) -> dict[str, object] | None:
    """A best-effort JSON object read: ``None`` when missing, unreadable or not an object."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError, UnicodeDecodeError:
        return None
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return None
    return data if isinstance(data, dict) else None


def _last_nonempty_line(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError, UnicodeDecodeError:
        return None
    for line in reversed(text.splitlines()):
        if line.strip():
            return line.strip()
    return None


def _ended_with_failures(suite: str, out: Path, step_exit: object) -> bool:
    """Whether pytest itself exited 1. The ``check`` suite's step exit is ``check.py``'s, so its
    pytest code comes from the copied record; no record reads as no."""
    if suite != "check":
        return step_exit == 1
    return _last_nonempty_line(out / PYTEST_EXIT) == "1"


def _python_failures(suite: str, out: Path, step_exit: object) -> tuple[set[str], set[str]]:
    """The ``<suite> python: …`` / ``<suite> <node id>`` ids ``python.log``'s result line and the
    lastfailed caches it names show failing.

    The rerun clears an id only when pytest first ended with exit 1 (another code means tests may
    never have run, which also adds a marker id) and the rerun's log shows no skipped test."""
    line = _last_nonempty_line(out / "python.log")
    if line is None or not line.startswith("FAILED: "):
        marker = f"{suite} {_NO_RESULT_LINE}"
        return {marker}, {marker}
    labels = [label for label in line[len("FAILED: ") :].split(", ") if label]
    if not labels:
        marker = f"{suite} {_NO_RESULT_LINE}"
        return {marker}, {marker}
    first: set[str] = set()
    still: set[str] = set()
    for label in labels:
        if not label.startswith("pytest "):
            marker = f"{suite} python: {label}"
            first.add(marker)
            still.add(marker)
            continue
        first_failed = _read_json_object(out / "pytest-first.json")
        node_ids = sorted(first_failed) if first_failed else None
        if not node_ids:
            # the step's FAILED line says pytest failed, but pytest-first.json is missing or
            # empty: never read that as a pass, fail closed instead.
            marker = f"{suite} python: {_NO_TEST_LISTED}"
            first.add(marker)
            still.add(marker)
            continue
        ids = {f"{suite} {node_id}" for node_id in node_ids}
        first |= ids
        ended = _ended_with_failures(suite, out, step_exit)
        if not ended:
            recorded = suite != "check" or (out / PYTEST_EXIT).is_file()
            marker = f"{suite} python: {_ENDED_EARLY if recorded else _NO_EXIT_CODE}"
            first.add(marker)
            still.add(marker)
        still_failed = _read_json_object(out / "pytest-still.json")
        rerun_log = _log_text(out, "python-rerun")
        if not ended or still_failed is None or not rerun_log or rerun_skipped(rerun_log):
            still |= ids  # no rerun evidence: keep all
        if still_failed is not None:
            still |= {f"{suite} {node_id}" for node_id in still_failed}
    return first, still


def _vitest_failures(
    suite: str, step: str, out: Path, first_name: str, rerun_name: str
) -> tuple[set[str], set[str]]:
    """The ``<suite> <relpath> > <fullName>`` / ``<suite> <relpath>`` ids a vitest json report
    and its rerun report show failing.

    Three things Vitest's report hides are read from elsewhere, as ``scripts/check.py`` reads
    them: unhandled errors (``<step>.log``'s banner; the report does not record them, and a rerun
    of the failed files could pass and hide them), a file whose worker died (its entry holds a
    ``pending`` test, or ``e2e-unfinished.txt`` names it because the report has no entry at all)
    and a rerun entry that finished nothing."""
    first_data = _read_json_object(out / first_name)
    first_statuses = _vitest_statuses(first_data, suite)
    first = {id_ for id_, status in first_statuses.items() if status == "failed"}
    unfinished = _unfinished_files(first_data, out, step)
    first |= {f"{suite} {path}" for path in unfinished}
    unexplained = _unexplained_unhandled_errors(suite, step, out, unfinished)
    if unexplained:
        first.add(f"{suite} {step}: {_UNHANDLED}")
    if not first:
        # the step's exit code says it failed, but the report lists nothing failing: never read
        # that as a pass, fail closed instead.
        marker = f"{suite} {step}: {_NO_TEST_LISTED}"
        return {marker}, {marker}
    if unexplained:
        return first, set(first)  # no credit for a rerun: it replays only the failed files
    if _UNHANDLED_ERRORS.search(_log_text(out, rerun_name.removesuffix(".json"))):
        return first, set(first)  # the rerun's own run failed on unhandled errors: no credit
    rerun_statuses = _vitest_statuses(_read_json_object(out / rerun_name), suite, rerun=True)
    # an id absent or skipped in the rerun report is not evidence it passed: still drops a first
    # id only when the rerun report shows it passed, so a missing or unreadable rerun report keeps
    # everything. It also gains every id the rerun report itself shows failed, in first or not:
    # the rerun replays whole files, so it can fail an id the first run passed.
    still = {id_ for id_ in first if rerun_statuses.get(id_) != "passed"}
    still |= {id_ for id_, status in rerun_statuses.items() if status == "failed"}
    return first, still


def _log_text(out: Path, step: str) -> str:
    """``<step>.log`` without colour codes; empty when it is missing or unreadable. A byte that is
    not valid UTF-8 is replaced, as ``scripts/check.py`` reads logs."""
    try:
        text = (out / f"{step}.log").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    return _ANSI.sub("", text)


def _unexplained_unhandled_errors(suite: str, step: str, out: Path, unfinished: set[str]) -> bool:
    """Whether ``<step>.log`` shows Vitest's unhandled-errors banner that a rerun cannot account
    for. Any banner of a unit run is: the rerun replays only the failed files. A browser run's
    banner is explained when every unhandled error is a ``Worker exited unexpectedly`` line
    naming a file that did not finish, since the rerun re-proves exactly those files.
    A log that is missing or unreadable reads as no banner."""
    text = _log_text(out, step)
    counts = [int(count) for count in _UNHANDLED_ERRORS.findall(text)]
    if not counts:
        return False
    if suite != "e2e":
        return True
    dead = [_relpath(path) for path in _DEAD_WORKER.findall(text)]
    return len(dead) != max(counts) or not set(dead) <= unfinished


def _unfinished_files(data: dict[str, object] | None, out: Path, step: str) -> set[str]:
    """The ``frontend/e2e/...`` files of the browser run that did not finish: an entry of the
    report holding a ``pending`` test, and every path ``e2e-unfinished.txt`` lists (the browser
    files that have no entry in the report: ``scripts/linux/run.sh`` writes it, one path per
    line)."""
    if step != "e2e":
        return set()
    files = {
        _relpath(result.get("name")) for result in _results(data) if _has_status(result, "pending")
    }
    try:
        listed = (out / "e2e-unfinished.txt").read_text(encoding="utf-8").splitlines()
    except OSError, UnicodeDecodeError:
        listed = []
    return files | {_relpath(line.strip()) for line in listed if line.strip()}


def _results(data: dict[str, object] | None) -> list[dict[str, object]]:
    results = data.get("testResults") if data is not None else None
    if not isinstance(results, list):
        return []
    return [result for result in results if isinstance(result, dict)]


def _has_status(result: dict[str, object], status: str) -> bool:
    assertions = result.get("assertionResults")
    return isinstance(assertions, list) and any(
        isinstance(item, dict) and item.get("status") == status for item in assertions
    )


def _vitest_statuses(
    data: dict[str, object] | None, suite: str, *, rerun: bool = False
) -> dict[str, str]:
    """Every id a vitest json report can produce, mapped to its reported status.

    A file whose entry holds a ``pending`` test and no failed one did not finish (Vitest still
    gives such a file the status ``passed``): its file id is ``failed``. In a rerun report a
    file also counts as passed only when it holds at least one test."""
    statuses: dict[str, str] = {}

    def record(id_: str, status: str) -> None:
        # Two tests can share one full name: the id passes only when each of them passed.
        known = statuses.get(id_, "passed")
        statuses[id_] = known if known == "failed" or status == "passed" else status

    for result in _results(data):
        relpath = _relpath(result.get("name"))
        assertions = result.get("assertionResults")
        any_failed = False
        if isinstance(assertions, list):
            for assertion in assertions:
                if not isinstance(assertion, dict):
                    continue
                full_name = assertion.get("fullName")
                status = assertion.get("status")
                if isinstance(full_name, str) and isinstance(status, str):
                    record(f"{suite} {relpath} > {full_name}", status)
                    any_failed = any_failed or status == "failed"
        if not any_failed:
            # a failed file with no failed assertion of its own gives the file id.
            status = result.get("status")
            if isinstance(status, str):
                finished = not _has_status(result, "pending") and (
                    not rerun or (isinstance(assertions, list) and bool(assertions))
                )
                record(f"{suite} {relpath}", status if finished else "failed")
    return statuses


def _relpath(name: object) -> str:
    if not isinstance(name, str):
        return str(name)
    if name.startswith(_TMP_WORK_PREFIX):
        return name[len(_TMP_WORK_PREFIX) :]
    return name
