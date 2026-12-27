/**
 * Tab pins, order, the list of all tabs, the stored pane layout and the Alt+digit keys as App
 * wires them. The tab strip, its list and the pure layout model have their own suites; this one
 * pins what App passes them, which chats it opens for a stored layout, and the one window-level key
 * listener.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { FakeSocket, fakeRest, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { Rest } from "../../api";
import type {
  SessionMetadata,
  SessionMetadataApi,
} from "../../clients/conversations/sessionMetadataApi";
import type { Envelope } from "../../protocol";
import type { SessionHandoff } from "../../sessionHandoff";
import { parseLayout, serializeLayout } from "../../state/paneFormat";
import { groups, moveTab, openTab, type PaneLayout, pinTab, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";
import type { Attachment } from "../../turnInput";

const IDS = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
] as const;
const [A, B, C] = IDS;
const TITLES: Record<string, string> = { [A]: "Alpha", [B]: "Beta", [C]: "Gamma" };
/** A canonical session id no listing, view or tab names until a test drops it. */
const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window.navigator as { platform?: string }).platform;
  window.sessionStorage.clear();
  window.localStorage.clear();
});

function organization(): SessionMetadataApi {
  return {
    list: async () => [],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
}

/** The sessions listing: `ids` as rows, complete or (`partial`) with one transcript left out. */
function listing(ids: readonly string[] = IDS, partial = false): Rest {
  const rows = ids.map((id) => sessionRow({ session_id: id, title: TITLES[id] ?? "" }));
  const rest = fakeRest({ sessions: rows });
  return partial
    ? {
        ...rest,
        sessions: async () => ({
          sessions: rows,
          state: "partial",
          reason: "time_budget",
          omitted: 1,
        }),
      }
    : rest;
}

interface MountOptions {
  rest?: Rest;
  durable?: ReturnType<typeof fakeDurable>;
  /** false: every server frame is delivered by the test itself. */
  automatic?: boolean;
  sessionHandoff?: SessionHandoff;
  organization?: SessionMetadataApi;
}

/** The server's live report: the chats it runs now. The first one lands after the listing. */
function vaultSessions(seq: number, live: string[]): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type: "vault.sessions",
    session_id: "",
    seq,
    data: { others: [], live },
  } as Envelope;
}

function mount(options: MountOptions = {}) {
  const socket = new FakeSocket(options.automatic ?? true);
  const viki = createViki({
    url: "ws://127.0.0.1:8765/ws",
    token: "tok",
    createSocket: () => socket,
  });
  viki.client.connect();
  render(
    <App
      viki={viki}
      rest={options.rest ?? listing()}
      durable={options.durable ?? fakeDurable()}
      organization={options.organization ?? organization()}
      {...(options.sessionHandoff ? { sessionHandoff: options.sessionHandoff } : {})}
    />,
  );
  act(() => socket.open());
  return { viki, socket };
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

/** Opens each session from its rail row, in the given order, so each becomes a tab. */
async function openTabs(ids: readonly string[] = IDS): Promise<void> {
  await settled();
  for (const id of ids) {
    const row = document.querySelector(`.sess[data-session-id="${id}"]`);
    await act(async () => {
      fireEvent.click(row as Element);
    });
  }
}

/** A window at least `width` px wide, as far as every `(min-width: Npx)` query asks. */
function stubViewport(width: number): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

// usePanes' mirror of the layout: seeded into both browser storages and read from either, so
// these tests hold whichever one it keeps the layout in.
function storeLayout(layout: PaneLayout): void {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  window.localStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
}
function storedLayout(): PaneLayout | null {
  return parseLayout(
    window.sessionStorage.getItem(PANES_STORAGE_KEY) ??
      window.localStorage.getItem(PANES_STORAGE_KEY),
  );
}

function twoPanes(): PaneLayout {
  return moveTab(openTab(singlePane(), A), B, { group: "g1", zone: "right" });
}

const opens = (socket: FakeSocket) =>
  socket.sent
    .filter((frame) => frame.type === "session.open")
    .map((frame) => [frame.session_id, frame.existing_only ?? false]);
const tabIdsShown = () =>
  [...document.querySelectorAll(".session-tab-select")].map((tab) =>
    tab.id.replace("session-tab-", ""),
  );
const selectedTab = () =>
  document
    .querySelector('.session-tab-select[aria-selected="true"]')
    ?.id.replace("session-tab-", "");
/** Pins tab `id` from its menu and returns the pin mark it then has. */
async function pinFromMenu(id: string): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: `Tab actions: ${TITLES[id]}` }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
  });
  return pinMark(id) as HTMLElement;
}
const pinMark = (id: string) => screen.queryByRole("button", { name: `Pin: ${TITLES[id]}` });
const closeButton = (id: string) => screen.queryByRole("button", { name: `Close: ${TITLES[id]}` });

