import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { decisionLoopExamples } from "../../clients/decisionLoop/fake";
import type { ItemView } from "../../clients/decisionLoop/types";
import type { QuestionAskedData } from "../../protocol";
import type { Covered, QueueKind, QueueRow } from "../../state/decisionQueue";
import { createLauncherItems, type LauncherItems } from "../../state/launcherItems";
import { HANG_GUARD_MS } from "../../testing/hangGuard";
import { type AnswerOutcome, PermissionCard, QuestionCard } from "../Cards/Cards";
import { DecisionQueue, type DecisionQueueProps } from "./DecisionQueue";
import { OPEN_HOLD_MS } from "./useOpenHold";

let now = 0;
beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-01-01T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const QUESTIONS: QuestionAskedData = {
  tool_use_id: "q1",
  questions: [
    {
      header: "Region",
      question: "Which region?",
      multi_select: false,
      options: [
        { label: "East", description: "Close" },
        { label: "West", description: "Far" },
      ],
    },
    {
      header: "Cutover",
      question: "When to move?",
      multi_select: false,
      options: [
        { label: "Tonight", description: "" },
        { label: "Saturday", description: "" },
      ],
    },
  ],
};

function row(key: string, kind: QueueKind, extra: Partial<QueueRow> = {}): QueueRow {
  return {
    key,
    kind,
    line: `line ${key}`,
    title: `title ${key}`,
    caption: "",
    since: ago(5),
    onOpen: vi.fn(),
    ...extra,
  };
}

const asking = (key: string, kind: QueueKind = "question", request = "q1") =>
  row(key, kind, { asks: { sessionId: key, requests: [request] } });

function idea(key: string, what: string): ItemView {
  const base = decisionLoopExamples().launcher.items[0] as ItemView;
  return { ...base, item_key: key, what, why: `why ${key}`, created_at: ago(8), evidence: [] };
}

function store(
  items: ItemView[] | null = [],
  extra: Partial<LauncherItems> = {},
  launcher = createLauncherItems(),
) {
  launcher.set({
    items,
    error: null,
    pending: new Set(),
    act: vi.fn(),
    feedback: vi.fn(),
    shown: vi.fn(),
    retry: vi.fn(),
    ...extra,
  });
  return launcher;
}

const onAnswer = vi.fn<() => Promise<AnswerOutcome>>(async () => "applied");
beforeEach(() => {
  onAnswer.mockReset();
  onAnswer.mockImplementation(async () => "applied");
});

function props(overrides: Partial<DecisionQueueProps> = {}): DecisionQueueProps {
  return {
    rows: [],
    covered: { chats: new Set(), cards: new Set(), approvals: false } satisfies Covered,
    launcher: store(),
    notice: null,
    cardsOf: (sessionId, onSend) =>
      sessionId.startsWith("perm") ? (
        <PermissionCard
          data={{
            tool_use_id: sessionId,
            kind: "tool",
            tool: "Bash",
            summary: "git push",
            question: "Push it?",
            reason: "",
            agent: "",
            plan: "",
          }}
          onRespond={() => {
            const answer = onAnswer();
            onSend(answer);
            return answer;
          }}
          onOpenUrl={vi.fn()}
        />
      ) : (
        <QuestionCard
          data={{ ...QUESTIONS, tool_use_id: sessionId }}
          onAnswer={() => {
            const answer = onAnswer();
            onSend(answer);
            return answer;
          }}
        />
      ),
    messageOf: () => "",
    onOpenUrl: vi.fn(),
    nowMs: NOW,
    focusSerial: null,
    ...overrides,
  };
}

function mount(overrides: Partial<DecisionQueueProps> = {}) {
  const initial = props(overrides);
  const view = render(<DecisionQueue {...initial} />);
  now += OPEN_HOLD_MS;
  return {
    ...view,
    update(next: Partial<DecisionQueueProps>) {
      Object.assign(initial, next);
      view.rerender(<DecisionQueue {...initial} />);
    },
  };
}

