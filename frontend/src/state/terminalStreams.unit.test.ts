import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FakeSocket } from "../accept/m3b/fakes";
import { SocketClient } from "./socket";
import { createTerminalStreams, type TerminalSink } from "./terminalStreams";

function setup() {
  const sockets: FakeSocket[] = [];
  const client = new SocketClient({
    url: "ws://127.0.0.1:8765/ws",
    token: "tok",
    createSocket: () => {
      const socket = new FakeSocket(false);
      sockets.push(socket);
      return socket;
    },
  });
  client.connect();
  const socket = sockets[0];
  if (!socket) throw new Error("missing socket");
  socket.open();
  const streams = createTerminalStreams(client);
  return { sockets, socket, streams };
}

function last(socket: FakeSocket, type: string): Record<string, unknown> {
  const message = socket.sent.findLast((item) => item.type === type);
  if (!message) throw new Error(`missing ${type}`);
  return message;
}

function deliver(
  socket: FakeSocket,
  requestId: string,
  terminalId: string,
  reset: boolean,
  replay: boolean,
  data: string,
): void {
  socket.receive({
    v: 2,
    type: "terminal.output",
    session_id: "",
    generation: "11111111-1111-4111-8111-111111111111",
    request_id: requestId,
    seq: 1,
    data: { terminal_id: terminalId, reset, replay, data },
  });
}

function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** Like `deliver`, but `data` is sent exactly as given: `undefined` omits the field entirely. */
function deliverRaw(socket: FakeSocket, requestId: string, data: unknown): void {
  const envelope: Record<string, unknown> = {
    v: 2,
    type: "terminal.output",
    session_id: "",
    generation: "11111111-1111-4111-8111-111111111111",
    request_id: requestId,
    seq: 1,
  };
  if (data !== undefined) envelope.data = data;
  socket.receive(envelope);
}

/** A sink that logs each call and never completes a write on its own: the test decides when.
 * `replays` records each write's `replay` flag, in call order, for tests that check it reaches
 * the sink unchanged. */
