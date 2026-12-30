"""Check the release version and stage the release assets for `.github/workflows/release.yml`.

Stdlib only. `version [--tag vX.Y.Z]` checks the three app manifests and their lock files. With
`--tag` it also checks the tag and that What's new starts with that release; without one, as in a
dry run between releases, What's new may hold an Unreleased section. It prints the app version on
success or reports each mismatch to stderr and exits 1.

`stage --version V --windows D --macos D --linux D --out D` copies exactly each OS's allowlisted
`dist/desktop` files (`allowlist`) from the three build folders into a new or empty `--out`,
renaming each SBOM to `sbom-<part>-<os>.cdx.json` and ignoring every other file. Missing required
files, incomplete update feeds and wrong installer names or digests in `SHA256SUMS-<os>.txt` stop
staging before anything is copied. The command prints one line per problem and exits 1.

The feed check reads electron-builder's line format. It requires one `version: V` line, a `files`
list and a primary path in that list. Each `url` or `path` must use the plain form with a staged
installer name. This check does not parse general YAML. Usage errors exit 2.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import tomllib
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]

INSTALLERS = {
    "windows": ("viki-agent-windows-x64-setup.exe",),
    "macos": ("viki-agent-macos-arm64.dmg", "viki-agent-macos-arm64.zip"),
    "linux": ("viki-agent-linux-amd64.deb",),
}
FEEDS = {"windows": "latest.yml", "macos": "latest-mac.yml", "linux": "latest-linux.yml"}
SBOM_PARTS = ("frontend", "desktop", "python", "magpie")

_VERSION = re.compile(r"\d+\.\d+\.\d+")
_FEED_VERSION_KEY = re.compile(r"\s*version\s*:")
# Any line that mentions a url or path key, in any YAML spelling, must be the plain form below.
_FEED_REF_KEY = re.compile(r"(?<![\w-])[\"']?(?:url|path)[\"']?\s*:")
_FEED_REF = re.compile(r" *(?:- )?(?:url|path): (?P<name>\S+)")
_SUM = re.compile(r"(?P<hex>[0-9a-f]{64})  (?P<name>\S+)")


def read_versions(repo: Path) -> dict[str, str]:
    """Each version field's file (repo-relative) to its value, `pyproject.toml` first."""
    pyproject = tomllib.loads((repo / "pyproject.toml").read_text(encoding="utf-8"))
    found = {"pyproject.toml": pyproject["project"]["version"]}
    for name in ("desktop/package.json", "frontend/package.json"):
        found[name] = json.loads((repo / name).read_text(encoding="utf-8"))["version"]
    locked = tomllib.loads((repo / "uv.lock").read_text(encoding="utf-8"))
    app = [p for p in locked["package"] if p["name"] == "viki-agent"]
    found["uv.lock"] = app[0]["version"] if len(app) == 1 else "<expected one viki-agent package>"
    for name in ("desktop/package-lock.json", "frontend/package-lock.json"):
        lock = json.loads((repo / name).read_text(encoding="utf-8"))
        found[name] = lock["version"]
        found[f'{name} packages[""]'] = lock["packages"][""]["version"]
    return found


def whats_new_problems(text: str, version: str) -> list[str]:
    """Require the current release first, with no unreleased section left in the app."""
    headings = [line for line in text.splitlines() if re.match(r" {0,3}##(?:[ \t]|$)", line)]
    expected = f"## VIKI Agent {version}"
    problems: list[str] = []
    if not headings or headings[0] != expected:
        problems.append(f"whats-new.md must start its releases with {expected}")
    if any(re.fullmatch(r" {0,3}##[ \t]+Unreleased(?:[ \t]+#+)?[ \t]*", h) for h in headings):
        problems.append("whats-new.md still has an Unreleased heading")
    return problems


def version_problems(found: dict[str, str], tag: str | None) -> list[str]:
    version = found["pyproject.toml"]
    problems = [
        f"{name} is {value}, pyproject.toml is {version}"
        for name, value in found.items()
        if value != version
    ]
    if not _VERSION.fullmatch(version):
        problems.append(f"pyproject.toml version {version} is not X.Y.Z")
    if tag is not None and tag != f"v{version}":
        problems.append(f"tag {tag} is not v{version}")
    return problems


def allowlist(os_name: str) -> tuple[dict[str, str], dict[str, str]]:
    """(required, optional) build-folder names of `os_name`'s release files, each to the name it
    is staged under."""
    names = [*INSTALLERS[os_name], FEEDS[os_name]]
    names += [f"SHA256SUMS-{os_name}.txt", f"THIRD-PARTY-NOTICES-{os_name}.txt"]
    required = {name: name for name in names}
    for part in SBOM_PARTS:
        required[f"sbom-{part}.cdx.json"] = f"sbom-{part}-{os_name}.cdx.json"
    optional = {f"{name}.blockmap": f"{name}.blockmap" for name in INSTALLERS[os_name]}
    return required, optional


