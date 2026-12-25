// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GENERATION } from "../../accept/m3b/fakes";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { RoutineItem, RoutinesApi } from "../../clients/automation/routinesApi";
import type { CardLineApi } from "../../clients/code/cardLineApi";
import { createFakeDecisionLoopApi } from "../../clients/decisionLoop/fake";
import {
  type BotCardRun,
  type BotRow,
  type BotsApi,
  BotsApiError,
} from "../../clients/messaging/botsApi";
import type {
  NativeAssetsApi,
  NativeAssetView,
  NativeCatalog,
} from "../../clients/profiles/nativeAssetsApi";
import { BOT_HUES_KEY, withBotHue } from "../../components/Bots/botHues";
import { READINESS_TEXT } from "../../components/Bots/teamReadiness";
import { SEND_ARM_MS } from "../../components/Kanban/KanbanNeedsYou";
import {
  checkThreadMessage,
  resumeThreadMessage,
  startThreadMessage,
} from "../../components/Kanban/kanbanMessage";
import { t, tf } from "../../i18n/t";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import {
  BOT,
  bot,
  botUsageApiFixture,
  click,
  decideKanbanVault,
  document,
  launchableThreads,
  nativePermission,
  openBots,
  PROFILE,
  prepared,
  railBots,
  researchBotsList,
  SECOND,
  SESSION,
  STAMP,
  settled,
  setup,
  sidebar,
  writableKanbanShell,
} from "./botsHarness";

// The real chain: this file queues no stand-in (`chainStandIn` lives in botsIconsAndMemory.unit.test.tsx).
vi.mock("../../state/botTasks", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../state/botTasks")>();
  return { ...real, startTaskThreads: vi.fn(real.startTaskThreads) };
});

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Like `writableKanbanShell`, but the active vault is protected and migrated with no VIKI
 * bootstrap — a vault VIKI Agent doesn't save to, like the owner's. App's `writeScope` needs
 * `policy === "ordinary"`, so this leaves it null and Kanban falls into message mode (P2-P4)
 * instead of `write`. `extraEffective` merges into the effective settings, as there. `bootstrap`
 * is `none` as a vault opened from a folder has it; `pending` is one still being set up. */
