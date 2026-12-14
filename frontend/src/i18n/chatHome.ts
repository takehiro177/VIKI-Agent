/**
 * The chat Home's status card and Outline (`components/RightRail/ChatHome.tsx`). The state words
 * Needs you, Working, Failed, Done and Ready are Live now's (`live_now.state.*`); only "Stopped"
 * is new here.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "chat_home.state.stopped": "Stopped",
    "chat_home.status.label": "Chat status",
    "chat_home.status.ago": "{age} ago",
    "chat_home.status.elapsed": "{duration} elapsed",
    "chat_home.status.turn": "Turn {count}",
    "chat_home.status.asked": "asked you",
    "chat_home.status.nothing_waiting": "nothing is waiting for you",
    "chat_home.status.empty": "Nothing has run in this chat yet.",
    "chat_home.outline.title": "Outline",
    "chat_home.outline.jump": "Jump to this turn",
    "chat_home.outline.changed": "Changed files",
    "chat_home.outline.asked": "Asked you",
    "chat_home.outline.working": "Working",
    "chat_home.outline.no_text": "(no text)",
    "chat_home.outline.older": "Earlier prompts load when you scroll up the chat.",
  },
});
