/**
 * Streams one window terminal's output to a `TerminalSink`, and carries its input and resizes,
 * over the one authenticated `SocketClient` (`./socket`). `ServerMessage` (`../protocol`) does not
 * list `terminal.*` frames (`./terminalProtocol`): the envelope shape (`v`, `type`, `session_id`,
 * `generation`, `request_id`, `seq`, `data`) is the same either way, so `isOutputFrame` checks the
 * wire fields it actually needs by hand before anything here casts the message and trusts them;
 * a frame failing that check (or an `OutputFrame`-shaped one whose `data` will not base64-decode)
 * is ignored, never queued or acked.
 *
 * Delivery is one frame at a time per terminal: a frame's `done()` must fire before the next
 * queued frame reaches the sink, so an asynchronous sink never sees frame N+1 before frame N, and
 * the cumulative byte count a `terminal.ack` reports always matches what the sink actually
 * consumed. A reconnect (`onStatus` "open") re-sends `terminal.attach` for every still-attached
 * terminal with a new `request_id` and its last known size; frames tagged with a superseded
 * `request_id` are dropped, whether still queued (the queue is cleared) or already in flight (the
 * stale `done()` is a no-op).
 *
 * The socket is a shared connection: nothing here may throw out of its `onMessage` callback or
 * leave a terminal stuck with `draining` true. `pump` treats a frame whose base64 will not decode,
 * or whose sink call throws, the same way as a malformed one: drop it, send no ack for it, and
 * move on to the next queued frame.
 */
import type { SocketClient } from "./socket";
import { MAX_COLS, MAX_ROWS, type TerminalFrame } from "./terminalProtocol";

/** The inclusive bounds accepted by the terminal server. */
export function validTerminalSize(cols: number, rows: number): boolean {
  return (
    Number.isInteger(cols) &&
    cols >= 2 &&
    cols <= MAX_COLS &&
    Number.isInteger(rows) &&
    rows >= 1 &&
    rows <= MAX_ROWS
  );
}

export interface TerminalSink {
  reset(): void;
  write(data: Uint8Array, replay: boolean, done: () => void): void;
}

export interface TerminalStreams {
  /** Attaches `sink` to `terminalId`'s output at `size`; returns a function that detaches it. */
  attach(terminalId: string, sink: TerminalSink, size: { cols: number; rows: number }): () => void;
  /** Sends `data` as ordered base64 chunks of at most 48 KiB raw bytes each. */
  input(terminalId: string, data: Uint8Array): void;
  /** Sends a resize, unless it repeats the terminal's last known (attached or resized) size. */
  resize(terminalId: string, cols: number, rows: number): void;
  /** Sends this window's size again when the pty's (`cols` x `rows`) is another one. Only for a
   * user's focus or a mount: two windows that answered each other's size would never stop. */
  claim(terminalId: string, cols: number, rows: number): void;
}

type OutputFrame = Extract<TerminalFrame, { type: "terminal.output" }>;

interface Attachment {
  sink: TerminalSink;
  requestId: string;
  cols: number;
  rows: number;
  bytes: number;
  queue: OutputFrame[];
  draining: boolean;
}

/** The server's wire cap is larger (64 KiB); the client chunks input more conservatively. */
const INPUT_CHUNK_BYTES = 48 * 1024;
/** Keeps each `String.fromCharCode(...)` call under engines' argument-count limits. */
const BASE64_CHUNK_BYTES = 16_384;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES));
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/**
 * The wire type carries no runtime guarantee: `message` is checked field by field, not trusted.
 * A plain boolean, not a type predicate: `OutputFrame`'s `type` literal has no overlap with
 * `ServerMessage`'s, so a predicate would narrow a passing `ServerMessage` to `never` instead.
 */
