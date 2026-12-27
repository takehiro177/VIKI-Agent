import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { HandoverEntry, HandoversApi } from "../clients/conversations/handoversApi";
import {
  cardFacts,
  childWork,
  createHandoversStore,
  handbackFacts,
  movedRecords,
  recordKey,
  returnedId,
  useHandoverSync,
} from "./handovers";
import { chatState, finishedSinceShown } from "./liveNow";
import {
  type Block,
  emptyView,
  type HandbackBlock,
  type HandoverBlock,
  type SessionView,
  type Turn,
} from "./view";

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

const handover = (id: string, title = "Add tests"): HandoverBlock => ({
  kind: "handover",
  id,
  agent: "codex",
  title,
  model: "",
  followUpTo: "",
  handover: "h1",
  childId: "child",
  status: "started",
  refusal: "",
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

test("what the user goes on to say in the other chat is no part of the work", () => {
  const said = (text: string): Block => ({ kind: "text", id: text, text, done: true });
  const own = (id: string, at: string, blocks: Block[]) =>
    turn(id, blocks, { user: { text: id, at, command: "" } });
  const child = view("child", [
    turn("1", [said("on it")]),
    own("steer", "2026-01-01T00:05:00Z", [said("four tests pass")]),
    own("talk", "2026-01-01T00:20:00Z", [edit("a", "a.py", "+3"), said("renamed the branch")]),
    turn("2", [said("docs done")]),
  ]);
  const entries = [
    { ...entry("t1", "finished"), doneAt: "2026-01-01T00:10:00Z" },
    { ...entry("t2", "finished"), doneAt: "2026-01-01T00:30:00Z" },
  ];
  expect(childWork(child, entries, "t1")).toEqual({
    task: "task 1",
    steps: [],
    result: "four tests pass",
  });
  expect(childWork(child, entries, "t2")).toMatchObject({ task: "task 2", result: "docs done" });
});

test("an ask whose part of the other chat is not loaded shows nothing of a later one", () => {
  const said = (text: string): Block => ({ kind: "text", id: text, text, done: true });
  const own = { text: "and the docs", at: "", command: "" };
  const child = view("child", [
    turn("tail", [said("end of the second")], { user: own }),
    turn("3", [said("third")]),
  ]);
  const entries = [entry("t1"), entry("t2"), entry("t3")];
  expect(childWork(child, entries, "t1")).toEqual({ task: "", steps: [], result: "" });
  expect(childWork(child, entries, "t2")).toMatchObject({ task: "", result: "end of the second" });
  expect(childWork(child, entries, "t3")).toMatchObject({ task: "task 3", result: "third" });
});

test("a usage limit that resets on another day says which, though the other chat's turn failed", () => {
  const resets = new Date(Date.now() + 3 * 86_400_000);
  const facts = cardFacts(
    handover("t1"),
    turn("1", []),
    undefined,
    { ...entry("t1", "limit"), resetsAt: Math.floor(resets.getTime() / 1000) },
    view("child", [turn("1", [], { status: "error" })]),
    undefined,
  );
  expect(facts.state).toBe("limit");
  expect(facts.line).toContain(`${resets.getMonth() + 1}/${resets.getDate()} `);
});

test("a message sent into the reply that hands work over changes nothing on its card", () => {
  const block: HandoverBlock = { ...handover("a"), handover: "", childId: "", status: "starting" };
  const asked = turn("t", [block], { steered: true });
  const state = (...rest: Turn[]) =>
    cardFacts(block, asked, view("parent", [asked, ...rest]), undefined, undefined, undefined)
      .state;
  const last = (status: Turn["status"]) => turn("t:steer", [], { status });
  expect(state(last("running"))).toBe("starting");
  expect(state(last("cancelled"))).toBe("stopped");
  expect(state(last("error"))).toBe("failed");
  expect(state(turn("t:steer", [], { steered: true }), last("running"))).toBe("starting");
  expect(state(last("success"), turn("next", [], { status: "running" }))).toBe("failed");
});

test("the record is read again when a reply ends that a message has split", () => {
  const asked = turn("t", [handover("a")], { steered: true });
  const key = (status: Turn["status"]) =>
    recordKey(view("parent", [asked, turn("t:steer", [], { status })]), [], {});
  expect(key("running")).not.toBe(key("success"));
});

test("each result line keeps the ask it brought back, whatever follows it", () => {
  const read = (id: string): HandbackBlock => ({
    kind: "handback",
    id,
    done: true,
    states: [{ handover: "h1", state: "finished" }],
  });
  const back = turn("back", [], { user: null, returned: [["h1", "finished"]] });
  const parent = view("parent", [
    turn("p1", [handover("t1", "Add tests"), read("r1")]),
    back,
    turn("p2", [handover("t2", "Fix the lint"), read("r2")]),
  ]);
  const entries = [
    { ...entry("t1", "finished"), doneAt: "2026-01-01T00:20:00Z" },
    { ...entry("t2", "finished"), doneAt: "2026-01-01T00:32:00Z" },
  ];
  const ids = ["r1", returnedId(back), "r2"];
  const lines = ids.flatMap((id) => handbackFacts(read(id), parent, entries, {}));
  expect(lines.map((line) => [line.title, line.endedAt])).toEqual([
    ["Add tests", "2026-01-01T00:20:00Z"],
    ["Add tests", "2026-01-01T00:20:00Z"],
    ["Fix the lint", "2026-01-01T00:32:00Z"],
  ]);
  // A long chat's window holds only its newest part, which may miss the call.
  const later = view("parent", [back]);
  const [line] = handbackFacts(read(returnedId(back)), later, entries, {});
  expect(line?.title).toBe("Codex");
});

test("the window observes the chats that still work, and again when one was closed", () => {
  const records = new Map([["parent", [entry("t1"), entry("t0", "finished")]]]);
  const refresh = vi.fn(async () => {});
  const store = { ...createHandoversStore({} as HandoversApi), snapshot: () => records, refresh };
  const release = vi.fn();
  const observe = vi.fn((_id: string) => release);
  const parent = view("parent", [turn("p", [handover("t1")])]);
  const running = view("child", [turn("1", [], { status: "running" })]);
  const hook = renderHook(
    (sessions: Record<string, SessionView | undefined>) =>
      useHandoverSync(store, observe, sessions),
    { initialProps: { parent } as Record<string, SessionView | undefined> },
  );
  expect(observe.mock.calls).toEqual([["child"]]);
  hook.rerender({ parent, child: running });
  hook.rerender({ parent, child: running });
  expect(observe).toHaveBeenCalledTimes(1);
  hook.rerender({ parent });
  expect(observe).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(1);
  hook.unmount();
  expect(release).toHaveBeenCalledTimes(2);
});

test("the record is read again when the other chat's turn ends", () => {
  const parent = view("parent", [turn("p", [handover("t1")])]);
  const running = view("child", [turn("1", [], { status: "running" })]);
  const before = recordKey(parent, [], { child: running });
  expect(recordKey(parent, [], { child: running })).toBe(before);
  expect(recordKey(parent, [], { child: view("child", [turn("1", [])]) })).not.toBe(before);
  const plain = view("plain", [turn("p", [], { user: null })]);
  expect(recordKey(plain, [], {})).toBe("");
  // The list says that it handed work over, though no card of it is loaded.
  const asks = recordKey(plain, [], {}, true);
  expect(asks).not.toBe("");
  expect(recordKey(plain, [entry("t1")], { child: running }, true)).not.toBe(asks);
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
  expect(store.askedBy("parent")).toBeUndefined();
  answer({ entries: [entry("t1")], askedBy: null });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  answer({ entries: [entry("t1", "finished")], askedBy: "grandparent" });
  await first;
  expect(list).toHaveBeenCalledTimes(2);
  expect(store.snapshot().get("parent")?.[0]?.state).toBe("finished");
  expect(store.askedBy("parent")).toBe("grandparent");
});

test("a chat's new session has the last one's record until the server's own is read", () => {
  const [open, done] = [[entry("t1")], [entry("t1", "finished")]];
  const newestOf = (id: string) => (id === "first" || id === "second" ? "third" : id);
  const read = new Map([
    ["other", open],
    ["first", done],
    ["second", open],
  ]);
  expect(movedRecords(read, newestOf).get("third")).toBe(open);
  // Read before the message that moves the work was in.
  expect(movedRecords(new Map([...read, ["third", []]]), newestOf).get("third")).toBe(open);
  const moved = new Map([...read, ["third", done]]);
  expect(movedRecords(moved, newestOf)).toBe(moved);
  expect(movedRecords(read, (id) => id)).toBe(read);
});

test("a chat whose handovers still run works, it is not done", () => {
  const chat = view("parent", [turn("p", [])]);
  const seen = {
    onScreen: null,
    unreadOf: () => true,
    lastShownOf: () => null,
    shownTurnOf: () => null,
  };
  expect(chatState(chat, seen)).toBe("done");
  expect(chatState(chat, { ...seen, handingOf: () => true })).toBe("working");
});

test("a chat that was handed its work is read once for who asked", () => {
  const child = view("child", [turn("1", [])]);
  expect(recordKey(child, [], {})).toBe("asked");
  const own = view("own", [turn("1", [], { user: { text: "hi", command: "", at: "" } })]);
  expect(recordKey(own, [], {})).toBe("");
  // The list knows it also while the first message is on an older page.
  expect(recordKey(own, [], {}, false, true)).toBe("asked");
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
  expect(finishedSinceShown(view("own", [returnedTurn]), 0, null)).toBe(true);
});

test("the record is read again after the button, sent or refused", async () => {
  const list = vi.fn(async () => ({ entries: [entry("t1", "finished")], askedBy: null }));
  const give = vi.fn(async (_id: string) => {});
  const store = createHandoversStore({ list, stop: vi.fn(), give });
  await store.give("parent");
  expect(list).toHaveBeenCalledTimes(1);
  give.mockRejectedValueOnce(new Error("handovers_refused"));
  await expect(store.give("parent")).rejects.toThrow("handovers_refused");
  expect(list).toHaveBeenCalledTimes(2);
});

test("an idle chat's record is read again after an ask ended", async () => {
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
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list).toHaveBeenCalledTimes(3); // the app was slow to send it, and could not
  } finally {
    vi.useRealTimers();
  }
});

test("a chat that was asked for a check is known by its own record", async () => {
  const list = vi.fn(async () => ({ entries: [], askedBy: "parent", reads: true }));
  const store = createHandoversStore({ list, stop: vi.fn(), give: vi.fn() } as HandoversApi);
  expect(store.reads("child")).toBe(false);
  await store.refresh("child");
  expect(store.reads("child")).toBe(true);
});
