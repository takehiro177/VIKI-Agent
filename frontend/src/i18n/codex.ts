import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "codex.mode.ask": "Work in the selected folders and ask you before going beyond the sandbox.",
    "codex.mode.bot.ask": "VIKI Agent checks each command and file change before asking you.",
    "codex.mode.bot.auto_review":
      "Codex reviews requests and may ask you to decide. VIKI Agent's Bot checks don't decide requests in this mode.",
    "codex.mode.bot.full_access":
      "Works without asking you. VIKI Agent checks commands and file changes and can refuse pushes or edits to protected files.",
    "codex.mode.auto_review":
      "Let Codex review requests for extra access and approve or deny them.",
    "codex.mode.full_access":
      "Use files, commands and the network with your account’s permissions, even outside the selected folders.",
    "codex.access.change_pending": "VIKI is changing this chat’s permissions.",
    "codex.vault.draft": "Draft in vault",
    "codex.model.default": "CLI default",
    "codex.message.placeholder": "Talk to {assistant}… / for skills",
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
    "codex.account.notify":
      "Codex can't start: its settings file in VIKI Agent's data folder names a program to run after each turn. Remove the notify line from {path}, then try again.",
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
