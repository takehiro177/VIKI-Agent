"""State, usage and sign-in shared by chat provider accounts."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal, Protocol, TypedDict, TypeGuard

from viki_agent.events import CodexModelOption, ModelOption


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


def valid_reasoning_effort(value: object) -> TypeGuard[str]:
    return (
        isinstance(value, str)
        and 0 < len(value) <= 128
        and value.isprintable()
        and value == value.strip()
    )


def model_option(models: list[ModelOption], model: str | None) -> CodexModelOption | None:
    return next(
        (
            option
            for option in models
            if isinstance(option, CodexModelOption)
            and (option.value == model if model is not None else option.is_default)
        ),
        None,
    )