function makeSink(): {
  sink: TerminalSink;
  log: string[];
  pending: Array<() => void>;
  replays: boolean[];
} {
  const log: string[] = [];
  const pending: Array<() => void> = [];
  const replays: boolean[] = [];
  const sink: TerminalSink = {
    reset() {
      log.push("reset");
    },
    write(data, replay, done) {
      log.push(`write:${new TextDecoder().decode(data)}`);
      replays.push(replay);
      pending.push(done);
    },
  };
  return { sink, log, pending, replays };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("frames reach the sink in order, and a reset frame calls reset() before write()", () => {
  const { socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliver(socket, requestId, "t1", true, true, btoa("A"));
  deliver(socket, requestId, "t1", false, false, btoa("B"));
  // B must not reach the sink until A's done() fires.
  expect(log).toEqual(["reset", "write:A"]);

  pending.shift()?.();
  expect(log).toEqual(["reset", "write:A", "write:B"]);
  pending.shift()?.();
});

test("each frame's done() sends terminal.ack with the cumulative bytes acknowledged so far", () => {
  const { socket, streams } = setup();
  const { sink, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliver(socket, requestId, "t1", false, false, btoa("hello")); // 5 bytes
  pending.shift()?.();
  deliver(socket, requestId, "t1", false, false, btoa("world!")); // 6 bytes
  pending.shift()?.();

  const acks = socket.sent.filter((m) => m.type === "terminal.ack");
  expect(acks.map((a) => a.bytes)).toEqual([5, 11]);
  expect(acks.every((a) => a.terminal_id === "t1" && a.request_id === requestId)).toBe(true);
});

test("the returned detach function sends terminal.detach and stops further delivery", () => {
  const { socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  const detach = streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  detach();
  expect(last(socket, "terminal.detach")).toMatchObject({
    terminal_id: "t1",
    request_id: requestId,
  });

  deliver(socket, requestId, "t1", false, false, btoa("late"));
  expect(log).toEqual([]);
  expect(pending).toHaveLength(0);
});

test("input splits data into base64 chunks of at most 48 KiB raw bytes, sent in order", () => {
  const { socket, streams } = setup();
  const data = new Uint8Array(100 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i % 256;

  streams.input("t1", data);

  const sent = socket.sent.filter((m) => m.type === "terminal.input");
  expect(sent).toHaveLength(3);
  expect(sent.every((m) => m.terminal_id === "t1")).toBe(true);
  const chunks = sent.map((m) => decode(String(m.data)));
  expect(chunks.map((c) => c.length)).toEqual([48 * 1024, 48 * 1024, 4 * 1024]);
  const rebuilt = new Uint8Array(data.length);
  let offset = 0;
  for (const chunk of chunks) {
    rebuilt.set(chunk, offset);
    offset += chunk.length;
  }
  expect(rebuilt).toEqual(data);
});

test("resize drops a repeat of the terminal's last known size", () => {
  const { socket, streams } = setup();
  const { sink } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });

  streams.resize("t1", 80, 24);
  streams.resize("t1", 100, 30);
  streams.resize("t1", 100, 30);

  const resizes = socket.sent.filter((m) => m.type === "terminal.resize");
  expect(resizes).toEqual([{ type: "terminal.resize", terminal_id: "t1", cols: 100, rows: 30 }]);
});

test("an invalid initial size falls back to the default terminal size", () => {
  const { socket, streams } = setup();
  streams.attach("t1", makeSink().sink, { cols: Number.NaN, rows: 30 });
  expect(last(socket, "terminal.attach")).toMatchObject({ cols: 80, rows: 24 });
});

test("an invalid resize cannot replace the last usable dimensions on reconnect", () => {
  const { sockets, socket, streams } = setup();
  streams.attach("t1", makeSink().sink, { cols: 2, rows: 1 });
  expect(last(socket, "terminal.attach")).toMatchObject({ cols: 2, rows: 1 });
  streams.resize("t1", 500, 200);
  expect(last(socket, "terminal.resize")).toMatchObject({ cols: 500, rows: 200 });
  for (const cols of [1, 501, Number.NaN, Number.POSITIVE_INFINITY, 80.5]) {
    streams.resize("t1", cols, 30);
  }
  for (const rows of [0, 201, Number.NaN, Number.POSITIVE_INFINITY, 30.5]) {
    streams.resize("t1", 100, rows);
  }
  expect(socket.sent.filter((item) => item.type === "terminal.resize")).toHaveLength(1);

  socket.onclose?.({ code: 1006 });
  vi.advanceTimersByTime(500);
  const reopened = sockets[1];
  if (!reopened) throw new Error("missing reconnect socket");
  reopened.open();
  expect(last(reopened, "terminal.attach")).toMatchObject({ cols: 500, rows: 200 });
});

test("a reconnect re-attaches with a new request_id and the last size; stale frames are ignored", () => {
  const { sockets, socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId1 = String(last(socket, "terminal.attach").request_id);
  streams.resize("t1", 100, 30);

  socket.onclose?.({ code: 1006 });
  vi.advanceTimersByTime(500); // the default first retry delay
  const socket2 = sockets[1];
  if (!socket2) throw new Error("missing reconnect socket");
  socket2.open();

  const attach2 = last(socket2, "terminal.attach");
  const requestId2 = String(attach2.request_id);
  expect(requestId2).not.toBe(requestId1);
  expect(attach2).toMatchObject({ terminal_id: "t1", cols: 100, rows: 30 });

  deliver(socket2, requestId1, "t1", false, false, btoa("stale"));
  expect(log).toEqual([]);

  deliver(socket2, requestId2, "t1", false, false, btoa("fresh"));
  expect(log).toEqual(["write:fresh"]);
  pending.shift()?.();
});

test("a frame missing its data field is ignored, and the next valid frame still arrives and acks", () => {
  const { socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliverRaw(socket, requestId, undefined);
  expect(log).toEqual([]);
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(0);

  deliver(socket, requestId, "t1", false, false, btoa("ok"));
  expect(log).toEqual(["write:ok"]);
  pending.shift()?.();
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(1);
});

test("a frame whose reset field is not a boolean is ignored, and the next valid frame still arrives and acks", () => {
  const { socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliverRaw(socket, requestId, {
    terminal_id: "t1",
    reset: "true",
    replay: false,
    data: btoa("bad"),
  });
  expect(log).toEqual([]);
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(0);

  deliver(socket, requestId, "t1", false, false, btoa("ok"));
  expect(log).toEqual(["write:ok"]);
  pending.shift()?.();
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(1);
});

test("a frame with invalid base64 data is dropped unacked, and the next valid frame still arrives and acks", () => {
  const { socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  // Length % 4 === 1 is never valid base64 (the WHATWG forgiving-base64 decode algorithm rejects
  // it outright), so this is guaranteed to throw rather than decode to some other byte string.
  deliver(socket, requestId, "t1", false, false, "AAAAA");
  expect(log).toEqual([]);
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(0);

  deliver(socket, requestId, "t1", false, false, btoa("ok"));
  expect(log).toEqual(["write:ok"]);
  pending.shift()?.();
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(1);
});

test("a sink that throws from write() drops that frame unacked, and the next queued frame still arrives", () => {
  const { socket, streams } = setup();
  const log: string[] = [];
  const pending: Array<() => void> = [];
  let calls = 0;
  const sink: TerminalSink = {
    reset() {
      log.push("reset");
    },
    write(data, _replay, done) {
      calls += 1;
      if (calls === 1) throw new Error("sink boom");
      log.push(`write:${new TextDecoder().decode(data)}`);
      pending.push(done);
    },
  };
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliver(socket, requestId, "t1", false, false, btoa("bad")); // write() throws on this one
  expect(log).toEqual([]);
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(0);

  deliver(socket, requestId, "t1", false, false, btoa("ok")); // draining was reset: this still arrives
  expect(log).toEqual(["write:ok"]);
  pending.shift()?.();
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(1);
});

test("a frame missing its replay field is ignored, and the next valid frame still arrives and acks", () => {
  const { socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliverRaw(socket, requestId, { terminal_id: "t1", reset: false, data: btoa("bad") });
  expect(log).toEqual([]);
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(0);

  deliver(socket, requestId, "t1", false, false, btoa("ok"));
  expect(log).toEqual(["write:ok"]);
  pending.shift()?.();
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(1);
});

test("a frame whose replay field is not a boolean is ignored, and the next valid frame still arrives and acks", () => {
  const { socket, streams } = setup();
  const { sink, log, pending } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliverRaw(socket, requestId, {
    terminal_id: "t1",
    reset: false,
    replay: "false",
    data: btoa("bad"),
  });
  expect(log).toEqual([]);
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(0);

  deliver(socket, requestId, "t1", false, false, btoa("ok"));
  expect(log).toEqual(["write:ok"]);
  pending.shift()?.();
  expect(socket.sent.filter((m) => m.type === "terminal.ack")).toHaveLength(1);
});

test("the replay flag reaches the sink with each write, frame by frame", () => {
  const { socket, streams } = setup();
  const { sink, pending, replays } = makeSink();
  streams.attach("t1", sink, { cols: 80, rows: 24 });
  const requestId = String(last(socket, "terminal.attach").request_id);

  deliver(socket, requestId, "t1", true, true, btoa("history"));
  pending.shift()?.();
  deliver(socket, requestId, "t1", false, true, btoa("more history"));
  pending.shift()?.();
  deliver(socket, requestId, "t1", false, false, btoa("live"));
  pending.shift()?.();

  expect(replays).toEqual([true, true, false]);
});

test("claim sends this window's size again only when the pty has another one", () => {
  const { socket, streams } = setup();
  streams.attach("t1", makeSink().sink, { cols: 180, rows: 40 });
  streams.claim("t1", 180, 40);
  streams.claim("t1", 90, 24);
  streams.claim("unknown", 90, 24);
  expect(socket.sent.filter((m) => m.type === "terminal.resize")).toEqual([
    { type: "terminal.resize", terminal_id: "t1", cols: 180, rows: 40 },
  ]);
});