const list = () => screen.getByRole("navigation", { name: "What waits" });
const entry = (line: string) => within(list()).getByText(line).closest("button") as HTMLElement;
const title = () => document.querySelector(".dqueue-head h2") as HTMLElement;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (key: string, init: KeyboardEventInit = {}, target: Element = title()) =>
  fireEvent.keyDown(target, { key, ...init });
/** Moves the focus there, with the ring that Tab gives a control or without it, as a mouse does. */
function focusOn(control: HTMLElement, { ring }: { ring: boolean }): HTMLElement {
  const { matches } = control;
  vi.spyOn(control, "matches").mockImplementation((selector) =>
    selector === ":focus-visible" ? ring : matches.call(control, selector),
  );
  control.focus();
  return control;
}
const pressed = () =>
  [...document.querySelectorAll('.card-option[aria-pressed="true"] .card-option-label')].map(
    (node) => node.textContent,
  );

test("the list shows what waits then the suggestions, with numbers, kinds and times", () => {
  mount({
    rows: [
      row("a", "question", { caption: "portal", since: ago(134) }),
      row("b", "plan", { since: ago(0) }),
    ],
    launcher: store([idea("i1", "Two tasks are due")]),
  });
  const text = (node: Element) => node.textContent;
  expect([...list().querySelectorAll("h2, h3")].map(text)).toEqual([
    "Work is waiting 2",
    "When you have time 1",
  ]);
  expect([...list().querySelectorAll("button")].map(text)).toEqual([
    "line aQuestion · portal · title a2h",
    "line bPlan to approve · title bnow",
    "Two tasks are dueVIKI suggests · why i18m",
  ]);
  expect(entry("line a").getAttribute("aria-current")).toBe("true");
  expect(within(list()).getByText("line a").title).toBe("line a");
});

test("a row that asks shows its title, wait, last message and card, and Open chat", () => {
  const rows = [asking("a"), row("b", "plan")];
  rows[0] = { ...(rows[0] as QueueRow), since: ago(134) };
  mount({ rows, messageOf: () => "**Done** so far" });
  expect(title().textContent).toBe("title a");
  expect(screen.getByText("Question · waiting 2h")).toBeTruthy();
  expect(screen.getByText("Its last message")).toBeTruthy();
  expect(screen.getByText("Done").tagName).toBe("STRONG");
  expect(screen.getByText("Which region?")).toBeTruthy();
  expect(screen.getByText("1 to 9 choose · Enter submits · j and k move")).toBeTruthy();
  fireEvent.click(button("Open chat"));
  expect(rows[0]?.onOpen).toHaveBeenCalledTimes(1);
  fireEvent.click(button("Next: line b ›"));
  expect(title().textContent).toBe("title b");
});

test("an unknown time and an empty last message are left out", () => {
  const { since: _, ...unknown } = asking("a");
  mount({ rows: [unknown] });
  expect(document.querySelector(".dqueue-meta")?.textContent).toBe("Question");
  expect(screen.queryByText("Its last message")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Next:/ })).toBeNull();
});

test("a long last message can be shown whole and folded again", () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
  mount({ rows: [asking("a")], messageOf: () => "long" });
  fireEvent.click(button("Show all"));
  fireEvent.click(button("Show less"));
  expect(button("Show all")).toBeTruthy();
});

test.each([
  ["stopped", "Chat stopped", "Open chat"],
  ["terminal", "Terminal", "Open terminal"],
  ["thread", "Bot thread", "Open thread"],
  ["card", "Kanban card", "Open card"],
  ["proposal", "Proposal", "Open proposal"],
  ["routine", "Routine", "Open routine"],
] as const)("a %s row says why it waits and opens its place", (kind, word, label) => {
  const waiting = row("a", kind, { since: ago(0) });
  mount({ rows: [waiting] });
  expect(screen.getByText(`${word} · just now`)).toBeTruthy();
  expect(document.querySelector(".dqueue-line")?.textContent).toBe("line a");
  fireEvent.click(button(label));
  expect(waiting.onOpen).toHaveBeenCalledTimes(1);
});

