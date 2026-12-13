import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "codex.agent": "Codex",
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
    "codex.send.account_required": "Check Codex and sign in before sending.",
    "codex.send.workspace_unavailable":
      "Codex needs an available chat folder and writable app storage.",
    "codex.send.switch_model": "Choose a model from the current Codex model list.",
    "codex.send.text_only":
      "Codex chats accept text here. Remove images and note excerpts to send.",
    "codex.send.remove_media": "Remove images and excerpts",
  },
});