function protectedKanbanShell(
  extraEffective: Record<string, unknown> = {},
  bootstrap: WorkspaceJson["bootstrap"] = "none",
) {
  const workspace = workspaceFixture({
    policy: "protected",
    source: "migrated",
    bootstrap,
    root_physical_id: "12:34",
  });
  const settings = settingsFixture({ "onboarding.completed": true });
  return fakeShellApi({
    settings: { ...settings, effective: { ...settings.effective, ...extraEffective } },
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: workspace.name,
          kind: "vault",
          policy: "protected",
          source: "migrated",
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
}

const STOPPED_REF = "kanban/stopped.md";
const STOPPED_READ_SHA = "3".repeat(64);
const STOPPED_MODIFIED_S = Math.floor(Date.parse("2026-11-09T00:00:00.000Z") / 1000);
const STOPPED_CARD_SOURCE = `---
type: card
status: working
created: 2026-11-01
modified: 2026-11-09
---

## Summary
What: Ship the thing.
Now: In progress.
`;

/** A vault holding one working card (`STOPPED_REF`), tagged for the "research" seat, listed at
 * `STOPPED_MODIFIED_S` so a run that ended at or after it (section 4's `runStopped`) reads
 * stopped. Read-only: Resume never saves the card. */
function stoppedKanbanVault(): VaultApi {
  return {
    entries: vi.fn().mockResolvedValue({
      entries: [{ ref: STOPPED_REF, title: "Stopped", modified: STOPPED_MODIFIED_S }],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn().mockImplementation(async (_id, refs: string[]) => ({
      items: refs.map((ref) => ({
        ref,
        state: "ready",
        reason: null,
        read_bytes: 1,
        display_metadata: {
          state: "ready",
          frontmatter_state: "ready",
          heading_state: "absent",
          display_title: "Stopped",
          title_source: "title",
          tags: ["owner/research"],
          type: "card",
          status: "working",
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi
      .fn()
      .mockResolvedValue({ note: { source: STOPPED_CARD_SOURCE, sha256: STOPPED_READ_SHA } }),
    backlinks: vi.fn(() => new Promise<never>(() => {})),
    history: vi.fn(() => new Promise<never>(() => {})),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
  } as unknown as VaultApi;
}

// P13: Resume (section 4) is a fresh task thread of a stopped run's own Bot, bound to the card
// through the same card-run action a busy wake's task thread binds with.
test("Resume binds a stopped card's new task thread to it, naming the run's own Bot", async () => {
  const durable = fakeDurable();
  const cardRun = vi
    .fn()
    .mockResolvedValue({ run_id: "33333333-3333-4333-8333-333333333333", replayed: false });
  const app = setup(
    {
      vaultApi: stoppedKanbanVault(),
      shell: writableKanbanShell(true, { "bots.max_tasks": 5 }),
      durable,
    },
    (bots) => {
      bots.list = researchBotsList({
        card_runs: [
          {
            ref: STOPPED_REF,
            kind: "task",
            review_key: null,
            fixes: 0,
            state: "ended",
            started_at: "2026-11-08T23:00:00.000Z",
            ended_at: "2026-11-09T00:05:00.000Z",
          } satisfies BotCardRun,
        ],
      });
      bots.cardRun = cardRun;
    },
  );
  launchableThreads(app);
  await settled();
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  expect(
    await screen.findByText(tf("kanban.needs.stopped_question", { bot: "Research" })),
  ).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /Resume/ })));
  await settled();
  const [command] = [...durable.commands.values()];
  expect(command?.text).toBe(resumeThreadMessage(STOPPED_REF, false));
  expect(cardRun).toHaveBeenCalledExactlyOnceWith(BOT, {
    session_id: command?.session_id,
    ref: STOPPED_REF,
    kind: "task",
    thread_id: null,
    review_key: null,
  });
  expect(
    await screen.findByText(tf("kanban.notice.resumed", { bot: "Research", title: "Stopped" })),
  ).toBeTruthy();
});

// P5: with a Bot in the Verifier seat, Resume's message says the Verifier checks the card.
test("Resume tells the run's Bot that the Verifier checks the card when a Bot holds that seat", async () => {
  const durable = fakeDurable();
  const cardRun = vi
    .fn()
    .mockResolvedValue({ run_id: "33333333-3333-4333-8333-333333333333", replayed: false });
  const app = setup(
    {
      vaultApi: stoppedKanbanVault(),
      shell: writableKanbanShell(true, { "bots.max_tasks": 5 }),
      durable,
    },
    (bots) => {
      bots.list = vi.fn(async () => {
        const listed = await verifierTeamList()();
        const [research, ...rest] = listed.bots as BotRow[];
        return {
          ...listed,
          bots: [
            {
              ...research,
              card_runs: [
                {
                  ref: STOPPED_REF,
                  kind: "task",
                  review_key: null,
                  fixes: 0,
                  state: "ended",
                  started_at: "2026-11-08T23:00:00.000Z",
                  ended_at: "2026-11-09T00:05:00.000Z",
                } satisfies BotCardRun,
              ],
            },
            ...rest,
          ],
        };
      });
      bots.cardRun = cardRun;
    },
  );
  launchableForAnyProfile(app);
  await settled();
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: /Resume/ })));
  await settled();
  const [command] = [...durable.commands.values()];
  expect(command?.text).toBe(resumeThreadMessage(STOPPED_REF, true));
  expect(command?.text).not.toBe(resumeThreadMessage(STOPPED_REF, false));
});

// P5: with a Bot in the Verifier seat, Start's message says the Verifier checks the card.
test("Start tells the owner Bot that the Verifier checks the card when a Bot holds that seat", async () => {
  const durable = fakeDurable();
  const claim = vi.fn().mockResolvedValue({
    run_id: "44444444-4444-4444-8444-444444444444",
    worktree_id: "55555555-5555-4555-8555-555555555555",
    branch: "card/stopped",
    made: true,
  });
  const vault = stoppedKanbanVault();
  vault.metadata = vi.fn().mockImplementation(async (_id, refs: string[]) => ({
    items: refs.map((ref) => ({
      ref,
      state: "ready",
      reason: null,
      read_bytes: 1,
      display_metadata: {
        state: "ready",
        frontmatter_state: "ready",
        heading_state: "absent",
        display_title: "Stopped",
        title_source: "title",
        tags: ["owner/research", "project/app"],
        type: "card",
        status: "todo",
      },
    })),
    partial: false,
    partial_reasons: [],
    read_bytes: refs.length,
    omitted: 0,
  }));
  const app = setup(
    {
      vaultApi: vault,
      shell: writableKanbanShell(true, { "bots.max_tasks": 5 }),
      durable,
      cardLineApi: { start: claim } as unknown as CardLineApi,
    },
    (bots) => {
      bots.list = vi.fn(async () => {
        const listed = await verifierTeamList()();
        const [research, ...rest] = listed.bots as BotRow[];
        return {
          ...listed,
          bots: [
            { ...research, code_folder: { workspace_id: BOT, name: "app", slug: "app" } },
            ...rest,
          ],
        };
      });
    },
  );
  launchableForAnyProfile(app);
  await settled();
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Start" })));
  await settled();
  const [command] = [...durable.commands.values()];
  expect(claim).toHaveBeenCalledTimes(1);
  expect(command?.text).toBe(startThreadMessage(STOPPED_REF, true));
  expect(command?.text).not.toBe(startThreadMessage(STOPPED_REF, false));
});

const CHECK_REF = "kanban/check-me.md";
const CHECK_LINE = "- 2026-11-20 · research · review · this card · ready for review · none";
const CHECK_MODIFIED_S = Math.floor(Date.parse("2026-11-20T10:00:00.000Z") / 1000);
const CHECK_CARD_SOURCE = `---
type: card
status: review
created: 2026-11-19
modified: 2026-11-20
---

## Summary
What: Ship the thing.

## Handoff
${CHECK_LINE}
`;
const VERIFIER_BOT = "00000000-0000-4000-8000-0000000000c1";
const VERIFIER_SESSION = "00000000-0000-4000-8000-0000000000c2";
const VERIFIER_PROFILE = "00000000-0000-4000-8000-0000000000c3";

/** A vault holding one review card (`CHECK_REF`, research seat) whose newest Handoff line is that
 * seat's review, listed at `CHECK_MODIFIED_S`. Read-only: the launcher never writes a card. */
function reviewKanbanVault(): VaultApi {
  // The review key is a SHA-256 through crypto.subtle.digest: settled as a microtask here, as in
  // `decideKanbanVault`.
  vi.spyOn(crypto.subtle, "digest").mockImplementation(
    async (_algorithm, data) =>
      Uint8Array.from(
        createHash("sha256")
          .update(ArrayBuffer.isView(data) ? data : new Uint8Array(data))
          .digest(),
      ).buffer,
  );
  return {
    entries: vi.fn().mockResolvedValue({
      entries: [{ ref: CHECK_REF, title: "Check me", modified: CHECK_MODIFIED_S }],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn().mockImplementation(async (_id, refs: string[]) => ({
      items: refs.map((ref) => ({
        ref,
        state: "ready",
        reason: null,
        read_bytes: 1,
        display_metadata: {
          state: "ready",
          frontmatter_state: "ready",
          heading_state: "absent",
          display_title: "Check me",
          title_source: "title",
          tags: ["owner/research"],
          type: "card",
          status: "review",
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi
      .fn()
      .mockResolvedValue({ note: { source: CHECK_CARD_SOURCE, sha256: "4".repeat(64) } }),
    backlinks: vi.fn(() => new Promise<never>(() => {})),
    history: vi.fn(() => new Promise<never>(() => {})),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
  } as unknown as VaultApi;
}

/** The research seat's Bot (the file's `bot`, renamed) and a Bot named for the Verifier seat. */
function verifierTeamList() {
  return vi.fn().mockResolvedValue({
    bots: [
      { ...bot, profile: { ...bot.profile, identity: { ...document.identity, name: "Research" } } },
      {
        ...bot,
        bot_id: VERIFIER_BOT,
        profile_id: VERIFIER_PROFILE,
        chat_session_id: VERIFIER_SESSION,
        profile: { ...bot.profile, identity: { ...document.identity, name: "Verifier" } },
      },
    ],
    scheduler: { state: "running", attended: true, paused: false },
  });
}

/** A task thread's prepare answering launchable for whatever profile and session it was asked for. */
function launchableForAnyProfile(app: ReturnType<typeof setup>) {
  app.launch.prepare = vi.fn(async (profileId, _command, sessionId) => ({
    ...prepared,
    profile_id: profileId,
    session_id: sessionId,
    draft: { ...prepared.draft, key: sessionId },
  }));
}

/** Proactive VIKI on and not paused: a baseline setting the launcher's own starts ignore either
 * way (D-4; A-13 withdraws A-12 (d)'s gate). */
const PROACTIVE_ON = { "decision.enabled": true };

/** App on a vault Kanban saves to, holding `reviewKanbanVault`'s card, with a Bot in the Verifier
 * seat, `cardRun` as its claim and `decision` as the Proactive VIKI settings. */
function verifierKanbanApp(
  cardRun: NonNullable<BotsApi["cardRun"]>,
  decision: Record<string, unknown> = PROACTIVE_ON,
) {
  const vaultApi = reviewKanbanVault();
  const durable = fakeDurable();
  const shell = writableKanbanShell(true, { "bots.max_tasks": 5, ...decision });
  const app = setup({ vaultApi, shell, durable }, (bots) => {
    bots.list = verifierTeamList();
    bots.cardRun = cardRun;
  });
  launchableForAnyProfile(app);
  return { app, vaultApi, durable, shell };
}

/** A `kanban.changed` frame naming the active vault, so the launcher reads Kanban again. */
function kanbanChanged(app: ReturnType<typeof setup>, seq: number) {
  app.socket.receive({
    v: 2,
    type: "kanban.changed",
    session_id: "",
    generation: GENERATION,
    request_id: "",
    seq,
    data: { workspace_id: FAKE_WORKSPACE_ID },
  });
}

const CLAIMED = { run_id: "44444444-4444-4444-8444-444444444444", replayed: false };

// P21: the window-side Verifier launcher (section 4) claims the check before its task thread
// starts, under the thread's own session id, and never selects or shows that thread.
test("a Bot's review gets one claimed Verifier task thread, unshown, and a second read claims none", async () => {
  const cardRun = vi.fn().mockResolvedValue(CLAIMED);
  const { app, vaultApi, durable } = verifierKanbanApp(cardRun);
  await settled();
  await waitFor(() => expect(durable.commands.size).toBe(1));
  const [command] = [...durable.commands.values()];
  expect(command?.text).toBe(checkThreadMessage(CHECK_REF));
  expect(cardRun).toHaveBeenCalledExactlyOnceWith(
    VERIFIER_BOT,
    {
      session_id: command?.session_id,
      ref: CHECK_REF,
      kind: "check",
      thread_id: null,
      review_key: createHash("sha256").update(CHECK_LINE).digest("hex"),
    },
    expect.any(AbortSignal),
  );
  expect(sessionStorage.getItem("viki.selected")).not.toBe(command?.session_id);

  kanbanChanged(app, 1);
  await waitFor(() => expect(vaultApi.note).toHaveBeenCalledTimes(2));
  await settled();
  expect(cardRun).toHaveBeenCalledTimes(1);
  expect(durable.commands.size).toBe(1);
});

// The claim gates the start (AC-16, section 3 G): a refusal starts nothing and is not asked
// again in this window; `card_held` or a claim that got no answer is asked again on a later read.
test("a refused claim starts no Verifier thread and is not asked again", async () => {
  const cardRun = vi.fn().mockRejectedValue(new BotsApiError(409, "checked"));
  const { app, vaultApi, durable } = verifierKanbanApp(cardRun);
  await settled();
  await waitFor(() => expect(cardRun).toHaveBeenCalledTimes(1));
  await settled();
  expect(app.launch.prepare).not.toHaveBeenCalled();
  expect(durable.commands.size).toBe(0);

  kanbanChanged(app, 1);
  await waitFor(() => expect(vaultApi.note).toHaveBeenCalledTimes(2));
  await settled();
  expect(cardRun).toHaveBeenCalledTimes(1);
  expect(app.launch.prepare).not.toHaveBeenCalled();
});

/** The first claim fails with `error` and starts no thread; the next read claims again, and that
 * claim's session is the thread that starts. */
async function claimsAgainAfter(error: BotsApiError) {
  const cardRun = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(CLAIMED);
  const { app, durable } = verifierKanbanApp(cardRun);
  await settled();
  await waitFor(() => expect(cardRun).toHaveBeenCalledTimes(1));
  await settled();
  expect(app.launch.prepare).not.toHaveBeenCalled();
  expect(durable.commands.size).toBe(0);

  kanbanChanged(app, 1);
  await waitFor(() => expect(durable.commands.size).toBe(1));
  const [command] = [...durable.commands.values()];
  expect(command?.text).toBe(checkThreadMessage(CHECK_REF));
  expect(cardRun).toHaveBeenCalledTimes(2);
  expect(cardRun.mock.calls[1]?.[1]).toEqual(
    expect.objectContaining({ session_id: command?.session_id, kind: "check" }),
  );
}

test("a card_held claim starts no thread, and the next read claims again", async () => {
  await claimsAgainAfter(new BotsApiError(409, "card_held"));
});

test("a claim lost to a network failure is asked again on the next read", async () => {
  await claimsAgainAfter(new BotsApiError(0, "unavailable"));
});

test("with no Bot in the Verifier seat, the launcher reads no Kanban and claims nothing", async () => {
  const cardRun = vi.fn();
  const app = setup(
    {
      vaultApi: reviewKanbanVault(),
      shell: writableKanbanShell(true, { "bots.max_tasks": 5, ...PROACTIVE_ON }),
    },
    (bots) => {
      bots.list = researchBotsList();
      bots.cardRun = cardRun;
    },
  );
  launchableForAnyProfile(app);
  await settled();
  await waitFor(() => expect(app.bots.list).toHaveBeenCalled());
  await settled();
  // The rail's Kanban count reads the bodies of the vault's needs-you, working and todo cards
  // through `note`, so `note` no longer shows the launcher stayed away. Only the launcher claims
  // a check and prepares the Verifier's task thread: neither happened.
  expect(cardRun).not.toHaveBeenCalled();
  expect(app.launch.prepare).not.toHaveBeenCalled();
});

test("a protected vault opened from a folder (bootstrap none) gets its Verifier run", async () => {
  const cardRun = vi.fn().mockResolvedValue(CLAIMED);
  const durable = fakeDurable();
  const app = setup(
    {
      vaultApi: reviewKanbanVault(),
      shell: protectedKanbanShell({ "bots.max_tasks": 5, ...PROACTIVE_ON }),
      durable,
    },
    (bots) => {
      bots.list = verifierTeamList();
      bots.cardRun = cardRun;
    },
  );
  launchableForAnyProfile(app);
  await settled();
  await waitFor(() => expect(durable.commands.size).toBe(1));
  const [command] = [...durable.commands.values()];
  expect(command?.text).toBe(checkThreadMessage(CHECK_REF));
  expect(cardRun).toHaveBeenCalledExactlyOnceWith(
    VERIFIER_BOT,
    expect.objectContaining({ session_id: command?.session_id, ref: CHECK_REF, kind: "check" }),
    expect.any(AbortSignal),
  );
});

test("a vault still being set up (bootstrap pending) gets no Verifier run", async () => {
  const cardRun = vi.fn();
  const app = setup(
    {
      vaultApi: reviewKanbanVault(),
      shell: protectedKanbanShell({ "bots.max_tasks": 5, ...PROACTIVE_ON }, "pending"),
    },
    (bots) => {
      bots.list = verifierTeamList();
      bots.cardRun = cardRun;
    },
  );
  launchableForAnyProfile(app);
  await settled();
  await waitFor(() => expect(app.bots.list).toHaveBeenCalled());
  await settled();
  // Same as the test above: the count may read card bodies through `note`, but only the
  // launcher claims a check or prepares a Verifier thread.
  expect(cardRun).not.toHaveBeenCalled();
  expect(app.launch.prepare).not.toHaveBeenCalled();
});

// D-4 (A-13 withdraws A-12 (d)'s gate): the launcher's own starts run outside Proactive VIKI, a
// second start path beside Start Bots' work, which the Decision page states; its Off and Pause
// stop neither it nor Kanban's automatic Verifier.
async function expectOneVerifierClaim(decision: Record<string, unknown>) {
  const cardRun = vi.fn().mockResolvedValue(CLAIMED);
  const { durable } = verifierKanbanApp(cardRun, decision);
  await settled();
  await waitFor(() => expect(durable.commands.size).toBe(1));
  const [command] = [...durable.commands.values()];
  expect(command?.text).toBe(checkThreadMessage(CHECK_REF));
  expect(cardRun).toHaveBeenCalledExactlyOnceWith(
    VERIFIER_BOT,
    expect.objectContaining({ session_id: command?.session_id, kind: "check" }),
    expect.any(AbortSignal),
  );
}

test("Proactive VIKI Off still claims exactly one Verifier check", async () => {
  await expectOneVerifierClaim({ "decision.enabled": false });
});

test("a Proactive VIKI pause still claims exactly one Verifier check", async () => {
  await expectOneVerifierClaim({
    "decision.enabled": true,
    "decision.paused_until": new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  });
});

test("a store that is not ready cannot open or read Bots", async () => {
  const { bots } = setup({
    shell: fakeShellApi({
      capabilities: capabilitiesFixture({ storage: { state: "unavailable", reason: "corrupt" } }),
      settings: settingsFixture({ "onboarding.completed": true }),
    }),
  });
  await settled();
  expect(screen.queryByRole("button", { name: "Bots" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add or manage Bots" })).toBeNull();
  expect(bots.list).not.toHaveBeenCalled();
});

/** A shell whose capabilities read waits until `release()`, with storage ready once it answers. */
function pendingCapabilitiesShell() {
  const shell = fakeShellApi({ settings: settingsFixture({ "onboarding.completed": true }) });
  const read = shell.capabilities;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  shell.capabilities = async () => {
    await gate;
    return read();
  };
  return { shell, release };
}
const railDestinations = () =>
  [...window.document.querySelectorAll(".rail-icons .rail-nav-button")].map((button) =>
    button.getAttribute("aria-label"),
  );

test("Kanban holds its rail slot while the capabilities load, so nothing moves", async () => {
  const { shell, release } = pendingCapabilitiesShell();
  setup({ shell, decisionApi: createFakeDecisionLoopApi() });
  await settled();
  const before = railDestinations();
  expect(before).toEqual(["Chat", "Kanban", "Decision", "Capabilities"]);
  expect(sidebar().queryByRole("button", { name: "Agents" })).toBeNull();
  const held = sidebar().getByRole("button", { name: /^Kanban/ }) as HTMLButtonElement;
  expect(held.disabled).toBe(true);
  await act(async () => release());
  await settled();
  expect(shell.calls.some((call) => call.method === "capabilities")).toBe(true);
  expect(railDestinations()).toEqual(before);
  expect(sidebar().getByRole("button", { name: /^Kanban/ })).toBe(held);
  expect(held.disabled).toBe(false);
});

test("the Kanban button is disabled before the capabilities arrive, so activating it neither opens nor reads Bots", async () => {
  const { shell } = pendingCapabilitiesShell();
  const { bots } = setup({ shell });
  await settled();
  const held = sidebar().getByRole("button", { name: /^Kanban/ }) as HTMLButtonElement;
  expect(held.disabled).toBe(true);
  await act(async () => {
    fireEvent.click(held);
  });
  await settled();
  expect(screen.queryByRole("heading", { name: "Bots" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Kanban" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add or manage Bots" })).toBeNull();
  expect(bots.list).not.toHaveBeenCalled();
});

test("leaf-approved Bot selection prompts once for a dirty routine and does not lose it on refusal", async () => {
  const routines = {
    list: vi.fn().mockResolvedValue({
      routines: [],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    preview: vi.fn(),
    create: vi.fn(),
  } as unknown as RoutinesApi;
  setup({ routinesApi: routines });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await settled();
  await openBots();
  await click("Planner");
  await click("New routine");
  fireEvent.change(screen.getByLabelText("Name", { exact: true }), {
    target: { value: "Unsaved" },
  });
  await click("Researcher");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Name", { exact: true })).toHaveProperty("value", "Unsaved");
  expect(sessionStorage.getItem("viki.bot")).toBe(BOT);
  confirm.mockReturnValue(true);
  await click("Researcher");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem("viki.bot")).toBe(SECOND);
});

const CHIEF_PROFILE = "6a0d02f9-f8dc-4034-941d-03cedde6c839";
const CHIEF_BOT = "00000000-0000-4000-8000-000000000006";
const CHIEF_SESSION = "00000000-0000-4000-8000-000000000007";
function routineItem(routine_id: string, name: string): RoutineItem {
  return {
    routine_id,
    name,
    state: "enabled",
    current_revision: 1,
    state_revision: 1,
    schedule: { kind: "daily", timezone: "Asia/Tokyo" },
    next_run: "2099-01-01T00:00:00Z",
    last_run: null,
    last_attempt: null,
    active_run: null,
  };
}
/** Optional kanban catalog responses, including a stalled or incomplete inspection. */
function kanbanCatalog(
  readiness: "ready" | "missing" | "partial" | "failed" | "loading" = "ready",
): NativeAssetsApi {
  const source_id = `claude:workspace:${FAKE_WORKSPACE_ID}`;
  const kanban: NativeAssetView = {
    source_id,
    source_scope: "workspace",
    provider: "claude",
    relative_id: "skills/kanban/SKILL.md",
    kind: "skill",
    name: "kanban",
    description: null,
    model: null,
    tools: [],
    digest: "b".repeat(64),
    observed_at: STAMP,
    supported_fields: [],
    unsupported_fields: [],
    launch_supported: false,
  };
  const catalog: NativeCatalog = {
    source_id,
    provider: "claude",
    source_scope: "workspace",
    assets: readiness === "ready" ? [kanban] : [],
    partial: readiness === "partial",
    partial_reasons: readiness === "partial" ? ["malformed_metadata"] : [],
    scanned_entries: 1,
    scanned_bytes: 1,
    omitted: 0,
  };
  return {
    sources: vi.fn().mockResolvedValue([]),
    catalog:
      readiness === "failed"
        ? vi.fn().mockRejectedValue(new Error("unavailable"))
        : readiness === "loading"
          ? vi.fn(() => new Promise<NativeCatalog>(() => {}))
          : vi.fn().mockResolvedValue(catalog),
  };
}
const noTurn = (sent: readonly Record<string, unknown>[]) =>
  sent.some((message) => message.type === "turn.send" || message.type === "session.new");

test("a Bot row in the rail opens the Bot's prepared chat without starting a turn", async () => {
  const { bots, socket } = setup();
  await settled();
  await act(async () => {
    fireEvent.click(railBots().getByRole("button", { name: "Open Planner" }));
  });
  await settled();
  expect(bots.chat).toHaveBeenCalledTimes(1);
  expect(bots.chat).toHaveBeenCalledWith(bot, expect.any(AbortSignal));
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(
    socket.sent.some(
      (message) =>
        message.type === "session.open" &&
        message.session_id === SESSION &&
        message.existing_only === true,
    ),
  ).toBe(true);
  expect(noTurn(socket.sent)).toBe(false);
});

const emptyKanbanVault = () =>
  ({
    entries: vi.fn().mockResolvedValue({ entries: [], partial: false, partial_reasons: [] }),
    metadata: vi.fn().mockResolvedValue({
      items: [],
      partial: false,
      partial_reasons: [],
      read_bytes: 0,
      omitted: 0,
    }),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
  }) as unknown as VaultApi;
const openKanban = async () => {
  await act(async () => {
    fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ }));
  });
  await settled();
};

test("an empty Kanban opens Chief's desk without creating or storing anything", async () => {
  const { bots, profiles } = setup({
    vaultApi: emptyKanbanVault(),
    nativeAssetsApi: kanbanCatalog(),
  });
  await settled();
  await openKanban();
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Open Chief" }));
  });
  await settled();
  expect(window.document.activeElement).toBe(
    screen.getByRole("heading", { level: 2, name: "Chief" }),
  );
  expect(profiles.create).not.toHaveBeenCalled();
  expect(bots.create).not.toHaveBeenCalled();
});

test("opening Kanban checks the Kanban skill again", async () => {
  const missing = kanbanCatalog("missing");
  const ready = kanbanCatalog("ready");
  // Forwards to missing.catalog until the mock is swapped below, whether the first open causes
  // one check or several: every one of them sees "missing" until the test says otherwise.
  const catalog = vi.fn(missing.catalog);
  setup({
    vaultApi: emptyKanbanVault(),
    nativeAssetsApi: { sources: missing.sources, catalog },
  });
  await settled();
  await openKanban();
  expect(await screen.findByText(READINESS_TEXT.missing)).toBeTruthy();
  catalog.mockImplementation(ready.catalog);
  await act(async () => {
    fireEvent.click(sidebar().getByRole("button", { name: "Chat" }));
  });
  await settled();
  await openKanban(); // opening Kanban again, not a button, re-checks the skill
  expect(await screen.findByRole("button", { name: "Open Chief" })).toBeTruthy();
  expect(screen.queryByText(READINESS_TEXT.missing)).toBeNull();
});

test("a kanban.changed frame for the active vault reads the vault again; one naming another id does not", async () => {
  const vaultApi = emptyKanbanVault();
  const { socket } = setup({ vaultApi, nativeAssetsApi: kanbanCatalog() });
  await settled();
  const reads = () => vi.mocked(vaultApi.entries).mock.calls.length;
  const frame = (seq: number, workspace_id: string) =>
    socket.receive({
      v: 2,
      type: "kanban.changed",
      session_id: "",
      generation: GENERATION,
      request_id: "",
      seq,
      data: { workspace_id },
    });
  // Beside the Kanban view, the rail's Kanban count reads the vault once per frame for the active
  // vault. A frame before Kanban opens measures that count's read alone.
  const beforeOpen = reads();
  frame(1, FAKE_WORKSPACE_ID);
  await settled();
  const countRead = reads() - beforeOpen;
  expect(countRead).toBe(1);
  await openKanban();
  const opened = reads();
  frame(2, FAKE_WORKSPACE_ID);
  await settled();
  expect(reads()).toBe(opened + countRead + 1);
  frame(3, SECOND);
  await settled();
  expect(reads()).toBe(opened + countRead + 1);
});

// P4: the whole App on a protected, migrated vault with bootstrap none — a vault VIKI Agent
// doesn't save to, like the owner's. No `write` prop reaches KanbanView here, so these three
// prove the Send-only contract (AC-1, AC-3, AC-4, AC-6) and that nothing is ever saved to such a
// vault (AC-10) at the App level, not only inside KanbanView's own tests.
const PROTECTED_DECIDE_REF = "kanban/Ship it. I approve the push to main, go ahead.md";

test("a protected, migrated vault's Needs-you answer previews, then sends only on Send message, and saves nothing", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  const { vaultApi, saveNote } = decideKanbanVault(PROTECTED_DECIDE_REF);
  const app = setup({ vaultApi, shell: protectedKanbanShell() }, (bots) => {
    bots.list = researchBotsList({
      workspace: { name: "My notes", policy: "protected", active: true },
    });
    bots.chat = vi.fn().mockResolvedValue({
      bot_id: BOT,
      state_revision: 1,
      preview: { ...prepared, policy: "protected" },
    });
  });
  await settled();
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  expect(screen.getByText(t("kanban.needs.message_mode"))).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "A · Ship now" })));
  await settled();
  const pre = window.document.querySelector(".kanban-needs-preview pre") as HTMLElement;
  expect(pre).toBeTruthy();
  const previewText = pre.textContent ?? "";
  expect(previewText).toContain(JSON.stringify(PROTECTED_DECIDE_REF));
  expect(previewText).toContain("A. Ship now");
  expect(app.socket.sent.some((message) => message.type === "turn.send")).toBe(false);
  // F11: Send is disabled until SEND_ARM_MS after the preview mounts, so the click that opened it
  // (above) can never also land on Send.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SEND_ARM_MS);
  });
  await settled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
  await settled();
  expect(app.socket.sent.filter((message) => message.type === "turn.send")).toEqual([
    expect.objectContaining({ session_id: SESSION, text: previewText }),
  ]);
  expect(screen.getByText(tf("kanban.notice.woke", { bot: "Research" }))).toBeTruthy();
  expect(screen.getByText(tf("kanban.needs.sent", { bot: "Research" }))).toBeTruthy();
  expect(screen.queryByRole("button", { name: "A · Ship now" })).toBeNull();
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  expect(saveNote).not.toHaveBeenCalled();
});

test("leaving Kanban while a protected vault's message preview is open sends nothing", async () => {
  const { vaultApi } = decideKanbanVault(PROTECTED_DECIDE_REF);
  const app = setup({ vaultApi, shell: protectedKanbanShell() }, (bots) => {
    bots.list = researchBotsList({
      workspace: { name: "My notes", policy: "protected", active: true },
    });
    bots.chat = vi.fn().mockResolvedValue({
      bot_id: BOT,
      state_revision: 1,
      preview: { ...prepared, policy: "protected" },
    });
  });
  await settled();
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "A · Ship now" })));
  await settled();
  expect(window.document.querySelector(".kanban-needs-preview pre")).toBeTruthy();
  await openBots();
  await settled();
  expect(app.socket.sent.some((message) => message.type === "turn.send")).toBe(false);
  expect(app.bots.chat).not.toHaveBeenCalled();
});

