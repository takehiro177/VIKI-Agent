/**
 * Unit tests pinning SearchPalette behaviour that palette.accept.test.tsx leaves implicit:
 * arrow keys and Enter with no hits at all, clearing the input before a scheduled debounce
 * fires cancelling that search outright rather than merely skipping the next one, and
 * the search observation states (partial, superseded, typed error, request ids).
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SearchHit, SearchResult } from "../../protocol";
import { type PaletteChat, SearchPalette } from "./SearchPalette";

const NOW = new Date(2026, 8, 12, 18, 0).getTime();

/** What the server answers when it searched everything and found `hits`. `request_id` is ""
 * unless the test is about the echo: that is what the server sends when it attributed the
 * request to no id, and what the frozen suite's helper sends. */
function ready(hits: SearchHit[], request_id = ""): SearchResult {
  return { hits, state: "ready", reason: "", scanned: 1, total: 1, request_id };
}

interface Pending {
  q: string;
  /** The id the palette generated for this request. */
  id: string;
  /** Answer with a plain complete search, the shape most of these tests care about. */
  resolve: (hits: SearchHit[]) => void;
  /** Answer with a result the test builds itself: partial, superseded, a foreign id. */
  answer: (result: SearchResult) => void;
  reject: (error: unknown) => void;
}

function scriptedSearch() {
  const pending: Pending[] = [];
  const search = (q: string, id: string) =>
    new Promise<SearchResult>((resolve, reject) => {
      pending.push({ q, id, resolve: (hits) => resolve(ready(hits)), answer: resolve, reject });
    });
  return { search, pending };
}

function mount() {
  const { search, pending } = scriptedSearch();
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const utils = render(
    <SearchPalette open search={search} onOpen={onOpen} onClose={onClose} nowMs={NOW} />,
  );
  const input = utils.container.querySelector("input") as HTMLInputElement;
  return { ...utils, pending, onOpen, onClose, input };
}

function type(input: HTMLInputElement, value: string): void {
  fireEvent.change(input, { target: { value } });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("arrow keys and Enter with no hits do nothing (no crash, no stray onOpen)", () => {
  const { input, onOpen, container } = mount();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowUp" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(container.querySelector(".hit-active")).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
});

test("clearing the input before the debounce fires cancels that search outright", () => {
  const { input, pending } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(100)); // debounce not yet due
  type(input, "");
  act(() => void vi.advanceTimersByTime(150));
  expect(pending).toHaveLength(0); // never fired, not even for the emptied-out text
});

test("hits sharing a session_id (multiple transcript matches in one session) all render, in order, across responses", async () => {
  const { input, pending, container } = mount();
  const mk = (session_id: string, n: number): SearchHit => ({
    session_id,
    title: `T${n}`,
    role: "user",
    snippet: `snippet ${n}`,
    at: "",
  });
  type(input, "a");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([mk("s1", 1), mk("s1", 2), mk("s2", 3)]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(
    [...container.querySelectorAll(".hit")].map((r) => r.getAttribute("data-session-id")),
  ).toEqual(["s1", "s1", "s2"]);
  // A later response reorders and repeats session ids differently (catalog.py's title hit plus
  // up to HITS_PER_SESSION transcript hits per session): every hit must still render, in the
  // response's order, with none dropped or duplicated onto the wrong row.
  type(input, "ab");
  act(() => void vi.advanceTimersByTime(150));
  pending[1]?.resolve([mk("s2", 4), mk("s1", 5), mk("s1", 6)]);
  await act(async () => {
    await Promise.resolve();
  });
  const rows = [...container.querySelectorAll<HTMLElement>(".hit")];
  expect(rows.map((r) => r.getAttribute("data-session-id"))).toEqual(["s2", "s1", "s1"]);
  expect(rows.map((r) => r.querySelector(".hit-title")?.textContent)).toEqual(["T4", "T5", "T6"]);
});

test("a rejected search clears the previous query's hits, so Enter opens nothing stale", async () => {
  const { input, pending, container, onOpen } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([
    { session_id: "milk-1", title: "Milk 1", role: "user", snippet: "", at: "" },
    { session_id: "milk-2", title: "Milk 2", role: "user", snippet: "", at: "" },
  ]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelectorAll(".hit")).toHaveLength(2);

  type(input, "eggs");
  act(() => void vi.advanceTimersByTime(150));
  pending[1]?.reject(new Error("network down"));
  await act(async () => {
    await Promise.resolve();
  });

  expect(container.querySelector(".palette-note")?.textContent).toBe("search failed");
  // The milk rows must not still be mounted under the failure note.
  expect(container.querySelectorAll(".hit")).toHaveLength(0);
  expect(container.querySelector(".hit-active")).toBeNull();
  // Enter must not fall back to a stale milk row now that the list is empty.
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).not.toHaveBeenCalled();
});

