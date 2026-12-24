import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "cliUpdates.title": "Update agents",
    "cliUpdates.update_all": "Update all",
    "cliUpdates.updating_all": "Updating…",
    "cliUpdates.intro":
      "Updates the Claude Code and Codex installed on this computer, using each one's own updater. Open chats keep their version. New chats use the new one.",
    "cliUpdates.checking": "Checking versions…",
    "cliUpdates.running": "This can take several minutes. Keep VIKI Agent open.",
    "cliUpdates.sdk_copy":
      "Claude chats here use the copy that comes with VIKI Agent's source checkout ({version}). Update all doesn't change that copy.",
    "cliUpdates.newer": "{version} installed. Newest release: {latest}.",
    "cliUpdates.waiting": "Waiting",
    "cliUpdates.updating": "Updating…",
    "cliUpdates.updated": "Updated {previous} → {version}",
    "cliUpdates.updated_to": "Updated to {version}",
    "cliUpdates.unchanged": "No newer version was installed.",
    "cliUpdates.failed.locked":
      "A file was in use. Close other {agent} windows, including VS Code, then try again or run:",
    "cliUpdates.failed.timeout": "Stopped after 30 minutes. Try again or run:",
    "cliUpdates.failed.other": "The update didn't finish. Try again or run:",
    "cliUpdates.failed.offline":
      "The updater couldn't reach the package registry in time. Try again or run:",
    "cliUpdates.broken": "{agent} doesn't run after the update. To repair it, run:",
    "cliUpdates.command": "Installed with a package manager. Run:",
    "cliUpdates.command_unknown": "Update it the way you installed it.",
    "cliUpdates.missing": "Not installed",
    "cliUpdates.none": "Nothing here can be updated with one click.",
    "cliUpdates.unreachable": "Couldn't reach the updater. Try again.",
    "cliUpdates.output": "Show updater output",
  },
});