/** Returns false when the key was cancelled (default prevented), as `fireEvent` does. */
const altDigit = (digit: number, target: Element | Window = document.body) =>
  fireEvent.keyDown(target, { key: String(digit), code: `Digit${digit}`, altKey: true });

/** Drops a tab drag carrying `id` on the strip itself, after its last tab. */
async function dropOnStrip(id: string): Promise<void> {
  const strip = document.querySelector('[role="tablist"].session-tabs') as Element;
  await act(async () => {
    fireEvent.drop(strip, {
      dataTransfer: { getData: (type: string) => (type === "text/x-viki-tab" ? id : "") },
    });
  });
}

test("pinning a tab moves it first and removes its close button", async () => {
  mount();
  await openTabs();
  expect(tabIdsShown()).toEqual([A, B, C]);
  expect(closeButton(C)).not.toBeNull();

  const mark = await pinFromMenu(C);

  expect(tabIdsShown()).toEqual([C, A, B]);
  expect(mark.getAttribute("aria-pressed")).toBe("true");
  expect(closeButton(C)).toBeNull();
  expect(closeButton(A)).not.toBeNull();

  // The mark takes the pin off again.
  await act(async () => {
    fireEvent.click(mark);
  });
  expect(pinMark(C)).toBeNull();
  expect(closeButton(C)).not.toBeNull();
});

test("pins and order survive a remount through viki.panes", async () => {
  mount();
  await openTabs();
  await pinFromMenu(B);
  await act(async () => {
    fireEvent.keyDown(document.getElementById(`session-tab-${C}`) as HTMLElement, {
      key: "ArrowLeft",
      ctrlKey: true,
      shiftKey: true,
    });
  });
  expect(tabIdsShown()).toEqual([B, C, A]);
  expect(storedLayout()?.pinned).toEqual([B]);

  cleanup();
  mount();
  await settled();

  expect(tabIdsShown()).toEqual([B, C, A]);
  expect(pinMark(B)?.getAttribute("aria-pressed")).toBe("true");
  expect(selectedTab()).toBe(C);
});

test("All's close item closes chats' tabs, and keeps the one in front and one with unsent text", async () => {
  const { socket } = mount({ rest: listing([...IDS, D]) });
  await openTabs([...IDS, D]);
  await act(async () => {
    fireEvent.click(document.getElementById(`session-tab-${B}`) as HTMLElement);
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "not sent yet" },
  });
  await act(async () => {
    fireEvent.click(document.getElementById(`session-tab-${D}`) as HTMLElement);
  });
  socket.sent.length = 0;

  fireEvent.click(screen.getByRole("button", { name: "All 4 tabs" }));
  const close = await screen.findByRole("menuitem", { name: "Close the 2 with nothing new" });
  await act(async () => {
    fireEvent.click(close);
  });

  expect(tabIdsShown()).toEqual([B, D]);
  expect(selectedTab()).toBe(D);
  // The chats themselves stay.
  expect(socket.sent.filter((frame) => frame.type === "session.close")).toEqual([]);
});

test("All's close item keeps the tab of a chat whose fork has unsent text", async () => {
  const { socket } = mount({ rest: listing([...IDS, D]) });
  await openTabs([...IDS, D]);
  act(() => socket.receive(vaultSessions(1, [B])));
  const menu = document.querySelector(`[data-session-id="${B}"] .sess-menu`) as HTMLElement;
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Fork" }));
  // Fork takes the focus to the message box a moment later, and that would close the next menu.
  const box = await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(document.activeElement).toBe(box));
  fireEvent.change(box, { target: { value: "not sent yet" } });
  await act(async () => {
    fireEvent.click(document.getElementById(`session-tab-${D}`) as HTMLElement);
  });

  fireEvent.click(screen.getByRole("button", { name: "All 4 tabs" }));
  const close = await screen.findByRole("menuitem", { name: "Close the 2 with nothing new" });
  await act(async () => {
    fireEvent.click(close);
  });

  expect(tabIdsShown()).toEqual([B, D]);
  expect(selectedTab()).toBe(D);
});

