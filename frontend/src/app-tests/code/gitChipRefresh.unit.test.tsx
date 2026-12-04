// The git chip's code-folder read in App: a live reply landing reads the folder again, an older
// history page landing reads nothing (it prepends finished turns, but no file changed).
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { Envelope, EventMap } from "../../protocol";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

const CHAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const W = "55555555-5555-4555-8555-555555555555";
const alpha = workspaceFixture({
  workspace_id: W,
  kind: "code",
  name: "Alpha",
  root: "D:\\Code\\Alpha",
  root_physical_id: "physical-Alpha",
});

beforeEach(() => {
  window.sessionStorage.clear();
  // Wide enough to dock both rails, as the neighbouring App suites do.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

const organization: SessionMetadataApi = {
  list: async () => [],
  patch: async () => {
    throw new Error("unused");
  },
  remove: async () => true,
};

function codeApi() {
  const pending = () => new Promise<never>(() => {});
  const changes = vi.fn<CodeApi["changes"]>(async () => ({
    state: "ready",
    branch: "main",
    head: "abcdef123456",
    detached: false,
    upstream: null,
    ahead: null,
    behind: null,
    entries: [],
    truncated: false,
  }));
  const api: CodeApi = {
    tree: async (_id, path) => ({ path, entries: [], truncated: false }),
    file: pending,
    search: pending,
    changes,
    diff: pending,
    save: pending,
  };
  return { api, changes };
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

async function mount() {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), CHAT)));
  const fake = fakeViki();
  const code = codeApi();
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        shared_scratch: false,
        chat_only: false,
        active: {
          id: W,
          kind: "code",
          name: "Alpha",
          policy: "ordinary",
          layout: "unknown",
          source: "created",
          aliased: false,
          root_available: true,
        },
      },
    }),
    workspaces: { ...listingFixture([{ ...alpha }]), active_id: W, chat_only: false },
  });
  await act(async () => {
    render(
      <App
        viki={fake.viki}
        rest={fakeRest({ sessions: [sessionRow({ session_id: CHAT, title: "Chat" })] })}
        durable={fakeDurable()}
        organization={organization}
        shell={shell}
        codeApi={code.api}
      />,
    );
    fake.socket.open();
  });
  await settled();
  await settled();
  return { ...fake, ...code };
}

const USAGE = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_creation_tokens: 0,
};

function frame<K extends keyof EventMap>(seq: number, type: K, data: EventMap[K]): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: CHAT,
    seq,
    data,
  } as Envelope;
}

test("an older history page reads the code folder no more; a live reply landing reads it again", async () => {
  const app = await mount();
  expect(app.changes).toHaveBeenCalledTimes(1);

  const more = app.socket.sent.find(
    (item) => item.type === "history.more" && item.session_id === CHAT,
  ) as { generation: string; request_id: string } | undefined;
  if (!more) throw new Error("the chat asked for no history");
  act(() =>
    app.socket.receive({
      v: 2,
      generation: more.generation,
      request_id: more.request_id,
      type: "history.page",
      session_id: CHAT,
      seq: 1,
      data: {
        events: [
          { type: "user.message", data: { text: "an earlier prompt", command: "", at: "" } },
          {
            type: "turn.done",
            data: { status: "success", usage: USAGE, context_percent: null, duration_ms: 1 },
          },
        ],
        next_before_uuid: null,
      },
    }),
  );
  await settled();
  expect(app.changes).toHaveBeenCalledTimes(1);

  // A reply that has only started has written nothing yet; its finish is the cue.
  act(() => app.socket.receive(frame(2, "turn.started", { turn_id: "t1" })));
  await settled();
  expect(app.changes).toHaveBeenCalledTimes(1);
  act(() =>
    app.socket.receive(
      frame(3, "turn.done", {
        status: "success",
        usage: USAGE,
        context_percent: null,
        duration_ms: 10,
      }),
    ),
  );
  await settled();
  expect(app.changes).toHaveBeenCalledTimes(2);
});
