// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, REQUEST, sessionRow } from "../../accept/m3b/fakes";
import type { ApprovalInput } from "../../clients/conversations/durableApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { SavedBotThread } from "../../clients/messaging/botThreadGroups";
import type { BotUsageApi, UsageSummary } from "../../clients/messaging/botUsageApi";
import {
  blankProfileDocument,
  type ProfileApi,
  type ProfileSummary,
} from "../../clients/profiles/profileApi";
import {
  type PreparedProfilePreview,
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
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

export const BOT = "00000000-0000-4000-8000-000000000001";
export const PROFILE = "00000000-0000-4000-8000-000000000002";
export const SESSION = "00000000-0000-4000-8000-000000000003";
export const SECOND = "00000000-0000-4000-8000-000000000004";
export const STAMP = "2026-10-14T00:00:00.000Z";
export const document = blankProfileDocument();
document.identity.name = "Planner";
document.identity.purpose = "Review tasks";
export const bot: BotRow = {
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
export const prepared: PreparedProfilePreview = {
  launchable: true,
  fields: [],
  blockers: [],
  warnings: [],
  prefs: { mode: "default", effort: "high", model: null },
  session_id: SESSION,
  profile_id: PROFILE,
  profile_revision: 1,
  generation: "00000000-0000-4000-8000-000000000005",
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
export async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}
export function memoryApiFixture(): VaultApi {
  return {
    entries: vi.fn().mockResolvedValue({
      entries: [],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn(),
    note: vi.fn(),
  } as unknown as VaultApi;
}
/** One largest-conversation row (`SESSION`, transcript kept) so a test can click its Open button;
 * every other summary field is the type's zero/empty value, which every usage panel renders
 * without crashing (`BotUsage.unit.test.tsx` covers those panels' own behaviour). */
export function botUsageApiFixture(): BotUsageApi {
  const summary: UsageSummary = {
    workspace_id: FAKE_WORKSPACE_ID,
    days: 30,
    dates: [],
    totals: { input: 0, output: 0, cache_read: 0, cache_write: 0, calls: 0 },
    daily: [],
    bots: [],
    bots_omitted: 0,
    kinds: [],
    routes: [],
    routes_omitted: 0,
    largest: [
      {
        session_id: SESSION,
        bot_id: BOT,
        kind: "main",
        input: 10,
        output: 0,
        cache_read: 0,
        cache_write: 0,
        calls: 1,
        first_at: STAMP,
        last_at: STAMP,
        transcript: true,
      },
    ],
    coverage: {
      sessions: 1,
      log_only_sessions: 0,
      log_only_calls: 0,
      unlogged: 0,
      pending: 0,
      rows: 1,
      oldest_at: null,
      max_rows: 5000,
      max_age_days: 30,
    },
  };
  return {
    summary: vi.fn().mockResolvedValue(summary),
    trace: vi.fn(),
  };
}
type Hook = { memoizedState: unknown; next: Hook | null };
type Fiber = { memoizedState: Hook | null; child: Fiber | null; sibling: Fiber | null };
type RefreshableShellStore = {
  refreshCapabilities(): Promise<void>;
  refreshWorkspaces(): Promise<void>;
};
export function mountedShellStore(container: HTMLElement): RefreshableShellStore {
  const seen = new Set<Fiber>();
  function find(fiber: Fiber | null): RefreshableShellStore | null {
    if (!fiber || seen.has(fiber)) return null;
    seen.add(fiber);
    for (let hook = fiber?.memoizedState ?? null; hook; hook = hook.next) {
      const value = hook.memoizedState;
      if (
        value &&
        typeof value === "object" &&
        "refreshCapabilities" in value &&
        typeof value.refreshCapabilities === "function"
      )
        return value as RefreshableShellStore;
    }
    return find(fiber?.child ?? null) ?? find(fiber?.sibling ?? null);
  }
  const root = container as unknown as Record<string, unknown>;
  const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"));
  const fiber = key ? (root[key] as Fiber) : null;
  const store = find(fiber);
  if (!store) throw new Error("The mounted App has no ShellStore");
  return store;
}
export function setup(
  over: Partial<AppProps> = {},
  configure?: (bots: BotsApi) => void,
  policy: "ordinary" | "protected" | "existing_readonly" = "ordinary",
) {
  const bots = {
    // Unconfigured here, reconfigured in place (never reassigned) by tests that need it: once
    // App.tsx wraps this object (assigningHues), a reassigned property would not reach the wrapped
    // copy's own reference to it.
    groups: vi.fn(),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [
        bot,
        {
          ...bot,
          bot_id: SECOND,
          chat_session_id: SECOND,
          profile: { ...bot.profile, identity: { ...document.identity, name: "Researcher" } },
        },
      ],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn().mockImplementation((id) =>
      Promise.resolve({
        bot:
          id === BOT
            ? bot
            : {
                ...bot,
                bot_id: SECOND,
                chat_session_id: SECOND,
                profile: {
                  revision: 1,
                  archived: false,
                  identity: { ...document.identity, name: "Researcher" },
                },
              },
        chat_status: { state: "prepared", blockers: [] },
      }),
    ),
    create: vi.fn(),
    chat: vi.fn().mockResolvedValue({ bot_id: BOT, state_revision: 1, preview: prepared }),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  } satisfies BotsApi;
  configure?.(bots);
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
    prepare: vi.fn(),
    inspect: vi
      .fn()
      .mockImplementation((id) =>
        id === SESSION
          ? Promise.resolve(prepared)
          : Promise.reject(new ProfileLaunchApiError(404, "not_found")),
      ),
  };
  const workspace = workspaceFixture({ policy });
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: workspace.name,
          kind: "vault",
          policy,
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
  const props: AppProps = {
    viki,
    rest: fakeRest(),
    durable: fakeDurable(),
    shell,
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    ...over,
  };
  const view = render(<App {...props} />);
  act(() => socket.open());
  return { bots, profiles, launch, shell, viki, socket, props, ...view };
}
export const sidebar = () =>
  within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
export async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}
export async function openBots() {
  const trigger = screen.getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  // A synchronous lookup: several callers run under vi fake timers, where a polling find hangs.
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
  });
  const entry = screen.getByRole("menuitem", { name: "Manage Bots" });
  await act(async () => {
    fireEvent.click(entry);
  });
}
export const ORDINARY = "00000000-0000-4000-8000-000000000040";
export const SOURCE_GENERATION = "00000000-0000-4000-8000-000000000041";
export const SOURCE_REQUEST = "00000000-0000-4000-8000-000000000042";
export const SELECTED_REQUEST = "00000000-0000-4000-8000-000000000043";
export const nativeBinding = (request = SOURCE_REQUEST, generation = SOURCE_GENERATION) => ({
  runtime_id: generation,
  request_id: request,
  turn_id: REQUEST,
});