test("a suggestion shows its card and the notice, and passes its buttons to the store", () => {
  const act = vi.fn();
  const feedback = vi.fn();
  const launcher = store([idea("i1", "Two tasks are due")], { act, feedback, error: "x" });
  mount({ launcher, notice: { text: "Nothing to open.", itemKey: "i1" } });
  expect(title().textContent).toBe("VIKI suggests");
  const alerts = screen.getAllByRole("alert").map((node) => node.textContent);
  expect(alerts).toEqual(["Couldn't save your feedback.", "Nothing to open."]);
  fireEvent.click(button("Not now"));
  expect(feedback).toHaveBeenCalledWith(
    expect.objectContaining({ item_key: "i1" }),
    "later",
    undefined,
  );
});

test("a notice shows under the suggestion it is about, and the panel's own under none", () => {
  const launcher = store([idea("i1", "Two tasks are due"), idea("i2", "Three notes wait")]);
  const view = mount({ rows: [asking("a")], launcher });
  const lines = ["line a", "Two tasks are due", "Three notes wait"];
  const alerts = () =>
    lines.map((line) => {
      fireEvent.click(entry(line));
      return screen.queryByRole("alert")?.textContent;
    });
  view.update({ notice: { text: "Couldn't start.", itemKey: "i1" } });
  expect(alerts()).toEqual([undefined, "Couldn't start.", undefined]);
  view.update({ notice: { text: "Couldn't save that change.", itemKey: null } });
  expect(alerts()).toEqual([undefined, undefined, undefined]);
});

test("an answer opens the next entry once the chat's requests are gone", async () => {
  const view = mount({ rows: [asking("perm-a", "permission"), row("b", "terminal")] });
  const allow = button("Allow once");
  allow.focus();
  await act(async () => void fireEvent.click(allow));
  expect(title().textContent).toBe("title perm-a");
  allow.blur(); // as the browser does with a button that turned off
  view.update({ rows: [row("b", "terminal")] });
  expect(title().textContent).toBe("title b");
  expect(document.activeElement).toBe(title());
});

test("an answer never takes the focus from elsewhere in the window", async () => {
  render(<input aria-label="Elsewhere" />);
  const view = mount({ rows: [asking("perm-a", "permission"), row("b", "terminal")] });
  await act(async () => void fireEvent.click(button("Allow once")));
  const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
  elsewhere.focus();
  view.update({ rows: [row("b", "terminal")] });
  expect(title().textContent).toBe("title b");
  expect(document.activeElement).toBe(elsewhere);
  view.update({ rows: [] });
  expect(document.activeElement).toBe(elsewhere);
});

test("another entry starts at its top, and the one on screen stays where it is read", () => {
  const rows = [row("a", "terminal"), row("b", "terminal")];
  const view = mount({ rows });
  const pane = document.querySelector(".dqueue-pane") as HTMLElement;
  pane.scrollTop = 120;
  view.update({ rows: [...rows, row("c", "terminal")] });
  expect(pane.scrollTop).toBe(120);
  fireEvent.click(entry("line b"));
  expect(pane.scrollTop).toBe(0);
});

test("a refused answer stays with its own note", async () => {
  onAnswer.mockImplementation(async () => "unknown");
  mount({ rows: [asking("perm-a", "permission"), row("b", "terminal")] });
  await act(async () => void fireEvent.click(button("Allow once")));
  expect(title().textContent).toBe("title perm-a");
  expect(screen.getByText(/delivery result is unknown/)).toBeTruthy();
});

test("a refused answer did not end the request: when that ends elsewhere, the page says so", async () => {
  onAnswer.mockImplementation(async () => "rejected");
  const view = mount({ rows: [asking("perm-a", "permission"), asking("b")] });
  // As in a browser, the pressed button keeps the focus through the refusal.
  button("Allow once").focus();
  await act(async () => void fireEvent.click(button("Allow once")));
  view.update({ rows: [asking("b")] });
  expect(title().textContent).toBe("title perm-a");
  expect(screen.getByText(/^This one no longer waits/)).toBeTruthy();
});

