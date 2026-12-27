"""The Claude homes chats run on: the app's default home (`config.Config.claude_home`) and the
extra accounts the user adds in Settings › Chat (`chat.claude_accounts`, read once at launch).

A new chat runs on the account it was created with, else its Bot's pick, else its folder's pick
(`chat.claude_account_picks`, read at each spawn), else the default. An id that names no account
of this launch refuses the start rather than falling back. A resumed chat or a fork runs on the
home that holds its (source) transcript, which the caller finds. This module reads no Claude
home; it only names them.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from viki_agent.drivers.base import StartError
from viki_agent.events import ErrorCode

log = logging.getLogger(__name__)

DEFAULT = "default"
MSG_PICKS_UNREAD = "Couldn't read which Claude account this chat uses. Try again."
MSG_ACCOUNT_GONE = (
    "This chat's Claude account is no longer set up. Choose another in Settings › Vault, the "
    "project's Settings or Bot settings, or start a new chat on another account."
)
# What a refusal says when it is about an extra account: the drivers' own words send the user to
# a plain `claude`, which signs in the default home.
ACCOUNT_REFUSALS: Mapping[ErrorCode, str] = {
    "not_logged_in": (
        'This chat\'s Claude account "{label}" is signed out. Sign in from this chat or in '
        "Settings › Chat, then send your message again."
    ),
    "billing": (
        'This chat\'s Claude account "{label}" is signed in to, or set up to bill, an account '
        "other than your Claude subscription. Sign in to it with your Claude subscription in "
        "Settings › Chat, remove the setting that Settings › Providers lists, or turn on Let "
        "Claude Code use its other sign-in methods in Settings › Chat. Then restart VIKI Agent."
    ),
}


@dataclass(frozen=True)
class Account:
    account_id: str
    label: str
    home: Path


def folder_key(path: Path) -> str:
    """What two spellings of one account folder share."""
    normalized = os.path.normpath(path)
    if os.name == "nt":
        normalized = os.sep.join(part.rstrip(" .") for part in normalized.split(os.sep))
    return os.path.normcase(normalized)


def _same_home(first: Path, second: Path) -> bool:
    try:
        return first.samefile(second)
    except OSError:
        return False  # A home may not exist until the first sign-in.


class ClaudeAccounts:
    def __init__(
        self,
        default_home: Path,
        entries: Sequence[Mapping[str, str]] = (),
        *,
        picks: Callable[[], Mapping[str, str]] = dict,
    ) -> None:
        """`entries` are `chat.claude_accounts`'s stored objects. One whose folder is relative,
        an existing file, the default home or another entry's folder is dropped, and one WARNING
        line says how many were, naming no path. `picks` raises a RuntimeError when it cannot be
        read."""
        self.default_home = default_home
        self._picks = picks
        seen = {folder_key(default_home)}
        kept: list[Account] = []
        for entry in entries:
            home = Path(entry["folder"])
            if not home.is_absolute() or home.is_file() or folder_key(home) in seen:
                continue
            if _same_home(home, default_home) or any(_same_home(home, a.home) for a in kept):
                continue
            seen.add(folder_key(home))
            kept.append(Account(entry["id"], entry["label"], home))
        if dropped := len(entries) - len(kept):
            log.warning("claude accounts skipped: %d", dropped)
        self.extra = tuple(kept)
        self._by_id = {account.account_id: account for account in kept}
        self._skipped = tuple(e["id"] for e in entries if e["id"] not in self._by_id)

    @property
    def homes(self) -> tuple[Path, ...]:
        """Every account's home, the default first."""
        return (self.default_home, *(account.home for account in self.extra))

    @property
    def extra_homes(self) -> tuple[Path, ...]:
        return tuple(account.home for account in self.extra)

    def home_for(self, account_id: str) -> Path | None:
        """The home of `account_id` ("default" or an extra account's id), or None when it names
        no account of this launch."""
        if account_id == DEFAULT:
            return self.default_home
        account = self._by_id.get(account_id)
        return None if account is None else account.home

    def id_at(self, home: str | None) -> str:
        """The id of the account a process runs on whose CLAUDE_CONFIG_DIR is `home`, None for
        the default."""
        return next((a.account_id for a in self.extra if str(a.home) == home), DEFAULT)

    def for_new(self, account: str | None, bot_id: str | None, workspace_id: str | None) -> Path:
        """The home a new chat runs on: `account` when the chat was created with one, else the
        pick for `bot:<bot_id>`, else for `workspace:<workspace_id>`, else the default. Raises
        StartError when the first of those that is set names no account, or when the picks cannot
        be read and more than one account is stored."""
        chosen = account
        if chosen is None:
            try:
                picks = self._picks()
            except RuntimeError:
                if self.extra or self._skipped:
                    raise StartError("internal", MSG_PICKS_UNREAD) from None
                picks = {}
            chosen = (bot_id and picks.get(f"bot:{bot_id}")) or (
                workspace_id and picks.get(f"workspace:{workspace_id}")
            )
        if not chosen:
            return self.default_home
        home = self.home_for(chosen)
        if home is None:
            raise StartError("bad_request", MSG_ACCOUNT_GONE)
        return home

    def views(self) -> list[dict[str, object]]:
        """Each account, the default first, as the UI lists it: no path, only whether its folder
        exists now (Claude Code creates a missing one at sign-in). The default one also names the
        stored entries this launch skipped, when there are any."""
        default: dict[str, object] = {
            "id": DEFAULT,
            "label": None,
            "folder_exists": self.default_home.is_dir(),
        }
        if self._skipped:
            default["skipped"] = list(self._skipped)
        return [
            default,
            *(
                {
                    "id": account.account_id,
                    "label": account.label,
                    "folder_exists": account.home.is_dir(),
                }
                for account in self.extra
            ),
        ]