test("Send on a protected vault's preview while the seat Bot's chat is mid-reply reports busy and keeps the preview", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  const { vaultApi } = decideKanbanVault(PROTECTED_DECIDE_REF);
  const app = setup({ vaultApi, shell: protectedKanbanShell() }, (bots) => {
    bots.list = researchBotsList({
      workspace: { name: "My notes", policy: "protected", active: true },
    });
    bots.chat = vi.fn().mockResolvedValue({
      bot_id: BOT,
      state_revision: 1,
      preview: { ...prepared, policy: "protected" },
    });
  });
  await settled();
  // The seat Bot's own chat (SESSION) is live and mid-reply, the same technique as the write-mode
  // busy test above: two vault.sessions reports track it, then a user.message with no turn.done
  // leaves its last turn "running".
  for (const seq of [1, 2]) {
    await act(async () =>
      app.socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [SESSION], others: [] },
      }),
    );
  }
  await act(async () => {
    app.socket.receive({
      v: 2,
      type: "user.message",
      session_id: SESSION,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "Reviewing", command: "", at: STAMP },
    });
  });
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "A · Ship now" })));
  await settled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SEND_ARM_MS);
  });
  await settled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
  await settled();
  expect(screen.getByText(tf("kanban.notice.message_busy", { bot: "Research" }))).toBeTruthy();
  expect(window.document.querySelector(".kanban-needs-preview pre")).toBeTruthy();
  expect(app.socket.sent.some((message) => message.type === "turn.send")).toBe(false);
  expect(app.bots.chat).not.toHaveBeenCalled();
});