test("work on the card after an answer nobody heard back about counts again", async () => {
  onAnswer.mockImplementation(async () => "unknown");
  const cardsOf: DecisionQueueProps["cardsOf"] = (sessionId, onSend) => (
    <>
      {props().cardsOf(sessionId, onSend)}
      <a href="https://example.com/">What it would push</a>
    </>
  );
  const rows = [asking("perm-a", "permission"), asking("b")];
  const view = mount({ rows, cardsOf });
  button("Allow once").focus();
  await act(async () => void fireEvent.click(button("Allow once")));
  // Nothing more was done here, so it was this answer that arrived.
  view.update({ rows: [asking("b")] });
  expect(title().textContent).toBe("title b");

  view.update({ rows });
  fireEvent.click(entry("line perm-a"));
  now += OPEN_HOLD_MS;
  await act(async () => void fireEvent.click(button("Allow once")));
  screen.getByRole("link").focus();
  view.update({ rows: [asking("b")] });
  expect(title().textContent).toBe("title perm-a");
});

test("an answer to one of two requests stays and takes the focus to the heading", async () => {
  const two = row("a", "question", { asks: { sessionId: "perm-a", requests: ["1", "2"] } });
  const view = mount({ rows: [two] });
  const allow = button("Allow once");
  allow.focus();
  await act(async () => void fireEvent.click(allow));
  view.update({ rows: [{ ...two, asks: { sessionId: "perm-a", requests: ["2"] } }] });
  expect(document.activeElement).toBe(title());
});

test("a row answered elsewhere while focus is in its cards stays, saying so", () => {
  const view = mount({ rows: [asking("a"), row("b", "terminal")] });
  button(/^East/).focus();
  view.update({ rows: [row("b", "terminal")] });
  expect(title().textContent).toBe("title a");
  expect(
    screen.getByText("This one no longer waits. It was answered or ended somewhere else."),
  ).toBeTruthy();
  expect(document.querySelector(".card")).toBeNull();
  expect(list().querySelector('[aria-current="true"]')).toBeNull();
  expect(document.activeElement).toBe(title());
  fireEvent.click(button("Next: line b ›"));
  expect(title().textContent).toBe("title b");
});

test("a row answered elsewhere without the focus in its cards opens the next one", () => {
  const view = mount({ rows: [asking("a"), row("b", "terminal")] });
  view.update({ rows: [row("b", "terminal")] });
  expect(title().textContent).toBe("title b");
});

test("when the control in focus leaves, the focus goes to the heading", () => {
  const asks = (request: string) => ({
    rows: [
      row("a", "permission", { asks: { sessionId: "a", requests: [request] } }),
      row("b", "terminal"),
    ],
    cardsOf: () => (
      <button key={request} type="button">
        {request}
      </button>
    ),
  });
  const view = mount(asks("Allow the first"));
  button("Allow the first").focus();
  view.update(asks("Allow the second")); // the same chat asks again at once
  expect(title().textContent).toBe("title a");
  expect(document.activeElement).toBe(title());
  entry("line a").focus();
  view.update({ rows: [row("b", "terminal")] });
  expect(title().textContent).toBe("title b");
  expect(document.activeElement).toBe(title());
  view.update({ rows: [] });
  view.update({ rows: [row("c", "terminal")] });
  expect(title().textContent).toBe("title c");
  expect(document.activeElement).toBe(title());
});

test("choosing an entry keeps the focus on it; the chosen one stays as the list moves", () => {
  const rows = [row("a", "terminal"), row("b", "terminal")];
  const view = mount({ rows });
  entry("line b").focus();
  fireEvent.click(entry("line b"));
  expect(title().textContent).toBe("title b");
  expect(document.activeElement).toBe(entry("line b"));
  view.update({ rows: [row("c", "terminal"), ...rows] });
  expect(title().textContent).toBe("title b");
});

test("opening the page focuses the heading, and the empty line when the last entry goes", () => {
  const view = mount({ rows: [row("a", "terminal")], focusSerial: 1 });
  expect(document.activeElement).toBe(title());
  view.update({ rows: [] });
  expect(document.activeElement).toBe(screen.getByText("Nothing needs you right now."));
  expect(screen.getByText("When a chat asks you something, you can answer it here.")).toBeTruthy();
});

