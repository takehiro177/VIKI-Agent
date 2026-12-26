import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CommandReceipt } from "../clients/conversations/durableApi";
import { OUTGOING_CHECK_MS, outgoingOf, stillOutgoing, useOutgoing } from "./outgoing";
import type { SessionView, Turn } from "./view";

type Seen = Pick<SessionView, "turns" | "steers" | "error" | "closed">;

const turn = (id: string, text: string) =>
  ({ id, user: { text, command: null, at: id }, blocks: [], status: "success" }) as unknown as Turn;
const seen = (change: Partial<Seen> = {}): Seen =>
  ({ turns: [], error: null, closed: false, ...change }) as Seen;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("a chat that was closed when Send was pressed keeps the row while it reopens", () => {
  const item = outgoingOf("hi", 0, seen({ turns: [turn("a", "old")], closed: true }));
  expect(stillOutgoing(item, seen({ turns: [turn("a", "old")], closed: true }))).toBe(true);
  expect(stillOutgoing(item, seen({ turns: [turn("a", "old")] }))).toBe(true);
  expect(stillOutgoing(item, seen({ turns: [turn("a", "old"), turn("b", "hi")] }))).toBe(false);
});

test.each([
  ["an old error clears", { error: { code: "x" } }, { error: null }],
  [
    "a reconnect sends the same error again",
    { error: { code: "x", message: "m" } },
    { error: { code: "x", message: "m" } },
  ],
  [
    "one of two waiting steers is dropped",
    {
      steers: [
        { steer_id: "s", text: "first" },
        { steer_id: "r", text: "second" },
      ],
    },
    { steers: [{ steer_id: "s", text: "first" }] },
  ],
  ["saved history loads", {}, { turns: [{ ...turn("a", "old"), history: true }] }],
  [
    "an earlier steer becomes a message",
    { steers: [{ steer_id: "s", text: "first" }] },
    { steers: [], turns: [turn("a", "first")] },
  ],
])("the row stays when %s", (_name, before, after) => {
  const item = outgoingOf("hi", 0, seen(before as unknown as Partial<Seen>));
  const now = after as unknown as Partial<Seen>;
  expect(stillOutgoing(item, seen(now))).toBe(true);
  expect(stillOutgoing(item, seen({ ...now, turns: [turn("z", "hi")] }))).toBe(false);
});

test.each(["", "h"])("a waiting steer %j never hides the message's own turn", (waiting) => {
  const steers = [{ steer_id: "s", text: waiting }];
  const item = outgoingOf("hi", 0, seen({ steers } as unknown as Partial<Seen>));
  expect(stillOutgoing(item, seen({ turns: [turn("b", "hi")] }))).toBe(false);
});

test("the row waits while the chat shows nothing new", () => {
  const old = turn("a", "same words");
  const item = outgoingOf("same words", 0, seen({ turns: [old] }));
  expect(stillOutgoing(item, seen({ turns: [old] }))).toBe(true);
  // A turn that only changes its id or gains blocks keeps its message.
  expect(stillOutgoing(item, seen({ turns: [{ ...old, id: "b" }] }))).toBe(true);
});

test.each([
  ["its own turn, even with the same words", { turns: [turn("b", "hi")] }],
  ["a waiting steer", { steers: [{ steer_id: "s" }] }],
  ["an error", { error: { code: "start_failed" } }],
  ["a closed chat", { closed: true }],
])("the row goes for %s", (_name, change) => {
  const item = outgoingOf("hi", 0, seen());
  expect(stillOutgoing(item, seen(change as unknown as Partial<Seen>))).toBe(false);
});

function mounted(state: CommandReceipt["state"] | "missing") {
  const getCommand = vi.fn(async () => {
    if (state === "missing") throw new Error("gone");
    return { command_id: "c", state } as CommandReceipt;
  });
  const onNotSent = vi.fn();
  const sessions = { k: seen() };
  const hook = renderHook(() => useOutgoing(sessions, { getCommand }, onNotSent));
  const item = outgoingOf("hi", 0, sessions.k);
  act(() => hook.result.current.show("k", item));
  return { hook, item, getCommand, onNotSent };
}

test("a send refused after its acceptance removes the row and says so", async () => {
  const { hook, item, getCommand, onNotSent } = mounted("not_dispatched");
  await act(() => vi.advanceTimersByTimeAsync(OUTGOING_CHECK_MS));
  expect(getCommand).not.toHaveBeenCalled(); // nothing accepted yet, so nothing to ask

  act(() => hook.result.current.accepted("k", item, "c"));
  expect(hook.result.current.messages.k?.text).toBe("hi");
  await act(() => vi.advanceTimersByTimeAsync(OUTGOING_CHECK_MS));
  expect(hook.result.current.messages.k).toBeUndefined();
  expect(onNotSent).toHaveBeenCalledTimes(1);
});

test.each([
  ["accepted", true],
  ["dispatching", true],
  ["unknown", false],
  ["missing", false],
] as const)("a record that reads %s keeps the row: %s", async (state, kept) => {
  const { hook, item, onNotSent } = mounted(state);
  act(() => hook.result.current.accepted("k", item, "c"));
  await act(() => vi.advanceTimersByTimeAsync(OUTGOING_CHECK_MS));
  expect(hook.result.current.messages.k !== undefined).toBe(kept);
  expect(onNotSent).not.toHaveBeenCalled();
});