test("after a reload, All's close item still keeps the tab of a chat with unsent text or a file", async () => {
  const durable = fakeDurable();
  mount({ rest: listing([...IDS, D]), durable });
  await openTabs([...IDS, D]);
  cleanup();
  const saved_at = "2026-12-25T09:00:00.000Z";
  durable.drafts.set(B, { key: B, revision: 1, text: "not sent yet", saved_at });
  const image: Attachment = {
    asset_id: "22222222-2222-4222-8222-222222222222",
    media_type: "image/png",
    byte_size: 1,
    width: 1,
    height: 1,
    name: "shot.png",
    modified_at: null,
    source: "picker",
  };
  durable.drafts.set(C, { key: C, revision: 1, text: "", saved_at, attachments: [image] });

  // Only the chat in front has its box loaded now.
  mount({ rest: listing([...IDS, D]), durable });
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "All 4 tabs" }));
  const close = await screen.findByRole("menuitem", { name: "Close the one with nothing new" });
  await act(async () => {
    fireEvent.click(close);
  });
  expect(tabIdsShown()).toEqual([B, C, D]);
});

test("Ctrl+Shift+Arrow on a tab reorders the strip and remembers the order", async () => {
  mount();
  await openTabs();
  const tab = document.getElementById(`session-tab-${C}`) as HTMLElement;

  await act(async () => {
    fireEvent.keyDown(tab, { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
  });

  expect(tabIdsShown()).toEqual([A, C, B]);
  const stored = storedLayout();
  expect(stored && groups(stored).flatMap((group) => group.tabs)).toEqual([A, C, B]);
});

test("a closed chat's tab stays and reopens existing-only", async () => {
  const { socket } = mount();
  await openTabs();
  act(() =>
    socket.receive({
      v: 2,
      type: "session.closed",
      session_id: B,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { reason: "requested" },
    }),
  );
  expect(tabIdsShown()).toEqual([A, B, C]);
  socket.sent.length = 0;

  await act(async () => {
    fireEvent.click(document.getElementById(`session-tab-${B}`) as HTMLElement);
  });

  expect(opens(socket)).toEqual([[B, true]]);
  expect(selectedTab()).toBe(B);
});

test("a chat closed from another window does not hand its place to a draft's tab", async () => {
  const { socket } = mount();
  await settled();
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "half written message" },
  });
  await openTabs([A]);
  const draft = () => screen.getByRole("tab", { name: /^Draft 1/ });
  expect(draft().getAttribute("aria-selected")).toBe("false");
  expect(selectedTab()).toBe(A);

  act(() =>
    socket.receive({
      v: 2,
      type: "session.closed",
      session_id: A,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { reason: "requested" },
    }),
  );
  expect(tabIdsShown()).toContain(A);
  expect(draft().getAttribute("aria-selected")).toBe("false");
});

test("a stored two-pane layout opens each pane's chat existing-only once and selects the focused one", async () => {
  storeLayout(twoPanes());
  const { socket } = mount();
  await settled();

  expect(opens(socket)).toEqual([
    [A, true],
    [B, true],
  ]);
  expect(tabIdsShown()).toEqual([A, B]);
  expect(selectedTab()).toBe(B);
});

test("a restored chat the server refuses drops its tab without an unavailable view", async () => {
  storeLayout(twoPanes());
  const { socket } = mount({ automatic: false });
  await settled();
  expect(selectedTab()).toBe(B);
  const request = socket.sent.find(
    (frame) => frame.type === "session.open" && frame.session_id === B,
  );

  await act(async () => {
    socket.receive({
      v: 2,
      type: "session.open.refused",
      session_id: B,
      generation: "",
      request_id: request?.request_id,
      seq: 0,
      data: { reason: "unavailable" },
    });
  });

  expect(tabIdsShown()).toEqual([A]);
  expect(selectedTab()).toBe(A);
  expect(screen.queryByText("This conversation is unavailable.")).toBeNull();
});

test("a tab whose chat a complete listing lacks drops, and a partial listing drops none", async () => {
  // Gamma is a dormant tab: only the pane's active chat, Alpha, is opened.
  storeLayout(openTab(openTab(singlePane(), C), A));
  const first = mount({ rest: listing([A, B], true) });
  act(() => first.socket.receive(vaultSessions(1, [])));
  await settled();
  expect(tabIdsShown()).toEqual([C, A]);

  cleanup();
  const second = mount({ rest: listing([A, B]) });
  act(() => second.socket.receive(vaultSessions(1, [])));
  await settled();

  expect(tabIdsShown()).toEqual([A]);
});

