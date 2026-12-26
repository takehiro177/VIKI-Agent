/**
 * A full working day for the live list, the tab strip and the search: 18 chats, each a tab, in
 * every state, beside `chiefCards`' three cards that need the owner. All names are invented.
 */
import { sessionRow } from "../../../src/accept/m3b/fakes";
import type { RunsApi } from "../../../src/clients/conversations/runsApi";
import type { SessionRow } from "../../../src/protocol";
import { frame, type Socketish } from "./kit";

type BusyState = "question" | "plan" | "permission" | "failed" | "done" | "working" | "quiet";

export interface BusyChat {
  id: string;
  title: string;
  state: BusyState;
  /** How long it has been in that state. */
  minutes: number;
}

export const BUSY_CHATS: readonly BusyChat[] = (
  [
    ["Harden the 0.4 release branch", "working", 51],
    ["Review the data dictionary", "permission", 12],
    ["One table for chat providers", "working", 22],
    ["Load very long past chats", "done", 9],
    ["Move the portal to the new cloud", "question", 134],
    ["Selecting turns to export", "done", 31],
    ["Update both CLIs in one click", "quiet", 64],
    ["An icon for each activity", "working", 6],
    ["Keep decisions as notes", "plan", 47],
    ["Chats manage their own routines", "quiet", 88],
    ["Check every event date", "working", 17],
    ["Weekly review draft", "done", 73],
    ["Hunt bugs until a clean pass", "working", 13],
    ["Retry only the failed rows", "working", 3],
    ["Why the command check failed", "working", 2],
    ["Clear old local folders", "quiet", 120],
    ["Check the scanned guide", "failed", 34],
    ["Research how agent teams fail", "quiet", 190],
  ] as const
).map(([title, state, minutes], index) => ({
  id: `00000000-0000-4000-9000-${String(index + 1).padStart(12, "0")}`,
  title,
  state,
  minutes,
}));

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const CARD_ID = "waiting";

export function busySessions(): SessionRow[] {
  return BUSY_CHATS.map((chat) =>
    sessionRow({ session_id: chat.id, title: chat.title, modified: ago(chat.minutes) }),
  );
}

/** Each waiting card's own time, as the server reports it. */
export const busyRuns: RunsApi = {
  requests: async (sessionId) => {
    const chat = BUSY_CHATS.find((row) => row.id === sessionId);
    return chat && ["question", "plan", "permission"].includes(chat.state)
      ? [{ toolUseId: CARD_ID, run: null, raisedAt: NOW - chat.minutes * 60_000 }]
      : [];
  },
  stop: async () => {},
};

/** One chat's frames, up to its state. A turn that ended did so `minutes` ago. */
export function playBusyChat(socket: Socketish, chat: BusyChat): void {
  let seq = 0;
  const send = (
    ...[type, data]: Parameters<typeof frame> extends [string, number, ...infer R] ? R : never
  ) => socket.receive(frame(chat.id, ++seq, type, data));
  send("session.started", {
    model: "sonnet",
    mode: "auto",
    effort: "low",
    commands: [],
    agents: [],
    models: [{ value: "sonnet", label: "Sonnet", description: "" }],
    cli_version: "2.1.259",
    resumed: true,
  });
  const ended = chat.state === "done" || chat.state === "failed" || chat.state === "quiet";
  send("user.message", {
    text: "Go on.",
    command: "",
    at: ago(ended ? chat.minutes + 1 : chat.minutes),
  });
  send("turn.started", { turn_id: "t1" });
  send("text.done", { block_id: "b1", text: "The nightly job uses the same writer." });
  if (chat.state === "question") {
    send("question.asked", {
      tool_use_id: CARD_ID,
      questions: [
        {
          header: "Region",
          question: "Which region should the new database run in?",
          options: [
            { label: "Japan East", description: "" },
            { label: "Japan West", description: "" },
          ],
          multi_select: false,
        },
      ],
    });
  } else if (chat.state === "plan" || chat.state === "permission") {
    const plan = chat.state === "plan";
    send("permission.requested", {
      tool_use_id: CARD_ID,
      kind: plan ? "plan" : "tool",
      tool: plan ? "ExitPlanMode" : "Bash",
      summary: plan ? "" : "git push origin docs/dictionary",
      question: "",
      reason: "",
      agent: "",
      plan: plan ? "# Keep decisions as notes\n\n1. Add the template." : "",
    });
  } else if (ended) {
    send("turn.done", {
      status: chat.state === "done" ? "success" : chat.state === "failed" ? "error" : "cancelled",
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
      context_percent: null,
      duration_ms: 60_000,
    });
  }
}
