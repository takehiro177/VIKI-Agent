// @vitest-environment node
import { expect, test } from "vitest";
import { canChangeAgent, carriesContext } from "./chatHandoff";
import { emptyView, type Turn } from "./view";

const turn: Turn = {
  id: "turn",
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
  user: { text: "Ready?", command: "", at: "" },
  blocks: [],
};

test("every ended turn that began with a message has something to carry", () => {
  expect(carriesContext(turn)).toBe(true);
  expect(carriesContext({ ...turn, status: "error" })).toBe(true);
  expect(carriesContext({ ...turn, status: "cancelled" })).toBe(true);
  // The server quotes a message sent while a reply ran, and one this window holds only a part of.
  expect(carriesContext({ ...turn, steered: true })).toBe(true);
  expect(carriesContext({ ...turn, userCut: true })).toBe(true);
  expect(carriesContext({ ...turn, user: null, returned: [["h1", "finished"]] })).toBe(true);

  expect(carriesContext({ ...turn, status: "running" })).toBe(false);
  expect(carriesContext({ ...turn, user: null })).toBe(false);
});

test("a chat changes its agent only when nothing runs or waits in it", () => {
  const view = { ...emptyView("chat"), synced: true, turns: [turn] };
  expect(canChangeAgent(view)).toBe(true);
  expect(canChangeAgent({ ...view, synced: false })).toBe(false);
  expect(canChangeAgent({ ...view, closed: true })).toBe(false);
  expect(canChangeAgent({ ...view, turns: [{ ...turn, status: "running" }] })).toBe(false);
});
