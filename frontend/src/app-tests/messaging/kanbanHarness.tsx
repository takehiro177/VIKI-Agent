/**
 * The rig the App-level Kanban card-line tests share: fake clients, a vault with a todo and a
 * review card owned by the Engineer, `mount` for App with them, and Kanban helpers. Moved out of
 * `kanbanLine.unit.test.tsx` unchanged (only `export` added) so `kanbanHeal.unit.test.tsx` can use it.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { CardLineApi } from "../../clients/code/cardLineApi";
import type { CodeApi } from "../../clients/code/codeApi";
import { type RootsApi, RootsApiError, type WorktreeJson } from "../../clients/code/rootsApi";
import type {
  FetchBody,
  FetchJson,
  HealthJson,
  HealthWorktreeJson,
  SyncApi,
} from "../../clients/code/syncApi";
import type { BotCardRun, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import { TEAM } from "../../components/Bots/team";
import type { VaultApi } from "../../state/vaultApi";
import { FAKE_GENERATION, fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { fakePullsApi } from "../projects/testProjects";

export const CODE_ID = "55555555-5555-4555-8555-555555555555";
export const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
export const ENGINEER = "00000000-0000-4000-8000-0000000000e1";
export const VERIFIER = "00000000-0000-4000-8000-0000000000c1";
export const RUN_ID = "00000000-0000-4000-8000-0000000000f1";
export const AT = "2026-12-05T00:00:00Z";
export const TODO_REF = "kanban/start-me.md";
export const REVIEW_REF = "kanban/fix-login.md";
export const BRANCH = "viki/bot-20261205-a1b2c3";
export const HEAD = "c".repeat(40);
export const BASE_OID = "b".repeat(40);
export const LINE = "- 2026-12-05 · engineer · review · this card · ready for review · none";
export const sha = (text: string) => createHash("sha256").update(text).digest("hex");
export const seatProfile = (seat: string) => TEAM.find((s) => s.seat === seat)?.profileId ?? "";

export const pending = () => new Promise<never>(() => {});

export function seatBot(
  botId: string,
  seat: string,
  name: string,
  over: Partial<BotRow> = {},
): BotRow {
  const identity = blankProfileDocument().identity;
  identity.name = name;
  return {
    bot_id: botId,
    profile_id: seatProfile(seat),
    workspace_id: FAKE_WORKSPACE_ID,
    chat_session_id: `${botId.slice(0, -2)}55`,
    state_revision: 1,
    created_at: AT,
    updated_at: AT,
    profile: { revision: 1, archived: false, identity },
    workspace: { name: "My notes", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "not_connected" },
    latest_delivery: null,
    ...over,
  } as BotRow;
}

export const engineer = seatBot(ENGINEER, "engineer", "Engineer", {
  card_runs: [],
} as Partial<BotRow>);

/** A Verifier whose check of the review card's current Handoff passed (or none, for `[]`). */
export function verifier(runs?: BotCardRun[]): BotRow {
  return seatBot(VERIFIER, "verifier", "Verifier", {
    card_runs: runs ?? [
      {
        ref: REVIEW_REF,
        kind: "check",
        review_key: sha(LINE),
        fixes: 0,
        state: "ended",
        started_at: "2026-12-05T10:00:00.000Z",
        ended_at: "2026-12-05T10:05:00.000Z",
      },
    ],
  } as Partial<BotRow>);
}

export function botsApi(bots: BotRow[]) {
  return {
    groups: vi.fn(),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: ENGINEER, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots,
      scheduler: { state: "running", attended: true, paused: false },
      projects: [{ workspace_id: CODE_ID, slug: "app" }],
    }),
    get: vi.fn(async (id: string) => ({
      bot: bots.find((row) => row.bot_id === id) as BotRow,
      chat_status: { state: "unprepared", blockers: [] },
    })),
    create: vi.fn(),
    chat: vi.fn(),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
    cardRun: vi.fn(),
  } as unknown as BotsApi & {
    get: ReturnType<typeof vi.fn>;
    cardRun: ReturnType<typeof vi.fn>;
  };
}

