import { expect, test } from "vitest";
import { chatHandoff } from "./chatHandoff";
import { switchBlocked } from "./chatSwitch";
import { applyHistoryPage } from "./sessionReducer";
import { emptyView, type SessionView } from "./view";

// What a Codex chat whose only reply hit the usage limit looks like after a reload.
function reloaded(status: "error" | "cancelled"): SessionView {
  const view = { ...emptyView("original"), generation: "g", synced: true };
  return applyHistoryPage(view, {
    events: [
      { type: "user.message", data: { text: "Fix the bug", command: "", at: "" } },
      { type: "turn.started", data: { turn_id: "t1" } },
      { type: "turn.done", data: { status, usage: {}, duration_ms: 0 } },
    ],
    next_before_uuid: null,
  } as unknown as Parameters<typeof applyHistoryPage>[1]);
}

test.each([
  ["error", "[This reply failed.]"],
  ["cancelled", "[This reply was stopped.]"],
] as const)("a chat whose only turn ended as %s can switch agents", (status, note) => {
  const view = reloaded(status);
  expect(view.turns[0]?.status).toBe(status);
  expect(switchBlocked(view, { kind: "vault" })).toBeUndefined();
  expect(chatHandoff(view, "codex")?.messages).toEqual([{ user: "Fix the bug", assistant: note }]);
});
