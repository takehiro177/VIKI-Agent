import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "codex.agent": "Codex",
    "codex.access.read_only": "Read-only",
    "codex.access.read_only_detail": "Codex tools have read-only access. VIKI declines escalation.",
    "codex.access.project_write": "Project write",
    "codex.access.project_write_detail":
      "Codex tools can write in this trusted project. VIKI declines escalation.",
    "codex.access.vault_edits": "Ask to edit",
    "codex.access.vault_edits_detail":
      "Codex asks for approval before saving vault notes. Its commands stay read-only.",
    "codex.access.vault_edits_unavailable":
      "The vault edit tool is unavailable. Reopen this chat to try again.",
    "codex.vault.draft": "Draft in vault",
    "codex.claude": "Claude Code",
    "codex.agent.label": "Agent: {agent}",
    "codex.agent.choose": "Choose an agent",
    "codex.agent.continue.claude": "Continue with Claude Code",
    "codex.agent.continue.codex": "Continue with Codex",
    "codex.agent.continue_detail": "Open a draft with recent messages to review before sending.",
    "codex.agent.new": "New chat with {agent}",
    "codex.handoff.intro": "Continue the conversation from these recent messages.",
    "codex.handoff.user": "User",
    "codex.handoff.assistant": "Assistant",
    "codex.model.default": "CLI default",
    "codex.message.placeholder": "Message Codex…",
    "codex.account.sign_in": "Sign in with ChatGPT",
    "codex.account.cancel": "Cancel sign-in",
    "codex.account.check": "Check Codex",
    "codex.account.checking": "Checking Codex…",
    "codex.account.unknown": "Codex status is unknown.",
    "codex.account.guide": "Codex CLI setup",
    "codex.account.manage": "Manage Codex sign-in",
    "codex.account.install": "Install or update the Codex CLI, then check Codex.",
    "codex.account.missing": "CLI not found",
    "codex.account.signed_out": "Signed out",
    "codex.account.ready": "Ready",
    "codex.account.unavailable": "Unavailable",
    "codex.account.browser":
      "Finish signing in in your browser. VIKI Agent is checking for completion.",
    "codex.account.error.check": "Couldn't check Codex. Try again when the CLI is available.",
    "codex.account.error.sign_in": "Couldn't confirm Codex sign-in. Check its status to continue.",
    "codex.account.error.cancel": "Couldn't cancel sign-in. Check its status to continue.",
    "codex.account.about":
      "Sign in once for VIKI Agent. Its Codex sign-in and chats are separate from the Codex CLI in your terminal.",
    "codex.account.pending": "Sign-in in progress",
    "codex.limit.weekly": "Codex weekly · {percent}% used",
    "codex.limit.reset": "resets {time}",
    "codex.send.account_required": "Check Codex and sign in before sending.",
    "codex.send.workspace_unavailable":
      "Codex needs an available chat folder and writable app storage.",
    "codex.send.switch_model": "Choose a model from the current Codex model list.",
    "codex.send.text_only": "Image attachments are unavailable in Codex chats.",
    "codex.send.remove_media": "Remove images",
  },
});
