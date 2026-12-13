import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "chat.agent.claude": "Claude Code",
    "chat.agent.codex": "Codex",
    "chat.agent.label": "Agent: {agent}",
    "chat.agent.choose": "Choose an agent",
    "chat.agent.continue.claude": "Continue with Claude Code",
    "chat.agent.continue.codex": "Continue with Codex",
    "chat.agent.continue_detail": "Open a draft with recent messages to review before sending.",
    "chat.agent.new": "New chat with {agent}",
    "chat.agent.continue.multiple_folders":
      "Codex uses one project folder. Start a new chat in the folder you want.",
    "chat.agent.continue.unavailable": "VIKI couldn’t confirm this chat’s folder.",
    "chat.handoff.intro": "Continue the conversation from these recent messages.",
    "chat.handoff.user": "User",
    "chat.handoff.assistant": "Assistant",
  },
});