export function nativePermission(
  sessionId = SESSION,
  generation = SOURCE_GENERATION,
  request = SOURCE_REQUEST,
) {
  return {
    v: 2,
    type: "permission.requested" as const,
    session_id: sessionId,
    generation,
    request_id: "",
    seq: 1,
    native_request: nativeBinding(request, generation),
    data: {
      tool_use_id: "write-note",
      kind: "tool" as const,
      tool: "Write",
      summary: `${sessionId}.md`,
      question: "Write the note?",
      reason: "",
      agent: "",
      plan: "",
    },
  };
}

/** A thread is a tab, and tabs need the session-organization client. */
export const tabsOrganization: SessionMetadataApi = {
  list: async () => [],
  patch: async () => {
    throw new Error("unused");
  },
  remove: async () => true,
};

export async function mountThreadCards() {
  const durable = fakeDurable();
  const posts: ApprovalInput[] = [];
  const record = durable.recordApproval;
  durable.recordApproval = async (input) => {
    posts.push(input);
    return record(input);
  };
  const app = setup({
    durable,
    organization: tabsOrganization,
    rest: fakeRest({ sessions: [sessionRow({ session_id: ORDINARY, title: "Ordinary chat" })] }),
  });
  const saved: SavedBotThread = {
    thread_id: "00000000-0000-4000-8000-000000000044",
    workspace_id: FAKE_WORKSPACE_ID,
    revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    state: {
      title: "Review work",
      phase: "paused",
      members: [{ key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: SESSION, enabled: true }],
      messages: [],
    },
  };
  app.bots.groups.mockResolvedValue({ threads: [saved] });
  await settled();
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Ordinary chat/ })));
  await act(async () => {
    app.viki.actions.openExistingSession(SESSION);
    app.socket.synchronize(SESSION, SOURCE_GENERATION);
    app.socket.receive(nativePermission(ORDINARY, GENERATION, SELECTED_REQUEST));
    app.socket.receive(nativePermission());
  });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: /Review work · thread/ })),
  );
  await settled();
  const cards = screen.getByRole("region", { name: "Planner · Needs your answer" });
  return { ...app, durable, posts, cards };
}
/** A shell whose active vault has a `root_physical_id`, so App's `writeScope` (and so Kanban's
 * `write`) is non-null — unlike `setup()`'s own default shell, built the same way otherwise.
 * `canStart: false` reports the provider as refusing a new session (`state/shell.ts`'s
 * `canStart`), which `commands.ts` turns into `sessionsBlocked` without touching storage or
 * `bots.open`, so Kanban itself still renders. */