export const codeApi: CodeApi = {
  tree: pending,
  file: pending,
  search: pending,
  changes: pending,
  diff: pending,
  save: pending,
};

export const profileApi: ProfileApi = {
  list: async () => [],
  get: pending,
  create: pending,
  revise: pending,
  archive: pending,
  duplicate: pending,
  compare: pending,
};

export function launchApi() {
  return {
    capabilities: vi.fn(),
    models: vi.fn(),
    // The thread's start stops here: what it was asked with is the proof.
    prepare: vi.fn(async () => {
      throw new ProfileLaunchApiError(409, "conflict");
    }),
    inspect: async () => {
      throw new ProfileLaunchApiError(404, "not_found");
    },
  } as unknown as ProfileLaunchApi & { prepare: ReturnType<typeof vi.fn> };
}

export const reviewSource = (check: string) =>
  "---\ntype: card\nstatus: review\nmodified: 2026-12-05\n---\n\n" +
  "## Summary\nWhat: Fix the login.\n\n## Request\nDo it\n## Done when\n- [x] Login works\n\n" +
  `## Check\n${check}\n` +
  `## Handoff\n${LINE}\n`;
export const todoSource =
  "---\ntype: card\nstatus: todo\nmodified: 2026-12-05\n---\n\n## Summary\nWhat: Start me.\n## Request\nDo it\n## Done when\n- [ ] Login works\n";

export const blockedSource =
  "---\ntype: card\nstatus: blocked\nmodified: 2026-12-05\n---\n\n## Summary\nWhat: Start me.\n\n" +
  "## Needs you\nPick one?\n- A. Ship now\n- B. Wait\n";

/** A todo (or blocked) code card and a review code card, both owned by the Engineer, project
 * `app`. */
