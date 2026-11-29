/**
 * The At a glance view (`components/Glance/Glance.tsx`), its left-rail destination and the lines
 * `state/glance.ts` words for a card.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "glance.title": "At a glance",
    "glance.lead": "Every chat with a process in this app, sorted by what it needs from you.",
    "glance.rail_attention": "At a glance, {count} need you",
    "glance.empty": "No agents are running.",
    "glance.column.needs": "Needs you",
    "glance.column.working": "Working",
    "glance.column.failed": "Failed",
    "glance.column.done": "Done",
    "glance.column.idle": "Idle",
    "glance.column_label": "{column}, {count}",
    "glance.column_empty": "Nothing here",
    "glance.group.bot": "Bot · {name}",
    "glance.group.bot_unnamed": "Bot",
    "glance.group.routine": "Routine · {name}",
    "glance.group.chats": "Chats",
    "glance.group.chats_folder": "Chats · {folder}",
    "glance.elsewhere": "Live elsewhere",
    "glance.since": "since {time}",
    "glance.open": "Open",
    "glance.open_label": "Open {title}",
    "glance.stop": "Stop",
    "glance.stop_label": "Stop {title}",
    "glance.line.plan": "Waiting for plan approval",
    "glance.line.question": "Waiting for your answer",
    "glance.line.thinking": "Thinking",
    "glance.line.writing": "Writing",
  },
});