test("control case: ArrowDown after a rejection has no stale list left to walk", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([
    { session_id: "milk-1", title: "Milk 1", role: "user", snippet: "", at: "" },
  ]);
  await act(async () => {
    await Promise.resolve();
  });
  type(input, "eggs");
  act(() => void vi.advanceTimersByTime(150));
  pending[1]?.reject(new Error("network down"));
  await act(async () => {
    await Promise.resolve();
  });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(container.querySelector(".hit-active")).toBeNull();
});

test("a one-character ASCII query answered with catalog.py's [] reads distinctly from a real 'no matches'", async () => {
  // The query still reaches search() unchanged (an e2e suite exercises the palette with
  // single-character hostile strings and expects a real response, not a client-side no-op);
  // what must change is that an empty result for a query the server refused does not read the
  // same as an empty result for a real, full-length search.
  const { input, pending, container } = mount();
  type(input, "a");
  act(() => void vi.advanceTimersByTime(150));
  expect(pending).toHaveLength(1);
  expect(pending[0]?.q).toBe("a");
  pending[0]?.resolve([]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelector(".palette-note")?.textContent).toBe("type 2+ characters");
});

test.each(["本", "雨"])(
  "G3C-1: a one-character CJK query ('%s') was really searched, so [] reads 'no matches'",
  async (ch) => {
    // catalog.py sets the floor to two characters only while the query is pure ASCII, so a
    // single kanji runs a real search across every transcript. Telling the user to "type 2+
    // characters" here would refuse a query the server already answered.
    const { input, pending, container } = mount();
    type(input, ch);
    act(() => void vi.advanceTimersByTime(150));
    expect(pending).toHaveLength(1);
    expect(pending[0]?.q).toBe(ch);
    pending[0]?.resolve([]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector(".palette-note")?.textContent).toBe("no matches");
  },
);

test("the floor is applied to the NFKC-normalized query, as catalog.py applies it", async () => {
  // "ｘ" (U+FF58, fullwidth) normalizes to the ASCII "x": one Latin letter, which catalog.py
  // refuses. Reading the raw character instead would call it non-ASCII and promise a search
  // that never runs.
  const { input, pending, container } = mount();
  type(input, "ｘ");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelector(".palette-note")?.textContent).toBe("type 2+ characters");
});

test("control case: an empty result for a two-character (or longer) query still reads 'no matches'", async () => {
  const { input, pending, container } = mount();
  type(input, "牛乳");
  act(() => void vi.advanceTimersByTime(150));
  expect(pending).toHaveLength(1);
  expect(pending[0]?.q).toBe("牛乳");
  pending[0]?.resolve([]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelector(".palette-note")?.textContent).toBe("no matches");
});

test("control case: a one-character query that DOES come back with hits shows them normally", async () => {
  const { input, pending, container } = mount();
  type(input, "a");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([{ session_id: "s1", title: "A", role: "user", snippet: "", at: "" }]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelectorAll(".hit")).toHaveLength(1);
  expect(container.querySelector(".palette-note")).toBeNull();
});

