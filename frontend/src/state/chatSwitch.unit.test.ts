import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { FAKE_GENERATION, fakeDurable } from "../testDurable";
import { switchBlocked, useChatSwitch } from "./chatSwitch";
import { createEditorStore } from "./editors";
import { applyHistoryPage } from "./sessionReducer";
import { emptyView, type SessionView, type Turn } from "./view";
import type { Viki } from "./viki";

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

test.each(["error", "cancelled"] as const)(
  "a chat whose only turn ended as %s can switch agents",
  (status) => {
    const view = reloaded(status);
    expect(view.turns[0]?.status).toBe(status);
    expect(switchBlocked(view, { kind: "vault" })).toBeUndefined();
  },
);

test("a chat with nothing to carry, or with a reply on its way, stays with its agent", async () => {
  const empty = { ...emptyView("source"), generation: FAKE_GENERATION, synced: true };
  const running = { ...empty, turns: [{ ...original, status: "running" as const }] };
  const durable = fakeDurable();
  const editors = createEditorStore(durable, { storage: null });
  const viki = {
    store: { getSnapshot: () => ({ sessions: {} }), subscribe: () => () => {} },
    actions: {},
  } as unknown as Viki;
  const { result, unmount } = renderHook(() => useChatSwitch(viki, editors, durable));
  for (const [source, note] of [
    [empty, /^No completed exchange is available/],
    [running, /^Finish the current reply/],
  ] as const) {
    expect(switchBlocked(source, { kind: "vault" })).toMatch(note);
    await act(async () => {
      expect(
        await result.current.send({
          source,
          title: "Here",
          text: "Keep going",
          place: { kind: "vault" },
          rootsApi: undefined,
          mode: undefined,
          current: () => true,
          onOpen: vi.fn(),
        }),
      ).toEqual({ note: expect.stringMatching(note) });
    });
  }
  expect(durable.submissions).toEqual([]);
  unmount();
});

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
  const submit = vi.spyOn(durable, "submitCommand");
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
  // The window names the chat. The server reads it.
  if (continued)
    expect(submit.mock.calls[0]?.[1]).toEqual({
      session_id: "source",
      generation: FAKE_GENERATION,
    });
  expect(closeSession).toHaveBeenCalledTimes(continued ? 0 : 1);
  unmount();
});
