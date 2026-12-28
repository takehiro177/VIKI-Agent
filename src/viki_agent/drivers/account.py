"""State, usage and sign-in shared by chat provider accounts."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal, Protocol, TypedDict

from viki_agent.events import ModelOption


@dataclass(frozen=True)
class AccountStatus:
    state: Literal["missing", "outdated", "signed_out", "ready", "unavailable"]
    models: list[ModelOption] = field(default_factory=list)
    login_pending: bool = False
    version: str | None = None
    login_failed: bool = False


class AccountWindow(TypedDict):
    utilization: float | None
    resets_at: int | None


class AccountWindows(TypedDict):
    five_hour: AccountWindow | None
    seven_day: AccountWindow | None


class AccountUsage(TypedDict):
    observed_at: str | None
    status: str | None
    limiting: str | None
    utilization: float | None
    resets_at: int | None
    windows: AccountWindows


class ProviderAccount(Protocol):
    refusals: Mapping[str, tuple[int, str]]

    async def limits(
        self, session_id: str | None = None, bot_id: str | None = None
    ) -> AccountUsage | Literal["unread"] | None: ...
    async def begin(self, account: str | None = None) -> str | None: ...
    async def close(self) -> None: ...


class AskedAccount(ProviderAccount, Protocol):
    known: AccountStatus | None
    known_limits: AccountUsage | None

    async def status(self) -> AccountStatus: ...
    async def cancel(self) -> None: ...
