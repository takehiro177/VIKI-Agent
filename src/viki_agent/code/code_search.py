"""Quick open: a bounded search over the file names Git tracks in a trusted code folder."""

from __future__ import annotations

import os
from dataclasses import dataclass

from viki_agent.code.code_files import CodeError, is_private
from viki_agent.code.code_git import CodeGit, _unavailable

MAX_QUERY_CHARS = 200
MAX_HITS = 50
MAX_INDEX_BYTES = 33_554_432


@dataclass(frozen=True)
class SearchResult:
    hits: tuple[str, ...]
    truncated: bool


def search(git: CodeGit, workspace_id: str, query: str) -> SearchResult:
    """Tracked, non-private paths holding every whitespace-separated token of `query`, case
    folded; paths whose basename holds every token come first, then shorter paths, then by path."""
    query = query.strip()
    if not 1 <= len(query) <= MAX_QUERY_CHARS:
        raise CodeError("invalid_query")
    tokens = query.casefold().split()
    with git.scope():  # one operation: one Git settings check for the query's commands
        root = git.repository(workspace_id)
        try:
            index_path = git.git(root, "rev-parse", "--git-path", "index").rstrip("\r\n")
        except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
            raise _unavailable("rev-parse", exc) from None
        # The index is relative to the root unless absolute (a linked worktree's is elsewhere).
        try:
            size = os.stat(root / index_path).st_size
        except FileNotFoundError:
            return SearchResult((), False)
        except OSError:
            raise CodeError("unavailable") from None
        # With core.splitIndex the index is a stub; the entries sit in a sharedindex.* beside it.
        try:
            shared = (root / index_path).parent.glob("sharedindex.*")
            size += max((path.stat().st_size for path in shared), default=0)
        except OSError:
            raise CodeError("unavailable") from None
        if size > MAX_INDEX_BYTES:
            raise CodeError("too_large")
        try:
            listing = git.git(root, "ls-files", "--stage", "-z")
        except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
            raise _unavailable("ls-files", exc) from None

    # `<mode> <oid> <stage>\t<path>`: a file in conflict has an entry per stage, and a submodule,
    # mode 160000, is a folder.
    entries = (entry.partition("\t") for entry in listing.split("\0"))
    paths = {path for fields, _, path in entries if not fields.startswith("160000 ")}
    ranked: list[tuple[int, int, str]] = []
    for path in paths:
        folded = path.casefold()
        if not path or not all(token in folded for token in tokens) or is_private(path.split("/")):
            continue
        basename = folded.rsplit("/", 1)[-1]
        ranked.append((0 if all(token in basename for token in tokens) else 1, len(path), path))
    ranked.sort()
    return SearchResult(tuple(path for _, _, path in ranked[:MAX_HITS]), len(ranked) > MAX_HITS)
