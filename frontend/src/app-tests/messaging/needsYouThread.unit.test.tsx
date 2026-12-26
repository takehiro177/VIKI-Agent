/**
 * P14b: the left list's waiting thread row (state/needsYou.ts, components/LeftRail/LiveNow.tsx)
 * wired through App.tsx's `openNeededThread`: the row opens the thread as a tab in the chat view. Setup
 * copied from app-tests/messaging/botsHarness.tsx's `setup()` and botsIconsAndMemory.unit.test.tsx's
 * "a Bot-thread reply draws its own Bot icon" test (the `durable.submitCommand` auto-reply override), trimmed to only
 * what this test needs: one Bot, one saved team thread, no ordinary chat, no native-request cards.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION } from "../../accept/m3b/fakes";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import { createFakeDecisionLoopApi } from "../../clients/decisionLoop/fake";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { SavedBotThread } from "../../clients/messaging/botThreadGroups";
import {
  blankProfileDocument,
  type ProfileApi,
  type ProfileSummary,
} from "../../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../../clients/profiles/profileLaunchApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const BOT = "00000000-0000-4000-8000-000000000101";
const PROFILE = "00000000-0000-4000-8000-000000000102";
const SESSION = "00000000-0000-4000-8000-000000000103";
const THREAD_ID = "00000000-0000-4000-8000-000000000104";
const STAMP = "2026-10-14T00:00:00.000Z";
const THREAD_TITLE = "Pick the launch order";
const document = blankProfileDocument();
document.identity.name = "Planner";
const bot: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: SESSION,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: { revision: 1, archived: false, identity: document.identity },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};
const prepared: PreparedProfilePreview = {
  launchable: true,
  fields: [],
  blockers: [],
  warnings: [],
  prefs: { mode: "default", effort: "high", model: null },
  session_id: SESSION,
  profile_id: PROFILE,
  profile_revision: 1,
  generation: GENERATION,
  workspace_id: FAKE_WORKSPACE_ID,
  workspace_revision: 1,
  policy: "ordinary",
  policy_revision: 1,
  settings_revision: 0,
  runtime: "claude",
  capability_key: "a".repeat(64),
  draft: { key: SESSION, revision: 0, text: "", saved_at: null, attachments: [] },
  identity: { ...document.identity, profile_revision: 1 },
  started: false,
};
async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}
/** Trimmed to this test's own needs from botsHarness.tsx's `setup()`: one Bot, no profile
 * editing, no routines/usage/learning wiring. */
