import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { FakeSocket, fakeRest, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { HandoverEntry, HandoversApi } from "../../clients/conversations/handoversApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { Envelope } from "../../protocol";
import { serializeLayout } from "../../state/paneFormat";
import { moveTab, openTab, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";

/** A card brings the other agent's chat into the window without showing it. Once the user opens
 * that chat's tab, or its pane was there before, it stays when the card leaves the screen. */

const ASKING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AT = "2026-10-01T10:00:00.000Z";
const FINISHED: HandoverEntry = {
  handover: "h1",
  callId: "call-1",
  sessionId: OTHER,
  agent: "codex",
  state: "finished",
  askedAt: AT,
  doneAt: AT,
  givenAt: AT,
  resetsAt: null,
  held: false,
};
const API: HandoversApi = {
  list: async (id) =>
    id === ASKING ? { entries: [FINISHED], askedBy: null } : { entries: [], askedBy: ASKING },
  stop: async () => FINISHED,
  give: async () => {},
};
const HISTORY = {
  v: 2,
  type: "history.page",
  session_id: ASKING,
  generation: GENERATION,
  request_id: "",
  data: {
    events: [
      { type: "user.message", data: { text: "Hand the tests over", command: "", at: AT } },
      {
        type: "tool.started",
        data: {
          block_id: "call-1",
          tool: "hand_over",
          row: { head: "hand_over", rest: "", tail: "" },
          parent_id: "",
          handover: {
            tool: "hand_over",
            agent: "codex",
            title: "Run the tests",
            model: "",
            follow_up_to: "",
          },
        },
      },
      {
        type: "tool.done",
        data: {
          block_id: "call-1",
          is_error: false,
          summary: "",
          preview: "",
          tail: "",
          handover: { handover: "h1", chat: OTHER, states: [], refused: "" },
        },
      },
      { type: "text.done", data: { block_id: "b1", text: "Codex works on it." } },
    ],
    next_before_uuid: null,
  },
} as unknown as Envelope;

function clear(): void {
  window.sessionStorage.clear();
  window.localStorage.clear();
}
beforeEach(clear);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clear();
});

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

/** The window as it loads again, with `live` as the chats that still run. The saved panes open
 * at `organized`. */
async function reloaded(layout: ReturnType<typeof singlePane>, live: string[]) {
  let read = (_rows: never[]) => {};
  const organization: SessionMetadataApi = {
    list: () =>
      new Promise((resolve) => {
        read = resolve;
      }),
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  window.localStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  const socket = new FakeSocket(true);
  const viki = createViki({
    url: "ws://127.0.0.1:8765/ws",
    token: "tok",
    createSocket: () => socket,
  });
  viki.client.connect();
  render(
    <App
      viki={viki}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: ASKING, title: "Asking" }),
          sessionRow({ session_id: OTHER, title: "Other" }),
        ],
      })}
      durable={fakeDurable()}
      organization={organization}
      handoversApi={API}
    />,
  );
  act(() => socket.open());
  act(() =>
    socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "vault.sessions",
      session_id: "",
      seq: 1,
      data: { others: [], live },
    } as unknown as Envelope),
  );
  return {
    socket,
    organized: async () => {
      read([]);
      await settled();
    },
    held: () => viki.store.getSnapshot().sessions[OTHER] !== undefined,
    closedNotice: () => screen.queryByText("This conversation is closed.") !== null,
  };
}

test("the first click on its tab opens a chat that a card had brought in", async () => {
  const { socket, organized, held, closedNotice } = await reloaded(
    openTab(openTab(singlePane(), OTHER), ASKING),
    [], // the app was started again
  );
  await organized();
  act(() => socket.receive(HISTORY));
  await settled();
  expect(held()).toBe(true);
  await act(async () => {
    fireEvent.click(document.getElementById(`session-tab-${OTHER}`) as HTMLElement);
  });
  await settled();
  expect([held(), closedNotice()]).toEqual([true, false]);
});

test("a chat in a second pane stays when the asking chat's tab closes", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1920 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const { socket, organized, held, closedNotice } = await reloaded(
    moveTab(openTab(singlePane(), ASKING), OTHER, { group: "g1", zone: "right" }),
    [ASKING], // its card is there before the saved panes open
  );
  await settled();
  act(() => socket.receive(HISTORY));
  await settled();
  await organized();
  expect(document.querySelectorAll(".session-tab-select")).toHaveLength(2);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Close: Asking" }));
  });
  await settled();
  expect([held(), closedNotice()]).toEqual([true, false]);
});