test("with nothing waiting the first suggestion shows", () => {
  mount({ launcher: store([idea("i1", "Two tasks are due")]) });
  expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
  expect(title().textContent).toBe("VIKI suggests");
});

test("j and k move, digits choose and Enter submits", async () => {
  mount({ rows: [asking("a"), row("b", "terminal")] });
  press("j");
  expect(title().textContent).toBe("title b");
  expect(document.activeElement).toBe(title());
  press("k");
  expect(title().textContent).toBe("title a");
  now += OPEN_HOLD_MS;
  press("Enter");
  expect(onAnswer).not.toHaveBeenCalled();
  press("2");
  expect(pressed()).toEqual(["West"]);
  press("1", { repeat: true }); // held down, it never goes on to the next question
  expect(pressed()).toEqual(["West"]);
  press("Enter"); // the second question has no choice yet
  expect(onAnswer).not.toHaveBeenCalled();
  press("1");
  expect(pressed()).toEqual(["West", "Tonight"]);
  press("1", {}, button(/^West/));
  expect(pressed()).toEqual(["East", "Tonight"]);
  press("Enter", { repeat: true });
  expect(onAnswer).not.toHaveBeenCalled();
  await act(async () => void press("Enter"));
  expect(onAnswer).toHaveBeenCalledTimes(1);
});

test("Enter submits after a mouse click, and stays a control's own once Tab reached it", async () => {
  mount({ rows: [asking("a"), row("b", "terminal")] });
  const click = (control: HTMLElement) => {
    fireEvent.click(focusOn(control, { ring: false }));
    return control;
  };
  const west = click(button(/^West/));
  // Taken by the page, so that a second press never clears a choice; one question is still open.
  expect(press("Enter", {}, west)).toBe(false);
  expect(press("Enter", { repeat: true }, west)).toBe(false);
  click(button("Tonight"));
  const saturday = focusOn(button("Saturday"), { ring: true });
  expect(press("Enter", {}, saturday)).toBe(true);
  expect(onAnswer).not.toHaveBeenCalled();
  press("2", {}, saturday);
  expect(pressed()).toEqual(["West", "Saturday"]);
  await act(async () => void press("Enter", {}, saturday));
  expect(onAnswer).toHaveBeenCalledTimes(1);
});

test("Enter on an entry's row submits that entry's answer after a mouse click, else opens it", async () => {
  mount({ rows: [asking("a"), asking("perm-b", "permission")] });
  const [a, b] = [entry("line a"), entry("line perm-b")];
  fireEvent.click(focusOn(a, { ring: false }));
  press("1", {}, a);
  press("1", {}, a);
  await act(async () => void press("Enter", {}, a));
  expect(onAnswer).toHaveBeenCalledTimes(1);
  fireEvent.click(focusOn(b, { ring: false }));
  expect(press("Enter", {}, b)).toBe(true); // nothing to submit on a permission
});

test("keys do nothing while composing, with a modifier, in a text field or during the hold", () => {
  const view = mount({ rows: [asking("a"), row("b", "terminal")] });
  press("j", { isComposing: true });
  for (const modifier of ["ctrlKey", "altKey", "metaKey"]) press("j", { [modifier]: true });
  fireEvent.click(button("Other"));
  press("j", {}, screen.getByRole("textbox"));
  press("1", {}, screen.getByRole("textbox"));
  expect(title().textContent).toBe("title a");
  expect(pressed()).toEqual([]);
  view.update({
    rows: [{ ...asking("a", "question", "q2") }, row("b", "terminal")],
  });
  for (const target of [title(), button(/^East/)]) press("1", {}, target);
  expect(pressed()).toEqual([]);
});

