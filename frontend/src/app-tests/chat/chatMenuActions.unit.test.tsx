/**
 * The chat row's menu actions as the user meets them: selecting turns to export is a mode with a
 * visible way out, the tools panel closes from itself, and an armed fork can be cancelled.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { ChatArchivesApi } from "../../clients/conversations/chatArchivesApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { AssetsApi } from "../../clients/media/assetsApi";
import { fakeDurable } from "../../testDurable";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

const AT = "2026-09-25T00:00:00.000Z";
const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
const DONE = { status: "success", usage: USAGE, context_percent: null, duration_ms: 1 };
const archives: ChatArchivesApi = {
  list: async () => [],
  get: () => new Promise(() => {}),
  save: async () => {},
  remove: async () => {},
};
const assets: AssetsApi = {
  upload: () => new Promise(() => {}),
  read: () => new Promise(() => {}),
};

// The export row action is part of session organization, so these chats have it.
const organization: SessionMetadataApi = {
  list: async () => [],
  patch: () => new Promise(() => {}),
  remove: () => new Promise(() => {}),
};

function box(): HTMLTextAreaElement {
  return screen.getByLabelText<HTMLTextAreaElement>("Message");
}

async function openChat() {
  const { viki, socket } = fakeViki();
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: "s1", title: "Foo" }),
      sessionRow({ session_id: "s2", title: "Bar" }),
    ],
  });
  const { container } = render(
    <App
      durable={fakeDurable()}
      viki={viki}
      rest={rest}
      archives={archives}
      assets={assets}
      organization={organization}
    />,
  );
  act(() => socket.open());
  const row = (id: string) =>
    waitFor(() => {
      const found = container.querySelector<HTMLElement>(`[data-session-id="${id}"]`);
      if (!found) throw new Error(`no row ${id}`);
      return found;
    });
  const choose = async (id: string) => {
    const found = await row(id);
    await act(async () => fireEvent.click(found));
  };
  const rowAction = async (name: string) => {
    const found = await row("s1");
    await act(async () => fireEvent.click(found.querySelector(".sess-menu") as HTMLElement));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name })));
  };
  await choose("s1");
  let seq = 0;
  const receive = (type: string, data: unknown) =>
    act(() =>
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type,
        session_id: "s1",
        seq: ++seq,
        data,
      } as never),
    );
  const turn = (text: string, finished = true) => {
    receive("user.message", { text, command: "", at: AT });
    if (finished) receive("turn.done", DONE);
  };
  const interrupts = () => socket.sent.filter((frame) => frame.type === "turn.interrupt").length;
  return { container, socket, turn, rowAction, choose, interrupts };
}

const bar = () => screen.queryByRole("region", { name: "Selection" });
const ticks = () =>
  screen.queryAllByRole<HTMLInputElement>("checkbox", { name: "Select for export" });
const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

test("the row menu enters selection mode, and Close selection leaves it for the message box", async () => {
  const { container, turn, rowAction } = await openChat();
  await rowAction("Select turns to export");
  turn("one");
  turn("two");
  turn("still running", false);

  expect(container.querySelector<HTMLElement>(".conversation-tools")?.hidden).toBe(true);
  expect(document.activeElement).toBe(bar());
  expect(bar()?.textContent).toContain("0 selected");
  expect(bar()?.textContent).toContain("Tick the replies to export");
  // The running turn has no checkbox.
  expect(ticks()).toHaveLength(2);
  const markdown = () =>
    within(bar() as HTMLElement).getByRole<HTMLButtonElement>("button", {
      name: "Export Markdown",
    });
  expect(markdown().disabled).toBe(true);

  await press("Select all");
  expect(bar()?.textContent).toContain("2 selected");
  expect(bar()?.textContent).not.toContain("Tick the replies");
  expect(ticks().map((tick) => tick.checked)).toEqual([true, true]);
  expect(markdown().disabled).toBe(false);

  await press("Close selection");
  expect(bar()).toBeNull();
  expect(ticks()).toHaveLength(0);
  expect(document.activeElement).toBe(box());
  await rowAction("Select turns to export");
  expect(bar()?.textContent).toContain("0 selected");
});

test("Escape in the message box leaves selection mode without stopping the reply", async () => {
  const { turn, rowAction, interrupts } = await openChat();
  await rowAction("Select turns to export");
  turn("one");
  turn("running", false);
  box().focus();

  fireEvent.keyDown(box(), { key: "Escape", isComposing: true });
  expect(bar()).not.toBeNull();
  await act(async () => fireEvent.keyDown(box(), { key: "Escape" }));
  expect(bar()).toBeNull();
  expect(interrupts()).toBe(0);
  // Outside the mode, Escape stops the reply as before.
  fireEvent.keyDown(box(), { key: "Escape" });
  expect(interrupts()).toBe(1);
});

test("Escape on a turn's checkbox leaves the mode, but an open menu keeps its Escape", async () => {
  const { turn, rowAction } = await openChat();
  await rowAction("Select turns to export");
  turn("one");

  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  await act(async () => fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" }));
  expect(bar()).not.toBeNull();

  const tick = ticks()[0] as HTMLInputElement;
  tick.focus();
  await act(async () => fireEvent.keyDown(tick, { key: "Escape" }));
  expect(bar()).toBeNull();
  expect(document.activeElement).toBe(box());
});

test("Select for export in a reply's menu shows the bar, and another chat starts clean", async () => {
  const { turn, choose } = await openChat();
  turn("one");
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Select for export" }));
  expect(bar()?.textContent).toContain("1 selected");
  expect(ticks()[0]?.checked).toBe(true);

  await choose("s2");
  expect(bar()).toBeNull();
  await choose("s1");
  expect(bar()).toBeNull();
  expect(ticks()).toHaveLength(0);
});

test("the tools panel has a heading and a Close button that returns to its header button", async () => {
  const { container } = await openChat();
  const opener = screen.getByRole("button", { name: "Find, select and export (Ctrl+F)" });
  await act(async () => fireEvent.click(opener));
  expect(screen.getByRole("heading", { name: "Find, select and export" })).toBeTruthy();
  await press("Close");
  expect(container.querySelector<HTMLElement>(".conversation-tools")?.hidden).toBe(true);
  expect(document.activeElement).toBe(opener);
});

test("cancelling a fork moves its words to the empty source box", async () => {
  const { container, rowAction } = await openChat();
  await rowAction("Fork");
  expect(document.activeElement).toBe(box());
  fireEvent.change(box(), { target: { value: "for the fork" } });

  await press("Cancel");
  expect(container.querySelector(".fork-note")).toBeNull();
  await waitFor(() => expect(box().value).toBe("for the fork"));
  expect(document.activeElement).toBe(box());
});

test("cancelling a fork leaves a source box that already has words", async () => {
  const { container, rowAction } = await openChat();
  fireEvent.change(box(), { target: { value: "for the source" } });
  await rowAction("Fork");
  expect(box().value).toBe("");
  fireEvent.change(box(), { target: { value: "for the fork" } });

  await press("Cancel");
  expect(container.querySelector(".fork-note")).toBeNull();
  expect(box().value).toBe("for the source");
});
