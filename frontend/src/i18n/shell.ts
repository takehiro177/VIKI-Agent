/**
 * Banners, the readiness line, the app menu's own chrome, and the shared "back to chat" header
 * pattern every non-chat view uses. Banner and menu button *labels* that are also commands
 * (workspace.create, workspace.open, workspace.select, provider.setup) reuse `cmd.<id>` from
 * `i18n/commands.ts` rather than duplicating text here. `shell.limit.*` is the session-limit
 * wording shared by the toast (SessionLimitToast), the error card and the full-limit send
 * refusal.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "shell.chat_only.text":
      "No vault is connected. This conversation runs in a shared temporary working folder.",
    "shell.chat_only.registered":
      "A vault is registered and becomes active on the next launch. This conversation continues in the shared temporary folder.",

    "shell.readiness.config_dir":
      "CLAUDE_CONFIG_DIR isn't an absolute folder path; sessions cannot start until it is fixed or removed.",
    "shell.readiness.batch_shim":
      "The configured Claude Code path is a batch wrapper, not claude.exe; sessions cannot start.",
    "shell.readiness.cli_missing": "Claude Code was not found; sessions cannot start.",
    "shell.readiness.billing": "Billing is blocked for this account; sessions cannot start.",
    "shell.readiness.signed_out": "Not signed in to Claude Code; sessions cannot start.",
    "shell.readiness.storage": "The app store is not ready; sessions cannot start.",

    "shell.agent_changes.region": "Changes waiting for you",
    "shell.agent_changes.waiting_one": "1 change waits for your Apply or Reject.",
    "shell.agent_changes.waiting_other": "{count} changes wait for your Apply or Reject.",
    "shell.agent_changes.change": "Chat “{title}” asks to change {key}.",
    "shell.agent_changes.reset": "Chat “{title}” asks to reset {key} to its default.",
    "shell.agent_changes.routine": "Chat “{title}” asks to turn on routine “{name}”.",
    "shell.agent_changes.routine_added": "Chat “{title}” added routine “{name}”.",
    "shell.agent_changes.runs_as_bot": "Runs as this Bot.",
    "shell.agent_changes.pause": "Pause",
    "shell.agent_changes.remove": "Remove",
    "shell.agent_changes.dismiss": "Dismiss",
    "shell.agent_changes.stopped": "The chat can't run it or turn it on.",
    "shell.agent_changes.paused": "Paused. The chat can't run it or turn it on.",
    "shell.agent_changes.added_one": "1 routine was added by a chat.",
    "shell.agent_changes.added_other": "{count} routines were added by chats.",
    "shell.agent_changes.bot_added": "A chat added a Bot: {name}",
    "shell.agent_changes.bots_one": "1 Bot was added by a chat.",
    "shell.agent_changes.bots_other": "{count} Bots were added by chats.",
    "shell.agent_changes.failed": "Couldn't finish this. Try again.",
    "shell.agent_changes.not_applied": "The change did not apply.",
    "shell.agent_changes.worktree_done": "Finish worktree {name}",
    "shell.agent_changes.worktree_project": "Project: {value}",
    "shell.agent_changes.worktree_branch": "Branch: {value}",
    "shell.agent_changes.worktree_folder": "Folder: {value}",
    "shell.agent_changes.worktree_note":
      "Removes it if its work is merged; otherwise archives it for 30 days and keeps its branch.",
    "shell.agent_changes.worktree_adopt": "Adopt worktree {name}",
    "shell.agent_changes.worktree_adopt_note":
      "Brings the folder under VIKI Agent's care; it is not deleted or changed.",
    "shell.agent_changes.worktree_move": "Move worktree {name} into the work home",
    "shell.agent_changes.worktree_move_note":
      "Moves the folder into the work home under this name.",
    "shell.agent_changes.worktree_remove": "Remove outside worktree {name}",
    "shell.agent_changes.worktree_remove_note":
      "Removes it if it is clean; otherwise archives it for 30 days and keeps its branch.",
    "shell.agent_changes.worktree_setup": "Set up worktree {name}",
    "shell.agent_changes.worktree_setup_note":
      "Apply runs your check in this worktree as it is now, with your account's rights.",
    "shell.agent_changes.worktree_update_base": "Update {name} from its base",
    "shell.agent_changes.worktree_update_remote": "Pull {name} from its remote",
    "shell.agent_changes.worktree_update_note":
      "Apply merges it into this worktree; a conflict stays for you to fix.",
    "shell.agent_changes.worktree_abort": "Abort the merge in {name}",
    "shell.agent_changes.worktree_abort_note":
      "Apply undoes the merge that stopped, if it was not committed.",
    "shell.agent_changes.worktree_check": "Check: {value}",
    "shell.agent_changes.worktree_start": "Start: {value}",
    "shell.agent_changes.worktree_setup_chat_made":
      "A chat made this worktree; setup runs only when you apply it.",
    "shell.agent_changes.worktree_setup_restored": "It was restored with its uncommitted changes.",
    "shell.agent_changes.worktree_ignored":
      "It holds {count} git-ignored files or folders (for example build output, local notes). They are deleted with the worktree and are not archived.",
    "shell.agent_changes.worktree_ignored_one":
      "It holds 1 git-ignored file or folder (for example build output, local notes). It is deleted with the worktree and is not archived.",
    "shell.agent_changes.worktree_ignored_unknown":
      "Its git-ignored files were not checked. Any it holds are deleted with the worktree and are not archived.",
    "shell.agent_changes.from": "Current value",
    "shell.agent_changes.to": "New value",
    "shell.agent_changes.discards": "Value the reset discards",
    "shell.agent_changes.prompt": "Prompt",
    "shell.agent_changes.schedule": "Runs: {when}.",
    "shell.agent_changes.profile": "Profile: {name}.",
    "shell.agent_changes.workspace": "Vault: {name}.",

    "shell.status.claude_signed_out": "claude: signed out",
    "shell.status.claude_outdated": "claude: update needed",
    "shell.status.git_missing": "git: missing",

    "shell.menu.label": "App menu",
    "shell.nav.back_to_chat": "Back to chat",

    "shell.signin.line":
      "Sign in to Claude Code to keep chatting: VIKI Agent opens Claude Code's own sign-in in a PowerShell window, and your browser shows the Claude sign-in page.",
    "shell.signin.line_mac":
      "Sign in to Claude Code to keep chatting: VIKI Agent opens Claude Code's own sign-in in a Terminal window, and your browser shows the Claude sign-in page.",
    "shell.signin.line_linux":
      "Sign in to Claude Code to keep chatting: VIKI Agent opens Claude Code's own sign-in in your desktop's terminal, and your browser shows the Claude sign-in page.",
    "shell.signin.button": "Sign in",
    "shell.signin.opening": "Opening…",
    "shell.signin.opened": "Finish signing in in your browser, then send your message again.",
    "shell.signin.provider":
      "VIKI Agent can't start Claude Code right now. See Settings → Providers.",
    "shell.signin.failed":
      "The sign-in window could not open. In a terminal, run claude auth login.",

    "shell.needs_you.region": "Needs you, {n} waiting",
    "shell.needs_you.proposals": "Proposals",
    "shell.needs_you.thread": "{bot} needs you in {thread}",
    "shell.needs_you.thread_plain": "A Bot thread needs you: {thread}",
    "shell.needs_you.arrival.one": "{body}, in {where}",
    "shell.needs_you.arrival.many": "{n} new requests need you",
    "shell.needs_you.arrival.tool": "{name} needs your approval",
    "shell.needs_you.arrival.plan": "{name} has a plan for you to approve",
    "shell.needs_you.arrival.question": "{name} has a question for you",
    "shell.needs_you.arrival.agent": "An agent needs your approval",
    "shell.needs_you.this_chat": "this chat",
    "shell.needs_you.notice_footer":
      "Get a desktop notice, while VIKI Agent is in the background, when a chat, an agent run or a routine needs you, or an agent run or routine finishes.",
    "shell.needs_you.notice_on": "Turn on desktop notices",
    "shell.needs_you.notice_later": "Not now",
    "shell.needs_you.notice_request_failed":
      "Could not request notification permission. Try again.",
    "shell.rail.waiting": "{n} waiting for you",

    "shell.place.worktree": "{project} › {name}",
    "shell.place.main": "{project} · main checkout",
    "shell.place.bot": "{project} · Bot worktree",
    "shell.place.projects.one": "1 project",
    "shell.place.projects.many": "{n} projects",
    "shell.place.label": "Where this chat works",
    "shell.place.show": "Show worktree",
    "shell.place.terminal": "Open terminal here",
    "shell.place.manage": "Manage in Projects",
    "shell.chat_only.pick_vault": "The selected folder is a project. Pick a vault to launch in.",
    "shell.new_chat_here.worktree": "New chat in this worktree",
    "shell.new_chat_here.main": "New chat in main checkout",

    "shell.limit.raise": "Or raise the limit in Settings.",
    "shell.limit.change": "Change limit",
    "shell.limit.error_title": "Session limit reached",
  },
});
