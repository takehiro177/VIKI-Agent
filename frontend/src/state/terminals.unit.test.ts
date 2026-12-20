/**
 * Unit tests for state/terminals.ts: the `terminal.list` subscribe-on-open/reconnect rule, the
 * generation/seq replace-vs-ignore rule, fail-closed parsing of malformed frames, and the
 * `agents()`/`start()` request/reply calls settling on a matching reply, a mismatched one being
 * ignored, a timeout, a failed send and a disconnect.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FakeSocket } from "../accept/m3b/fakes";
import { SocketClient } from "./socket";
import type { AgentRow, TerminalRow } from "./terminalProtocol";
import { createTerminals, type StartTerminalArgs } from "./terminals";

const ROW: TerminalRow = {
  terminal_id: "t1",
  workspace_id: "w1",
  worktree_id: null,
  agent: "shell",
  label: "Shell",
  title: "PowerShell",
  activity: null,
  failed: false,
  exit_code: null,
  ended: false,
  created_at: "2026-01-01T00:00:00.000Z",
  cols: 80,
  rows: 24,
};

const AGENT_ROW: AgentRow = {
  id: "claude",
  label: "Claude Code",
  url: "https://example.test",
  installed: true,
};

const START_ARGS: StartTerminalArgs = {
  workspaceId: "w1",
  worktreeId: null,
  agent: "shell",
  cols: 80,
  rows: 24,
};

function connected() {
  const socket = new FakeSocket();
  const client = new SocketClient({
    url: "ws://127.0.0.1:8765/ws",
    token: "tok",
    createSocket: () => socket,
  });
  client.connect();
  return { client, socket };
}

function listFrame(
  requestId: string,
  generation: string,
  seq: number,
  data: { supported?: boolean; windows_build?: number | null; terminals?: unknown[] } = {},
) {
  return {
    v: 2,
    type: "terminal.list",
    session_id: "",
    generation,
    request_id: requestId,
    seq,
    data: { supported: true, windows_build: null, terminals: [], ...data },
  };
}

function lastSentRequestId(socket: FakeSocket): string {
  return String(socket.sent.at(-1)?.request_id);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("getSnapshot starts not ready, unsupported, with no rows", () => {
  const { client } = connected();
  const terminals = createTerminals(client);
  expect(terminals.getSnapshot()).toEqual({
    ready: false,
    supported: false,
    windowsBuild: null,
    rows: [],
  });
});

test("sends terminal.list, with a fresh request_id, on open", () => {
  const { client, socket } = connected();
  createTerminals(client);
  socket.open();
  const sent = socket.sent.at(-1);
  expect(sent).toMatchObject({ type: "terminal.list" });
  expect(typeof sent?.request_id).toBe("string");
  expect(sent?.request_id).not.toBe("");
});

test("sends terminal.list again, with a new request_id, after a reconnect", () => {
  const { client, socket } = connected();
  createTerminals(client);
  socket.open();
  const first = lastSentRequestId(socket);
  socket.onclose?.({ code: 1006 });
  vi.advanceTimersByTime(500); // the default first retry delay
  socket.open();
  const second = lastSentRequestId(socket);
  expect(socket.sent.at(-1)).toMatchObject({ type: "terminal.list" });
  expect(second).not.toBe(first);
});

test("an accepted terminal.list reply flips ready and fills the snapshot", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  socket.open();
  const requestId = lastSentRequestId(socket);
  socket.receive(listFrame(requestId, "gen-1", 1, { terminals: [ROW], windows_build: 26200 }));
  expect(terminals.getSnapshot()).toEqual({
    ready: true,
    supported: true,
    windowsBuild: 26200,
    rows: [ROW],
  });
});

test("a terminal.list reply for another request_id is ignored", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  socket.open();
  socket.receive(listFrame("not-the-sent-id", "gen-1", 1, { terminals: [ROW] }));
  expect(terminals.getSnapshot().ready).toBe(false);
});

test("same generation, seq no greater than the held one: ignored", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  socket.open();
  const requestId = lastSentRequestId(socket);
  socket.receive(listFrame(requestId, "gen-1", 5, { terminals: [ROW] }));
  socket.receive(listFrame(requestId, "gen-1", 5, { terminals: [] })); // same seq
  expect(terminals.getSnapshot().rows).toEqual([ROW]);
  socket.receive(listFrame(requestId, "gen-1", 4, { terminals: [] })); // older seq
  expect(terminals.getSnapshot().rows).toEqual([ROW]);
  socket.receive(listFrame(requestId, "gen-1", 6, { terminals: [] })); // newer seq: replaces
  expect(terminals.getSnapshot().rows).toEqual([]);
});

test("a new generation replaces the held list even with a lower seq", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  socket.open();
  const requestId = lastSentRequestId(socket);
  socket.receive(listFrame(requestId, "gen-1", 9, { terminals: [ROW], supported: true }));
  socket.receive(
    listFrame(requestId, "gen-2", 0, { terminals: [], supported: false, windows_build: 1 }),
  );
  expect(terminals.getSnapshot()).toEqual({
    ready: true,
    supported: false,
    windowsBuild: 1,
    rows: [],
  });
});

test("a terminal.list reply with an invalid row is ignored, not thrown", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  socket.open();
  const requestId = lastSentRequestId(socket);
  expect(() =>
    socket.receive(
      listFrame(requestId, "gen-1", 1, { terminals: [{ ...ROW, activity: "bogus" }] }),
    ),
  ).not.toThrow();
  expect(terminals.getSnapshot().ready).toBe(false);
});

test("a terminal.list reply missing a required envelope field is ignored, not thrown", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  socket.open();
  const requestId = lastSentRequestId(socket);
  const frame = listFrame(requestId, "gen-1", 1, { terminals: [ROW] }) as Record<string, unknown>;
  delete frame.seq;
  expect(() => socket.receive(frame)).not.toThrow();
  expect(terminals.getSnapshot().ready).toBe(false);
});

test("a non-terminal frame is ignored", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  socket.open();
  socket.receive({
    v: 2,
    type: "status",
    session_id: "a",
    generation: "gen-1",
    request_id: "x",
    seq: 1,
    data: { state: "", mode: "" },
  });
  expect(terminals.getSnapshot().ready).toBe(false);
});

test("subscribe's listener fires on an accepted change and stops after unsubscribe", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  let calls = 0;
  const unsubscribe = terminals.subscribe(() => {
    calls += 1;
  });
  socket.open();
  const requestId = lastSentRequestId(socket);
  socket.receive(listFrame(requestId, "gen-1", 1, { terminals: [ROW] }));
  expect(calls).toBe(1);
  unsubscribe();
  socket.receive(listFrame(requestId, "gen-1", 2, { terminals: [] }));
  expect(calls).toBe(1);
});

test("agents() resolves with the matching terminal.agents reply's rows", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 1_000 });
  socket.open();
  const promise = terminals.agents();
  const requestId = lastSentRequestId(socket);
  expect(socket.sent.at(-1)).toMatchObject({ type: "terminal.agents" });
  socket.receive({
    v: 2,
    type: "terminal.agents",
    session_id: "",
    generation: "gen-1",
    request_id: requestId,
    seq: 1,
    data: { agents: [AGENT_ROW] },
  });
  expect(await promise).toEqual([AGENT_ROW]);
});

test("agents() ignores a reply for a different request_id and times out to null", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 1_000 });
  socket.open();
  const promise = terminals.agents();
  socket.receive({
    v: 2,
    type: "terminal.agents",
    session_id: "",
    generation: "gen-1",
    request_id: "some-other-request",
    seq: 1,
    data: { agents: [AGENT_ROW] },
  });
  vi.advanceTimersByTime(1_000);
  expect(await promise).toBeNull();
});

test("start() resolves { terminalId } on a matching terminal.started reply", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 1_000 });
  socket.open();
  const promise = terminals.start(START_ARGS);
  const sent = socket.sent.at(-1);
  expect(sent).toMatchObject({
    type: "terminal.start",
    workspace_id: "w1",
    worktree_id: null,
    agent: "shell",
    cols: 80,
    rows: 24,
  });
  socket.receive({
    v: 2,
    type: "terminal.started",
    session_id: "",
    generation: "gen-1",
    request_id: String(sent?.request_id),
    seq: 1,
    data: { terminal_id: "t1" },
  });
  expect(await promise).toEqual({ terminalId: "t1" });
});

test("start() resolves { code } on a matching terminal.refused reply", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 1_000 });
  socket.open();
  const promise = terminals.start(START_ARGS);
  const requestId = lastSentRequestId(socket);
  socket.receive({
    v: 2,
    type: "terminal.refused",
    session_id: "",
    generation: "gen-1",
    request_id: requestId,
    seq: 1,
    data: { code: "terminal_limit" },
  });
  expect(await promise).toEqual({ code: "terminal_limit" });
});

test("start() resolves { code: 'unavailable' } after timeoutMs with no reply", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 1_000 });
  socket.open();
  const promise = terminals.start(START_ARGS);
  vi.advanceTimersByTime(1_000);
  expect(await promise).toEqual({ code: "unavailable" });
});

function startReply(requestId: string, terminalId: string | null) {
  return {
    v: 2,
    type: terminalId === null ? "terminal.refused" : "terminal.started",
    session_id: "",
    generation: "gen-1",
    request_id: requestId,
    seq: 1,
    data: terminalId === null ? { code: "terminal_limit" } : { terminal_id: terminalId },
  };
}

test("a late start closes once without closing the user's retry", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 1_000 });
  socket.open();
  const pending = terminals.start(START_ARGS);
  const first = lastSentRequestId(socket);
  vi.advanceTimersByTime(1_000);
  expect(await pending).toEqual({ code: "unavailable" });

  const retry = terminals.start(START_ARGS);
  const second = lastSentRequestId(socket);
  socket.receive({ ...startReply(first, "late"), data: {} });
  socket.receive(startReply(first, "late"));
  socket.receive(startReply(first, "late"));
  socket.receive(startReply(second, "retry"));
  expect(await retry).toEqual({ terminalId: "retry" });
  expect(socket.sent.filter((item) => item.type === "terminal.close")).toEqual([
    { type: "terminal.close", terminal_id: "late" },
  ]);
});

test("only the last 16 timed-out starts are remembered and a refusal retires its id", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 1_000 });
  socket.open();
  const calls = Array.from({ length: 17 }, () => ({
    start: terminals.start(START_ARGS),
    id: lastSentRequestId(socket),
  }));
  const agents = terminals.agents();
  const agentsId = lastSentRequestId(socket);
  vi.advanceTimersByTime(1_000);
  expect(await agents).toBeNull();
  socket.receive(startReply(agentsId, "unrelated"));
  for (const [index, { id, start }] of calls.entries()) {
    expect(await start).toEqual({ code: "unavailable" });
    if (index === 2) socket.receive(startReply(id, null));
    socket.receive(startReply(id, String(index)));
  }
  expect(
    socket.sent.filter((item) => item.type === "terminal.close").map((m) => m.terminal_id),
  ).toEqual(["1", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16"]);
});

test("start() resolves { code: 'unavailable' } at once when the send fails", async () => {
  const { client } = connected(); // never opened: send() fails
  const terminals = createTerminals(client, { timeoutMs: 10_000 });
  const result = await terminals.start(START_ARGS);
  expect(result).toEqual({ code: "unavailable" });
});

test("agents() resolves null at once when the send fails", async () => {
  const { client } = connected(); // never opened: send() fails
  const terminals = createTerminals(client, { timeoutMs: 10_000 });
  expect(await terminals.agents()).toBeNull();
});

test("a pending start() resolves { code: 'unavailable' } at once on disconnect", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 10_000 });
  socket.open();
  const promise = terminals.start(START_ARGS);
  socket.onclose?.({ code: 1006 });
  expect(await promise).toEqual({ code: "unavailable" });
});

test("a pending agents() resolves null at once on disconnect", async () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client, { timeoutMs: 10_000 });
  socket.open();
  const promise = terminals.agents();
  socket.onclose?.({ code: 1006 });
  expect(await promise).toBeNull();
});

test("close() sends terminal.close and returns whether the send reached the socket", () => {
  const { client, socket } = connected();
  const terminals = createTerminals(client);
  expect(terminals.close("t1")).toBe(false); // not open yet
  socket.open();
  expect(terminals.close("t1")).toBe(true);
  expect(socket.sent.at(-1)).toEqual({ type: "terminal.close", terminal_id: "t1" });
});