test("IME contract: a composing Enter never opens a hit, and a composing ArrowDown never moves the highlight", async () => {
  const { input, pending, container, onOpen, onClose } = mount();
  const mk = (session_id: string, n: number): SearchHit => ({
    session_id,
    title: `T${n}`,
    role: "user",
    snippet: `s${n}`,
    at: "",
  });
  type(input, "牛乳");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([mk("s1", 1), mk("s2", 2)]);
  await act(async () => {
    await Promise.resolve();
  });
  // The Enter that commits a Japanese conversion (isComposing true, keyCode 229) must be the
  // IME's, not ours: no hit opens, the palette stays open.
  fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
  expect(onOpen).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  // isComposing alone is enough, even with an unrelated keyCode.
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(onOpen).not.toHaveBeenCalled();
  // A composing ArrowDown must not drive the candidate-window navigation into ours.
  fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true, keyCode: 229 });
  expect(container.querySelector(".hit-active")).toBeNull();
  // A composing Escape (cancelling the IME's own candidate window) must not close the palette.
  fireEvent.keyDown(input, { key: "Escape", isComposing: true, keyCode: 229 });
  expect(onClose).not.toHaveBeenCalled();
  // Once composition ends, the same keys behave normally again.
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(container.querySelector(".hit-active")?.getAttribute("data-session-id")).toBe("s1");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).toHaveBeenLastCalledWith("s1");
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("dismissal: a mousedown on the dim backdrop closes the palette; one on the panel does not; Escape closes from a hit button too", async () => {
  const { input, pending, container, onClose } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([{ session_id: "s1", title: "Milk", role: "user", snippet: "", at: "" }]);
  await act(async () => {
    await Promise.resolve();
  });
  const backdrop = container.querySelector(".palette-backdrop") as HTMLElement;
  const panel = container.querySelector(".palette") as HTMLElement;
  // A mousedown on the panel itself (inside the modal) must not dismiss it.
  fireEvent.mouseDown(panel);
  expect(onClose).not.toHaveBeenCalled();
  // Focus moves off the input (e.g. onto a hit button); Escape must still close the palette,
  // because it is handled at the window, not scoped to the input.
  const hitButton = container.querySelector(".hit") as HTMLElement;
  hitButton.focus();
  fireEvent.keyDown(hitButton, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  // A mousedown directly on the backdrop (outside the panel) dismisses it too.
  fireEvent.mouseDown(backdrop);
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("NF-1: Enter on a focused hit button does not race the panel handler and open the wrong (highlighted/first) hit", async () => {
  // jsdom does not simulate a real browser's default action (Enter on a focused <button>
  // triggers its click) for a bare fireEvent.keyDown, so this pins the two halves that
  // together prove the fix: (1) our own keydown handling must not intercept Enter once it
  // reaches a focused hit button — that is what raced the button's default activation and
  // opened `hits[activeIndex ?? 0]` (s1) instead of the focused one (s3); (2) the button's own
  // onClick — what a real browser's default action for Enter-on-a-button fires — still opens
  // exactly the hit it belongs to.
  const { input, pending, container, onOpen, onClose } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([
    { session_id: "s1", title: "T1", role: "user", snippet: "", at: "" },
    { session_id: "s2", title: "T2", role: "user", snippet: "", at: "" },
    { session_id: "s3", title: "T3", role: "user", snippet: "", at: "" },
  ]);
  await act(async () => {
    await Promise.resolve();
  });
  const buttons = [...container.querySelectorAll<HTMLElement>(".hit")];
  expect(buttons).toHaveLength(3);
  buttons[2]?.focus();
  expect(document.activeElement).toBe(buttons[2]);
  fireEvent.keyDown(buttons[2] as HTMLElement, { key: "Enter" });
  expect(onOpen).not.toHaveBeenCalled(); // no interception racing the button's own activation
  fireEvent.click(buttons[2] as HTMLElement); // the real browser's default action for that Enter
  expect(onOpen).toHaveBeenCalledWith("s3");
  expect(onOpen).not.toHaveBeenCalledWith("s1");
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("a stray response arriving after the query was cleared does not repopulate the hits", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  expect(pending).toHaveLength(1);
  type(input, ""); // cleared before the in-flight response comes back
  pending[0]?.resolve([{ session_id: "s1", title: "Milk", role: "title", snippet: "", at: "" }]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelectorAll(".hit")).toHaveLength(0);
});

test("V-1: Escape still closes after a click on the panel's own chrome blurs focus to the body", () => {
  const { container, onClose } = mount();
  // A mousedown on the panel's padding or its note line lands on nothing focusable, so the
  // browser blurs to document.body — outside the panel's subtree. A panel-scoped listener would
  // never see the key again, leaving a modal that swallows clicks and ignores Escape.
  const panel = container.querySelector(".palette") as HTMLElement;
  fireEvent.mouseDown(panel);
  (document.activeElement as HTMLElement | null)?.blur();
  expect(panel.contains(document.activeElement)).toBe(false);

  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("V-1: that window listener still obeys the IME, and is gone once the palette closes", () => {
  const { onClose, unmount } = mount();
  fireEvent.keyDown(document.body, { key: "Escape", keyCode: 229 });
  fireEvent.keyDown(document.body, { key: "Escape", isComposing: true });
  expect(onClose).not.toHaveBeenCalled();

  unmount();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
});

test("Tab follows the current hit list and wraps inside the modal as results change", async () => {
  const { input, pending, container } = mount();
  const dialog = container.querySelector('[role="dialog"]');
  expect(dialog?.getAttribute("aria-modal")).toBe("true");
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([
    { session_id: "s1", title: "Milk", role: "title", snippet: "", at: "" },
    { session_id: "s2", title: "Eggs", role: "title", snippet: "", at: "" },
  ]);
  await act(async () => {
    await Promise.resolve();
  });
  const hits = [...container.querySelectorAll<HTMLButtonElement>(".hit")];
  fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(hits[1]);
  fireEvent.keyDown(hits[1] as HTMLButtonElement, { key: "Tab" });
  expect(document.activeElement).toBe(input);

  type(input, "none");
  act(() => void vi.advanceTimersByTime(150));
  pending[1]?.resolve([]);
  await act(async () => {
    await Promise.resolve();
  });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(document.activeElement).toBe(input);
});

// --- observation states -------------------------------------------------------------------------

const hit = (session_id: string, title = session_id): SearchHit => ({
  session_id,
  title,
  role: "user",
  snippet: "",
  at: "",
});

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function sessionIds(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll(".hit")].map((row) => row.getAttribute("data-session-id"));
}

test("announces and scrolls keyboard selection without moving input focus", async () => {
  const { input, pending, container, getByRole } = mount();
  expect(getByRole("textbox", { name: "Search sessions" })).toBe(input);
  const list = getByRole("list", { name: "Session search results" });
  const status = getByRole("status");
  expect(input.getAttribute("aria-controls")).toBe(list.id);
  expect(input.getAttribute("aria-describedby")).toBe(status.id);

  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  expect(status.textContent).toBe("searching…");
  pending[0]?.resolve([hit("s1", "Milk notes"), hit("s2", "Milk delivery")]);
  await settle();
  expect(status.textContent).toContain("2 results");
  const buttons = [...container.querySelectorAll<HTMLButtonElement>(".hit")];
  const scrolls = buttons.map((button) => {
    const scroll = vi.fn();
    Object.defineProperty(button, "scrollIntoView", { value: scroll, configurable: true });
    return scroll;
  });

  fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
  fireEvent.keyDown(input, { key: "ArrowDown", keyCode: 229 });
  expect(container.querySelector('[aria-current="true"]')).toBeNull();
  expect(scrolls[0]).not.toHaveBeenCalled();

  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(buttons[0]?.getAttribute("aria-current")).toBe("true");
  expect(status.textContent).toBe("Result 1 of 2: Milk notes");
  expect(scrolls[0]).toHaveBeenCalledExactlyOnceWith({
    block: "nearest",
    inline: "nearest",
    behavior: "instant",
  });
  expect(document.activeElement).toBe(input);

  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(buttons[0]?.hasAttribute("aria-current")).toBe(false);
  expect(buttons[1]?.getAttribute("aria-current")).toBe("true");
  expect(status.textContent).toBe("Result 2 of 2: Milk delivery");
  expect(scrolls[1]).toHaveBeenCalledExactlyOnceWith({
    block: "nearest",
    inline: "nearest",
    behavior: "instant",
  });
  expect(document.activeElement).toBe(input);
});

test("replacing results clears a selection made while the next search was pending", async () => {
  const { input, pending, container, getByRole, onOpen } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([hit("old-1"), hit("old-2"), hit("old-3")]);
  await settle();

  type(input, "eggs");
  act(() => void vi.advanceTimersByTime(150));
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(container.querySelector(".hit-active")?.getAttribute("data-session-id")).toBe("old-3");
  pending[1]?.resolve([hit("new-1"), hit("new-2")]);
  await settle();

  expect(container.querySelector(".hit-active")).toBeNull();
  expect(container.querySelector('[aria-current="true"]')).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("new-1");
  expect(getByRole("status").textContent).toContain("2 results");
  expect(getByRole("status").textContent).not.toContain("old-3");
});

test("a pending request says so, instead of leaving the last query's answer on screen", () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  expect(pending).toHaveLength(1);
  expect(container.querySelector(".palette-note")?.textContent).toBe("searching…");
});

test("partial results say how many sessions were searched", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  const first = pending[0];
  if (!first) throw new Error("no request");
  first.answer({
    hits: [hit("s1")],
    state: "partial",
    reason: "time_budget",
    scanned: 17,
    total: 41,
    request_id: first.id,
  });
  await settle();
  expect(sessionIds(container)).toEqual(["s1"]);
  expect(container.querySelector(".palette-note")?.textContent).toBe(
    "partial results · 17 of 41 sessions searched",
  );

  // The same budget with nothing found must not read as a complete "no matches": the sessions
  // it never opened are exactly where the user's transcript may be.
  type(input, "eggs");
  act(() => void vi.advanceTimersByTime(150));
  const second = pending[1];
  if (!second) throw new Error("no second request");
  second.answer({
    hits: [],
    state: "partial",
    reason: "scan_budget",
    scanned: 3,
    total: 41,
    request_id: second.id,
  });
  await settle();
  expect(container.querySelector(".palette-note")?.textContent).toBe(
    "no matches in 3 of 41 sessions · search incomplete",
  );
});

test("a superseded result is never painted", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([hit("s1")]);
  await settle();
  expect(sessionIds(container)).toEqual(["s1"]);

  // The app-wide gate can answer a query it abandoned for a longer one that starts with it.
  // It never scanned, so its empty hits are not an answer: wiping the list and saying "no
  // matches" would report a search nobody ran.
  type(input, "milk shake");
  act(() => void vi.advanceTimersByTime(150));
  const second = pending[1];
  if (!second) throw new Error("no second request");
  second.answer({
    hits: [],
    state: "superseded",
    reason: "",
    scanned: 0,
    total: 0,
    request_id: second.id,
  });
  await settle();
  expect(sessionIds(container)).toEqual(["s1"]);
  expect(container.querySelector(".palette-note")?.textContent).not.toBe("no matches");
  // And the pending claim goes with it: this answer is the only one this request will get, so
  // "searching…" would assert a search that no longer exists anywhere.
  expect(container.querySelector(".palette-note")).toBeNull();
});

test("retyping a query drops the previous response before the next debounce", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  type(input, "");
  type(input, "milk");
  const first = pending[0];
  if (!first) throw new Error("no first request");
  first.answer(ready([hit("stale")], first.id));
  await settle();
  expect(sessionIds(container)).toEqual([]);
});

test("a late response for an older request id is dropped even if its text matches", async () => {
  const { input, pending, container, getByRole } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150)); // request A, "milk"
  type(input, "mil");
  act(() => void vi.advanceTimersByTime(150)); // request B, "mil"
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150)); // request C, "milk" again
  expect(pending.map((p) => p.q)).toEqual(["milk", "mil", "milk"]);

  const third = pending[2];
  if (!third) throw new Error("no third request");
  third.answer(ready([hit("fresh")], third.id));
  await settle();
  expect(sessionIds(container)).toEqual(["fresh"]);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(getByRole("status").textContent).toBe("Result 1 of 1: fresh");

  // A finally answers. Its text is the text on screen again, so only its id can tell the
  // palette that this is an answer to a question the user has already had answered.
  const first = pending[0];
  if (!first) throw new Error("no first request");
  first.answer(ready([hit("stale")], first.id));
  await settle();
  expect(sessionIds(container)).toEqual(["fresh"]);
  expect(container.querySelector('[aria-current="true"]')?.getAttribute("data-session-id")).toBe(
    "fresh",
  );
  expect(getByRole("status").textContent).toBe("Result 1 of 1: fresh");
});

