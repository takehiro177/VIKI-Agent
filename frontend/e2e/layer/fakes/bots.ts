/**
 * Bots and Bot Home fakes for the scene builders (a port of the render harness's `_bots.tsx` and
 * `_home.tsx`, only what the Bot Home scenes call). Browser-servable: nothing here imports
 * `vitest` or Node. Plain async functions stand in for the clients; a call a scene does not make
 * is not faked.
 */
import type { AppProps } from "../../../src/App";
import { type fakeRest, fakeViki } from "../../../src/accept/m3b/fakes";
import type { SettingsView } from "../../../src/clients/app/shellApi";
import type { BotCardRun, BotRow, BotsApi } from "../../../src/clients/messaging/botsApi";
import type {
  NativeAssetsApi,
  NativeAssetView,
  NativeCatalog,
} from "../../../src/clients/profiles/nativeAssetsApi";
import { blankProfileDocument } from "../../../src/clients/profiles/profileApi";
import { ProfileLaunchApiError } from "../../../src/clients/profiles/profileLaunchApi";
import type { VaultApi } from "../../../src/state/vaultApi";
import { fakeDurable } from "../../../src/testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../../src/testShell";

export const BOT = "00000000-0000-4000-8000-000000000001";
export const PROFILE = "00000000-0000-4000-8000-000000000002";
export const SESSION = "00000000-0000-4000-8000-000000000003";
export const SECOND = "00000000-0000-4000-8000-000000000004";
/** The chat an In progress card's run works in. */
const RUN_CHAT = "66666666-6666-4666-8666-666666666666";
const STAMP = "2026-12-01T00:00:00.000Z";

const pending = <T>() => new Promise<T>(() => {});
const unused = () => Promise.reject(new Error("not used by the scene"));

const profileDocument = blankProfileDocument();
profileDocument.identity.name = "Planner";
profileDocument.identity.purpose = "Review tasks";

export function botRow(overrides: Partial<BotRow> = {}): BotRow {
  return {
    bot_id: BOT,
    profile_id: PROFILE,
    workspace_id: FAKE_WORKSPACE_ID,
    chat_session_id: SESSION,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    profile: { revision: 1, archived: false, identity: profileDocument.identity },
    workspace: { name: "My notes", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "not_connected" },
    latest_delivery: null,
    ...overrides,
  };
}

const prepared = {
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
  identity: { ...profileDocument.identity, profile_revision: 1 },
  started: false,
};

/** An active, ordinary vault, the way a Bot's chat needs it; `values` are stored settings, and
 * `keys` the specs of any that `settingsFixture` does not hold. */
