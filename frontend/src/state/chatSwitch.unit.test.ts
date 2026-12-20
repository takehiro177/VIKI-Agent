import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { FAKE_GENERATION, fakeDurable } from "../testDurable";
import { useChatSwitch } from "./chatSwitch";
import { createEditorStore } from "./editors";
import { emptyView, type SessionView, type Turn } from "./view";
import type { Viki } from "./viki";

const original: Turn = {
  id: "turn",
  status: "success",
  history: false,
  usage: null,
  durationMs: 1,
  user: { text: "Where?", command: "", at: "" },
  blocks: [{ kind: "text", id: "done", text: "Here.", done: true }],
};

test.each([
  "status",
  "rate",
  "refresh",
  "edited",
  "steer",
  "generation",
  "unsynced",
  "closed",
  "turn",
  "running",
  "replaced",
  "card",
  "selection",
])("an agent switch rechecks the source when the new chat opens (%s)", async (change) => {
  const source: SessionView = {
    ...emptyView("source"),
    generation: FAKE_GENERATION,
    seq: 3,
    synced: true,
    turns: [original],
  };
  const sessions: Record<string, SessionView> = { source };
  const durable = fakeDurable();
  const editors = createEditorStore(durable, { storage: null });
  const closeSession = vi.fn();
  let current = true;
  const viki = {
    store: { getSnapshot: () => ({ sessions }), subscribe: () => () => {} },
    actions: {
      closeSession,
      prepareTarget: async (id: string) => {
        const updated = { ...source, seq: source.seq + 1 };
        if (change === "generation") updated.generation = "other";
        if (change === "unsynced") updated.synced = false;
        if (change === "closed") updated.closed = true;
        if (change === "turn") updated.turns = [original, { ...original, id: "second" }];
        if (change === "running") updated.turns = [{ ...original, status: "running" }];
        if (change === "replaced") updated.turns = [{ ...original, id: "new" }];
        if (change === "card")
          updated.cards = [
            { kind: "question", data: { tool_use_id: "a", questions: [] }, nativeRequest: null },
          ];
        if (change === "selection") current = false;
        if (change === "status") updated.mode = "ask";
        if (change === "rate")
          updated.rateLimit = { status: "allowed_warning", kind: "window", resets_at: 100 };
        if (change === "refresh") updated.turns = [{ ...original }];
        if (change === "edited")
          updated.turns = [{ ...original, user: { text: "Changed", command: "", at: "" } }];
        if (change === "steer")
          updated.steers = [{ steer_id: "s1", text: "wait", command: "", images: 0, at: "" }];
        sessions.source = updated;
        sessions[id] = { ...emptyView(id), generation: FAKE_GENERATION, synced: true };
        return { session_id: id, generation: FAKE_GENERATION };
      },
    },
  } as unknown as Viki;
  const { result, unmount } = renderHook(() => useChatSwitch(viki, editors, durable));
  await act(async () => {
    await result.current.send({
      source,
      sourceAgent: "codex",
      title: "Here",
      text: "Keep going",
      place: { kind: "vault" },
      rootsApi: undefined,
      mode: undefined,
      current: () => current,
      onOpen: vi.fn(),
    });
  });
  const continued = change === "status" || change === "rate" || change === "refresh";
  expect(durable.submissions).toHaveLength(continued ? 1 : 0);
  expect(closeSession).toHaveBeenCalledTimes(continued ? 0 : 1);
  unmount();
});
