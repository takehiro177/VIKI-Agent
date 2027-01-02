"""What the app must know about a chat provider before it runs one.

One frozen `Provider` record per provider, in that provider's own folder. No field has a default,
so a new provider answers each one. This module and the records import nothing else from the app:
the lists that keep files private are built from them.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, get_args

AgentProvider = Literal["claude", "codex", "copilot"]
# How far a permission mode lets an agent go without asking, lowest first.
ModeReach = Literal["read", "ask", "edits", "auto", "full"]
CHAT_AGENTS: tuple[AgentProvider, ...] = get_args(AgentProvider)


@dataclass(frozen=True, kw_only=True)
class Cli:
    program: str
    npm: str | None
    winget: str | None
    installers: tuple[str, str]  # Windows, then macOS and Linux


@dataclass(frozen=True, kw_only=True)
class ChatDefaults:
    """Settings keys for new chats. None for the modes means read the provider's settings."""

    mode: str
    model: str
    effort: str
    mode_unset: str | None
    mode_unread: str | None
    # The switch for a version of which this app could not check that it asks before each step.
    # None for an agent that the app takes at its word.
    unchecked: str | None


@dataclass(frozen=True, kw_only=True)
class BotLaunch:
    """How a Bot starts on an agent that does not run the profile itself."""

    mode: str  # Part of every launch hash. Changing it requires a storage step.
    checked: frozenset[str]  # Only these modes keep the app's Bot checks for automatic landing.
    rules: str  # Instruction files the prompt names for a code project.


@dataclass(frozen=True, kw_only=True)
class ImageLimits:
    max_file_bytes: int
    max_turn_bytes: int
    max_dimension: int


@dataclass(frozen=True, kw_only=True)
class Provider:
    id: AgentProvider
    name: str
    # Its settings folder's name, in the user's home and inside a project. The deny lists read it:
    # what notes, the code editor and artifacts may show, and where exports, restores, worktrees
    # and the data folder may not go. Reading chats or skills from it is separate code.
    home: str
    project_paths: Mapping[str, Literal["file", "folder"]]
    instructions: Mapping[str, Literal["base", "omit"]]
    shell_skills: bool
    image_limits: ImageLimits | None
    cli: Cli
    defaults: ChatDefaults
    # The provider's own permission mode for each choice of **Worker chats**, "ask" and "auto";
    # None when it cannot run a worker chat.
    worker_modes: Mapping[str, str] | None
    # The permission mode of a handed-over chat that only reads a frozen copy: its driver holds it
    # to reading in that one. None when it can't.
    reader_mode: str | None
    # Every permission mode id the provider has, and how far it reaches.
    modes: Mapping[str, ModeReach]
    # Whether its driver takes the app's own tools (`DriverConfig.app_tools`).
    app_tools: bool
    # Whether **Pause automatic starts** measures its plan.
    plan_pause: bool
    # Whether Bot learning watches its Bot chats from their start, with the Bot's own app servers
    # and the lessons it was given. If not, the recorder reads the chat's events as they come.
    watches_bot_chats: bool
    # Each process pins the folders it was given and rechecks them before dispatch.
    pins_folders: bool
    # A steer joins the turn it was written in or none, even while another window waits for a
    # reply.
    steers_by_turn: bool
    # Whether a window can fork this provider's chat into a new session.
    forks: bool
    # Whether this provider signs in once for all its chats.
    own_account: bool
    # Whether the agent runs the profile itself, including its model, mode, MCP and memory.
    profiles: bool
    # Whether this app keeps the chats' record. One that is gone was lost, where an agent's own
    # history can also just be empty.
    app_record: bool
    bots: BotLaunch | None  # None for a profile agent or one without Bot support.
    mode_restarts: bool  # Changing mode ends the process and invalidates its start report.
