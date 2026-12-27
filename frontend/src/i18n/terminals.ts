import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "terminals.title": "Terminals",
    "terminals.new": "New terminal",
    "terminals.close": "Close {title}",
    "terminals.end": "End terminal",
    "terminals.starting_in": "Starting {program} in {place}…",
    "terminals.open_workspaces": "Open Projects",
    "terminals.line.needs": "Needs input",
    "terminals.line.working": "Working",
    "terminals.line.ready": "Ready",
    "terminals.line.done": "Ended (exit code {code})",
    "terminals.line.failed": "Failed (exit code {code})",
    "terminals.no_folders":
      "Open an ordinary or protected vault, or add a trusted project. Read-only vaults cannot run terminals.",
    "terminals.main_checkout": "Main checkout",
    "terminals.vault": "{name} (active vault)",
    "terminals.vault_permissions":
      "This terminal opens in {name}. Shells and agents run with your account permissions and can edit vault files outside chat approval controls.",
    "terminals.changed": "That location changed. Choose a folder to start a terminal.",
    "terminals.choose_folder": "Choose a folder",
    "terminals.run_in": "Run in: {place}",
    "terminals.shell": "Shell",
    "terminals.starting": "Starting…",
    "terminals.loading_agents": "Looking for installed agents…",
    "terminals.agents_unread":
      "The installed agents could not be read. Close this menu and open it to try again.",
    "terminals.more_agents": "More agents",
    "terminals.more_agents_note":
      "Not found on VIKI Agent's PATH. Install one, then start it here.",
    "terminals.get": "Get {label}",
    "terminals.state.ended": "Ended",
    "terminals.ended": "{title} ended (exit code {code}).",
    "terminals.ended_unknown": "{title} ended.",
    "terminals.again": "Start again",
    "terminals.unread": "New activity",
    "terminals.notice.waiting": "{where} · {title} needs input",
    "terminals.notice.finished": "{where} · {title} finished",
    "terminals.notice.failed": "{where} · {title} failed",
    "terminals.notice.ended": "{where} · {title} ended",
    "terminals.refusal.unknown_agent": "That agent isn't in VIKI Agent's list.",
    "terminals.refusal.agent_not_found": "That agent isn't installed where VIKI Agent can find it.",
    "terminals.refusal.unsupported_path":
      "The agent's path has characters Windows PowerShell can't run.",
    "terminals.refusal.terminal_limit":
      "16 terminals are open, the most VIKI Agent keeps at once, ended ones included. End or close one you no longer need, then try again.",
    "terminals.refusal.unsupported_platform": "Terminals need Windows, macOS or Linux.",
    "terminals.refusal.unknown_workspace":
      "That folder is no longer registered. Choose another in Run in.",
    "terminals.refusal.trust_required": "Terminals start only in a trusted folder.",
    "terminals.refusal.root_unavailable": "This folder changed. Choose it again in Run in.",
    "terminals.refusal.unknown_worktree": "This worktree is not ready.",
    "terminals.refusal.worktree_not_ready": "This worktree is not ready.",
    "terminals.refusal.start_failed": "The terminal could not start.",
    "terminals.refusal.overloaded": "Busy; try again in a moment.",
    "terminals.refusal.unavailable": "The terminal couldn't start just now.",
    "terminals.refusal.no_answer":
      "No answer came. If the terminal started, it is in the terminal list.",
    "terminals.refusal.unknown_terminal": "This terminal has ended.",
  },
});
