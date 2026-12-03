/**
 * The Live now list (`components/LiveNow/LiveNow.tsx`) and the lines `state/liveNow.ts` words for
 * a row.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "live_now.title": "Live now",
    "live_now.need_you.one": "1 needs you",
    "live_now.need_you.many": "{count} need you",
    "live_now.state.needs": "Needs you",
    "live_now.state.working": "Working",
    "live_now.state.failed": "Failed",
    "live_now.state.done": "Done",
    "live_now.state.ready": "Ready",
    "live_now.kind.bot": "Bot",
    "live_now.kind.routine": "Routine",
    "live_now.kind.terminal": "Terminal",
    "live_now.line.plan": "Waiting for plan approval",
    "live_now.line.question": "Waiting for your answer",
    "live_now.line.thinking": "Thinking",
    "live_now.line.writing": "Writing",
    "live_now.line.background.one": "1 background agent running",
    "live_now.line.background.many": "{count} background agents running",
    "live_now.actions_label": "Actions for {title}",
    "live_now.stop": "Stop",
    "live_now.close": "Close session",
  },
});