test("suggestions that could not be read offer Retry", () => {
  const retry = vi.fn();
  mount({ launcher: store(null, { error: "x", retry }) });
  expect(screen.getByText("Suggestions couldn't be loaded.")).toBeTruthy();
  fireEvent.click(button("Retry"));
  expect(retry).toHaveBeenCalledTimes(1);
  cleanup();
  mount({ launcher: store(null) });
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("suggestions count as seen once, together, when most of an entry or of the open one is on screen", async () => {
  let notify: IntersectionObserverCallback = () => {};
  let options: IntersectionObserverInit | undefined;
  const observed: Element[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback, init?: IntersectionObserverInit) {
        notify = callback;
        options = init;
      }
      observe = (node: Element) => observed.push(node);
      disconnect = () => {};
    },
  );
  const shown = vi.fn();
  const ideas = ["i1", "i2", "i3"].map((key) => idea(key, `what ${key}`));
  const launcher = store(ideas, { shown });
  mount({ launcher });
  await waitFor(() => expect(observed).toHaveLength(4), { timeout: HANG_GUARD_MS });
  expect(options?.threshold).toBe(0.6);
  expect(shown).not.toHaveBeenCalled();
  const see = (...ratios: number[]) =>
    notify(
      ratios.map(
        (intersectionRatio, at) =>
          ({ target: observed[at], isIntersecting: true, intersectionRatio }) as never,
      ),
      {} as IntersectionObserver,
    );
  see(0.3, 0.3, 0, 0);
  expect(shown).not.toHaveBeenCalled();
  see(0.7, 1, 0, 1);
  see(1, 1, 0.6, 1);
  expect(shown.mock.calls).toEqual([[["i1", "i2"]], [["i3"]]]);

  // Decided again while the page stays open: the new decision is seen once too.
  observed.length = 0;
  const [first, ...others] = ideas as [ItemView, ...ItemView[]];
  act(() => {
    store([{ ...first, episode_id: "another" }, ...others], { shown }, launcher);
  });
  await waitFor(() => expect(observed).toHaveLength(4), { timeout: HANG_GUARD_MS });
  see(1, 1, 1, 1);
  see(1, 1, 1, 1);
  expect(shown.mock.calls.slice(2)).toEqual([[["i1"]]]);
});

test("a suggestion that opens after an answer takes no click until it can be read", async () => {
  const started = vi.fn();
  const launcher = store([idea("i1", "Two tasks are due")], { act: started });
  const view = mount({ rows: [asking("perm-a", "permission")], launcher });
  await act(async () => void fireEvent.click(button("Allow once")));
  view.update({ rows: [] });
  const start = button("Draft a plan");
  fireEvent.click(start, { detail: 1 });
  now += OPEN_HOLD_MS;
  fireEvent.click(start, { detail: 2 });
  expect(started).not.toHaveBeenCalled();
  fireEvent.click(start, { detail: 1 });
  expect(started).toHaveBeenCalledOnce();
});

test("a Kanban card says what was decided before about it, and opens that note", () => {
  const opened = vi.fn();
  const about = (ref: string): ItemView => ({
    ...idea("about", "A card needs your decision"),
    candidate: "card_needs_you",
    why: "It waits for your review. This may go against a decision you made.",
    evidence: [
      { label: "Decided: Rows stay", workspace_id: "w1", ref: "decisions/Rows stay.md" },
      { label: "The card", workspace_id: "w1", ref },
    ],
  });
  const card = row("card:kanban/retry.md", "card");
  const covered = {
    chats: new Set<string>(),
    cards: new Set(["kanban/retry.md"]),
    approvals: false,
  };
  const launcher = store([about("kanban/retry.md")], { act: opened });
  const view = mount({ rows: [card], covered, launcher });
  const said = screen.getByText(/You decided before:/).textContent;
  expect(said).toContain("Rows stay");
  expect(said).toContain("Why now: It waits for your review. This may go against a decision");
  fireEvent.click(button("Rows stay"));
  expect(opened.mock.calls[0]?.[0]).toMatchObject({
    type: "open_note",
    ref: "decisions/Rows stay.md",
  });

  view.update({ launcher: store([about("kanban/other.md")]) });
  expect(screen.queryByText(/You decided before:/)).toBeNull();
});

test("markup in a chat's text stays text", () => {
  mount({ rows: [row("a", "terminal", { line: "<img src=x>", title: "<b>t</b>" })] });
  expect(document.querySelector("img, b")).toBeNull();
  expect(title().textContent).toBe("<b>t</b>");
});
