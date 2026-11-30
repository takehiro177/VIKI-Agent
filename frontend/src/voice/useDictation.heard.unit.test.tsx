/**
 * `useDictation` after the server's `heard` in hands-free mode: the speech ended, and until that
 * segment's final comes back the microphone goes out as silence, so nothing said meanwhile joins
 * the capture or is cut off by its end. An empty final was noise, and sound goes through again.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  CaptureOptions,
  DictationApi,
  VoiceServerMessage,
  VoiceSocketHandlers,
  VoiceStatus,
} from "./dictationTypes";
import { type DictationClock, useDictation } from "./useDictation";

vi.mock("./readAloud");

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const READY: VoiceStatus = {
  state: "ready",
  running: false,
  model: "large-v3-turbo-q8_0",
  backend: "cpu",
  device: null,
  languages: ["auto", "en", "ja"],
  language: "auto",
  language_unavailable: false,
  models: ["large-v3-turbo-q8_0"],
  backends: ["cpu"],
  fallback: null,
  cpu_model: "large-v3-turbo-q8_0",
  slow_on_cpu: true,
};

/** Timers that fire only when a test advances them; none of these tests needs to. */
const CLOCK: DictationClock = {
  now: () => 0,
  setTimeout: () => 0,
  clearTimeout: () => undefined,
};

const CHUNK_BYTES = 640;

function setup({ endOnFinal = true, composing = false } = {}) {
  const log: string[] = [];
  const sent: Uint8Array[] = [];
  const sockets: VoiceSocketHandlers[] = [];
  let onAudio: ((chunk: ArrayBuffer) => void) | null = null;
  const onTranscribing = vi.fn();
  const api = {
    status: vi.fn(async () => READY),
    clearFallback: vi.fn(async () => READY),
    socket: vi.fn((handlers: VoiceSocketHandlers) => {
      sockets.push(handlers);
      return {
        begin: vi.fn((id: string) => log.push(`begin ${id}`)),
        audio: vi.fn((chunk: ArrayBuffer) => sent.push(new Uint8Array(chunk))),
        end: vi.fn((id: string) => log.push(`end ${id}`)),
        cancel: vi.fn((id: string) => log.push(`cancel ${id}`)),
        close: vi.fn(() => log.push("close")),
      };
    }),
    startCapture: vi.fn(async (options: CaptureOptions) => {
      onAudio = options.onAudio;
      return { deviceId: options.deviceId, stop: vi.fn(async () => undefined) };
    }),
    microphones: vi.fn(async () => []),
    workletUrl: "/worklet.js",
  } satisfies DictationApi;
  const hook = renderHook(
    ({ text }: { text: string }) =>
      useDictation({
        api,
        text,
        setText: vi.fn(),
        caret: () => text.length,
        composing: () => composing,
        focusBox: vi.fn(),
        clock: CLOCK,
        endOnFinal,
        onTranscribing,
      }),
    { initialProps: { text: "" } },
  );
  const id = () => log.find((line) => line.startsWith("begin "))?.slice(6) ?? "";
  const send = (m: VoiceServerMessage) => act(() => sockets.at(-1)?.message(m));
  return {
    log,
    onTranscribing,
    hook,
    id,
    send,
    /** One chunk of microphone sound, every byte 7. */
    speak: () => act(() => onAudio?.(new Uint8Array(CHUNK_BYTES).fill(7).buffer)),
    /** The bytes of the last chunk the socket sent. */
    lastSent: () => Array.from(sent.at(-1) ?? []),
    heard: () => send({ type: "heard", capture_id: id(), segment: 0 }),
    final: (text: string) => send({ type: "final", capture_id: id(), segment: 0, text }),
    view: () => hook.result.current[0],
  };
}

const settled = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

async function recording(t: ReturnType<typeof setup>) {
  await settled();
  act(() => t.hook.result.current[1].toggle());
  await settled();
  await t.send({
    type: "capturing",
    capture_id: t.id(),
    model: "large-v3-turbo-q8_0",
    backend: "cpu",
    device: null,
    language: "auto",
    language_unavailable: false,
    fallback: null,
  });
  expect(t.view().phase).toBe("recording");
}

const sound = Array<number>(CHUNK_BYTES).fill(7);
const silence = Array<number>(CHUNK_BYTES).fill(0);
const ends = (t: ReturnType<typeof setup>) => t.log.filter((line) => line.startsWith("end "));

test("after heard the microphone goes out as silence until a non-empty final ends the capture", async () => {
  const t = setup();
  await recording(t);
  await t.speak();
  expect(t.lastSent()).toEqual(sound);
  await t.heard();
  expect(t.onTranscribing.mock.calls).toEqual([[true]]);
  await t.speak();
  expect(t.lastSent()).toEqual(silence);
  expect(t.view().phase).toBe("recording");
  await t.final("buy milk");
  expect(t.view().phase).toBe("finalizing");
  await settled();
  expect(ends(t)).toEqual([`end ${t.id()}`]);
  expect(t.onTranscribing.mock.calls).toEqual([[true]]);
});

test("an empty final after heard was noise: sound goes through again", async () => {
  const t = setup();
  await recording(t);
  await t.heard();
  await t.final("");
  expect(t.onTranscribing.mock.calls).toEqual([[true], [false]]);
  await t.speak();
  expect(t.lastSent()).toEqual(sound);
  expect(t.view().phase).toBe("recording");
  expect(ends(t)).toEqual([]);
});

test("a final a composition holds lets sound go through again", async () => {
  const t = setup({ composing: true });
  await recording(t);
  await t.heard();
  await t.final("buy milk");
  expect(t.onTranscribing.mock.calls).toEqual([[true], [false]]);
  await t.speak();
  expect(t.lastSent()).toEqual(sound);
  expect(t.view().phase).toBe("recording");
});

test("heard holds nothing once the capture is ending or cancelled", async () => {
  const ending = setup();
  await recording(ending);
  act(() => ending.hook.result.current[1].toggle());
  expect(ending.view().phase).toBe("finalizing");
  await ending.heard();
  expect(ending.onTranscribing).not.toHaveBeenCalled();

  const cancelled = setup();
  await recording(cancelled);
  act(() => cancelled.hook.result.current[1].cancel());
  await cancelled.heard();
  expect(cancelled.onTranscribing).not.toHaveBeenCalled();
});

test("without endOnFinal heard changes nothing", async () => {
  const t = setup({ endOnFinal: false });
  await recording(t);
  await t.heard();
  await t.speak();
  expect(t.lastSent()).toEqual(sound);
  expect(t.onTranscribing).not.toHaveBeenCalled();
});