export function vaultShell(values: Record<string, unknown> = {}, keys: SettingsView["keys"] = {}) {
  const workspace = workspaceFixture({
    policy: "ordinary",
    root_physical_id: "12:34",
    name: "Team vault",
  });
  const capabilities = capabilitiesFixture({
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
  });
  // No vault tiles while the scratch folder is shared.
  if (capabilities.workspace) capabilities.workspace.shared_scratch = false;
  const settings = settingsFixture({ "onboarding.completed": true, ...values });
  return fakeShellApi({
    settings: { ...settings, keys: { ...settings.keys, ...keys } },
    capabilities,
    workspaces: {
      ...listingFixture([workspace]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
}

/** The Kanban skill present in the workspace, so the team is "ready". */
export function kanbanCatalog(): NativeAssetsApi {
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
    assets: [kanban],
    partial: false,
    partial_reasons: [],
    scanned_entries: 1,
    scanned_bytes: 1,
    omitted: 0,
  };
  return {
    sources: async () => [{ source_id, provider: "claude" as const, scope: "workspace" as const }],
    catalog: async () => catalog,
  };
}

export interface BotAppOptions {
  bots: BotRow[];
  vaultApi: VaultApi;
  shell: ReturnType<typeof vaultShell>;
  rest: ReturnType<typeof fakeRest>;
  /** The profile document the Bot's chat speaks with. */
  document: typeof profileDocument;
}

/** Props for App with Bots wired the way `bots.unit.test.tsx`'s `setup()` does. */
export function botApp(options: BotAppOptions) {
  const { bots, document } = options;
  const chatPrepared = { ...prepared, identity: { ...document.identity, profile_revision: 1 } };
  const botsApi = {
    groups: async () => ({ threads: [] }),
    removeGroup: async () => undefined,
    threads: async () => ({ bot_id: BOT, threads: [], has_more: false }),
    list: async () => ({
      bots,
      scheduler: { state: "running" as const, attended: true, paused: false },
    }),
    get: async (id: string) => ({
      bot: bots.find((row) => row.bot_id === id) ?? bots[0],
      chat_status: { state: "prepared", blockers: [] },
    }),
    create: unused,
    chat: async () => ({ bot_id: BOT, state_revision: 1, preview: chatPrepared }),
    newChat: unused,
    setDelivery: unused,
    remove: unused,
    reset: unused,
  } as unknown as BotsApi;
  const definition = {
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  };
  const profileApi = {
    list: async () => [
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
      },
    ],
    get: async () => definition,
  };
  const launch = {
    capabilities: () => pending(),
    models: async () => ({ models: [] }),
    prepare: () => pending(),
    inspect: async (id: string) => {
      // The Bot's chat has a saved Bot identity, as a real Bot chat does.
      if (id === SESSION)
        return { ...chatPrepared, bot_memory: { bot_id: BOT, ref: `bots/${BOT}`, routine: false } };
      throw new ProfileLaunchApiError(404, "not_found");
    },
  };
  const { viki, socket } = fakeViki();
  const props: AppProps = {
    viki,
    rest: options.rest,
    durable: fakeDurable(),
    shell: options.shell,
    botsApi,
    profileApi: profileApi as unknown as NonNullable<AppProps["profileApi"]>,
    profileLaunchApi: launch as unknown as NonNullable<AppProps["profileLaunchApi"]>,
    nativeAssetsApi: kanbanCatalog(),
    vaultApi: options.vaultApi,
  };
  return { props, socket };
}

// --- Chief's Bot Home: a Kanban with cards in every state ---------------------------------------

interface Card {
  ref: string;
  title: string;
  status: string;
  owner: string;
  minutes: number;
  body?: string;
}

const secondsAgo = (minutes: number) => Math.round((Date.now() - minutes * 60_000) / 1000);

const NEEDS_BODY = [
  "What: a retry plan for the resume step.",
  "",
  "## Needs you",
  "Approve the retry plan before Engineer starts?",
  "- A. Approve the plan (recommended): Engineer starts the retry today",
  "- B. Send it back: Chief rewrites the plan with a smaller first step",
].join("\n");

export function chiefCards(): Card[] {
  const planned = [
    "Tidy the inbox captures",
    "Summarise the data standards notes",
    "Plan the January vault review",
    "Collect the gap notes",
    "Update the Bots guide",
    "Check the routine schedules",
    "Archive the done tasks",
  ];
  return [
    {
      ref: "kanban/plan-the-resume-retry.md",
      title: "Plan the resume retry",
      status: "blocked",
      owner: "chief",
      minutes: 2,
      body: NEEDS_BODY,
    },
    {
      ref: "kanban/review-the-weekly-summary.md",
      title: "Review the weekly summary",
      status: "review",
      owner: "chief",
      minutes: 25,
      body: "What: the weekly summary draft.\n\n## Done when\n- [x] Draft written\n- [x] Links checked",
    },
    {
      ref: "kanban/draft-the-release-notes.md",
      title: "Draft the 1.4 release notes",
      status: "working",
      owner: "chief",
      minutes: 18,
    },
    ...planned.map((title, index) => ({
      ref: `kanban/${title.toLowerCase().replaceAll(" ", "-")}.md`,
      title,
      status: "todo",
      owner: "chief",
      minutes: 60 * (index + 2),
    })),
    {
      ref: "kanban/ship-the-resume-fix.md",
      title: "Ship the resume fix",
      status: "done",
      owner: "chief",
      minutes: 60 * 26,
    },
    {
      ref: "kanban/file-the-orca-notes.md",
      title: "File the source notes",
      status: "done",
      owner: "chief",
      minutes: 60 * 30,
    },
    {
      ref: "kanban/write-the-w4-summary.md",
      title: "Write the thread summary",
      status: "done",
      owner: "chief",
      minutes: 60 * 50,
    },
    // Someone else's card: counted by the Kanban icon, not shown in Chief's Home.
    {
      ref: "kanban/engineer-fix-the-login-test.md",
      title: "Fix the login test",
      status: "blocked",
      owner: "engineer",
      minutes: 50,
    },
  ];
}

/** A vault serving these cards: listing, metadata (owner tag and status) and bodies. */
export function cardVault(cards: Card[]): VaultApi {
  const byRef = new Map(cards.map((card) => [card.ref, card]));
  return {
    entries: async () => ({
      entries: cards.map((c) => ({ ref: c.ref, title: c.title, modified: secondsAgo(c.minutes) })),
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: async (_id: string, refs: string[]) => ({
      items: refs.map((ref) => {
        const card = byRef.get(ref);
        return {
          ref,
          state: "ready",
          reason: null,
          read_bytes: 1,
          display_metadata: {
            state: "ready",
            frontmatter_state: "ready",
            heading_state: "absent",
            display_title: card?.title ?? ref,
            title_source: "title",
            tags: [`owner/${card?.owner ?? "research"}`],
            type: "card",
            status: card?.status ?? "todo",
          },
        };
      }),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    }),
    note: async (_id: string, ref: string) => {
      const card = byRef.get(ref);
      return {
        note: {
          source: `---\ntype: card\nstatus: ${card?.status}\ntags: [owner/${card?.owner}]\ncreated: 2026-11-28\nmodified: 2026-12-03\n---\n\n## Summary\n${card?.body ?? `What: ${card?.title}`}\n`,
          sha256: "1".repeat(64),
        },
      };
    },
    saveNote: pending,
    backlinks: () => pending(),
    history: () => pending(),
    bookmarks: async () => ({ bookmarks: [] }),
  } as unknown as VaultApi;
}

function liveRun(ref: string, minutes: number, session_id: string): BotCardRun {
  return {
    ref,
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "live",
    started_at: new Date(Date.now() - minutes * 60_000).toISOString(),
    ended_at: null,
    session_id,
  };
}

/** Chief (main chat SESSION, one routine, one live card run) and Engineer. */
export function chiefBots(): BotRow[] {
  return [
    botRow({
      bot_id: BOT,
      chat_session_id: SESSION,
      profile: {
        revision: 1,
        archived: false,
        identity: { ...profileDocument.identity, name: "Chief", purpose: "Front door" },
      },
      routine_ids: ["r-digest"],
      card_runs: [liveRun("kanban/draft-the-release-notes.md", 18, RUN_CHAT)],
      updated_at: STAMP,
    }),
    botRow({
      bot_id: SECOND,
      chat_session_id: SECOND,
      profile: {
        revision: 1,
        archived: false,
        identity: { ...profileDocument.identity, name: "Engineer", purpose: "Specialist" },
      },
    }),
  ];
}

/** Chief's profile document, so the chat speaks as Chief. Its own MCP server is read by
 * `BotMcpOwn` from `definition.document.tools.mcp_configuration` (the profile client's `get`). */
export function chiefDocument(): typeof profileDocument {
  const document = structuredClone(profileDocument);
  document.identity.name = "Chief";
  document.identity.purpose = "Front door";
  document.tools.mcp_configuration = {
    servers: [
      {
        name: "notes",
        transport: "stdio",
        command: "npx",
        args: ["-y", "notes-server"],
        url: null,
        note: null,
      },
    ],
  };
  return document;
}