test.each(["none", "ready", "missing", "partial", "failed", "loading"] as const)(
  "the default team's Chief opens from the Bots page without a turn with %s kanban catalog",
  async (readiness) => {
    const chief: BotRow = {
      ...bot,
      bot_id: CHIEF_BOT,
      profile_id: CHIEF_PROFILE,
      chat_session_id: CHIEF_SESSION,
      profile: { revision: 1, archived: false, identity: { ...document.identity, name: "Chief" } },
    };
    const scheduler = { state: "running" as const, attended: true, paused: false };
    const { bots, profiles, socket } = setup(
      readiness === "none" ? {} : { nativeAssetsApi: kanbanCatalog(readiness) },
    );
    bots.list.mockResolvedValue({ bots: [], scheduler });
    profiles.create = vi.fn().mockResolvedValue(undefined);
    bots.create.mockImplementation(async () => {
      bots.list.mockResolvedValue({ bots: [chief], scheduler });
      return { bot: chief, replayed: false };
    });
    bots.chat.mockImplementation((row: BotRow) =>
      Promise.resolve({
        bot_id: row.bot_id,
        state_revision: 1,
        preview:
          row.bot_id === CHIEF_BOT
            ? { ...prepared, session_id: CHIEF_SESSION, profile_id: CHIEF_PROFILE }
            : prepared,
      }),
    );
    await settled();
    // At startup the rail's Bots section is on screen with no Bot row, and nothing was created.
    expect(railBots().queryAllByRole("button", { name: /^Open / })).toHaveLength(0);
    expect(railBots().getByText("No Bots yet.")).toBeTruthy();
    expect(railBots().getByRole("button", { name: "Add your team" })).toBeTruthy();
    expect(profiles.create).not.toHaveBeenCalled();
    expect(bots.create).not.toHaveBeenCalled();
    await openBots();
    await settled();
    await click("Chief");
    await settled();
    await click("Open conversation");
    await settled();
    expect(profiles.create).toHaveBeenCalledTimes(1);
    expect(bots.create).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("viki.selected")).toBe(CHIEF_SESSION);
    expect(
      socket.sent.some(
        (message) =>
          message.type === "session.open" &&
          message.session_id === CHIEF_SESSION &&
          message.existing_only === true,
      ),
    ).toBe(true);
    expect(noTurn(socket.sent)).toBe(false);
    // The rail lists the new Bot with no window focus event.
    expect(railBots().getByRole("button", { name: "Open Chief" })).toBeTruthy();
    expect(railBots().queryByText("No Bots yet.")).toBeNull();
  },
);