test("a result stamped with a request id we never sent is not this palette's answer", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.answer(ready([hit("s1")], "99999999-9999-4999-8999-999999999999"));
  await settle();
  expect(sessionIds(container)).toEqual([]);
});

test("a result echoing this request's own id is painted", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  const first = pending[0];
  if (!first) throw new Error("no request");
  expect(first.id).not.toBe("");
  first.answer(ready([hit("s1")], first.id));
  await settle();
  expect(sessionIds(container)).toEqual(["s1"]);
  expect(container.querySelector(".palette-note")).toBeNull();
});

test("a typed error reads as a failure and takes the previous query's rows with it", async () => {
  const { input, pending, container, onOpen, getByRole } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([hit("s1"), hit("s2")]);
  await settle();
  expect(sessionIds(container)).toEqual(["s1", "s2"]);

  type(input, "eggs");
  act(() => void vi.advanceTimersByTime(150));
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(container.querySelector(".hit-active")?.getAttribute("data-session-id")).toBe("s1");
  const second = pending[1];
  if (!second) throw new Error("no second request");
  second.answer({
    hits: [],
    state: "error",
    reason: "project_unreadable",
    scanned: 0,
    total: 0,
    request_id: second.id,
  });
  await settle();
  expect(container.querySelector(".palette-note")?.textContent).toBe("search failed");
  expect(getByRole("status").textContent).toBe("search failed");
  expect(container.querySelector('[aria-current="true"]')).toBeNull();
  expect(sessionIds(container)).toEqual([]);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).not.toHaveBeenCalled();
});