test("a restored chat no listing or live report names keeps its tab until the labels load, then the window opens it", async () => {
  // D is a chat opened a moment before the reload: no transcript and no process yet, so the
  // listing and the live report both lack it, and the restore waits for the labels.
  storeLayout(openTab(openTab(singlePane(), A), D));
  let release: (rows: readonly SessionMetadata[]) => void = () => {};
  const labels = new Promise<readonly SessionMetadata[]>((resolve) => {
    release = resolve;
  });
  const { socket } = mount({
    rest: listing([]),
    organization: { ...organization(), list: () => labels },
  });
  act(() => socket.receive(vaultSessions(1, [A])));
  await settled();
  expect(tabIdsShown()).toEqual([A, D]);

  release([]);
  await settled();

  expect(opens(socket)).toContainEqual([D, true]);
  expect(tabIdsShown()).toEqual([A, D]);
  expect(selectedTab()).toBe(D);
});

test("a complete listing before the first live report drops no tab; once the report lands, a chat nothing names drops", async () => {
  storeLayout(openTab(openTab(singlePane(), A), D));
  // Manual frames: a session.snapshot would also make the store's live report appear.
  const { socket } = mount({ rest: listing([]), automatic: false });
  await settled();
  expect(tabIdsShown()).toEqual([A, D]);

  act(() => socket.receive(vaultSessions(1, [])));
  await settled();

  expect(tabIdsShown()).toEqual([D]);
});

test("a handoff window ignores a stored layout and adds its target tab only after sync", async () => {
  storeLayout(twoPanes());
  const { socket } = mount({
    automatic: false,
    sessionHandoff: { kind: "target", sessionId: C },
  });
  await settled();
  expect(tabIdsShown()).toEqual([]);
  expect(opens(socket)).toEqual([[C, true]]);

  await act(async () => {
    socket.synchronize(C);
  });

  expect(tabIdsShown()).toEqual([C]);
  expect(selectedTab()).toBe(C);
});

test("a dropped chat this window does not hold opens existing-only; a non-canonical id does nothing", async () => {
  const { socket } = mount();
  await openTabs([A]);
  socket.sent.length = 0;

  await dropOnStrip("DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD");
  expect(opens(socket)).toEqual([]);
  expect(tabIdsShown()).toEqual([A]);

  await dropOnStrip(D);
  expect(opens(socket)).toEqual([[D, true]]);
  expect(tabIdsShown()).toEqual([A, D]);
  expect(selectedTab()).toBe(D);
});

test("Alt+2 selects the second tab", async () => {
  mount();
  await openTabs();
  expect(selectedTab()).toBe(C);

  const notPrevented = altDigit(2);

  expect(notPrevented).toBe(false);
  expect(selectedTab()).toBe(B);
});

test("Alt+digit follows the displayed order, pinned tabs first", async () => {
  mount();
  await openTabs();
  await pinFromMenu(C);
  expect(tabIdsShown()).toEqual([C, A, B]);

  altDigit(2);

  expect(selectedTab()).toBe(A);
});

test("Alt+9 selects the last tab", async () => {
  mount();
  await openTabs();
  altDigit(1);
  expect(selectedTab()).toBe(A);

  altDigit(9);

  expect(selectedTab()).toBe(C);
});

test("with two panes in a wide window, Alt+digit counts the focused pane's tabs", async () => {
  stubViewport(1440);
  storeLayout(twoPanes());
  mount();
  await settled();
  expect(selectedTab()).toBe(B);

  // Every tab in order reads Alpha, Beta; the focused pane holds Beta alone.
  expect(altDigit(1)).toBe(false);
  expect(selectedTab()).toBe(B);
  expect(altDigit(2)).toBe(true);
  expect(selectedTab()).toBe(B);
});

test("with two panes in a narrow window, Alt+digit counts every tab", async () => {
  stubViewport(1000);
  storeLayout(twoPanes());
  mount();
  await settled();
  expect(selectedTab()).toBe(B);

  altDigit(1);

  expect(selectedTab()).toBe(A);
});

test("Alt+digit inside a textarea, an input or a select does nothing", async () => {
  mount();
  await openTabs();
  const input = document.createElement("input");
  const select = document.createElement("select");
  document.body.append(input, select);
  try {
    const targets: Element[] = [screen.getByLabelText("Message"), input, select];
    for (const target of targets) {
      const notPrevented = altDigit(1, target);
      expect(notPrevented).toBe(true);
      expect(selectedTab()).toBe(C);
    }
  } finally {
    input.remove();
    select.remove();
  }
});

