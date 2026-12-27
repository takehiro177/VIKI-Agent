import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  createFakeDecisionLoopApi,
  decisionLoopExamples,
  type FakeDecisionLoopApi,
} from "../../../clients/decisionLoop/fake";
import type { PageView, SavedActionView } from "../../../clients/decisionLoop/types";
import { SavedRow } from "./SavedRows";

afterEach(cleanup);

const NOW = Date.parse("2026-10-20T12:00:00.000Z");

function saved(name: string, over: Partial<SavedActionView> = {}): SavedActionView {
  return {
    name: `act_my_${name}` as SavedActionView["name"],
    title: `Title of ${name}`,
    state: "on",
    shadow_until: "2026-10-20T09:00:00.000Z",
    by_itself: null,
    muted: false,
    paused: false,
    shadow: null,
    ...over,
  };
}

function pageWith(rows: SavedActionView[]): PageView {
  return { ...decisionLoopExamples().page, saved_actions: rows };
}

function mount(
  rows: SavedActionView[],
  extra: { writable?: boolean; api?: FakeDecisionLoopApi; onPage?: (page: PageView) => void } = {},
) {
  const api = extra.api ?? createFakeDecisionLoopApi({ page: pageWith(rows) });
  const onPage = extra.onPage ?? vi.fn();
  render(
    <SavedRow
      page={pageWith(rows)}
      values={{}}
      writable={extra.writable ?? true}
      patch={vi.fn(async () => undefined)}
      api={api}
      onRefresh={vi.fn()}
      onPage={onPage}
      nowMs={NOW}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Saved actions" }));
  return { api, onPage };
}

const preferenceCalls = (api: FakeDecisionLoopApi) =>
  api.requests.filter((request) => request.method === "preference");

const click = async (element: HTMLElement) => act(async () => void fireEvent.click(element));

test("an empty list says how an action gets saved and the status reads None yet", () => {
  mount([]);
  expect(screen.getByRole("status").textContent).toBe("None yet");
  expect(
    screen.getByText(
      "When you keep accepting the same kind of idea, VIKI offers in Approvals to save it as an action.",
    ),
  ).toBeTruthy();
});

test("the status counts the saved actions", () => {
  mount([saved("a"), saved("b")]);
  expect(screen.getByRole("status").textContent).toBe("2 saved");
});

test.each([
  ["shadow", "In shadow", "ready"],
  ["ready", "Ready to turn on", "needs"],
  ["on", "On", "done"],
] as const)("a %s action shows its word and its StateMark", (state, word, mark) => {
  const { container } = render(
    <SavedRow
      page={pageWith([
        saved("x", { state, shadow: state === "on" ? null : { count: 0, examples: [] } }),
      ])}
      values={{}}
      writable
      patch={vi.fn(async () => undefined)}
      api={createFakeDecisionLoopApi()}
      onRefresh={vi.fn()}
      nowMs={NOW}
    />,
  );
  expect(container.querySelector(`.state-mark[data-state="${mark}"]`)).not.toBeNull();
  expect(container.querySelector(".state-mark .sr-only")?.textContent).toBe(word);
  expect(container.querySelector(".dloop-saved-words")?.textContent).toBe(word);
});

test("a retired action has no StateMark and no controls", () => {
  const { container } = render(
    <SavedRow
      page={pageWith([saved("x", { state: "retired", by_itself: true, paused: true })])}
      values={{}}
      writable
      patch={vi.fn(async () => undefined)}
      api={createFakeDecisionLoopApi()}
      onRefresh={vi.fn()}
      nowMs={NOW}
    />,
  );
  expect(container.querySelector(".state-mark")).toBeNull();
  expect(container.querySelector(".dloop-saved-words")?.textContent).toBe("Retired · Paused");
  expect(container.querySelectorAll("li button, li [role=switch]")).toHaveLength(0);
});

test("Muted and Paused words show beside the state", () => {
  const { container } = render(
    <SavedRow
      page={pageWith([saved("x", { muted: true, paused: true })])}
      values={{}}
      writable
      patch={vi.fn(async () => undefined)}
      api={createFakeDecisionLoopApi()}
      onRefresh={vi.fn()}
      nowMs={NOW}
    />,
  );
  expect(container.querySelector(".dloop-saved-words")?.textContent).toBe("On · Muted · Paused");
});

test("a shadow action says what it would have raised and lists at most five examples", () => {
  const examples = Array.from({ length: 7 }, (_, i) => ({
    what: `Example ${i}`,
    at: "2026-10-20T11:00:00.000Z",
  }));
  const { container } = render(
    <SavedRow
      page={pageWith([saved("x", { state: "ready", shadow: { count: 7, examples } })])}
      values={{}}
      writable
      patch={vi.fn(async () => undefined)}
      api={createFakeDecisionLoopApi()}
      onRefresh={vi.fn()}
      nowMs={NOW}
    />,
  );
  expect(screen.getByText("Would have raised 7 items since you saved it")).toBeTruthy();
  const items = Array.from(container.querySelectorAll(".dloop-saved-examples li"));
  expect(items.map((li) => li.textContent)).toEqual(
    [0, 1, 2, 3, 4].map((i) => `Example ${i} · 1 hour ago`),
  );
});

test("one item reads in the singular and an on action says nothing about shadow", () => {
  const one = render(
    <SavedRow
      page={pageWith([saved("x", { state: "shadow", shadow: { count: 1, examples: [] } })])}
      values={{}}
      writable
      patch={vi.fn(async () => undefined)}
      api={createFakeDecisionLoopApi()}
      onRefresh={vi.fn()}
      nowMs={NOW}
    />,
  );
  expect(one.getByText("Would have raised 1 item since you saved it")).toBeTruthy();
  cleanup();
  render(
    <SavedRow
      page={pageWith([saved("x", { state: "on", shadow: { count: 3, examples: [] } })])}
      values={{}}
      writable
      patch={vi.fn(async () => undefined)}
      api={createFakeDecisionLoopApi()}
      onRefresh={vi.fn()}
      nowMs={NOW}
    />,
  );
  expect(screen.queryByText(/Would have raised/)).toBeNull();
});

test("Turn on shows only for a ready action and sends turn_on", async () => {
  const { api, onPage } = mount([saved("r", { state: "ready" }), saved("s", { state: "shadow" })]);
  expect(screen.getAllByRole("button", { name: "Turn on" })).toHaveLength(1);
  await click(screen.getByRole("button", { name: "Turn on" }));
  expect(preferenceCalls(api)[0]?.args).toEqual([{ name: "turn_on", candidate: "act_my_r" }]);
  expect(onPage).toHaveBeenCalledTimes(1);
  const shown = (onPage as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as PageView;
  expect(shown.saved_actions.find((row) => row.name === "act_my_r")?.state).toBe("on");
});

test("By itself is absent when null or retired, and flips with its exact bodies", async () => {
  const { api } = mount([
    saved("none", { by_itself: null }),
    saved("gone", { state: "retired", by_itself: true }),
    saved("off", { by_itself: false }),
  ]);
  const switches = screen.getAllByRole("switch");
  expect(switches).toHaveLength(1);
  expect(switches[0]?.getAttribute("aria-checked")).toBe("false");
  expect(switches[0]?.getAttribute("aria-labelledby")).not.toBeNull();
  await click(switches[0] as HTMLElement);
  expect(preferenceCalls(api)[0]?.args).toEqual([
    { name: "by_itself_on", candidate: "act_my_off" },
  ]);
});

test("By itself on sends by_itself_off", async () => {
  const { api } = mount([saved("on", { by_itself: true })]);
  await click(screen.getByRole("switch"));
  expect(preferenceCalls(api)[0]?.args).toEqual([
    { name: "by_itself_off", candidate: "act_my_on" },
  ]);
});

test("Mute sends mute, and a muted action offers Unmute with its body", async () => {
  const { api } = mount([saved("a"), saved("b", { muted: true })]);
  await click(screen.getByRole("button", { name: "Mute" }));
  await click(screen.getByRole("button", { name: "Unmute" }));
  expect(preferenceCalls(api).map((call) => call.args)).toEqual([
    [{ name: "mute", candidate: "act_my_a" }],
    [{ name: "unmute", candidate: "act_my_b" }],
  ]);
});

test("Retire asks first; Cancel sends nothing and Confirm sends retire", async () => {
  const { api } = mount([saved("a")]);
  await click(screen.getByRole("button", { name: "Retire" }));
  expect(screen.getByText("Retire for good?")).toBeTruthy();
  expect(preferenceCalls(api)).toHaveLength(0);
  await click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByText("Retire for good?")).toBeNull();
  expect(preferenceCalls(api)).toHaveLength(0);
  await click(screen.getByRole("button", { name: "Retire" }));
  await click(screen.getByRole("button", { name: "Confirm" }));
  expect(preferenceCalls(api)[0]?.args).toEqual([{ name: "retire", candidate: "act_my_a" }]);
});

test("Try again shows only for a paused action and sends try_again", async () => {
  const { api } = mount([saved("p", { paused: true }), saved("q")]);
  const buttons = screen.getAllByRole("button", { name: "Try again" });
  expect(buttons).toHaveLength(1);
  await click(buttons[0] as HTMLElement);
  expect(preferenceCalls(api)[0]?.args).toEqual([{ name: "try_again", candidate: "act_my_p" }]);
});

test("a failed call shows one error line and hands up no page", async () => {
  const api = createFakeDecisionLoopApi({ page: pageWith([saved("a", { state: "ready" })]) });
  api.fail("preference", "unavailable");
  const { onPage } = mount([saved("a", { state: "ready" })], { api });
  await click(screen.getByRole("button", { name: "Turn on" }));
  expect(screen.getByRole("alert").textContent).toBe("Could not save that change. Try again.");
  expect(onPage).not.toHaveBeenCalled();
});

test("nothing is sent while settings cannot change", async () => {
  const { api } = mount([saved("a", { state: "ready" })], { writable: false });
  const button = screen.getByRole("button", { name: "Turn on" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  await click(button);
  expect(preferenceCalls(api)).toHaveLength(0);
});

test("each action's controls sit in its own item", () => {
  mount([saved("a", { state: "ready" }), saved("b")]);
  const items = screen
    .getAllByRole("listitem")
    .filter((li) => li.classList.contains("dloop-saved-item"));
  expect(items).toHaveLength(2);
  expect(within(items[0] as HTMLElement).getByRole("button", { name: "Turn on" })).toBeTruthy();
  expect(within(items[1] as HTMLElement).queryByRole("button", { name: "Turn on" })).toBeNull();
});

test("retiring a saved action focuses the row's heading", async () => {
  mount([saved("a")]);
  await click(screen.getByRole("button", { name: "Retire" }));
  await click(screen.getByRole("button", { name: "Confirm" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Saved actions" }));
});