test("a body that is not a SearchResult reads as a failure, never as an empty search", async () => {
  const { input, pending, container } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  // What a proxy, or a server older than this bundle, could answer on the same route.
  pending[0]?.answer([hit("s1")] as unknown as SearchResult);
  await settle();
  expect(container.querySelector(".palette-note")?.textContent).toBe("search failed");
  expect(sessionIds(container)).toEqual([]);
});

test("the input stops at the query cap the server refuses with 400", () => {
  const { input } = mount();
  expect(input.maxLength).toBe(256);
});

test("archived badge renders when archived prop returns true for a session", async () => {
  const { search, pending } = scriptedSearch();
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const { container } = render(
    <SearchPalette
      open
      search={search}
      onOpen={onOpen}
      onClose={onClose}
      nowMs={NOW}
      archived={(sessionId) => sessionId === "s1"}
    />,
  );
  const input = container.querySelector("input") as HTMLInputElement;
  type(input, "a");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([
    { session_id: "s1", title: "Archived", role: "user", snippet: "", at: "" },
    { session_id: "s2", title: "Active", role: "user", snippet: "", at: "" },
  ]);
  await act(async () => {
    await Promise.resolve();
  });
  const badges = [...container.querySelectorAll(".hit-badge")];
  expect(badges).toHaveLength(1);
  expect(badges[0]?.textContent).toBe("Archived");
  const hits = [...container.querySelectorAll(".hit")];
  expect(hits[0]?.querySelector(".hit-badge")).not.toBeNull();
  expect(hits[1]?.querySelector(".hit-badge")).toBeNull();
});

test("archived badge does not render when archived prop is not provided", async () => {
  const { input, pending, container } = mount();
  type(input, "a");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([{ session_id: "s1", title: "Session", role: "user", snippet: "", at: "" }]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelectorAll(".hit-badge")).toHaveLength(0);
});

const TERMINALS = [
  { id: "t1", title: "Claude Code", program: "claude", caption: "viki-agent" },
  { id: "t2", title: "Shell", program: "pwsh", caption: "notes" },
  { id: "t3", title: "<b>bold</b> Codex", program: "codex", caption: "viki-agent" },
];