test("Alt+digit with a modal open does nothing", async () => {
  mount();
  await openTabs();
  const modal = document.createElement("div");
  modal.setAttribute("aria-modal", "true");
  document.body.append(modal);
  try {
    const notPrevented = altDigit(1);
    expect(notPrevented).toBe(true);
    expect(selectedTab()).toBe(C);
  } finally {
    modal.remove();
  }
});

test("Alt+digit past the last tab does nothing and is not cancelled", async () => {
  mount();
  await openTabs([A, B]);
  expect(selectedTab()).toBe(B);

  const notPrevented = altDigit(5);

  expect(notPrevented).toBe(true);
  expect(selectedTab()).toBe(B);
});

test("Alt+2 works while a tab's pin mark has focus", async () => {
  mount();
  await openTabs();
  const pin = await pinFromMenu(C);
  pin.focus();

  altDigit(2, pin);

  // The pinned tab leads the strip.
  expect(selectedTab()).toBe(A);
});

test("Alt+2 works in a wide window while a tab's pin mark has focus", async () => {
  stubViewport(1440);
  mount();
  await openTabs();
  const pin = await pinFromMenu(A);
  pin.focus();

  altDigit(2, pin);

  expect(selectedTab()).toBe(B);
});

test("Escape on a focused close button does not reach App's Escape action", async () => {
  mount();
  await openTabs();
  // The tab strip is not shown outside the chat view, so App's Escape action cannot be observed
  // through a view change; what App's window listener would see is.
  const seen: string[] = [];
  const spy = (event: KeyboardEvent) => seen.push(event.key);
  window.addEventListener("keydown", spy);
  try {
    const close = closeButton(A) as HTMLElement;
    close.focus();

    fireEvent.keyDown(close, { key: "Escape" });
    expect(seen).toEqual([]);

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(seen).toEqual(["Escape"]);
  } finally {
    window.removeEventListener("keydown", spy);
  }
});

test("Alt+N opens a new session while a tab's pin mark has focus", async () => {
  const fake = mount();
  await openTabs();
  const pin = await pinFromMenu(C);
  pin.focus();
  fake.socket.sent.length = 0;

  const notPrevented = fireEvent.keyDown(pin, { key: "n", code: "KeyN", altKey: true });

  expect(notPrevented).toBe(false);
  expect(fake.socket.sent.filter((frame) => frame.type === "session.open")).toHaveLength(1);
});

test("Alt+2 in the Settings view does nothing and is not cancelled", async () => {
  mount();
  await openTabs();
  expect(window.sessionStorage.getItem("viki.selected")).toBe(C);
  await act(async () => {
    fireEvent.keyDown(document.body, { key: ",", ctrlKey: true });
  });
  await settled();
  expect(document.querySelector(".session-tabs")).toBeNull();

  const notPrevented = altDigit(2);

  expect(notPrevented).toBe(true);
  expect(window.sessionStorage.getItem("viki.selected")).toBe(C);
});

test("Alt+N still opens a new session", async () => {
  const fake = mount();
  await openTabs();
  fake.socket.sent.length = 0;

  const notPrevented = fireEvent.keyDown(document.body, { key: "n", code: "KeyN", altKey: true });

  expect(notPrevented).toBe(false);
  expect(fake.socket.sent.filter((frame) => frame.type === "session.open")).toHaveLength(1);
});

test.each([false, true])(
  "Close pane keeps pins and closes only unpinned neighbors (pin selected: %s)",
  async (selectPin) => {
    stubViewport(1440);
    const split = moveTab(openTab(openTab(singlePane(), A), C), B, { group: "g1", zone: "right" });
    storeLayout(pinTab(split, A, true));
    mount();
    await settled();
    const current = selectPin ? A : C;
    fireEvent.click(document.getElementById(`session-tab-${current}`) as HTMLElement);
    await settled();
    expect(selectedTab()).toBe(current);
    expect(tabIdsShown()).toEqual([A, C, B]);
    fireEvent.click(screen.getByRole("button", { name: "Tab actions: Alpha" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close pane" }));
    await settled();
    expect(tabIdsShown()).toEqual([A, B]);
    expect(storedLayout()?.pinned).toEqual([A]);
    expect(selectedTab()).toBe(A);
  },
);