export function vaultApi(
  check = "Verdict: PASS\n",
  todoStatus: "todo" | "blocked" | "working" = "todo",
  moreTodo: readonly string[] = [],
  tags: readonly string[] = ["owner/engineer", "project/app"],
  source?: string,
) {
  const saveNote = vi.fn(async () => ({
    operation_id: "op-1",
    status: "saved",
    cleanup_pending: false,
  }));
  const titles: Record<string, [string, string]> = {
    [TODO_REF]: ["Start me", todoStatus],
    [REVIEW_REF]: ["Fix login", "review"],
    ...Object.fromEntries(
      moreTodo.map((ref) => [ref, [`Todo ${ref}`, "todo"] as [string, string]]),
    ),
  };
  const api = {
    entries: vi.fn().mockResolvedValue({
      entries: Object.keys(titles).map((ref) => ({
        ref,
        modified: Date.parse("2026-12-05T10:00:00.000Z") / 1000,
      })),
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn().mockImplementation(async (_id: string, refs: string[]) => ({
      items: refs.map((ref) => ({
        ref,
        state: "ready",
        reason: null,
        read_bytes: 1,
        display_metadata: {
          state: "ready",
          frontmatter_state: "ready",
          heading_state: "absent",
          display_title: titles[ref]?.[0] ?? ref,
          title_source: "title",
          tags,
          type: "card",
          status: titles[ref]?.[1] ?? "todo",
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi.fn(async (_id: string, ref: string) => ({
      note: {
        source:
          ref === REVIEW_REF
            ? reviewSource(check)
            : (source ??
              (todoStatus === "blocked"
                ? blockedSource
                : todoSource.replace("status: todo", `status: ${todoStatus}`))),
        sha256: "a".repeat(64),
      },
    })),
    saveNote,
    backlinks: vi.fn(pending),
    history: vi.fn(pending),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
    recovery: async () => [],
  };
  return api as unknown as VaultApi & { saveNote: typeof saveNote };
}

/** The review card's Bot copy: a card link and a Bot copy row, so Projects calls it a card copy. */
export const cardCopy: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: BRANCH,
  base_oid: BASE_OID,
  path: "C:/home/me/work/bots/fix-login",
  state: "ready",
  created_at: AT,
  updated_at: AT,
  origin: "bot",
  name: "fix-login",
  purpose: "",
  pinned: false,
  card: { vault_id: FAKE_WORKSPACE_ID, ref: REVIEW_REF },
  bot_copy: { kind: "task", bot_name: "Engineer", title: null, released: false },
};

export const rootsApi: RootsApi = {
  roots: async () => ({ roots: [], truncated: false }),
  worktrees: async () => ({ worktrees: [cardCopy], truncated: false }),
  record: vi.fn() as RootsApi["record"],
  create: vi.fn() as RootsApi["create"],
  done: vi.fn(),
  remove: vi.fn(),
  archives: vi.fn(async () => ({ enabled: false, archives: [] })),
  cleanup: vi.fn(async () => {
    throw new RootsApiError("unavailable");
  }),
  restore: vi.fn(async () => {
    throw new RootsApiError("unavailable");
  }),
};

export const healthRow: HealthWorktreeJson = {
  worktree_id: WORKTREE_ID,
  branch: BRANCH,
  head_oid: HEAD,
  changes: 0,
  truncated: false,
  conflicts: 0,
  operation: null,
  base_ahead: 1,
  base_behind: 0,
  remote: { name: "origin", state: "ready", ahead: 0, behind: 0 },
};

export function syncApi() {
  return {
    health: vi.fn(
      async (workspaceId: string, worktreeId?: string | null): Promise<HealthJson> => ({
        workspace_id: workspaceId,
        base: { name: "origin/main", oid: BASE_OID, remote: "origin" },
        main: worktreeId ? null : { branch: "main", changes: 0, truncated: false },
        worktrees: workspaceId === CODE_ID ? [healthRow] : [],
      }),
    ),
    fetch: vi.fn(
      async (_workspaceId: string, _body: FetchBody): Promise<FetchJson> => ({
        outcome: "fetched",
        base: "origin/main",
        oid: BASE_OID,
      }),
    ),
    update: vi.fn(),
    abort: vi.fn(),
  } satisfies SyncApi;
}

export function cardLineApi() {
  return {
    start: vi.fn<CardLineApi["start"]>(async () => ({
      run_id: RUN_ID,
      worktree_id: WORKTREE_ID,
      branch: BRANCH,
      made: true,
    })),
    publish: vi.fn<CardLineApi["publish"]>(async () => ({
      outcome: "published" as const,
      pushed_oid: HEAD,
      number: 41,
      url: "https://github.com/o/r/pull/41",
    })),
    release: vi.fn<CardLineApi["release"]>(async () => ({ released: [WORKTREE_ID] })),
    check: vi.fn<CardLineApi["check"]>(async (_vaultId, cards) => cards.map(() => null)),
    unclaim: vi.fn<CardLineApi["unclaim"]>(async () => true),
    ops: vi.fn<CardLineApi["ops"]>(async () => ({ run_id: RUN_ID })),
  } satisfies CardLineApi;
}

export type VaultPolicy = "ordinary" | "protected" | "existing_readonly";

export function shellApi(
  auto: readonly string[] = [],
  policy: VaultPolicy = "ordinary",
  manualVaults: readonly string[] | string = [],
  readOnly = false,
  maxTasks = 3,
  proofCommands?: string,
) {
  // A string is the effective value as sent, such as the server's unreadable sentinel.
  const manual = typeof manualVaults === "string" ? manualVaults : JSON.stringify(manualVaults);
  const vault = workspaceFixture({ root_physical_id: "1:2", policy });
  const code = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
  });
  const fixture = settingsFixture({ "onboarding.completed": true });
  return fakeShellApi({
    settings: {
      ...fixture,
      read_only: readOnly,
      effective: {
        ...fixture.effective,
        "bots.max_tasks": maxTasks,
        ...(proofCommands === undefined ? {} : { "bots.proof_commands": proofCommands }),
        ...(auto.length > 0 ? { "bots.auto_projects": JSON.stringify(auto) } : {}),
        ...(manual !== "[]" ? { "bots.manual_vaults": manual } : {}),
      },
    },
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: vault.name,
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
      ...listingFixture([vault, code]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
}

export function mount(
  options: {
    bots?: BotRow[];
    check?: string;
    todoStatus?: "todo" | "blocked" | "working";
    auto?: readonly string[];
    manualVaults?: readonly string[] | string;
    readOnly?: boolean;
    /** `bots.max_tasks` (3 by default): 0 leaves no Bot room for a task thread. */
    maxTasks?: number;
    /** `bots.proof_commands` as stored: the project's proof command makes the server land it. */
    proofCommands?: string;
    tags?: readonly string[];
    moreTodo?: readonly string[];
    /** The todo card's body, instead of the plain one. */
    source?: string;
    policy?: VaultPolicy;
    over?: Partial<AppProps>;
  } = {},
) {
  const { viki, socket } = fakeViki();
  const bots = botsApi(options.bots ?? [engineer, verifier()]);
  const launch = launchApi();
  const vault = vaultApi(
    options.check,
    options.todoStatus,
    options.moreTodo,
    options.tags,
    options.source,
  );
  const sync = syncApi();
  const line = cardLineApi();
  const durable = fakeDurable();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [] })}
      durable={durable}
      shell={shellApi(
        options.auto,
        options.policy,
        options.manualVaults,
        options.readOnly,
        options.maxTasks,
        options.proofCommands,
      )}
      codeApi={codeApi}
      rootsApi={rootsApi}
      syncApi={sync}
      pullsApi={fakePullsApi(WORKTREE_ID, null).api}
      botsApi={bots}
      profileApi={profileApi}
      profileLaunchApi={launch}
      vaultApi={vault}
      cardLineApi={line}
      {...options.over}
    />,
  );
  act(() => socket.open());
  return { bots, launch, vault, sync, line, socket, viki, durable };
}

/** Lets the claimed thread open for real: `prepare` answers a launchable preview for the asked
 * session, its target is ready, and `order` records the card run's bind (`cardRun`) and the first
 * message (the durable submit) in the order they happen. */
export function openThreads({ launch, bots, viki, durable }: ReturnType<typeof mount>): string[] {
  const order: string[] = [];
  launch.prepare.mockImplementation((async (
    profileId: string,
    _request: string,
    sessionId: string,
    revision: number,
    workspaceId: string,
  ) => ({
    launchable: true,
    fields: [],
    blockers: [],
    warnings: [],
    prefs: { mode: "default", effort: "high", model: null },
    session_id: sessionId,
    profile_id: profileId,
    profile_revision: revision,
    generation: FAKE_GENERATION,
    workspace_id: workspaceId,
    workspace_revision: 1,
    policy: "ordinary",
    policy_revision: 1,
    settings_revision: 0,
    runtime: "claude",
    capability_key: "a".repeat(64),
    draft: { key: sessionId, revision: 0, text: "", saved_at: null, attachments: [] },
    started: false,
  })) as never);
  vi.spyOn(viki.actions, "openExistingSession").mockImplementation(() => {});
  vi.spyOn(viki.actions, "prepareTarget").mockImplementation(async (sessionId) => ({
    session_id: sessionId,
    generation: FAKE_GENERATION,
  }));
  bots.cardRun.mockImplementation(async () => {
    order.push("cardRun");
  });
  const submit = durable.submitCommand.bind(durable);
  vi.spyOn(durable, "submitCommand").mockImplementation(async (input) => {
    order.push("submit");
    return submit(input);
  });
  return order;
}

/** The texts of the messages the opened threads sent. */
export const sentText = (durable: ReturnType<typeof mount>["durable"]) =>
  [...durable.commands.values()].map((command) => command.text);

export async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
export async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}
export const icons = () => within(screen.getByRole("navigation", { name: "Destinations" }));
export async function openKanban(): Promise<void> {
  await settled();
  await click(icons().getByRole("button", { name: /^Kanban/ }));
  await settled();
}
export const tileOf = (ref: string) => {
  const small = screen.getAllByText(ref).find((node) => node.closest(".kanban-card-ref"));
  return within(small?.closest("li") as HTMLElement);
};