function mountWithTerminals() {
  const { search, pending } = scriptedSearch();
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const onOpenTerminal = vi.fn();
  const palette = (terminals: typeof TERMINALS) => (
    <SearchPalette
      open
      search={search}
      onOpen={onOpen}
      onClose={onClose}
      nowMs={NOW}
      terminals={terminals}
      onOpenTerminal={onOpenTerminal}
    />
  );
  const utils = render(palette(TERMINALS));
  const input = utils.container.querySelector("input") as HTMLInputElement;
  const updateTerminals = (rows: typeof TERMINALS) => utils.rerender(palette(rows));
  return { ...utils, pending, onOpen, onClose, onOpenTerminal, input, updateTerminals };
}

function terminalIds(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll(".hit-terminal")].map((r) =>
    r.getAttribute("data-terminal-id"),
  );
}

test("typing part of a terminal's title, program or folder lists it under Terminals", () => {
  const { input, container } = mountWithTerminals();
  expect(container.querySelector(".hit-terminal")).toBeNull(); // blank lists none
  type(input, "CLAUDE");
  expect(terminalIds(container)).toEqual(["t1"]);
  expect(container.querySelector('ul[aria-label="Terminals"]')).not.toBeNull();
  type(input, "pwsh");
  expect(terminalIds(container)).toEqual(["t2"]);
  type(input, "viki-agent");
  expect(terminalIds(container)).toEqual(["t1", "t3"]);
  type(input, "   ");
  expect(terminalIds(container)).toEqual([]);
});

test("a terminal title renders as text, never markup", () => {
  const { input, container } = mountWithTerminals();
  type(input, "codex");
  const row = container.querySelector(".hit-terminal") as HTMLElement;
  expect(row.querySelector("b")).toBeNull();
  expect(row.textContent).toContain("<b>bold</b> Codex");
});

test("Enter opens the first terminal, closes the palette, and walks terminals before sessions", async () => {
  const { input, container, pending, onOpen, onOpenTerminal, onClose } = mountWithTerminals();
  type(input, "viki-agent");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([{ session_id: "s1", title: "Sess", role: "user", snippet: "", at: "" }]);
  await act(async () => {
    await Promise.resolve();
  });
  const list = container.querySelector('ul[aria-label="Terminals"]') as HTMLElement;
  const sessions = container.querySelector(
    'ul[aria-label="Session search results"]',
  ) as HTMLElement;
  expect(list.compareDocumentPosition(sessions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(container.querySelector(".hit-active")?.getAttribute("data-session-id")).toBe("s1");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(container.querySelector(".hit-active")?.getAttribute("data-terminal-id")).toBe("t3");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenTerminal).toHaveBeenCalledWith("t1");
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onOpen).not.toHaveBeenCalled();
});

