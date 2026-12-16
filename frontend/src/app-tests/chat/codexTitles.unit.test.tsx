import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow, snapshotData } from "../../accept/m3b/fakes";
import { quotedContinuation } from "../../state/chatHandoff";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const activeTab = () =>
  within(screen.getByRole("tablist", { name: "Sessions" })).getByRole("tab", { selected: true });
const identity = { v: 2, generation: GENERATION, request_id: "", session_id: id };

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

async function mount(title: string | null, rename = "") {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), id)));
  const { viki, socket } = fakeViki();
  const sessions = title ? [sessionRow({ session_id: id, provider: "codex", title })] : [];
  const label = { session_id: id, revision: 1, title: rename, pinned: false, archived: false };
  await act(async () => {
    render(
      <App
        viki={viki}
        rest={fakeRest({ sessions })}
        durable={fakeDurable()}
        organization={{
          list: async () => (rename ? [label] : []),
          patch: async (_id, revision, patch) => ({ ...label, ...patch, revision: revision + 1 }),
          remove: vi.fn(),
        }}
      />,
    );
    socket.open();
  });
  return socket;
}

test("the first live Codex message names its tab before a native title arrives", async () => {
  const socket = await mount(null);
  act(() => {
    socket.receive({
      ...identity,
      seq: 1,
      type: "session.started",
      data: {
        provider: "codex",
        model: "gpt-a",
        models: [],
        mode: "full_access",
        commands: [],
        agents: [],
        cli_version: "0.177.4",
        resumed: false,
      },
    });
    for (const [seq, text] of [
      [2, "Review  the\nreport"],
      [3, "Follow-up"],
    ]) {
      socket.receive({
        ...identity,
        seq,
        type: "user.message",
        data: { text, command: "", at: "" },
      });
    }
  });
  expect(activeTab().querySelector(".conversation-title")?.textContent).toBe("Review the report");
  expect(document.querySelector(`[data-session-id="${id}"]`)?.getAttribute("title")).toBe(
    "Review the report",
  );
});

test.each([
  ["Codex chat", "", "Check the agenda"],
  ["Native title", "", "Native title"],
  ["Codex chat", "My title", "My title"],
])(
  "a reopened %s with rename '%s' uses %s in the tab and session list",
  async (title, rename, expected) => {
    const socket = await mount(title, rename);
    const context = quotedContinuation({
      provider: "claude",
      messages: [{ user: "Previous question", assistant: "Previous reply" }],
    });
    act(() => {
      socket.receive({
        ...identity,
        seq: 1,
        type: "history.page",
        data: {
          events: [
            {
              type: "user.message",
              data: { text: `Check the agenda${context}`, command: "", at: "" },
            },
            { type: "user.message", data: { text: "Continue", command: "", at: "" } },
          ],
          next_before_uuid: null,
        },
      });
    });
    expect(activeTab().querySelector(".conversation-title")?.textContent).toBe(expected);
    expect(document.querySelector(`[data-session-id="${id}"]`)?.getAttribute("title")).toBe(
      expected,
    );
  },
);

test("the newest history page alone cannot name an older task after a follow-up", async () => {
  const socket = await mount("Codex chat");
  function page(seq: number, text: string, cursor: string | null) {
    act(() =>
      socket.receive({
        ...identity,
        seq,
        type: "history.page",
        data: {
          events: [{ type: "user.message", data: { text, command: "", at: "" } }],
          next_before_uuid: cursor,
        },
      }),
    );
  }
  page(1, "This is a later message", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  expect(activeTab().textContent).not.toContain("This is a later message");
  page(2, "Original task", null);
  expect(activeTab().textContent).toContain("Original task");
});

test("a truncated live snapshot with an empty history page cannot rename the task", async () => {
  const socket = await mount("Codex chat");
  act(() => {
    socket.synchronize(id, GENERATION, 42, {
      ...snapshotData(),
      truncated: true,
      events: [{ type: "user.message", data: { text: "A later question", command: "", at: "" } }],
    });
    socket.receive({
      ...identity,
      seq: 43,
      type: "history.page",
      data: { events: [], next_before_uuid: null },
    });
  });
  expect(screen.getAllByText("A later question").length).toBeGreaterThan(0);
  expect(activeTab().querySelector(".conversation-title")?.textContent).toBe("Codex chat");
  expect(document.querySelector(`[data-session-id="${id}"]`)?.getAttribute("title")).toBe(
    "Codex chat",
  );
});