def _has_update_files(lines: list[str]) -> bool:
    """Check electron-builder's block list and the primary installer it names for older clients."""
    headers = [line for line in lines if re.match(r"\s*files\s*:", line)]
    if headers != ["files:"]:
        return False
    listed: set[str] = set()
    for line in lines[lines.index("files:") + 1 :]:
        if line.startswith("  - url: "):
            listed.add(line.removeprefix("  - url: "))
        elif not listed or not line.startswith("    "):
            break
    paths = [line.removeprefix("path: ") for line in lines if line.startswith("path: ")]
    return len(paths) == 1 and paths[0] in listed


def feed_problems(text: str, version: str, installers: tuple[str, ...]) -> list[str]:
    lines = text.splitlines()
    problems = []
    if [line for line in lines if _FEED_VERSION_KEY.match(line)] != [f"version: {version}"]:
        problems.append(f'has no single "version: {version}" line')
    for line in lines:
        if _FEED_REF_KEY.search(line):
            match = _FEED_REF.fullmatch(line)
            if match is None or match["name"] not in installers:
                problems.append(f"line {line!r} names no staged installer")
    if not problems and not _has_update_files(lines):
        problems.append("needs a files list and a path naming one of its installers")
    return problems


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checksum_problems(text: str, folder: Path, installers: tuple[str, ...]) -> list[str]:
    matches = [_SUM.fullmatch(line) for line in text.splitlines()]
    if None in matches:
        return ["has a line that is not '<sha256>  <name>'"]
    listed = {match["name"]: match["hex"] for match in matches if match}
    if sorted(match["name"] for match in matches if match) != sorted(installers):
        return ["names differ from the installers"]
    return [
        f"digest differs for {name}" for name in installers if sha256(folder / name) != listed[name]
    ]


def stage(version: str, folders: dict[str, Path], out: Path) -> tuple[list[str], list[str]]:
    """(staged names, problems); copies nothing unless there are no problems."""
    if out.exists() and (not out.is_dir() or any(out.iterdir())):
        return [], [f"--out {out} exists and is not an empty folder"]
    problems: list[str] = []
    plan: dict[Path, str] = {}
    for os_name, folder in folders.items():
        required, optional = allowlist(os_name)
        for name, staged in required.items():
            if (folder / name).is_file():
                plan[folder / name] = staged
            else:
                problems.append(f"{os_name}: missing {name}")
        plan |= {
            folder / name: staged for name, staged in optional.items() if (folder / name).is_file()
        }
        installers = INSTALLERS[os_name]
        feed, sums = folder / FEEDS[os_name], folder / f"SHA256SUMS-{os_name}.txt"
        if feed.is_file():
            text = feed.read_text(encoding="utf-8")
            problems += [
                f"{os_name}: {feed.name} {p}" for p in feed_problems(text, version, installers)
            ]
        if sums.is_file() and all((folder / name).is_file() for name in installers):
            text = sums.read_text(encoding="utf-8")
            problems += [
                f"{os_name}: {sums.name} {p}" for p in checksum_problems(text, folder, installers)
            ]
    if problems:
        return [], problems
    out.mkdir(parents=True, exist_ok=True)
    for source, staged in plan.items():
        shutil.copyfile(source, out / staged)
    return sorted(plan.values()), []


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="release_assets.py", description="Check the release version and stage its assets."
    )
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser(
        "version", help="check versions and locks, and with --tag the tag and release notes"
    )
    check.add_argument("--tag", help="the pushed tag, vX.Y.Z")
    staging = commands.add_parser("stage", help="copy the release allowlist into --out")
    staging.add_argument("--version", required=True)
    for os_name in INSTALLERS:
        staging.add_argument(f"--{os_name}", required=True, type=Path, metavar="DIR")
    staging.add_argument("--out", required=True, type=Path, metavar="DIR")
    args = parser.parse_args(argv)

    if args.command == "version":
        try:
            found = read_versions(REPO)
            notes = (REPO / "frontend/src/help/whats-new.md").read_text(encoding="utf-8")
        except (OSError, ValueError, TypeError, KeyError) as error:
            print(f"Cannot read the release inputs ({error}).", file=sys.stderr)
            return 1
        problems = version_problems(found, args.tag)
        if args.tag is not None:
            problems.extend(whats_new_problems(notes, found["pyproject.toml"]))
        printed = [] if problems else [found["pyproject.toml"]]
    else:
        folders = {os_name: getattr(args, os_name) for os_name in INSTALLERS}
        printed, problems = stage(args.version, folders, args.out)
    for line in printed:
        print(line)
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
