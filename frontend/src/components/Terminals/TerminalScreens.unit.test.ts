// @ts-expect-error no @types/node in this browser-focused tsconfig; see ../../testing/css.ts
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITerminalOptions, Terminal } from "@xterm/xterm";
import { afterEach, expect, test, vi } from "vitest";
import type { TerminalSink, TerminalStreams } from "../../state/terminalStreams";
import { TerminalScreens, type TerminalScreensOptions } from "./TerminalScreens";

/** `noUncheckedIndexedAccess` types every array index as possibly `undefined`; every call site
 * below already knows (by construction) that the element exists. */
function defined<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}`);
  return value;
}

function stubComputedStyle(fontMono: string, theme: Record<string, string>): void {
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (element) =>
      ({
        getPropertyValue: (name: string) =>
          (element as Element).classList?.contains("terminal-screen")
            ? (theme[name] ?? "")
            : name === "--font-mono"
              ? fontMono
              : "",
      }) as unknown as CSSStyleDeclaration,
  );
}

function stubFrames(): Map<number, FrameRequestCallback> {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  return frames;
}

/** Runs every pending frame, including ones a running callback schedules. */
function flushFrames(frames: Map<number, FrameRequestCallback>): void {
  while (frames.size > 0) {
    const [id, callback] = defined([...frames][0], "a pending frame");
    frames.delete(id);
    callback(0);
  }
}

/** Implements only the slice of xterm's `Terminal` that `TerminalScreens` actually calls.
 * `input` mimics xterm's own documented behaviour: it fires every registered `onData` handler,
 * so a custom key handler calling `term.input(...)` is observable the same way a real keystroke
 * is. Cast at the one boundary (`term`); every other field is read directly off the fake. */
function fakeTerminal() {
  const size = { cols: 80, rows: 24 };
  const onKey = vi.fn<(callback: (event: { key: string }) => void) => void>();
  const onData = vi.fn<(callback: (data: string) => void) => void>();
  const onBinary = vi.fn<(callback: (data: string) => void) => void>();
  const loadAddon = vi.fn<(addon: unknown) => void>();
  const attachCustomKeyEventHandler = vi.fn<(handler: (event: KeyboardEvent) => boolean) => void>();
  const registerOscHandler = vi.fn<(ident: number, callback: (data: string) => boolean) => void>();
  const write = vi.fn<(data: Uint8Array, callback?: () => void) => void>();
  const reset = vi.fn<() => void>();
  const open = vi.fn<(holder: HTMLElement) => void>();
  const focus = vi.fn<() => void>();
  const dispose = vi.fn<() => void>();
  const hasSelection = vi.fn<() => boolean>(() => false);
  const getSelection = vi.fn<() => string>(() => "");
  const clearSelection = vi.fn<() => void>();
  const resize = vi.fn<(cols: number, rows: number) => void>((cols, rows) => {
    size.cols = cols;
    size.rows = rows;
  });
  const input = vi.fn<(data: string) => void>((data) => {
    for (const [handler] of onData.mock.calls) handler(data);
  });
  const unicode = { activeVersion: "" };
  const options: ITerminalOptions = {};
  const term = {
    get cols() {
      return size.cols;
    },
    get rows() {
      return size.rows;
    },
    options,
    loadAddon,
    unicode,
    parser: { registerOscHandler },
    onKey,
    onData,
    onBinary,
    attachCustomKeyEventHandler,
    open,
    write,
    reset,
    resize,
    focus,
    dispose,
    hasSelection,
    getSelection,
    clearSelection,
    input,
  };
  return {
    term: term as unknown as Terminal,
    typeKey(key: string) {
      // xterm fires onKey and then onData for a key, only onData for a parser reply.
      for (const [handler] of onKey.mock.calls) handler({ key });
      input(key);
    },
    options,
    unicode,
    onData,
    onBinary,
    loadAddon,
    attachCustomKeyEventHandler,
    registerOscHandler,
    write,
    reset,
    resize,
    open,
    focus,
    dispose,
    hasSelection,
    getSelection,
    clearSelection,
    input,
  };
}

type FakeTerminal = ReturnType<typeof fakeTerminal>;

function fakeStreams() {
  const sinkCalls: { id: string; sink: TerminalSink; size: { cols: number; rows: number } }[] = [];
  const detach = vi.fn();
  const attach = vi.fn((id: string, sink: TerminalSink, size: { cols: number; rows: number }) => {
    sinkCalls.push({ id, sink, size });
    return detach;
  });
  const input = vi.fn();
  const resize = vi.fn();
  const streams: TerminalStreams = { attach, input, resize, claim: vi.fn() };
  return { streams, attach, detach, input, resize, sinkCalls };
}

function setup(screensOptions: Partial<TerminalScreensOptions> = {}) {
  const fakeStreamsHandle = fakeStreams();
  const createdFakes: FakeTerminal[] = [];
  const createFn = vi.fn((options: ITerminalOptions) => {
    const fake = fakeTerminal();
    // Mirrors real xterm: the constructor's options seed `term.options` (set only; defaults
    // live on the real `Terminal` and are not needed by anything this module reads back).
    Object.assign(fake.options, options);
    createdFakes.push(fake);
    return fake.term;
  });
  const openUrl = vi.fn();
  const screens = new TerminalScreens(
    fakeStreamsHandle.streams,
    { fontSize: 13, openUrl, ...screensOptions },
    createFn,
  );
  /** Mounts a fresh id into `host` and returns the fake xterm `build` just created for it. */
  function mountFake(id: string, host: HTMLElement): FakeTerminal {
    const before = createdFakes.length;
    screens.mount(id, host);
    return defined(createdFakes[before], "a terminal created by mount");
  }
  return { screens, ...fakeStreamsHandle, createFn, createdFakes, openUrl, mountFake };
}

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-theme");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("mount builds the terminal with the spec's fixed xterm options", () => {
  const host = document.createElement("div");
  stubComputedStyle("IBM Plex Mono, monospace", { "--term-bg": "#111111", "--term-fg": "#eeeeee" });
  const { mountFake } = setup({ fontSize: 15 });
  const fake = mountFake("t1", host);

  const options = fake.options;
  expect(options.allowProposedApi).toBe(true);
  expect(options.scrollback).toBe(5000);
  expect(options.cursorBlink).toBe(true);
  expect(options.cursorStyle).toBe("block");
  expect(options.fontFamily).toBe("IBM Plex Mono, monospace");
  expect(options.fontSize).toBe(15);
  expect(options.theme).toEqual({ background: "#111111", foreground: "#eeeeee" });
  expect(options.linkHandler).toMatchObject({ allowNonHttpProtocols: false });
  expect(options.windowsPty).toBeUndefined();
});

test("sets windowsPty only when windowsBuild is configured", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup({ windowsBuild: 26100 });
  const fake = mountFake("t1", host);
  expect(fake.options.windowsPty).toEqual({ backend: "conpty", buildNumber: 26100 });
});

test("loads FitAddon and Unicode11Addon, sets unicode version 11, and marks OSC 52 handled", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", host);

  expect(fake.loadAddon.mock.calls[0]?.[0]).toBeInstanceOf(FitAddon);
  expect(fake.loadAddon.mock.calls[1]?.[0]).toBeInstanceOf(Unicode11Addon);
  expect(fake.unicode.activeVersion).toBe("11");
  const oscCall = fake.registerOscHandler.mock.calls.find(([ident]) => ident === 52);
  expect(oscCall).toBeDefined();
  expect(oscCall?.[1]("ignored")).toBe(true);
});

test.each([["javascript:alert(1)"], ["file:///etc/passwd"], ["vscode://file/x"]])(
  "the link handler refuses %s",
  (uri) => {
    const host = document.createElement("div");
    stubComputedStyle("mono", {});
    const { mountFake, openUrl } = setup();
    const fake = mountFake("t1", host);
    fake.options.linkHandler?.activate(new MouseEvent("click"), uri, {} as never);
    expect(openUrl).not.toHaveBeenCalled();
  },
);

test.each([["http://example.com"], ["https://example.com/path"]])(
  "the link handler opens %s",
  (uri) => {
    const host = document.createElement("div");
    stubComputedStyle("mono", {});
    const { mountFake, openUrl } = setup();
    const fake = mountFake("t1", host);
    fake.options.linkHandler?.activate(new MouseEvent("click"), uri, {} as never);
    expect(openUrl).toHaveBeenCalledWith(uri);
  },
);

test("keystrokes reach the focused shell exactly once even as its history loads", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake, sinkCalls, input, screens } = setup();
  const fake = mountFake("t1", host);
  screens.focus("t1");
  const sink = defined(sinkCalls[0], "an attached sink").sink;

  sink.reset();
  sink.write(new TextEncoder().encode("$ "), true, vi.fn());
  for (const key of "cat ") fake.typeKey(key);
  fake.input("replayed response");
  keyHandlerOf(fake)(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true }));
  defined(fake.write.mock.calls[0], "a replay write")[1]?.();
  for (const key of "location.txt\r") fake.typeKey(key);

  expect(input.mock.calls.map(([id, data]) => [id, new TextDecoder().decode(data)])).toEqual(
    [..."cat ", "\x1b\r", ..."location.txt\r"].map((key) => ["t1", key]),
  );
});

test("the sink drops onData while replaying, forwarding again once the reset write finishes", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake, sinkCalls, input: streamsInput } = setup();
  const fake = mountFake("t1", host);
  const sink = defined(sinkCalls[0], "an attached sink").sink;

  sink.reset();
  expect(fake.reset).toHaveBeenCalledTimes(1);

  const outerDone = vi.fn();
  sink.write(new TextEncoder().encode("replayed history"), true, outerDone);
  const innerDone = defined(fake.write.mock.calls[0], "a write call")[1];

  // xterm's own reply to a query embedded in the replayed buffer must not reach the live pty.
  fake.input("spurious response");
  expect(streamsInput).not.toHaveBeenCalled();

  innerDone?.();
  expect(outerDone).toHaveBeenCalledTimes(1);

  // A real keystroke once the replay has finished forwards normally.
  fake.input("ls\r");
  expect(streamsInput).toHaveBeenCalledWith("t1", new TextEncoder().encode("ls\r"));
});

/** Mode fix-up (`terminal_scan.fixup`), appended after a replay's last frame: re-enables the
 * modes the running program had asked for, so the query sequences below are exactly what a real
 * reattach replays, not a simplified stand-in. */
const FIXUP_1004 = "\x1b[?7;25;1004h\x1b[?1;1000;1002;1003;1006;1015;1016;2004l\x1b>\x1b[?2026l";

/** Builds a TerminalScreens whose `create` factory returns a REAL xterm `Terminal` (`open()`
 * stubbed out: jsdom cannot render). Only the real parser actually generates the answers xterm
 * itself sends back (DA, DSR, focus, colour, …) that the `replay` flag must suppress; the fake
 * `Terminal` above never produces them, so R3-2 (the bug this guards) is invisible to it. */
function setupReal() {
  const sinks: TerminalSink[] = [];
  const input = vi.fn<(id: string, data: Uint8Array) => void>();
  const streams: TerminalStreams = {
    attach: (_id, sink) => {
      sinks.push(sink);
      return () => {};
    },
    input,
    resize: vi.fn(),
    claim: vi.fn(),
  };
  new TerminalScreens(streams, { fontSize: 13, openUrl: vi.fn() }, (options) => {
    const term = new Terminal(options);
    (term as unknown as { open: () => void }).open = () => {};
    return term;
  }).mount("t1", document.createElement("div"));
  const sink = defined(sinks[0], "an attached sink");
  const write = (text: string, replay: boolean) =>
    new Promise<void>((done) => sink.write(new TextEncoder().encode(text), replay, done));
  return { sink, write, input };
}

test("a two-frame replay through the real xterm parser drops every answer; a live frame after still answers", async () => {
  const { sink, write, input } = setupReal();

  sink.reset();
  await write(`${"x".repeat(32 * 1024 - 2)}\r\n`, true); // frame 1: reset + first 32 KiB
  await write(`old prompt\x1b[6n\x1b[c\x1b]11;?\x1b\\\r\n${FIXUP_1004}`, true); // frame 2: rest + fixup
  expect(input).not.toHaveBeenCalled();

  await write("\x1b[6n", false); // a live frame holding the same query
  expect(input).toHaveBeenCalledTimes(1);
  const [id, data] = defined(input.mock.calls[0], "the live frame's answer");
  expect(id).toBe("t1");
  // The DSR cursor-position report xterm answers \x1b[6n with: ESC [ row ; col R.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching the ESC the report starts with is the point
  expect(new TextDecoder().decode(data)).toMatch(/^\x1b\[\d+;\d+R$/);
});

test("three replay frames keep dropping until the last one's write finishes", async () => {
  const { sink, write, input } = setupReal();

  sink.reset();
  await write("\x1b[6n", true); // frame 1 of 3
  await write("\x1b[c", true); // frame 2 of 3
  await write(`\x1b]11;?\x1b\\${FIXUP_1004}`, true); // frame 3 of 3: last query + fixup
  expect(input).not.toHaveBeenCalled();

  await write("\x1b[6n", false);
  expect(input).toHaveBeenCalledTimes(1);
});

test("a reset arriving while an earlier replay is still in flight keeps dropping until the new one is done too", async () => {
  const { sink, write, input } = setupReal();

  sink.reset();
  const firstDone = new Promise<void>((done) => {
    sink.write(new TextEncoder().encode("\x1b[6n"), true, done);
  });
  // A ring overrun starts a fresh replay before the first write's callback has fired.
  sink.reset();
  const secondDone = new Promise<void>((done) => {
    sink.write(new TextEncoder().encode("\x1b[c"), true, done);
  });

  await firstDone;
  expect(input).not.toHaveBeenCalled(); // the newer replay's write hasn't finished yet

  await secondDone;
  expect(input).not.toHaveBeenCalled(); // both replay writes are done; still nothing leaked

  await write("\x1b[6n", false);
  expect(input).toHaveBeenCalledTimes(1);
});

test("an empty replay frame still completes and stops dropping", async () => {
  const { sink, write, input } = setupReal();

  sink.reset();
  await write("", true);
  await write("\x1b[6n", false);
  expect(input).toHaveBeenCalledTimes(1);
});

test("onBinary forwards every character's code point as a raw byte", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake, input: streamsInput } = setup();
  const fake = mountFake("t1", host);
  const onBinaryHandler = defined(fake.onBinary.mock.calls[0], "an onBinary registration")[0];
  onBinaryHandler(String.fromCharCode(0xff, 0x01));
  expect(streamsInput).toHaveBeenCalledWith("t1", Uint8Array.from([0xff, 0x01]));
});

function keyHandlerOf(fake: FakeTerminal): (event: KeyboardEvent) => boolean {
  return defined(fake.attachCustomKeyEventHandler.mock.calls[0], "a key handler registration")[0];
}

test("Shift+Enter alone sends ESC CR and is not processed by xterm", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake, input: streamsInput } = setup();
  const fake = mountFake("t1", host);
  const onKey = keyHandlerOf(fake);
  const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true });
  const preventDefault = vi.spyOn(event, "preventDefault");

  expect(onKey(event)).toBe(false);
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(streamsInput).toHaveBeenCalledWith("t1", new TextEncoder().encode("\x1b\r"));
});

test("a Shift+Enter that confirms a Japanese conversion sends no newline", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake, input: streamsInput } = setup();
  const onKey = keyHandlerOf(mountFake("t1", host));
  const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, isComposing: true });
  expect(onKey(event)).toBe(true);
  expect(streamsInput).not.toHaveBeenCalled();
});

test("plain Enter and non-keydown events are left to xterm's own handling", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const onKey = keyHandlerOf(mountFake("t1", host));
  expect(onKey(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(true);
  expect(onKey(new KeyboardEvent("keyup", { key: "Enter", shiftKey: true }))).toBe(true);
});

test.each([
  ["Ctrl+V", { key: "v", ctrlKey: true }],
  ["Ctrl+Shift+V", { key: "V", ctrlKey: true, shiftKey: true }],
])("%s returns false without touching the event further", (_name, init) => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", host);
  const onKey = keyHandlerOf(fake);
  const event = new KeyboardEvent("keydown", init);
  const preventDefault = vi.spyOn(event, "preventDefault");

  expect(onKey(event)).toBe(false);
  expect(preventDefault).not.toHaveBeenCalled();
  expect(fake.input).not.toHaveBeenCalled();
});

test("Ctrl+Shift+C copies the selection and keeps the key from the browser", () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", { platform: "Win32", clipboard: { writeText } });
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", host);
  fake.hasSelection.mockReturnValue(true);
  fake.getSelection.mockReturnValue("npm test");
  const event = new KeyboardEvent("keydown", { key: "C", ctrlKey: true, shiftKey: true });
  const preventDefault = vi.spyOn(event, "preventDefault");

  expect(keyHandlerOf(fake)(event)).toBe(false);
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith("npm test");
});

test("Ctrl+C only returns false when a selection is active", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", host);
  const onKey = keyHandlerOf(fake);

  fake.hasSelection.mockReturnValue(false);
  expect(onKey(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);

  fake.hasSelection.mockReturnValue(true);
  expect(onKey(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(false);

  // Plain Ctrl+C has no Cmd+C twin: holding only metaKey (not ctrlKey) is not this chord here.
  expect(onKey(new KeyboardEvent("keydown", { key: "c", metaKey: true }))).toBe(true);
});

test("Ctrl+C and Ctrl+V reach the program on macOS, also with a selection", () => {
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", document.createElement("div"));
  fake.hasSelection.mockReturnValue(true);
  const onKey = keyHandlerOf(fake);
  expect(onKey(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);
  expect(onKey(new KeyboardEvent("keydown", { key: "v", ctrlKey: true }))).toBe(true);
});

test("Cmd+C with a selection on macOS is left to the browser's copy", () => {
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", host);
  fake.hasSelection.mockReturnValue(true);
  const onKey = keyHandlerOf(fake);
  expect(onKey(new KeyboardEvent("keydown", { key: "c", metaKey: true }))).toBe(false);
});

test.each([
  { cols: Number.NaN, rows: 24 },
  { cols: 80, rows: Number.NaN },
  { cols: 0, rows: 24 },
  { cols: 80.5, rows: 30 },
])("an unusable fit ($cols x $rows) keeps xterm's size on mount and refit", (size) => {
  const frames = stubFrames();
  const host = document.createElement("div");
  host.style.display = "none";
  stubComputedStyle("mono", {});
  vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue(size);
  const { screens, mountFake, sinkCalls, resize } = setup();
  const fake = mountFake("t1", host);
  expect(defined(sinkCalls[0], "an attach").size).toEqual({ cols: 80, rows: 24 });
  screens.fit("t1");
  expect(fake.resize).not.toHaveBeenCalled();
  expect(resize).not.toHaveBeenCalled();
  expect(frames.size).toBe(0);
});

test("the first attach carries the size fitted after open, not xterm's 80x24 default", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const propose = vi
    .spyOn(FitAddon.prototype, "proposeDimensions")
    .mockReturnValue({ cols: 132, rows: 40 });
  const { mountFake, sinkCalls, resize: streamsResize } = setup();
  const fake = mountFake("t1", host);

  expect(defined(sinkCalls[0], "an attach").size).toEqual({ cols: 132, rows: 40 });
  expect(fake.resize).toHaveBeenCalledWith(132, 40);
  expect(streamsResize).not.toHaveBeenCalled();
  // The real addon measures the opened terminal: before `open` it proposes nothing.
  expect(defined(fake.open.mock.invocationCallOrder[0], "an open")).toBeLessThan(
    defined(propose.mock.invocationCallOrder[0], "a proposal"),
  );
});

test("retain disposes and detaches every screen whose id it is not given", () => {
  stubComputedStyle("mono", {});
  const { screens, mountFake, detach } = setup();
  const kept = mountFake("kept", document.createElement("div"));
  const gone = mountFake("gone", document.createElement("div"));
  const parked = mountFake("parked", document.createElement("div"));
  screens.unmount("parked");

  screens.retain(["kept"]);

  expect(detach).toHaveBeenCalledTimes(2);
  expect(gone.dispose).toHaveBeenCalledTimes(1);
  expect(parked.dispose).toHaveBeenCalledTimes(1);
  expect(kept.dispose).not.toHaveBeenCalled();
});

test("mount creates once; unmount parks the holder under a hidden element; mount again reuses it", () => {
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, createFn } = setup();

  screens.mount("t1", hostA);
  const holder = hostA.querySelector(".terminal-screen");
  expect(holder).not.toBeNull();
  expect(createFn).toHaveBeenCalledTimes(1);

  screens.unmount("t1");
  expect(hostA.contains(holder)).toBe(false);
  expect(document.body.contains(holder)).toBe(true);
  expect((holder?.parentElement as HTMLElement | null)?.hidden).toBe(true);

  screens.mount("t1", hostB);
  expect(hostB.contains(holder)).toBe(true);
  expect(createFn).toHaveBeenCalledTimes(1);
});

test("fit resizes when the proposed size changes, then stops once a frame finds no change", () => {
  const frames = stubFrames();
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, mountFake, resize: streamsResize } = setup();
  const fake = mountFake("t1", host);
  const propose = vi
    .spyOn(FitAddon.prototype, "proposeDimensions")
    .mockReturnValueOnce({ cols: 100, rows: 30 })
    .mockReturnValueOnce({ cols: 100, rows: 30 });

  screens.fit("t1");
  expect(fake.resize).toHaveBeenCalledTimes(1);
  expect(fake.resize).toHaveBeenCalledWith(100, 30);
  expect(streamsResize).toHaveBeenCalledWith("t1", 100, 30);

  flushFrames(frames);
  expect(propose).toHaveBeenCalledTimes(2);
  expect(fake.resize).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
});

test("fit never calls proposeDimensions more than 8 times even if the size never settles", () => {
  const frames = stubFrames();
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, mountFake } = setup();
  const fake = mountFake("t1", host);
  let cols = 80;
  const propose = vi.spyOn(FitAddon.prototype, "proposeDimensions").mockImplementation(() => {
    cols += 1;
    return { cols, rows: 24 };
  });

  screens.fit("t1");
  flushFrames(frames);
  expect(propose).toHaveBeenCalledTimes(8);
  expect(fake.resize).toHaveBeenCalledTimes(8);
  expect(frames.size).toBe(0);
});

test("fit does nothing when the proposed size is undefined", () => {
  const frames = stubFrames();
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, mountFake } = setup();
  const fake = mountFake("t1", host);
  const propose = vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue(undefined);

  screens.fit("t1");
  expect(propose).toHaveBeenCalledTimes(1);
  expect(fake.resize).not.toHaveBeenCalled();
  expect(frames.size).toBe(0);
});

test("dispose cancels an in-flight fit loop", () => {
  const frames = stubFrames();
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, mountFake } = setup();
  const fake = mountFake("t1", host);
  vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue({ cols: 132, rows: 40 });

  screens.fit("t1");
  expect(frames.size).toBe(1);
  screens.dispose("t1");
  expect(frames.size).toBe(0);

  fake.resize.mockClear();
  flushFrames(frames);
  expect(fake.resize).not.toHaveBeenCalled();
});

test("dispose detaches the stream, disposes xterm, and drops the holder", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, mountFake, detach } = setup();
  const fake = mountFake("t1", host);
  const holder = host.querySelector(".terminal-screen");

  screens.dispose("t1");

  expect(detach).toHaveBeenCalledTimes(1);
  expect(fake.dispose).toHaveBeenCalledTimes(1);
  expect(host.contains(holder)).toBe(false);

  expect(() => screens.dispose("t1")).not.toThrow();
  expect(() => screens.focus("unknown")).not.toThrow();
  expect(() => screens.fit("unknown")).not.toThrow();
  expect(() => screens.unmount("unknown")).not.toThrow();
});

test("focus focuses the mounted terminal", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, mountFake } = setup();
  const fake = mountFake("t1", host);
  screens.focus("t1");
  expect(fake.focus).toHaveBeenCalledTimes(1);
});

test("setFontSize updates every existing screen and seeds screens created afterward", () => {
  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  stubComputedStyle("mono", {});
  const { screens, mountFake } = setup();
  const fakeA = mountFake("a", hostA);

  screens.setFontSize(18);
  expect(fakeA.options.fontSize).toBe(18);

  const fakeB = mountFake("b", hostB);
  expect(fakeB.options.fontSize).toBe(18);
});

test("setFontSize refits a shown screen and leaves a parked one alone", () => {
  stubComputedStyle("mono", {});
  const { screens, mountFake, resize: streamsResize } = setup();
  mountFake("shown", document.createElement("div"));
  mountFake("parked", document.createElement("div"));
  screens.unmount("parked");
  vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue({ cols: 100, rows: 30 });

  screens.setFontSize(18);
  expect(streamsResize.mock.calls).toEqual([["shown", 100, 30]]);
});

test("a documentElement data-theme change re-reads every screen's holder theme", async () => {
  const host = document.createElement("div");
  const theme: Record<string, string> = { "--term-bg": "#111111" };
  stubComputedStyle("mono", theme);
  const { mountFake } = setup();
  const fake = mountFake("t1", host);
  expect(fake.options.theme).toEqual({ background: "#111111" });

  theme["--term-bg"] = "#ffffff";
  document.documentElement.setAttribute("data-theme", "light");
  await Promise.resolve();

  expect(fake.options.theme).toEqual({ background: "#ffffff" });
});

test("TerminalScreens.ts imports xterm's own stylesheet", () => {
  // Without it the helper textarea and the measure text show, and the rows draw below them.
  const here = import.meta.url;
  const source = readFileSync(fileURLToPath(new URL("./TerminalScreens.ts", here)), "utf-8");
  expect(source as string).toMatch(/^import "@xterm\/xterm\/css\/xterm\.css";$/m);
});

test("no file outside components/Terminals/ imports @xterm/", () => {
  const here = import.meta.url;
  const srcDir = fileURLToPath(new URL("../../", here)) as string;
  const terminalsFile = `${srcDir}components/Terminals/TerminalScreens.ts`;
  // The scan's own exclusion is doing real work: this file, which the scan skips, does import it.
  expect(readFileSync(terminalsFile, "utf-8") as string).toContain("@xterm/");

  const entries = readdirSync(srcDir, { recursive: true }) as string[];
  const offenders: string[] = [];
  for (const entry of entries) {
    const relPath = entry.replace(/\\/g, "/");
    if (!/\.tsx?$/.test(relPath) || relPath.startsWith("components/Terminals/")) continue;
    const content = readFileSync(`${srcDir}${relPath}`, "utf-8") as string;
    if (content.includes("@xterm/")) offenders.push(relPath);
  }
  expect(offenders).toEqual([]);
});

test.each([
  ["Ctrl+K", { key: "k", code: "KeyK", ctrlKey: true }],
  ["Alt+N", { key: "n", code: "KeyN", altKey: true }],
  ["Alt+Shift+N", { key: "N", code: "KeyN", altKey: true, shiftKey: true }],
  ["Alt+3", { key: "3", code: "Digit3", altKey: true }],
  ["Ctrl+2", { key: "2", code: "Digit2", ctrlKey: true }],
  ["Alt+W", { key: "w", code: "KeyW", altKey: true }],
])("%s is left to the app on keydown and keyup, with nothing sent to the shell", (_name, init) => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", host);
  const onKey = keyHandlerOf(fake);
  const down = new KeyboardEvent("keydown", init);
  const preventDefault = vi.spyOn(down, "preventDefault");

  expect(onKey(down)).toBe(false);
  expect(onKey(new KeyboardEvent("keyup", init))).toBe(false);
  expect(preventDefault).not.toHaveBeenCalled();
  expect(fake.input).not.toHaveBeenCalled();
});

test("Cmd+K is an app chord only on macOS", () => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const onWindows = keyHandlerOf(mountFake("t1", host));
  const cmdK = { key: "k", code: "KeyK", metaKey: true };
  expect(onWindows(new KeyboardEvent("keydown", cmdK))).toBe(true);

  vi.stubGlobal("navigator", { platform: "MacIntel" });
  const onMac = keyHandlerOf(mountFake("t2", host));
  expect(onMac(new KeyboardEvent("keydown", cmdK))).toBe(false);
});

test.each([
  ["Escape", { key: "Escape", code: "Escape" }],
  ["Ctrl+backslash", { key: "\\", code: "Backslash", ctrlKey: true }],
  ["Ctrl+F", { key: "f", code: "KeyF", ctrlKey: true }],
  ["Ctrl+Shift+K", { key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }],
  ["a plain letter", { key: "a", code: "KeyA" }],
  ["Alt+X", { key: "x", code: "KeyX", altKey: true }],
])("%s stays with the terminal on keydown and keyup", (_name, init) => {
  const host = document.createElement("div");
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const onKey = keyHandlerOf(mountFake("t1", host));
  expect(onKey(new KeyboardEvent("keydown", init))).toBe(true);
  expect(onKey(new KeyboardEvent("keyup", init))).toBe(true);
});

test("Ctrl+C drops the selection once the browser's copy has had it", () => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { platform: "Win32" });
  stubComputedStyle("mono", {});
  const { mountFake } = setup();
  const fake = mountFake("t1", document.createElement("div"));
  fake.hasSelection.mockReturnValue(true);

  keyHandlerOf(fake)(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }));

  expect(fake.clearSelection).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(fake.clearSelection).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

test("a box larger than the server takes is held to its limits", () => {
  stubComputedStyle("mono", {});
  const propose = vi
    .spyOn(FitAddon.prototype, "proposeDimensions")
    .mockReturnValue({ cols: 577, rows: 250 });
  const { screens, mountFake, sinkCalls, resize: streamsResize } = setup();
  const fake = mountFake("t1", document.createElement("div"));
  expect(defined(sinkCalls[0], "an attach").size).toEqual({ cols: 500, rows: 200 });
  expect(fake.resize).toHaveBeenCalledWith(500, 200);

  propose.mockReturnValue({ cols: 600, rows: 60 });
  screens.fit("t1");
  expect(streamsResize).toHaveBeenLastCalledWith("t1", 500, 60);
});
