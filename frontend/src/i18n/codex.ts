import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "codex.mode.default": "Review each proposed file change.",
    "codex.mode.acceptEdits":
      "Allow edits in authorized folders. Review sensitive notes in ordinary vaults.",
    "codex.mode.auto": "Use the same permissions and reviews as Accept edits.",
    "codex.mode.plan": "Plan without editing files or requesting host access.",
    "codex.access.read_only": "Read-only",
    "codex.access.read_only_detail": "Codex commands run in a read-only sandbox.",
    "codex.access.project_write": "Project write",
    "codex.access.project_write_detail":
      "Codex commands can write in this trusted project or worktree.",
    "codex.access.vault_edits_detail": "Permission mode for this chat",
    "codex.access.vault_mode_locked": "Wait for the chat to finish before changing mode.",
    "codex.access.auto": "Save notes automatically. Review skills, hidden files and memory.",
    "codex.access.manual": "Review each note change before it is saved.",
    "codex.access.plan": "Read the vault and propose a plan without changing files.",
    "codex.access.vault_edits_unavailable":
      "The vault edit tool is unavailable. Reopen this chat to try again.",
    "codex.access.vault_restricted": "Vault read-only",
    "codex.access.vault_choose_mode":
      "The vault is read-only. Choosing Manual, Accept edits or Auto authorizes edits in this vault and shared projects for this chat.",
    "codex.access.vault_active": "This mode applies to the vault and shared projects.",
    "codex.access.vault_stop": "Stop vault edits",
    "codex.access.vault_stop_detail": "Stop the current turn and keep the vault read-only.",
    "codex.access.vault_write": "Vault write",
    "codex.access.vault_write_detail": "Codex can edit files in this vault directly.",
    "codex.access.vault_write_pending": "Codex checks vault write access on the next turn.",
    "codex.access.vault_write_change_failed":
      "Couldn’t confirm the change to vault access. Choose a mode in the chat header, then send again.",
    "codex.access.allow_host": "Ask for host access",
    "codex.access.host_enabled": "Host approval",
    "codex.access.host_detail":
      "Review one command at a time. An approved command starts in this chat’s folder and can reach other files and services available to your account. Clearing this option stops the current turn.",
    "codex.access.host_change_failed":
      "Couldn’t change host access. Check that this chat’s folder is still trusted and available.",
    "codex.access.change_pending": "VIKI is changing this chat’s permissions.",
    "codex.vault.draft": "Draft in vault",
    "codex.model.default": "CLI default",
    "codex.message.placeholder": "Talk to {assistant}… $skill-name",
    "codex.account.sign_in": "Sign in with ChatGPT",
    "codex.account.sign_in_again": "Sign in again",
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
    "codex.account.about": "Codex keeps a separate sign-in and chat history for VIKI Agent.",
    "codex.account.pending": "Sign-in in progress",
    "codex.send.account_required": "Check Codex and sign in before sending.",
    "codex.send.workspace_unavailable":
      "Codex needs an available chat folder and writable app storage.",
    "codex.send.switch_model": "Choose a model from the current Codex model list.",
    "codex.send.text_only": "Image attachments are unavailable in Codex chats.",
    "codex.send.remove_media": "Remove images",
  },
});