test("a Bot, then a seat, then Back leaves only the Bot current", async () => {
  const { container } = setup();
  await settled();
  await openBots();
  await click("Planner");
  await click("Chief");
  await click("Back");
  const selected = container.querySelectorAll(".bots-row-selected");
  expect(selected).toHaveLength(1);
  expect(within(selected[0] as HTMLElement).getByRole("button", { name: "Planner" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Chief" }).getAttribute("aria-current")).toBeNull();
});

test("the rail puts Kanban right after Chat, with no Bots, Bot threads or Agents icon", async () => {
  const destinations = () =>
    [...window.document.querySelectorAll(".rail-icons .rail-nav-button")].map((button) =>
      button.getAttribute("aria-label"),
    );
  const first = setup({ decisionApi: createFakeDecisionLoopApi() });
  await settled();
  expect(destinations()).toEqual(["Chat", "Kanban", "Decision", "Capabilities"]);
  expect(sidebar().queryByRole("button", { name: "Agents" })).toBeNull();
  expect(sidebar().queryByRole("button", { name: "Bot threads" })).toBeNull();
  first.unmount();
  setup();
  await settled();
  expect(destinations()).toEqual(["Chat", "Kanban", "Capabilities"]);
  expect(sidebar().queryByRole("button", { name: "Agents" })).toBeNull();
  expect(sidebar().queryByRole("button", { name: "Bot threads" })).toBeNull();
});

test("Edit profile selects the Bot profile inside Bot settings", async () => {
  const { profiles } = setup();
  profiles.get = vi.fn(() => new Promise<never>(() => {}));
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await click("Edit profile");
  await settled();
  expect(screen.getByRole("heading", { level: 1, name: "Bot settings" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Team" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Planner — / }).getAttribute("aria-current")).toBe(
    "true",
  );
});

test("Open Bot from settings returns to Team even when that Bot is already selected", async () => {
  const { profiles, launch } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  await settled();
  await openBots();
  await click("Planner");
  await click("Edit profile");
  await settled();
  await click("Open Bot");
  await settled();
  expect(screen.getByRole("button", { name: "Team" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("region", { name: "Selected Bot" }).textContent).toContain("Planner");
});

test("Use as Bot opens the created Bot on Team and includes it in a larger sidebar team", async () => {
  const { bots, profiles, launch } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  const engineers: BotRow[] = Array.from({ length: 3 }, (_, i) => ({
    ...bot,
    bot_id: crypto.randomUUID(),
    profile_id: crypto.randomUUID(),
    chat_session_id: crypto.randomUUID(),
    profile: {
      revision: 1,
      archived: false,
      identity: { ...document.identity, name: `Engineer ${i + 1}` },
    },
  }));
  const scheduler = { state: "running" as const, attended: true, paused: false };
  bots.list.mockResolvedValue({ bots: engineers, scheduler });
  bots.create.mockImplementation(async () => {
    bots.list.mockResolvedValue({ bots: [...engineers, bot], scheduler });
    return { bot };
  });
  await settled();
  await openBots();
  await click("Bot settings");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Planner — / })));
  await settled();
  await click("Use as Bot");
  await settled();
  expect(bots.create).toHaveBeenCalledWith(
    expect.any(String),
    PROFILE,
    1,
    FAKE_WORKSPACE_ID,
    expect.any(AbortSignal),
  );
  expect(screen.getByRole("button", { name: "Team" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("region", { name: "Selected Bot" }).textContent).toContain("Planner");
  await settled();
  for (const name of ["Engineer 1", "Engineer 2", "Engineer 3", "Planner"])
    expect(railBots().getByRole("button", { name: `Open ${name}` })).toBeTruthy();
});

test("returning to Team keeps the Bot settings unsaved-work guard", async () => {
  const { profiles, launch } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  await settled();
  await openBots();
  await click("Planner");
  await click("Edit profile");
  await settled();
  // The MCP servers section above the form has a "Name" field of its own.
  const form = screen.getByRole("heading", { name: "Profile definition" }).closest("form");
  const name = within(form as HTMLElement).getByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Unsent name" } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await click("Team");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Bot settings" })).toBeTruthy();
  expect(name).toHaveProperty("value", "Unsent name");
});

test("Bots nav has no Usage button without botUsageApi", async () => {
  setup();
  await settled();
  await openBots();
  expect(screen.queryByRole("button", { name: t("botUsage.nav.usage") })).toBeNull();
  expect(screen.getByRole("button", { name: "Team" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Bot settings" })).toBeTruthy();
});

test("Usage opens the Bot usage dashboard and its Open button sends session.open", async () => {
  const botUsageApi = botUsageApiFixture();
  const { socket } = setup({ botUsageApi });
  await settled();
  await openBots();
  await click(t("botUsage.nav.usage"));
  await settled();
  expect(
    screen.getByRole("button", { name: t("botUsage.nav.usage") }).getAttribute("aria-current"),
  ).toBe("page");
  expect(screen.getByRole("heading", { level: 1, name: "Bot usage" })).toBeTruthy();
  expect(botUsageApi.summary).toHaveBeenCalledWith(30, expect.any(AbortSignal));
  // The rail's Bot rows are also named "Open …", so only the dashboard's own button counts.
  const dashboardOpen = screen
    .getAllByRole("button", { name: /^Open\b/ })
    .filter((button) => !button.closest(".rail-bots"));
  expect(dashboardOpen).toHaveLength(1);
  await act(async () => fireEvent.click(dashboardOpen[0] as HTMLElement));
  await settled();
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(
    socket.sent.some(
      (message) =>
        message.type === "session.open" &&
        message.session_id === SESSION &&
        message.existing_only === true,
    ),
  ).toBe(true);
});

test("a fresh task thread opens with its Bot identity and leaves the main chat available", async () => {
  const threadId = "00000000-0000-4000-8000-000000000006";
  const { bots, launch, socket } = setup();
  bots.groups.mockResolvedValue({
    threads: [
      {
        thread_id: "00000000-0000-4000-8000-000000000007",
        workspace_id: FAKE_WORKSPACE_ID,
        revision: 1,
        created_at: STAMP,
        updated_at: STAMP,
        state: {
          title: "Shared team task",
          phase: "paused",
          members: [
            { key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: null, enabled: true },
          ],
          messages: [],
        },
      },
    ],
  });
  launch.prepare = vi.fn(async (_profile, _command, sessionId) => ({
    ...prepared,
    session_id: sessionId,
  }));
  launch.inspect = vi.fn(async (id) => ({ ...prepared, session_id: id }));
  bots.threads.mockResolvedValue({
    bot_id: BOT,
    threads: [
      {
        session_id: threadId,
        profile_revision: 1,
        created_at: STAMP,
        started: false,
        archived: false,
        title: "Task",
      },
    ],
    has_more: false,
  });
  const uuid = vi.spyOn(crypto, "randomUUID").mockReturnValue(threadId);
  await settled();
  expect(railBots().getByRole("button", { name: /# Shared team task/ })).toBeTruthy();
  await openBots();
  await click("Planner");
  await click("New task thread");
  await settled();
  uuid.mockRestore();
  expect(sessionStorage.getItem("viki.selected")).toBe(threadId);
  expect(screen.getByRole("region", { name: "Bot activity" })).toBeTruthy();
  expect(screen.queryByText("This Bot now uses a different conversation.")).toBeNull();
  // The rail lists a held task thread once it has a turn, so give this one its first message.
  await act(async () =>
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: threadId,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "Plan it", command: "", at: STAMP },
    }),
  );
  await settled();
  expect(
    railBots().getByRole("button", { name: "Planner chats" }).getAttribute("aria-expanded"),
  ).toBe("true");
  const current = railBots()
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-current") === "true");
  expect(current).toHaveLength(1);
  expect(current[0]?.classList.contains("rail-bot-chat")).toBe(true);
  const botChat = screen.getByRole("navigation", { name: "Bot chat" });
  expect(botChat.textContent).toContain("Task thread");
  expect(botChat.textContent).not.toContain("Shared team task");
  expect(
    screen.getByRole("navigation", { name: "Bot chat" }).querySelector(".bot-chat-meta")
      ?.textContent,
  ).toBe("Task thread · r1");
  expect(screen.queryByText("Planner · r1", { selector: ".chip" })).toBeNull();
  expect(screen.queryByText("Profile", { selector: ".chip" })).toBeNull();
  expect(bots.newChat).not.toHaveBeenCalled();
  expect(bots.chat).not.toHaveBeenCalled();
  expect(
    socket.sent.some(
      (message) =>
        message.type === "session.open" &&
        message.session_id === threadId &&
        message.existing_only === true,
    ),
  ).toBe(true);
  expect(noTurn(socket.sent)).toBe(false);
  await click("Settings for Planner");
  await click("Open conversation");
  expect(bots.chat).toHaveBeenCalledWith(bot, expect.any(AbortSignal));
});

test("Needs you stays before Bot activity with a pending main-chat question", async () => {
  const { socket, container } = setup();
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  const generation = prepared.generation ?? GENERATION;
  socket.synchronize(SESSION, generation);
  await act(async () =>
    socket.receive({
      ...nativePermission(SESSION, generation),
      seq: 2,
      type: "question.asked",
      data: {
        tool_use_id: "ask-choice",
        questions: [
          {
            header: "Destination",
            question: "Where should it go?",
            options: [{ label: "Archive", description: "Keep the note" }],
            multi_select: false,
          },
        ],
      },
    }),
  );
  await settled();
  const need = container.querySelector(".need-open");
  const activity = screen.getByRole("region", { name: "Bot activity" });
  if (!need) throw new Error("Needs you row is missing");
  expect(need.compareDocumentPosition(activity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("Bot activity shows Bot routines as Automations while Up next stays for a plain chat only", async () => {
  const routines = [routineItem("r-bot", "Bot routine"), routineItem("r-other", "Other routine")];
  const routinesApi = {
    list: vi.fn().mockResolvedValue({
      routines,
      scheduler: { state: "running", attended: true, paused: false },
    }),
    run: vi.fn(),
  } as unknown as RoutinesApi;
  const app = setup({ routinesApi });
  app.bots.list.mockResolvedValue({
    bots: [{ ...bot, routine_ids: ["r-bot"] }],
    scheduler: { state: "running", attended: true, paused: false },
  });
  await settled();
  // Beside a plain chat the general Up next lists every routine.
  const plainUpNext = within(app.container.querySelector(".rail-up-next") as HTMLElement);
  expect(plainUpNext.getByText("Other routine")).toBeTruthy();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  const activity = within(screen.getByRole("region", { name: "Bot activity" }));
  expect(activity.getByText("Automations")).toBeTruthy();
  expect(activity.getByRole("button", { name: "Run Bot routine now" })).toBeTruthy();
  expect(activity.queryByRole("button", { name: "Run Other routine now" })).toBeNull();
  expect(activity.queryByText("Other routine")).toBeNull();
  // Beside a Bot's chat Automations replaces Up next, so no other routine shows there either.
  expect(app.container.querySelector(".rail-up-next")).toBeNull();
  expect(screen.queryByText("Other routine")).toBeNull();
});

test("fresh Bot chat opening puts its face in the empty brand without chips", async () => {
  const { socket, container } = setup();
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  const request = socket.sent.findLast(
    (frame) => frame.type === "history.more" && frame.session_id === SESSION,
  );
  if (!request) throw new Error("No Bot chat history request");
  await act(async () =>
    socket.receive({
      v: 2,
      type: "history.page",
      session_id: SESSION,
      generation: request.generation,
      request_id: request.request_id,
      seq: 1,
      data: { events: [], next_before_uuid: null },
    }),
  );
  await settled();
  expect(container.querySelector(".empty-brand-face")).toBeTruthy();
  expect(container.querySelector(".empty")?.querySelector(".chip")).toBeNull();
});

test("Manage Bots in the rail clears the remembered Bot selection", async () => {
  sessionStorage.setItem("viki.bot", BOT);
  const { container } = setup();
  await settled();
  await openBots();
  await settled();
  expect(screen.getByRole("heading", { name: "Bots" })).toBeTruthy();
  expect(sessionStorage.getItem("viki.bot")).toBeNull();
  expect(container.querySelectorAll(".bots-row-selected")).toHaveLength(0);
});

test("Bot chat bar shows a seat role only for a seat Bot and has no All Bots button", async () => {
  const chief: BotRow = {
    ...bot,
    bot_id: CHIEF_BOT,
    profile_id: CHIEF_PROFILE,
    chat_session_id: CHIEF_SESSION,
    profile: { revision: 1, archived: false, identity: { ...document.identity, name: "Chief" } },
  };
  const chiefApp = setup();
  chiefApp.bots.list.mockResolvedValue({
    bots: [chief],
    scheduler: { state: "running", attended: true, paused: false },
  });
  chiefApp.bots.chat.mockResolvedValue({
    bot_id: CHIEF_BOT,
    state_revision: 1,
    preview: { ...prepared, session_id: CHIEF_SESSION, profile_id: CHIEF_PROFILE },
  });
  await settled();
  await act(async () => fireEvent.click(railBots().getByRole("button", { name: "Open Chief" })));
  await settled();
  expect(chiefApp.container.querySelector(".bots-role")?.textContent).toBe("Front door");
  expect(
    within(screen.getByRole("navigation", { name: "Bot chat" })).queryByRole("button", {
      name: "All Bots",
    }),
  ).toBeNull();
  chiefApp.unmount();

  const plannerApp = setup();
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  expect(plannerApp.container.querySelector(".bots-role")).toBeNull();
  expect(
    within(screen.getByRole("navigation", { name: "Bot chat" })).queryByRole("button", {
      name: "All Bots",
    }),
  ).toBeNull();
});

test("an open Bot chat's reply draws its Bot icon, coloured by a stored hue", async () => {
  const { shell, socket, container } = setup();
  // Seeded before the first settle: the shell's fake reads `data.settings` lazily, at the moment
  // its own GET is called, which is after this synchronous setup returns.
  shell.data.settings = {
    ...shell.data.settings,
    effective: {
      ...shell.data.settings.effective,
      [BOT_HUES_KEY]: withBotHue({}, PROFILE, "pink"),
    },
  };
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  act(() =>
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: SESSION,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "hi", command: "", at: STAMP },
    }),
  );
  act(() =>
    socket.receive({
      v: 2,
      type: "text.delta",
      session_id: SESSION,
      generation: GENERATION,
      request_id: "",
      seq: 2,
      data: { block_id: "b1", text: "hello" },
    }),
  );
  // Scoped to the reply itself: the Bot chat's own activity bar draws a `svg.bot-icon` of its
  // own, first in DOM order, so a bare `svg.bot-icon` query would pass even with the reply's own
  // identity unwired (R5's mutant M1 — dropping `botProfileId` from `chatIdentity`/`identityFor`
  // — left all 49 tests green against that weaker query).
  const icon = container.querySelector(".reply svg.bot-icon");
  expect(icon).toBeTruthy();
  expect(icon?.getAttribute("data-hue")).toBe("pink");
});

test("Running work still draws a Bot's icon once its chat is no longer the focused one", async () => {
  // Opening the chat binds it two ways: `botChat` (this window's own re-derivation, live only
  // while that chat is focused) and `markBotSession` (recorded once, kept). Leaving the chat for
  // Capabilities clears `botChat`, so Running work's icon here can only come from the latter.
  const { socket, container } = setup();
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  for (const seq of [1, 2]) {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [SESSION], others: [] },
      }),
    );
  }
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: "Capabilities" })));
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "Subagents" })));
  await settled();
  const running = within(screen.getByRole("region", { name: "Running work" }));
  expect(running.getByRole("button", { name: "Open" })).toBeTruthy();
  expect(container.querySelector(".session-organizer svg.bot-icon")).toBeTruthy();
});
