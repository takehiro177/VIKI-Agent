import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { HandoverEntry, HandoversApi } from "../clients/conversations/handoversApi";
import {
  cardFacts,
  childWork,
  createHandoversStore,
  recordKey,
  useHandoverSync,
} from "./handovers";
import { chatState, finishedSinceShown } from "./liveNow";
import { type Block, emptyView, type SessionView, type Turn } from "./view";

const entry = (callId: string, state: HandoverEntry["state"] = "working"): HandoverEntry => ({
  handover: "h1",
  callId,
  sessionId: "child",
  agent: "codex",
  state,
  askedAt: "2026-01-01T00:00:00Z",
  doneAt: null,
  givenAt: null,
  resetsAt: null,
  held: false,
});

const turn = (id: string, blocks: Block[], over: Partial<Turn> = {}): Turn => ({
  id,
  user: { text: `task ${id}`, at: "", command: "", fromAgent: "claude" },
  blocks,
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
  ...over,
});

const view = (id: string, turns: Turn[]): SessionView => ({
  ...emptyView(id),
  synced: true,
  turns,
});

const edit = (id: string, file: string, tail: string): Block => ({
  kind: "tools",
  id,
  rows: [
    {
      id,
      tool: "Edit",
      row: { head: "Edit", rest: file, tail },
      done: true,
      isError: false,
      summary: "",
      preview: "",
    },
  ],
});

test("each ask reads its own part of the other chat", () => {
  const child = view("child", [
    turn("1", [edit("a", "a.py", "+3 −1"), { kind: "text", id: "r1", text: "first", done: true }]),
    turn("2", [edit("b", "b.py", "+2"), edit("c", "b.py", "+1 −4")]),
  ]);
  const entries = [entry("t1"), entry("t2")];
  expect(childWork(child, entries, "t1")).toMatchObject({
    task: "task 1",
    result: "first",
    files: { count: 1, added: 3, removed: 1 },
  });
  expect(childWork(child, entries, "t2")).toMatchObject({
    task: "task 2",
    steps: ["Edit b.py", "Edit b.py"],
    files: { count: 1, added: 3, removed: 4 },
  });
});

test("a usage limit that resets on another day says which", () => {
  const resets = new Date(Date.now() + 3 * 86_400_000);
  const facts = cardFacts(
    {
      kind: "handover",
      id: "t1",
      agent: "codex",
      title: "Add tests",
      model: "",
      followUpTo: "",
      handover: "h1",
      childId: "child",
      status: "started",
      refusal: "",
    },
    turn("1", []),
    undefined,
    { ...entry("t1", "limit"), resetsAt: Math.floor(resets.getTime() / 1000) },
    undefined,
    undefined,
  );
  expect(facts.line).toContain(`${resets.getMonth() + 1}/${resets.getDate()} `);
});

test("the record is read again when the other chat's turn ends", () => {
  const parent = view("parent", [
    turn("p", [
      {
        kind: "handover",
        id: "t1",
        agent: "codex",
        title: "",
        model: "",
        followUpTo: "",
        handover: "h1",
        childId: "child",
        status: "started",
        refusal: "",
      },
    ]),
  ]);
  const running = view("child", [turn("1", [], { status: "running" })]);
  const before = recordKey(parent, [], { child: running });
  expect(recordKey(parent, [], { child: running })).toBe(before);
  expect(recordKey(parent, [], { child: view("child", [turn("1", [])]) })).not.toBe(before);
  expect(recordKey(view("plain", [turn("p", [], { user: null })]), [], {})).toBe("");
});

test("reads made while one is out are one more read, with the way back", async () => {
  type Read = Awaited<ReturnType<HandoversApi["list"]>>;
  let answer: (value: Read) => void = () => {};
  const list = vi.fn(
    () =>
      new Promise<Read>((resolve) => {
        answer = resolve;
      }),
  );
  const store = createHandoversStore({ list, stop: vi.fn(), give: vi.fn() } as HandoversApi);
  const first = store.refresh("parent");
  void store.refresh("parent");
  void store.refresh("parent");
  answer({ entries: [entry("t1")], askedBy: null });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  answer({ entries: [entry("t1", "finished")], askedBy: "grandparent" });
  await first;
  expect(list).toHaveBeenCalledTimes(2);
  expect(store.snapshot().get("parent")?.[0]?.state).toBe("finished");
  expect(store.askedBy("parent")).toBe("grandparent");
});

test("a chat whose handovers still run works, it is not done", () => {
  const chat = view("parent", [turn("p", [])]);
  const seen = { onScreen: null, unreadOf: () => true, lastShownOf: () => null };
  expect(chatState(chat, seen)).toBe("done");
  expect(chatState(chat, { ...seen, handingOf: () => true })).toBe("working");
});

test("a chat that was handed its work is read once for who asked", () => {
  const child = view("child", [turn("1", [])]);
  expect(recordKey(child, [], {})).toBe("asked");
  const own = view("own", [turn("1", [], { user: { text: "hi", command: "", at: "" } })]);
  expect(recordKey(own, [], {})).toBe("");
});

const returnedTurn = turn("r", [], {
  user: null,
  returned: [["h1", "finished"]],
  returnedAt: "2026-01-01T00:00:00Z",
  durationMs: 1000,
});

test("a turn the app opened reads the record, and ends like any reply", () => {
  expect(recordKey(view("own", [returnedTurn]), [], {})).toContain("r:returned:success");
  // Shown before it ended: it is news again.
  expect(finishedSinceShown(view("own", [returnedTurn]), 0)).toBe(true);
});

test("an idle chat's record is read once more after an ask ended", async () => {
  vi.useFakeTimers();
  try {
    const list = vi.fn(async () => ({ entries: [entry("t1", "finished")], askedBy: null }));
    const store = createHandoversStore({ list, stop: vi.fn(), give: vi.fn() });
    const call: Block = {
      kind: "handover",
      id: "t1",
      agent: "codex",
      title: "t",
      model: "",
      followUpTo: "",
      handover: "h1",
      childId: "",
      status: "started",
      refusal: "",
    };
    const sessions = { parent: view("parent", [turn("p", [call])]) };
    const hook = renderHook(() => useHandoverSync(store, undefined, sessions));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    hook.rerender();
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