function setup() {
  const bots = {
    groups: vi.fn().mockResolvedValue({ threads: [] }),
    removeGroup: vi.fn(),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [bot],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn().mockResolvedValue({ bot, chat_status: { state: "prepared", blockers: [] } }),
    create: vi.fn(),
    chat: vi.fn().mockResolvedValue({ bot_id: BOT, state_revision: 1, preview: prepared }),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  } satisfies BotsApi;
  const profiles: ProfileApi = {
    list: vi.fn().mockResolvedValue([
      {
        profile_id: PROFILE,
        revision: 1,
        current_revision: 1,
        state_revision: 1,
        archived: false,
        created_at: STAMP,
        updated_at: STAMP,
        identity: document.identity,
        runtime: document.runtime,
        provenance: document.provenance,
      } satisfies ProfileSummary,
    ]),
    get: vi.fn(),
    create: vi.fn(),
    revise: vi.fn(),
    archive: vi.fn(),
    duplicate: vi.fn(),
    compare: vi.fn(),
  };
  const launch: ProfileLaunchApi = {
    capabilities: vi.fn(),
    models: vi.fn().mockResolvedValue({ models: [] }),
    // The thread's send path always re-prepares the member's session before submitting; every
    // call (first send and the automatic repair alike) gets the same fixed GENERATION so the
    // socket frames below land on a session/generation pair the view actually tracks.
    prepare: vi.fn(async (_profile, _command, sessionId: string) => ({
      ...prepared,
      session_id: sessionId,
      generation: GENERATION,
      draft: { ...prepared.draft, key: sessionId },
    })),
    inspect: vi.fn(),
  };
  const workspace = workspaceFixture({ policy: "ordinary" });
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: workspace.name,
          kind: "vault",
          policy: "ordinary",
          source: "created",
          layout: "unknown",
          aliased: false,
          root_available: true,
        },
        chat_only: false,
        selected_id: FAKE_WORKSPACE_ID,
      },
    }),
    workspaces: {
      ...listingFixture([workspace]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
  const { viki, socket } = fakeViki();
  const durable = fakeDurable();
  // Every submit (the owner's own send, and the automatic repair send after an unrouted reply)
  // auto-completes with one fixed, unroutable reply: no `VIKI_RESULT`/`VIKI_HANDOFF`/`VIKI_DONE`
  // marker, so `routed()` (botThreads.ts) reads false both times and the second miss pauses
  // `noResult` (AC-4's "still none" branch). `seq`/`block` climb across both rounds so the fake
  // socket never repeats a sequence number within the one session. `botThreads.ts`'s own
  // `prepare()` always discards a restored member's saved session id and launches a fresh
  // `crypto.randomUUID()` one (`launch.prepare` above echoes it back): `lastSessionId` is set to
  // whichever one the real send actually used, so `completeTurn` below targets the right session
  // instead of the fixture's `SESSION` constant (which `prepare()` never reuses).
  let seq = 0;
  let block = 0;
  let lastSessionId = "";
  const submit = durable.submitCommand.bind(durable);
  durable.submitCommand = async (input) => {
    const receipt = await submit(input);
    const source = await durable.getSubmission(input.command_id);
    block += 1;
    const blockId = `b${block}`;
    lastSessionId = input.session_id;
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: input.session_id,
      generation: GENERATION,
      request_id: "",
      seq: ++seq,
      data: { text: source.text, command: "", at: STAMP },
    });
    socket.receive({
      v: 2,
      type: "text.delta",
      session_id: input.session_id,
      generation: GENERATION,
      request_id: "",
      seq: ++seq,
      data: { block_id: blockId, text: "On it." },
    });
    return receipt;
  };
  // Tabs need the session-organization client: a thread tab is a tab.
  const organization: SessionMetadataApi = {
    list: async () => [],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
  const props: AppProps = {
    viki,
    rest: fakeRest(),
    durable,
    organization,
    shell,
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    decisionApi: createFakeDecisionLoopApi(),
  };
  const view = render(<App {...props} />);
  act(() => socket.open());
  /** Completes the current turn on whichever session the last submit actually used (round 1:
   * the owner's own send; round 2: the automatic repair, a fresh session of its own) with the
   * one fixed unroutable reply, then settles so botThreads.ts's `send()` can react (round 1 ->
   * starts the repair; round 2 -> pauses `noResult`). */
  async function completeTurn() {
    const sessionId = lastSessionId;
    await act(async () => {
      socket.receive({
        v: 2,
        type: "text.done",
        session_id: sessionId,
        generation: GENERATION,
        request_id: "",
        seq: ++seq,
        data: { block_id: `b${block}`, text: "On it." },
      });
      socket.receive({
        v: 2,
        type: "turn.done",
        session_id: sessionId,
        generation: GENERATION,
        request_id: "",
        seq: ++seq,
        data: {
          status: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
          },
          context_percent: null,
          duration_ms: 1,
        },
      });
    });
    await settled();
  }
  return { bots, shell, viki, socket, durable, completeTurn, ...view };
}
const sidebar = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));