test.each(["ready", "rejected"])(
  "a delayed %s search keeps the terminal selected before results arrived",
  async (outcome) => {
    const { input, pending, container, onOpen, onOpenTerminal, updateTerminals } =
      mountWithTerminals();
    type(input, "viki-agent");
    act(() => void vi.advanceTimersByTime(150));
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(container.querySelector(".hit-active")?.getAttribute("data-terminal-id")).toBe("t3");
    if (outcome === "ready") pending[0]?.resolve([hit("s1")]);
    else pending[0]?.reject(new Error("offline"));
    await settle();
    expect(container.querySelector(".hit-active")?.getAttribute("data-terminal-id")).toBe("t3");
    updateTerminals([...TERMINALS].reverse());
    expect(container.querySelector('[aria-current="true"]')?.getAttribute("data-terminal-id")).toBe(
      "t3",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith("t3");
    expect(onOpen).not.toHaveBeenCalled();
  },
);

test("Enter cannot retarget a closed terminal to another terminal or session", async () => {
  const { input, pending, container, onOpen, onOpenTerminal, onClose, updateTerminals } =
    mountWithTerminals();
  type(input, "viki-agent");
  act(() => void vi.advanceTimersByTime(150));
  fireEvent.keyDown(input, { key: "ArrowUp" });
  updateTerminals(TERMINALS.filter((row) => row.id !== "t3"));
  pending[0]?.resolve([hit("s1")]);
  await settle();
  expect(container.querySelector(".hit-active")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).not.toHaveBeenCalled();
  expect(onOpenTerminal).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith("t1");
});

test("Enter cannot open the previous query's session before the new results arrive", async () => {
  const { input, pending, onOpen, onClose } = mount();
  type(input, "milk");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([hit("old")]);
  await settle();
  type(input, "eggs");
  fireEvent.keyDown(input, { key: "Enter" });
  act(() => void vi.advanceTimersByTime(150));
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test("Enter with no highlight opens the first terminal; a click opens that terminal", () => {
  const { input, container, onOpenTerminal, onClose } = mountWithTerminals();
  type(input, "shell");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenTerminal).toHaveBeenLastCalledWith("t2");
  fireEvent.click(container.querySelector(".hit-terminal") as HTMLElement);
  expect(onOpenTerminal).toHaveBeenCalledTimes(2);
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("a query only a terminal matches shows no 'no matches' note above that terminal", async () => {
  const { input, container, pending } = mountWithTerminals();
  type(input, "pwsh");
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve([]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(terminalIds(container)).toEqual(["t2"]);
  expect(container.querySelector(".palette-note")).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).not.toContain("no matches");

  // Neither list has a hit: the note is back.
  type(input, "zzz");
  act(() => void vi.advanceTimersByTime(150));
  pending[1]?.resolve([]);
  await act(async () => {
    await Promise.resolve();
  });
  expect(terminalIds(container)).toEqual([]);
  expect(container.querySelector(".palette-note")?.textContent).toBe("no matches");
});

test("a terminal hit with an agent shows its icon before the program chip", () => {
  const { search } = scriptedSearch();
  const { container } = render(
    <SearchPalette
      open
      search={search}
      onOpen={vi.fn()}
      onClose={vi.fn()}
      nowMs={NOW}
      terminals={[
        { id: "t1", title: "Codex", program: "codex", caption: "viki-agent", agent: "codex" },
        { id: "t2", title: "Plain", program: "pwsh", caption: "viki-agent" },
      ]}
      onOpenTerminal={vi.fn()}
    />,
  );
  type(container.querySelector("input") as HTMLInputElement, "viki-agent");
  const [first, second] = [...container.querySelectorAll(".hit-terminal")];
  const heading = first?.querySelector(".hit-heading") as HTMLElement;
  expect(heading.querySelector('img[src="/logos/agents/codex.svg"]')).not.toBeNull();
  expect(heading.querySelector(".chip.dim")?.textContent).toBe("codex");
  expect(second?.querySelector("img, .mark-tile")).toBeNull();
});

const CHATS: PaletteChat[] = [
  {
    id: "c1",
    title: "Deploy check",
    group: "needs",
    state: "needs",
    line: "Wants to run tests",
    since: new Date(NOW - 7_200_000).toISOString(),
  },
  { id: "c2", title: "Release notes", group: "done", state: "done", line: "Done" },
  { id: "c3", title: "Flaky deploy", group: "working", state: "working", line: "Thinking" },
];

function mountWithChats() {
  const { search, pending } = scriptedSearch();
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const onOpenTerminal = vi.fn();
  const palette = (chats: PaletteChat[]) => (
    <SearchPalette
      open
      search={search}
      onOpen={onOpen}
      onClose={onClose}
      nowMs={NOW}
      chats={chats}
      terminals={TERMINALS}
      onOpenTerminal={onOpenTerminal}
    />
  );
  const utils = render(palette(CHATS));
  const input = utils.container.querySelector("input") as HTMLInputElement;
  const updateChats = (chats: PaletteChat[]) => utils.rerender(palette(chats));
  return { ...utils, pending, onOpen, onClose, onOpenTerminal, input, updateChats };
}

const chatIds = (container: HTMLElement) =>
  [...container.querySelectorAll(".hit-chat")].map((r) => r.getAttribute("data-session-id"));
const activeId = (container: HTMLElement) => {
  const row = container.querySelector<HTMLElement>(".hit-active");
  return row?.dataset.sessionId ?? row?.dataset.terminalId;
};

async function answer(pending: Pending[], hits: SearchHit[]): Promise<void> {
  act(() => void vi.advanceTimersByTime(150));
  pending[0]?.resolve(hits);
  await act(async () => {
    await Promise.resolve();
  });
}

test("with nothing typed the open chats are listed under their groups, the first highlighted", () => {
  const { container } = mountWithChats();
  const list = container.querySelector('[aria-label="Open chats"]') as HTMLElement;
  expect([...list.querySelectorAll(".palette-group")].map((n) => n.textContent)).toEqual([
    "Needs you",
    "Finished",
    "Working",
  ]);
  expect(chatIds(container)).toEqual(["c1", "c2", "c3"]);
  const first = list.querySelector(".hit-chat") as HTMLElement;
  expect(first.querySelector(".hit-title")?.textContent).toBe("Deploy check");
  expect(first.querySelector(".hit-snippet")?.textContent).toBe("Wants to run tests");
  expect(first.querySelector(".hit-at")?.textContent).toBe("2h");
  expect(first.querySelector(".state-mark")).not.toBeNull();
  expect(activeId(container)).toBe("c1");
});

test("Enter opens the first chat; arrows walk chats, terminals and sessions and wrap", async () => {
  const { container, input, onOpen, onClose } = mountWithChats();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).toHaveBeenLastCalledWith("c1");
  expect(onClose).toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(activeId(container)).toBe("c2");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(activeId(container)).toBe("c3");
});

test("typing filters chats by title and walks on into terminals and sessions", async () => {
  const { container, input, pending, onOpen, onOpenTerminal } = mountWithChats();
  type(input, "  DEPLOY ");
  expect(chatIds(container)).toEqual(["c1", "c3"]);
  type(input, "de");
  await answer(pending, [hit("s9", "Older")]);
  expect(chatIds(container)).toEqual(["c1", "c3"]);
  const order = ["c3", "t1", "t3", "s9", "c1"];
  for (const id of order) {
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeId(container)).toBe(id);
  }
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(activeId(container)).toBe("s9");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).toHaveBeenLastCalledWith("s9");
  expect(onOpenTerminal).not.toHaveBeenCalled();
});

test("a title hit for a listed chat is left out; its other hits stay", async () => {
  const { container, input, pending } = mountWithChats();
  type(input, "deploy");
  await answer(pending, [
    { session_id: "c1", title: "Deploy check", role: "title", snippet: "", at: "" },
    { session_id: "c1", title: "Deploy check", role: "user", snippet: "deploy it", at: "" },
    { session_id: "s9", title: "Deploy old", role: "title", snippet: "", at: "" },
  ]);
  const results = container.querySelector('[aria-label="Session search results"]') as HTMLElement;
  expect(
    [...results.querySelectorAll(".hit")].map((r) => r.getAttribute("data-session-id")),
  ).toEqual(["c1", "s9"]);
  expect(results.querySelector(".hit-snippet")?.textContent).toBe("deploy it");
});

test("no 'no matches' note above a matched chat", async () => {
  const { container, input, pending } = mountWithChats();
  type(input, "release");
  await answer(pending, []);
  expect(container.querySelector(".palette-note")).toBeNull();
});

test("a chosen chat that leaves the list makes Enter wait", () => {
  const { container, input, onOpen, updateChats } = mountWithChats();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  updateChats(CHATS.filter((chat) => chat.id !== "c2"));
  expect(activeId(container)).toBeUndefined();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpen).not.toHaveBeenCalled();
});

