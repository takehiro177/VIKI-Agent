import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "terminals.title": "Terminals",
    "terminals.new": "New terminal",
    "terminals.close": "Close {title}",
    "terminals.empty":
      "Start a terminal in a trusted code folder: your shell alone, or a CLI agent in it.",
    "terminals.unsupported": "Terminals need Windows, macOS or Linux.",
    "terminals.no_folders":
      "Add a trusted code folder in Settings › Workspaces and Vault to start a terminal.",
    "terminals.folder": "Folder",
    "terminals.place": "Run in",
    "terminals.this_folder": "This folder",
    "terminals.worktree": "{branch} (worktree)",
    "terminals.program": "Program",
    "terminals.shell": "Shell",
    "terminals.start": "Start",
    "terminals.starting": "Starting…",
    "terminals.loading_agents": "Looking for installed agents…",
    "terminals.more_agents": "More agents",
    "terminals.more_agents_note":
      "Not found on VIKI Agent's PATH. Install one, then start it here.",
    "terminals.get": "Get {label}",
    "terminals.state.working": "Working",
    "terminals.state.waiting": "Needs input",
    "terminals.state.idle": "Finished",
    "terminals.state.ended": "Ended",
    "terminals.ended": "{title} ended (exit code {code}).",
    "terminals.ended_unknown": "{title} ended.",
    "terminals.again": "Start again",
    "terminals.unread": "New activity",
    "terminals.notice.waiting": "{where} · {title} needs input",
    "terminals.notice.finished": "{where} · {title} finished",
    "terminals.notice.failed": "{where} · {title} failed",
    "terminals.notice.ended": "{where} · {title} ended",
    "terminals.rail_attention": "Terminals, {count} need you",
    "terminals.refusal.unknown_agent": "That agent isn't in VIKI Agent's list.",
    "terminals.refusal.agent_not_found": "That agent isn't installed where VIKI Agent can find it.",
    "terminals.refusal.unsupported_path":
      "The agent's path has characters Windows PowerShell can't run.",
    "terminals.refusal.terminal_limit": "16 terminals are open. Close one to start another.",
    "terminals.refusal.overloaded": "Busy; try again in a moment.",
    "terminals.refusal.unavailable": "The terminal couldn't start just now.",
    "terminals.refusal.unknown_terminal": "This terminal has ended.",
  },
});