export function writableKanbanShell(canStart = true, extraEffective: Record<string, unknown> = {}) {
  const workspace = workspaceFixture({ policy: "ordinary", root_physical_id: "12:34" });
  const settings = settingsFixture({ "onboarding.completed": true });
  return fakeShellApi({
    settings: { ...settings, effective: { ...settings.effective, ...extraEffective } },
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
      ...(canStart ? {} : { provider: { can_start: false } }),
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
export const DECIDE_REF = "kanban/decide.md";
export const DECIDE_READ_SHA = "1".repeat(64);
export const DECIDE_CARD_SOURCE = `---
type: card
status: blocked
created: 2026-11-01
modified: 2026-11-01
---

## Summary
What: Ship the thing.
Now: Waiting on a pick.

## Needs you
Pick one?
- A. Ship now
- B. Wait
`;

/** A vault holding one blocked card (`ref`, `DECIDE_REF` by default), tagged for the "research"
 * seat, readable and (through `saveNote`) writable. */
export function decideKanbanVault(ref: string = DECIDE_REF) {
  // useCardAnswer hashes the text it wrote (crypto.subtle.digest) before it opens the undo window,
  // and Node settles that digest on a real thread, outside settled()'s microtasks and the fake
  // clock: under load (a Linux check run, 2026-11-19) the window opened after a test had already
  // run the clock out. The same SHA-256 here, settled as a microtask like every other fake.
  vi.spyOn(crypto.subtle, "digest").mockImplementation(
    async (_algorithm, data) =>
      Uint8Array.from(
        createHash("sha256")
          .update(ArrayBuffer.isView(data) ? data : new Uint8Array(data))
          .digest(),
      ).buffer,
  );
  const saveNote = vi
    .fn()
    .mockResolvedValue({ operation_id: "op1", status: "saved", cleanup_pending: false });
  const vaultApi = {
    entries: vi.fn().mockResolvedValue({
      entries: [{ ref, title: "Decide" }],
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
          display_title: "Decide",
          title_source: "title",
          tags: ["owner/research"],
          type: "card",
          status: "blocked",
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi
      .fn()
      .mockResolvedValue({ note: { source: DECIDE_CARD_SOURCE, sha256: DECIDE_READ_SHA } }),
    saveNote,
    backlinks: vi.fn(() => new Promise<never>(() => {})),
    history: vi.fn(() => new Promise<never>(() => {})),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
  } as unknown as VaultApi;
  return { vaultApi, saveNote };
}

/** Renames the file's own `bot` fixture so `team.ts`'s `teamRoster` fills the "research" seat
 * with it (`seatOf` matches a profile identity name against the seat id, lowercased) — same
 * `bot_id`/`chat_session_id`, so the default `botsApi.chat` mock and `prepared` fixture still
 * answer for it. `overrides` replace top-level `BotRow` fields, e.g. `chat`, for one test. */
export function researchBotsList(overrides: Partial<BotRow> = {}) {
  return vi.fn().mockResolvedValue({
    bots: [
      {
        ...bot,
        profile: { ...bot.profile, identity: { ...document.identity, name: "Research" } },
        ...overrides,
      },
    ],
    scheduler: { state: "running", attended: true, paused: false },
  });
}
/** A task thread's prepare answering launchable for whatever session it was asked for. */
export function launchableThreads(app: ReturnType<typeof setup>) {
  app.launch.prepare = vi.fn(async (_profile, _command, sessionId) => ({
    ...prepared,
    session_id: sessionId,
    draft: { ...prepared.draft, key: sessionId },
  }));
}
export const railBots = () => within(screen.getByRole("region", { name: "Bots and their chats" }));
export const MEMORY_FILE = `bot-memory/${BOT}/MEMORY.md`;
export function memoryFilesApi(ref = MEMORY_FILE, folder?: string): VaultApi {
  const text = "old line\n";
  return {
    entries: vi.fn().mockResolvedValue({
      entries: [{ ref, title: "MEMORY.md", modified: 1 }],
      partial: false,
      partial_reasons: [],
      omitted: 0,
      ...(folder ? { folder } : {}),
    }),
    metadata: vi.fn().mockResolvedValue({
      items: [],
      partial: false,
      partial_reasons: [],
      read_bytes: 0,
      omitted: 0,
    }),
    note: vi.fn().mockResolvedValue({
      note: {
        ref,
        title: "MEMORY.md",
        text,
        source: text,
        byte_size: text.length,
        sha256: "a".repeat(64),
        frontmatter: {},
        frontmatter_error: null,
      },
      resolved_links: [],
    }),
  } as unknown as VaultApi;
}