function isOutputFrame(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const envelope = message as Record<string, unknown>;
  if (envelope.type !== "terminal.output" || typeof envelope.request_id !== "string") return false;
  const data = envelope.data;
  if (!data || typeof data !== "object") return false;
  const row = data as Record<string, unknown>;
  return (
    typeof row.terminal_id === "string" &&
    typeof row.reset === "boolean" &&
    typeof row.replay === "boolean" &&
    typeof row.data === "string"
  );
}

export function createTerminalStreams(client: SocketClient): TerminalStreams {
  const attachments = new Map<string, Attachment>();

  function startAttach(terminalId: string, record: Attachment): void {
    record.requestId = crypto.randomUUID();
    record.bytes = 0;
    record.queue = [];
    record.draining = false;
    client.send({
      type: "terminal.attach",
      terminal_id: terminalId,
      request_id: record.requestId,
      cols: record.cols,
      rows: record.rows,
    });
  }

  function pump(terminalId: string, record: Attachment): void {
    if (record.draining) return;
    const frame = record.queue.shift();
    if (!frame) return;
    // A frame this client cannot decode is dropped, unacked, before `draining` ever flips: the
    // next queued frame gets its turn immediately.
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(frame.data.data);
    } catch {
      pump(terminalId, record);
      return;
    }
    record.draining = true;
    try {
      if (frame.data.reset) record.sink.reset();
      record.sink.write(bytes, frame.data.replay, () => {
        if (attachments.get(terminalId) !== record || record.requestId !== frame.request_id) return;
        record.bytes += bytes.length;
        record.draining = false;
        client.send({
          type: "terminal.ack",
          terminal_id: terminalId,
          request_id: record.requestId,
          bytes: record.bytes,
        });
        pump(terminalId, record);
      });
    } catch {
      // The sink threw before calling `done`: this frame is also dropped, unacked, rather than
      // leaving the terminal stuck mid-drain.
      record.draining = false;
      pump(terminalId, record);
    }
  }

  client.onMessage((message) => {
    if (!isOutputFrame(message)) return;
    const frame = message as unknown as OutputFrame;
    const record = attachments.get(frame.data.terminal_id);
    if (!record || record.requestId !== frame.request_id) return;
    record.queue.push(frame);
    pump(frame.data.terminal_id, record);
  });

  client.onStatus((status) => {
    if (status !== "open") return;
    for (const [terminalId, record] of attachments) startAttach(terminalId, record);
  });

  return {
    attach(terminalId, sink, { cols, rows }) {
      // A hidden host may have no usable measurement yet. Keep xterm's default until it does.
      const record: Attachment = {
        sink,
        requestId: "",
        ...(validTerminalSize(cols, rows) ? { cols, rows } : { cols: 80, rows: 24 }),
        bytes: 0,
        queue: [],
        draining: false,
      };
      attachments.set(terminalId, record);
      startAttach(terminalId, record);
      return () => {
        if (attachments.get(terminalId) !== record) return;
        attachments.delete(terminalId);
        client.send({
          type: "terminal.detach",
          terminal_id: terminalId,
          request_id: record.requestId,
        });
      };
    },
    input(terminalId, data) {
      for (let offset = 0; offset < data.length; offset += INPUT_CHUNK_BYTES) {
        client.send({
          type: "terminal.input",
          terminal_id: terminalId,
          data: bytesToBase64(data.subarray(offset, offset + INPUT_CHUNK_BYTES)),
        });
      }
    },
    resize(terminalId, cols, rows) {
      if (!validTerminalSize(cols, rows)) return;
      const record = attachments.get(terminalId);
      if (!record || (record.cols === cols && record.rows === rows)) return;
      record.cols = cols;
      record.rows = rows;
      client.send({ type: "terminal.resize", terminal_id: terminalId, cols, rows });
    },
    claim(terminalId, cols, rows) {
      const record = attachments.get(terminalId);
      if (!record || (record.cols === cols && record.rows === rows)) return;
      client.send({
        type: "terminal.resize",
        terminal_id: terminalId,
        cols: record.cols,
        rows: record.rows,
      });
    },
  };
}
