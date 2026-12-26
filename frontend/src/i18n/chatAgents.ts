import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "chat.agent.claude": "Claude Code",
    "chat.agent.codex": "Codex",
    "chat.agent.label": "Agent: {agent}",
    "chat.agent.choose": "Choose an agent",
    "chat.agent.continue.claude": "Continue with Claude Code",
    "chat.agent.continue.codex": "Continue with Codex",
    "chat.agent.continue_detail":
      "Send up to six recent exchanges with your next message. Only conversation text is shared.",
    "chat.agent.new": "New chat with {agent}",
    "chat.agent.limit.title": "{agent} has reached its usage limit",
    "chat.agent.limit.title_model": "{agent} has reached its usage limit for {model}",
    "chat.agent.limit.kept": "What it did so far is kept.",
    "chat.agent.limit.too": "{agent} is at its usage limit too.",
    "chat.agent.limit.too_until": "{agent} is at its usage limit too, until {time}.",
    "chat.agent.limit.draft": "Continue where this chat stopped.",

    "chat.agent.continue.unavailable": "VIKI couldn’t confirm this chat’s folder.",
    "chat.agent.wait": "Finish the current reply or answer its request before switching.",
    "chat.agent.text_only":
      "Switch with a text message. Remove attached files and excerpts, and save slash commands for the next turn.",
    "chat.agent.mode_failed":
      "Couldn’t confirm the permission mode. Choose a mode in the chat header, then send again.",
    "chat.agent.too_long": "Shorten this message to leave room for the recent conversation.",
    "chat.agent.failed": "Couldn’t switch agents. Your message is still here.",
    "chat.agent.no_context":
      "No completed exchange is available to continue. Wait for a reply or start a new chat.",
    "chat.agent.message": "Talk to {assistant}…",
    "chat.agent.next": "Your next message and recent conversation text will go to {agent}.",
    "chat.agent.full_history": "Open the full earlier chat",
    "chat.agent.earlier": "Earlier messages from {agent}",
    "chat.agent.mention.label": "Agents to hand work to",
    "chat.agent.mention.hand": "Hand a part to {agent}",
    "chat.agent.mention.hand_same": "Hand a part to another {agent}",
    "chat.agent.mention.missing": "Not installed",
    "chat.agent.mention.signed_out": "Not signed in",
    "chat.agent.mention.not_ready": "Not ready. Check Providers in Settings.",
  },
});