test("a paused noResult thread's Needs you row opens its tab in the chat view, sending no chat open", async () => {
  const app = setup();
  const saved: SavedBotThread = {
    thread_id: THREAD_ID,
    workspace_id: FAKE_WORKSPACE_ID,
    revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    state: {
      // botThreads.ts's send() names an empty, message-less thread from its own first message,
      // overwriting whatever a restore carried: this saved title never shows, so it is left
      // blank rather than left to look (wrongly) like the one the test asserts on below.
      title: "",
      phase: "paused",
      members: [{ key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: SESSION, enabled: true }],
      messages: [],
    },
  };
  app.bots.groups.mockResolvedValue({ threads: [saved] });
  await settled();

  // Open the thread from its row in the Bots section, then drive it to `noResult` from its own
  // tab: send once, complete it unrouted (starts the automatic repair), complete the repair
  // unrouted too (AC-4's second miss).
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /# New thread/ })));
  await settled();
  const tab = () => globalThis.document.getElementById("session-tab-b1");
  expect(tab()).not.toBeNull();
  // The thread has no earlier message, so send() takes its title from this one (botThreads.ts):
  // sending the title's own text keeps every assertion below pinned to one string.
  fireEvent.change(screen.getByRole("textbox", { name: "Message the thread" }), {
    target: { value: THREAD_TITLE },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send to team" })));
  await settled();
  await app.completeTurn(); // round 1: unrouted -> starts the repair
  await app.completeTurn(); // round 2 (the repair): still unrouted -> pauses noResult
  const paused =
    "Paused: the Bot ended its turn twice without a result. Read its reply, then send a message to go on.";
  expect(globalThis.document.querySelector(".bot-thread-notice")?.textContent).toBe(paused);
  // The thread waits for its owner: it is a row in Live now, and its tab and its Bots-section row
  // carry the same mark.
  const live = globalThis.document.querySelector('[data-kind="thread"]');
  expect(live?.closest("[data-group]")?.getAttribute("data-group")).toBe("needs");
  expect(live?.querySelector(".live-now-title")?.textContent).toBe(`# ${THREAD_TITLE}`);
  expect(live?.querySelector(".live-now-line")?.textContent).toBe(paused);
  expect(
    tab()
      ?.closest(".session-tab")
      ?.querySelector(".session-tab-label + .session-tab-mark .state-mark")
      ?.getAttribute("data-state"),
  ).toBe("needs");
  expect(
    sidebar()
      .getAllByRole("button", { name: new RegExp(`# ${THREAD_TITLE}`) })
      .find((row) => !row.closest(".live-now"))
      ?.querySelector(".state-mark")
      ?.getAttribute("data-state"),
  ).toBe("needs");

  const closeTab = async () => {
    await act(async () =>
      fireEvent.click(
        tab()?.closest(".session-tab")?.querySelector(".session-tab-close") as Element,
      ),
    );
    await settled();
    expect(tab()).toBeNull();
  };
  // Close the tab: the waiting row in the left list is what opens it again.
  await closeTab();
  const row = globalThis.document.querySelector(
    '[data-group="needs"] .live-now-row[data-kind="thread"] button',
  ) as HTMLElement;
  expect(row.textContent).toContain(`# ${THREAD_TITLE}`);

  await act(async () => fireEvent.click(row));
  await settled();
  expect(tab()).not.toBeNull();
  expect(tab()?.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("region", { name: `# ${THREAD_TITLE}` })).toBeTruthy();
  // So does its button on the Decision page.
  await closeTab();
  for (const name of ["Decide", "Open thread"]) {
    await act(async () => fireEvent.click(screen.getByRole("button", { name })));
    await settled();
  }
  expect(tab()?.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("region", { name: `# ${THREAD_TITLE}` })).toBeTruthy();
  // Neither the tab id nor the thread's id was opened as a chat.
  const opened = app.socket.sent
    .filter((frame) => frame.type === "session.open")
    .map((frame) => frame.session_id);
  expect(opened).not.toContain("b1");
  expect(opened).not.toContain(THREAD_ID);
});