test("a composing Enter never opens the highlighted chat", () => {
  const { input, onOpen } = mountWithChats();
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(onOpen).not.toHaveBeenCalled();
});

test("clicking a chat opens it and closes", () => {
  const { container, onOpen, onClose } = mountWithChats();
  fireEvent.click(container.querySelectorAll(".hit-chat")[2] as HTMLElement);
  expect(onOpen).toHaveBeenCalledWith("c3");
  expect(onClose).toHaveBeenCalled();
});

test("a handed-over chat's line ends with the chat that asked, and its hits have its own name", async () => {
  const { search, pending } = scriptedSearch();
  const { container } = render(
    <SearchPalette
      open
      search={search}
      onOpen={vi.fn()}
      onClose={vi.fn()}
      nowMs={NOW}
      chats={CHATS}
      askerOf={(id) => (id === "c1" || id === "s9" ? "Fix the settings page" : null)}
      titleOf={(id, title) => (id === "s9" ? "Add settings tests" : title)}
    />,
  );
  const line = (id: string) =>
    container.querySelector(`[data-session-id="${id}"] .hit-snippet`)?.textContent;
  expect(line("c1")).toBe("Wants to run tests · for Fix the settings page");
  expect(line("c2")).toBe("Done");

  type(container.querySelector("input") as HTMLInputElement, "tests");
  const snippet = "write the tests first";
  await answer(pending, [
    { session_id: "s9", title: "Write tests for the…", role: "user", snippet, at: "" },
    { session_id: "s8", title: "Another chat", role: "user", snippet, at: "" },
    { session_id: "s9", title: "Write tests for the…", role: "title", snippet: "", at: "" },
  ]);
  const hits = [...container.querySelectorAll("[data-session-id]")].map((el) => [
    el.querySelector(".hit-title")?.textContent,
    el.querySelector(".hit-snippet")?.textContent,
  ]);
  expect(hits).toEqual([
    ["Add settings tests", `${snippet} · for Fix the settings page`],
    ["Another chat", snippet],
    ["Add settings tests", "for Fix the settings page"],
  ]);
});

test("an open chat and a hit of a chat two agents wrote show both logos; others show none", async () => {
  const chat = (id: string): PaletteChat => ({
    id,
    title: `milk ${id}`,
    group: "working",
    state: "working",
    line: "",
  });
  const { search, pending } = scriptedSearch();
  const { container } = render(
    <SearchPalette
      open
      search={search}
      onOpen={vi.fn()}
      onClose={vi.fn()}
      nowMs={NOW}
      chats={[chat("two"), chat("one")]}
      agentsOf={(id) => (id === "one" ? [] : ["codex", "claude"])}
    />,
  );
  const shown = (selector: string) =>
    [...container.querySelectorAll(selector)].map((hit) => ({
      logos: [...hit.querySelectorAll("img")].map((img) => img.getAttribute("src")),
      words: hit.querySelector(".hit-agents")?.getAttribute("title") ?? null,
    }));
  const both = {
    logos: ["/logos/agents/codex.svg", "/logos/agents/claude.svg"],
    words: "Codex now, Claude Code before",
  };
  expect(shown(".hit-chat")).toEqual([both, { logos: [], words: null }]);
  type(container.querySelector("input") as HTMLInputElement, "milk");
  act(() => void vi.advanceTimersByTime(250));
  await act(async () => {
    pending[0]?.resolve([{ session_id: "old", title: "Old", role: "user", snippet: "s", at: "" }]);
  });
  expect(shown(".palette-hits:not(.palette-chats) .hit")).toEqual([both]);
});
