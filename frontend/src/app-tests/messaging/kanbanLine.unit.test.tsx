/**
 * The Kanban card line as App wires it from main.tsx's clients (AC-14): Start claims the run on
 * the server, then opens the Engineer's task thread under exactly the claimed session id; Publish
 * reads the card copy's health once, confirms, and sends exactly the values it read; Approve,
 * after the undo window, releases the card's worktree; a card copy's Open card goes to Kanban;
 * and the check launcher words an `ungranted` refusal under the card.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
// @ts-expect-error see above
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION } from "../../accept/m3b/fakes";
import { type CardLineApi, CardLineApiError } from "../../clients/code/cardLineApi";
import type { CodeApi } from "../../clients/code/codeApi";
import { PullsApiError } from "../../clients/code/pullsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import { type RootsApi, RootsApiError, type WorktreeJson } from "../../clients/code/rootsApi";
import type {
  FetchBody,
  FetchJson,
  HealthJson,
  HealthWorktreeJson,
  SyncApi,
} from "../../clients/code/syncApi";
import {
  type BotCardRun,
  type BotRow,
  type BotsApi,
  BotsApiError,
} from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import { TEAM } from "../../components/Bots/team";
import { keyedSession } from "../../components/Kanban/cardStarts";
import { handoffThreadMessage, waitOverThreadMessage } from "../../components/Kanban/kanbanMessage";
import { UNDO_MS } from "../../components/Kanban/useCardAnswer";
import { t, tf } from "../../i18n/t";
import { resetRoots } from "../../state/sessionRoots";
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
import { fakePrActionsApi, fakePullsApi, pullJson } from "../projects/testProjects";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const ENGINEER = "00000000-0000-4000-8000-0000000000e1";
const CHECKER = "00000000-0000-4000-8000-0000000000c1";
const RUN_ID = "00000000-0000-4000-8000-0000000000f1";
const AT = "2026-12-05T00:00:00Z";
const TODO_REF = "kanban/start-me.md";
const REVIEW_REF = "kanban/fix-login.md";
const BRANCH = "viki/bot-20261205-a1b2c3";
const HEAD = "c".repeat(40);
const BASE_OID = "b".repeat(40);
const LINE = "- 2026-12-05 · engineer · review · this card · ready for review · none";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const seatProfile = (seat: string) => TEAM.find((s) => s.seat === seat)?.profileId ?? "";

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const pending = () => new Promise<never>(() => {});

function seatBot(botId: string, seat: string, name: string, over: Partial<BotRow> = {}): BotRow {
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

const engineer = seatBot(ENGINEER, "engineer", "Engineer", {
  card_runs: [],
} as Partial<BotRow>);

/** A Checker whose check of the review card's current Handoff passed (or none, for `[]`). */
function checker(runs?: BotCardRun[]): BotRow {
  return seatBot(CHECKER, "checker", "Checker", {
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

function botsApi(bots: BotRow[]) {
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
      chat_status: "idle",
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

const codeApi: CodeApi = {
  tree: pending,
  file: pending,
  search: pending,
  changes: pending,
  diff: pending,
  save: pending,
};

const profileApi: ProfileApi = {
  list: async () => [],
  get: pending,
  create: pending,
  revise: pending,
  archive: pending,
  duplicate: pending,
  compare: pending,
};

function launchApi() {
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

const reviewSource = (check: string) =>
  "---\ntype: card\nstatus: review\nmodified: 2026-12-05\n---\n\n" +
  "## Summary\nWhat: Fix the login.\n\n" +
  `## Check\n${check}\n` +
  `## Handoff\n${LINE}\n`;
const todoSource =
  "---\ntype: card\nstatus: todo\nmodified: 2026-12-05\n---\n\n## Summary\nWhat: Start me.\n";

const blockedSource =
  "---\ntype: card\nstatus: blocked\nmodified: 2026-12-05\n---\n\n## Summary\nWhat: Start me.\n\n" +
  "## Needs you\nPick one?\n- A. Ship now\n- B. Wait\n";

/** A todo (or blocked) code card and a review code card, both owned by the Engineer, project
 * `app`. */
function vaultApi(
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
const cardCopy: WorktreeJson = {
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

const rootsApi: RootsApi = {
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

const healthRow: HealthWorktreeJson = {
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

function syncApi() {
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

function cardLineApi() {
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
  } satisfies CardLineApi;
}

type VaultPolicy = "ordinary" | "protected" | "existing_readonly";

function shellApi(
  auto: readonly string[] = [],
  policy: VaultPolicy = "ordinary",
  manualVaults: readonly string[] | string = [],
  readOnly = false,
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
        "bots.max_tasks": 3,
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

function mount(
  options: {
    bots?: BotRow[];
    check?: string;
    todoStatus?: "todo" | "blocked" | "working";
    auto?: readonly string[];
    manualVaults?: readonly string[] | string;
    readOnly?: boolean;
    tags?: readonly string[];
    moreTodo?: readonly string[];
    /** The todo card's body, instead of the plain one. */
    source?: string;
    policy?: VaultPolicy;
    over?: Partial<AppProps>;
  } = {},
) {
  const { viki, socket } = fakeViki();
  const bots = botsApi(options.bots ?? [engineer, checker()]);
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
      shell={shellApi(options.auto, options.policy, options.manualVaults, options.readOnly)}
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
function openThreads({ launch, bots, viki, durable }: ReturnType<typeof mount>): string[] {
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
const sentText = (durable: ReturnType<typeof mount>["durable"]) =>
  [...durable.commands.values()].map((command) => command.text);

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}
const icons = () => within(screen.getByRole("navigation", { name: "Destinations" }));
async function openKanban(): Promise<void> {
  await settled();
  await click(icons().getByRole("button", { name: /^Kanban/ }));
  await settled();
}
const tileOf = (ref: string) => {
  const small = screen.getAllByText(ref).find((node) => node.closest(".kanban-card-ref"));
  return within(small?.closest("li") as HTMLElement);
};

test("AC-14: main.tsx makes the card-line client once and hands it to App", () => {
  // `here` stays a variable: Vite rewrites `new URL(literal, import.meta.url)` written inline.
  const here = import.meta.url;
  const source: string = readFileSync(fileURLToPath(new URL("../../main.tsx", here)), "utf-8");
  expect(source.match(/createCardLineApi\(token, fetch\)/g)).toHaveLength(1);
  expect(source).toContain("cardLineApi={cardLineApi}");
});

test("AC-14: Start claims the run on the server, then opens the thread with the claimed session id", async () => {
  const { line, launch } = mount();
  await openKanban();
  const start = await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" }));
  await click(start);
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const [vaultId, body] = line.start.mock.calls[0] ?? [];
  expect(vaultId).toBe(FAKE_WORKSPACE_ID);
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  // The thread opens under exactly the claimed id, for the Engineer, after the claim.
  const prepared = launch.prepare.mock.calls[0] ?? [];
  expect(prepared[0]).toBe(seatProfile("engineer"));
  expect(prepared[2]).toBe(body?.session_id);
  expect(prepared[6]).toBe(ENGINEER);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
}, 30_000);

test("AC-14: Publish reads the copy's health once, confirms, and sends exactly the read values", async () => {
  const { line, sync } = mount();
  await openKanban();
  const worktreeReads = () =>
    sync.health.mock.calls.filter((call) => call[1] === WORKTREE_ID).length;
  const publish = await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }));
  expect(worktreeReads()).toBe(0);
  await click(publish);

  const confirm = await screen.findByRole("alertdialog");
  expect(worktreeReads()).toBe(1);
  expect(confirm.textContent).toContain(
    `Push ${BRANCH} and open a draft pull request into main on GitHub, titled "Fix login", at commit ${HEAD.slice(0, 12)}?`,
  );
  expect(line.publish).not.toHaveBeenCalled();
  await click(within(confirm).getByRole("button", { name: "Publish" }));

  expect(line.publish).toHaveBeenCalledTimes(1);
  expect(line.publish.mock.calls[0]?.[0]).toBe(FAKE_WORKSPACE_ID);
  expect(line.publish.mock.calls[0]?.[1]).toEqual({
    ref: REVIEW_REF,
    worktree_id: WORKTREE_ID,
    policy_revision: 1,
    root_physical_id: "12:34",
    branch: BRANCH,
    base: "main",
    head_oid: HEAD,
    title: "Fix login",
  });
  expect(worktreeReads()).toBe(1);
}, 30_000);

test("AC-14: Approve, after the undo window, releases the card's worktree", async () => {
  const { line, vault } = mount();
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const approve = await screen.findByRole("button", { name: t("kanban.needs.approve") });
  await click(approve);
  await waitFor(() => expect(vault.saveNote).toHaveBeenCalledTimes(1));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  expect(line.release).not.toHaveBeenCalled();

  await act(async () => undo());
  await settled();

  expect(line.release).toHaveBeenCalledTimes(1);
  expect(line.release).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, { ref: REVIEW_REF });
}, 30_000);

test("AC-14: a card copy's Open card on the Projects tree opens Kanban with that card", async () => {
  mount();
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  const openCard = await waitFor(() => within(tree).getByRole("button", { name: "Open card" }));
  await click(openCard);

  expect(
    icons()
      .getByRole("button", { name: /^Kanban/ })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }))).toBe(
    tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }),
  );
}, 30_000);

test("the check launcher words an ungranted refusal under the card", async () => {
  const { bots } = mount({ bots: [engineer, checker([])], check: "" });
  bots.cardRun.mockRejectedValue(new BotsApiError(409, "ungranted"));
  await openKanban();
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalled());
  expect(bots.cardRun.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({ ref: REVIEW_REF, kind: "check" }),
  );
  expect(
    await waitFor(() => tileOf(REVIEW_REF).getByText(t("kanban.check.ungranted"))),
  ).toBeTruthy();
}, 30_000);

test("a project switched to Bots work on their own starts its todo card once, with auto and a kept session id on busy", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValueOnce(new CardLineApiError("auto_full"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    auto: true,
  });
  expect(launch.prepare).not.toHaveBeenCalled();
  // The busy answer arms the runner's one retry; it asks again with the same session id.
  const retry = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === 60_000);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => retry());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  expect(line.start).toHaveBeenCalledTimes(2);
  const [first, second] = line.start.mock.calls.map((call) => call[1]);
  expect(second?.session_id).toBe(first?.session_id);
  expect(second?.auto).toBe(true);
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(first?.session_id);
}, 30_000);

const retryTimer = (timeouts: { mock: { calls: unknown[][] } }) =>
  timeouts.mock.calls.find((args) => args[1] === 60_000);

test("R1: card_started is one call and the card is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValue(new CardLineApiError("card_started"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  // A refusal that is not a wait arms no retry, so nothing asks again.
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
}, 30_000);

test("R1: a lost answer (not the client's own error) is asked again later with the same session id", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  const retry = await waitFor(() => {
    const call = retryTimer(timeouts);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => retry());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  expect(line.start).toHaveBeenCalledTimes(2);
  const [first, second] = line.start.mock.calls.map((call) => call[1]);
  expect(second?.session_id).toBe(first?.session_id);
}, 30_000);

test.each(["auto_held", "auto_full"])(
  "N1: %s stops the pass, so one call on that read although other todo cards wait",
  async (code) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({
      auto: [CODE_ID],
      moreTodo: ["kanban/second.md", "kanban/third.md"],
    });
    line.start.mockRejectedValue(new CardLineApiError(code));
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
    await settled();
    await settled();
    expect(line.start).toHaveBeenCalledTimes(1);
    // It is kept as a wait: the one retry is armed.
    expect(retryTimer(timeouts)).toBeTruthy();
  },
  30_000,
);

test.each([
  "overloaded",
  "card_cleaning",
  "limit",
  "folder_busy",
  "provider_unavailable",
  "models_unread",
  "model_unlisted",
  "launch_blocked",
])(
  "%s is a wait: the card is asked again later with the same session id",
  async (code) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({ auto: [CODE_ID] });
    line.start.mockRejectedValueOnce(new CardLineApiError(code));
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
    const retry = await waitFor(() => {
      const call = retryTimer(timeouts);
      expect(call).toBeTruthy();
      return call?.[0] as () => void;
    });
    await act(async () => retry());
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(2));
    const [first, second] = line.start.mock.calls.map((call) => call[1]);
    expect(second?.session_id).toBe(first?.session_id);
  },
  30_000,
);

test("R1: a claim whose thread does not start is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  // The fake launch API's prepare refuses, so no thread starts after the claim lands.
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
  expect(launch.prepare).toHaveBeenCalledTimes(1);
}, 30_000);

/** A prepare answer the thread cannot start from: the right session, not launchable. */
const notLaunchable = async (_profile: string, _request: string, sessionId: string) =>
  ({ session_id: sessionId, launchable: false }) as never;

test("R1: a claim whose thread does not start is given back at once, with the claimed session id", async () => {
  const { line, launch } = mount({ auto: [CODE_ID] });
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  const claimed = line.start.mock.calls[0]?.[1];
  expect(line.unclaim).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, {
    ref: TODO_REF,
    session_id: claimed?.session_id,
  });
  // No signal: the give-back must still go out when the runner's own signal is aborted.
  expect(line.unclaim.mock.calls[0]?.[2]).toBeUndefined();
  expect(launch.prepare.mock.invocationCallOrder[0]).toBeLessThan(
    line.unclaim.mock.invocationCallOrder[0] ?? 0,
  );
}, 30_000);

test("R1: a lost give-back changes nothing: the card is still not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line } = mount({ auto: [CODE_ID] });
  line.unclaim.mockRejectedValue(new TypeError("Failed to fetch"));
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
}, 30_000);

test("an automatic start whose preview is not launchable gives the claim back and is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  launch.prepare.mockImplementation(notLaunchable);
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  expect(line.unclaim.mock.calls[0]?.[1].session_id).toBe(line.start.mock.calls[0]?.[1].session_id);
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
}, 30_000);

test("the owner's Start whose thread does not start gives the claim back and says it couldn't complete", async () => {
  const { line, launch } = mount();
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  const claimed = line.start.mock.calls[0]?.[1];
  expect(line.unclaim).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, {
    ref: TODO_REF,
    session_id: claimed?.session_id,
  });
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.unavailable"))).toBeTruthy();
}, 30_000);

test("the owner's Start whose preview is not launchable says the Bot's profile can't start a chat", async () => {
  const { line, launch } = mount();
  launch.prepare.mockImplementation(notLaunchable);
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.launch_blocked"))).toBeTruthy();
  expect(line.unclaim).toHaveBeenCalledTimes(1);
}, 30_000);

test("a Start with a card line client that has no unclaim still ends in the refusal's words", async () => {
  const { start } = cardLineApi();
  const partial = { start } as unknown as CardLineApi;
  mount({ over: { cardLineApi: partial } });
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.unavailable"))).toBeTruthy();
}, 30_000);

test("in a protected vault the card shows the dry run's words, asked for the owner's Start", async () => {
  const { line } = mount({ policy: "protected" });
  line.check.mockImplementation(async (_vaultId, cards) => cards.map(() => "model_unlisted"));
  await openKanban();
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.model_unlisted"))).toBeTruthy();
  const asked = line.check.mock.calls.find((call) => call[1].some((card) => card.ref === TODO_REF));
  expect(asked?.[0]).toBe(FAKE_WORKSPACE_ID);
  expect(asked?.[1]).toContainEqual({ ref: TODO_REF, bot_id: ENGINEER, auto: false });
  // The Start button stays: the note says why it would be refused.
  expect(tileOf(TODO_REF).getByRole("button", { name: "Start" })).toBeTruthy();
}, 30_000);

test("a switched-on project's todo card is checked as the automatic start", async () => {
  const { line } = mount({ auto: [CODE_ID] });
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  await openKanban();
  await waitFor(() => expect(line.check).toHaveBeenCalled());
  const asked = line.check.mock.calls.flatMap((call) => call[1]);
  expect(asked).toContainEqual({ ref: TODO_REF, bot_id: ENGINEER, auto: true });
}, 30_000);

test("a card line client with no check shows no dry run note and does not crash", async () => {
  const { start, publish, release } = cardLineApi();
  const partial = { start, publish, release } as unknown as CardLineApi;
  mount({ over: { cardLineApi: partial } });
  await openKanban();
  const tile = await waitFor(() => tileOf(TODO_REF));
  await tile.findByRole("button", { name: "Start" });
  expect(tile.queryByRole("alert")).toBeNull();
}, 30_000);

test("in a protected vault a switched-on project's todo card starts by itself", async () => {
  const { line } = mount({ auto: [CODE_ID], policy: "protected" });
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    auto: true,
  });
}, 30_000);

test("in a protected vault the Checker launcher checks a review card", async () => {
  const { bots } = mount({ bots: [engineer, checker([])], check: "", policy: "protected" });
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalled());
  expect(bots.cardRun.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({ ref: REVIEW_REF, kind: "check" }),
  );
}, 30_000);

test("a read-only vault starts and checks nothing by itself", async () => {
  const { line, bots } = mount({
    bots: [engineer, checker([])],
    check: "",
    auto: [CODE_ID],
    policy: "existing_readonly",
  });
  await settled();
  await settled();
  expect(line.start).not.toHaveBeenCalled();
  expect(bots.cardRun).not.toHaveBeenCalled();
}, 30_000);

test("a project that is not switched on starts nothing by itself", async () => {
  const { line } = mount();
  await openKanban();
  await tileOf(TODO_REF).findByRole("button", { name: "Start" });
  expect(line.start).not.toHaveBeenCalled();
}, 30_000);

test("R1: a busy wake of a code card claims its run through Start, then opens the thread under that id, with no late bind", async () => {
  const { line, launch, bots, socket } = mount({ todoStatus: "blocked" });
  await settled();
  // The Engineer's main chat is mid-turn, so the wake goes to a task thread.
  for (const seq of [1, 2]) {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [engineer.chat_session_id], others: [] },
      }),
    );
  }
  await act(async () =>
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: engineer.chat_session_id,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "Working", command: "", at: AT },
    }),
  );
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => undo());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(body?.session_id);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
  expect(bots.cardRun).not.toHaveBeenCalled();
  // The fake launch API's prepare refuses, so the claimed thread never starts: the claim goes back.
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  expect(line.unclaim).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, {
    ref: TODO_REF,
    session_id: body?.session_id,
  });
}, 30_000);

test.each(["card_changed", "vault_not_ordinary", "untrusted"])(
  "a busy wake whose Start answers %s goes the old way: a thread, then the late bind",
  async (code) => {
    const { line, launch, socket } = mount({ todoStatus: "blocked" });
    line.start.mockRejectedValueOnce(new CardLineApiError(code));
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
          data: { live: [engineer.chat_session_id], others: [] },
        }),
      );
    }
    await act(async () =>
      socket.receive({
        v: 2,
        type: "user.message",
        session_id: engineer.chat_session_id,
        generation: GENERATION,
        request_id: "",
        seq: 1,
        data: { text: "Working", command: "", at: AT },
      }),
    );
    await openKanban();
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    await click(await screen.findByRole("button", { name: "A · Ship now" }));
    const undo = await waitFor(() => {
      const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
      expect(call).toBeTruthy();
      return call?.[0] as () => void;
    });
    await act(async () => undo());
    await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
    expect(line.start).toHaveBeenCalledTimes(1);
    // Not claimed: the thread starts under its own session id, not the one Start was sent.
    expect(launch.prepare.mock.calls[0]?.[2]).not.toBe(line.start.mock.calls[0]?.[1].session_id);
    // Nothing was claimed, so nothing is given back.
    expect(line.unclaim).not.toHaveBeenCalled();
  },
  30_000,
);

const PLAIN = ["owner/engineer"];

test("a plain card's Start claims the run, then opens the thread under that id", async () => {
  const { line, launch } = mount({ tags: PLAIN, manualVaults: [FAKE_WORKSPACE_ID] });
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  const prepared = launch.prepare.mock.calls[0] ?? [];
  expect(prepared[2]).toBe(body?.session_id);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
}, 30_000);

test("a vault with no manual list starts its plain todo card by itself, and no project switch is needed", async () => {
  const { line } = mount({ tags: PLAIN });
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    auto: true,
  });
}, 30_000);

/** The cases where this vault's Bots don't work on their own, as App reads them. */
const VAULT_OFF: [string, Parameters<typeof mount>[0]][] = [
  ["the vault switched off", { manualVaults: [FAKE_WORKSPACE_ID] }],
  ["read-only settings", { readOnly: true }],
  ["an unreadable list", { manualVaults: "!unreadable" }],
  ["a read-only vault", { policy: "existing_readonly" }],
];

test("the dry run checks a plain todo card as the automatic start with no manual list", async () => {
  const { line } = mount({ tags: PLAIN });
  await openKanban();
  await waitFor(() =>
    expect(line.check.mock.calls.flatMap((call) => call[1])).toContainEqual({
      ref: TODO_REF,
      bot_id: ENGINEER,
      auto: true,
    }),
  );
}, 30_000);

test.each(VAULT_OFF.slice(0, 3))(
  "with %s the dry run checks a plain todo card as the owner's Start",
  async (_case, options) => {
    const { line } = mount({ tags: PLAIN, ...options });
    await openKanban();
    await waitFor(() => expect(line.check).toHaveBeenCalled());
    const asked = line.check.mock.calls.flatMap((call) => call[1]);
    expect(asked).toContainEqual({ ref: TODO_REF, bot_id: ENGINEER, auto: false });
    expect(asked).not.toContainEqual(expect.objectContaining({ auto: true }));
  },
  30_000,
);

async function openSettingsBots(): Promise<void> {
  await settled();
  await click(screen.getByRole("button", { name: "App menu" }));
  await click(screen.getByRole("menuitem", { name: /^Settings/ }));
  await click(screen.getByRole("tab", { name: "Bots" }));
}

test("Settings › Bots says this vault's Bots work on their own with no manual list", async () => {
  mount({ tags: PLAIN });
  await openSettingsBots();
  expect(await screen.findByText(t("settings.bots.vault_on"))).toBeTruthy();
}, 30_000);

test.each(VAULT_OFF)(
  "with %s Settings › Bots says off",
  async (_case, options) => {
    mount({ tags: PLAIN, ...options });
    await openSettingsBots();
    expect(await screen.findByText(t("settings.bots.vault_off"))).toBeTruthy();
    expect(screen.queryByText(t("settings.bots.vault_on"))).toBeNull();
  },
  30_000,
);

test("a plain todo card starts nothing by itself while the vault is switched off", async () => {
  const { line } = mount({ tags: PLAIN, auto: [CODE_ID], manualVaults: [FAKE_WORKSPACE_ID] });
  await openKanban();
  await tileOf(TODO_REF).findByRole("button", { name: "Start" });
  expect(line.start).not.toHaveBeenCalled();
});

/** The Engineer's main chat is mid-turn, so a wake of its card goes to a task thread. */
async function engineerBusy(socket: ReturnType<typeof mount>["socket"]): Promise<void> {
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
        data: { live: [engineer.chat_session_id], others: [] },
      }),
    );
  }
  await act(async () =>
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: engineer.chat_session_id,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "Working", command: "", at: AT },
    }),
  );
}

test("a busy wake of a plain card claims its run through Start first, with no late bind", async () => {
  const { line, launch, bots, socket } = mount({ todoStatus: "blocked", tags: PLAIN });
  await engineerBusy(socket);
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => undo());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(body?.session_id);
  expect(bots.cardRun).not.toHaveBeenCalled();
}, 30_000);

test("a Resume that goes through resumeCard (a card with two project tags) claims the run first, with no late bind", async () => {
  const stopped = seatBot(ENGINEER, "engineer", "Engineer", {
    card_runs: [
      {
        ref: TODO_REF,
        kind: "task",
        fixes: 0,
        state: "ended",
        started_at: "2026-12-05T10:01:00.000Z",
        ended_at: "2026-12-05T10:05:00.000Z",
      },
    ],
  } as Partial<BotRow>);
  const { line, launch, bots } = mount({
    bots: [stopped, checker()],
    todoStatus: "working",
    tags: ["owner/engineer", "project/app", "project/other"],
  });
  await openKanban();
  await click(await screen.findByRole("button", { name: /Resume/ }));
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(body?.session_id);
  expect(bots.cardRun).not.toHaveBeenCalled();
  // The fake launch API's prepare refuses, so the claimed thread never starts: the claim goes back.
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
}, 30_000);

test("a busy wake whose claim answers card_changed binds the run with cardRun before the message is submitted", async () => {
  const mounted = mount({ todoStatus: "blocked" });
  const order = openThreads(mounted);
  mounted.line.start.mockRejectedValueOnce(new CardLineApiError("card_changed"));
  await engineerBusy(mounted.socket);
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => undo());
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  // Not claimed: the thread is bound to the card by its own cardRun, before its first message.
  expect(mounted.bots.cardRun).toHaveBeenCalledTimes(1);
  expect(mounted.bots.cardRun.mock.calls[0]?.[1]).toEqual({
    session_id: mounted.launch.prepare.mock.calls[0]?.[2],
    ref: TODO_REF,
    kind: "task",
    thread_id: null,
    review_key: null,
  });
  expect(order).toEqual(["cardRun", "submit"]);
  expect(mounted.line.unclaim).not.toHaveBeenCalled();
}, 30_000);

test("a Resume whose claim answers card_changed binds the run with cardRun before the message is submitted", async () => {
  const stopped = seatBot(ENGINEER, "engineer", "Engineer", {
    card_runs: [
      {
        ref: TODO_REF,
        kind: "task",
        fixes: 0,
        state: "ended",
        started_at: "2026-12-05T10:01:00.000Z",
        ended_at: "2026-12-05T10:05:00.000Z",
      },
    ],
  } as Partial<BotRow>);
  const mounted = mount({
    bots: [stopped, checker()],
    todoStatus: "working",
    tags: ["owner/engineer", "project/app", "project/other"],
  });
  const order = openThreads(mounted);
  mounted.line.start.mockRejectedValueOnce(new CardLineApiError("card_changed"));
  await openKanban();
  await click(await screen.findByRole("button", { name: /Resume/ }));
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  expect(mounted.bots.cardRun).toHaveBeenCalledTimes(1);
  expect(mounted.bots.cardRun.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({ ref: TODO_REF, kind: "task" }),
  );
  expect(order).toEqual(["cardRun", "submit"]);
}, 30_000);

const HANDOFF = "- 2026-12-05 · engineer · todo · next part · ready · none";
const handedSource = (front = "") =>
  `---\ntype: card\nstatus: todo\nmodified: 2026-12-05\n${front}---\n\n## Summary\nWhat: Next part.\n\n## Handoff\n${HANDOFF}\n`;
/** The Engineer has ended a run of the card already, so the card's next start is a hand-off. */
const endedEngineer = seatBot(ENGINEER, "engineer", "Engineer", {
  card_runs: [
    {
      ref: TODO_REF,
      kind: "task",
      fixes: 0,
      state: "ended",
      started_at: "2026-12-05T10:01:00.000Z",
      ended_at: "2026-12-05T10:05:00.000Z",
    },
  ],
} as Partial<BotRow>);

test("an automatic hand-off start sends its start key under the keyed session id, with the hand-off text", async () => {
  const mounted = mount({
    auto: [CODE_ID],
    bots: [endedEngineer, checker()],
    source: handedSource(),
  });
  openThreads(mounted);
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  const key = sha(`${HANDOFF}\nengineer\n`);
  const session = await keyedSession(FAKE_WORKSPACE_ID, TODO_REF, key);
  expect(mounted.line.start).toHaveBeenCalledTimes(1);
  expect(mounted.line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: session,
    auto: true,
    start_key: key,
  });
  expect(mounted.launch.prepare.mock.calls[0]?.[2]).toBe(session);
  expect(sentText(mounted.durable)).toEqual([handoffThreadMessage(TODO_REF, true, false)]);
}, 30_000);

test("an automatic start of a card whose waits are over sends the wait-over text under its key", async () => {
  const mounted = mount({
    auto: [CODE_ID],
    bots: [endedEngineer, checker()],
    source: handedSource(`waits: "[[fix-login]]"\n`),
  });
  openThreads(mounted);
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  const key = sha(`${HANDOFF}\nengineer\nfix-login`);
  expect(mounted.line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: await keyedSession(FAKE_WORKSPACE_ID, TODO_REF, key),
    auto: true,
    start_key: key,
  });
  expect(sentText(mounted.durable)).toEqual([waitOverThreadMessage(TODO_REF, true, false)]);

  // The waited card's check passed, so its tile says handed, not waiting.
  await openKanban();
  const tile = await waitFor(() => tileOf(TODO_REF));
  await tile.findByText(tf("kanban.card.handed", { bot: "Engineer" }));
  expect(tile.queryByText(tf("kanban.card.waiting", { card: "fix-login" }))).toBeNull();
}, 30_000);

const publishedBody = {
  ref: REVIEW_REF,
  worktree_id: WORKTREE_ID,
  policy_revision: 1,
  root_physical_id: "12:34",
  branch: BRANCH,
  base: "main",
  head_oid: HEAD,
  title: "Fix login",
  auto: true,
};

test("a switched-on project's passed card is published once by itself, with auto, and not again on the next listing", async () => {
  const { line } = mount({ auto: [CODE_ID] });
  await waitFor(() => expect(line.publish).toHaveBeenCalledTimes(1));
  expect(line.publish.mock.calls[0]?.[0]).toBe(FAKE_WORKSPACE_ID);
  expect(line.publish.mock.calls[0]?.[1]).toEqual(publishedBody);
  // The publish reads Kanban again, and so does opening it: a newer listing asks for nothing.
  await settled();
  await openKanban();
  await settled();
  expect(line.publish).toHaveBeenCalledTimes(1);
}, 30_000);

test("the base is fetched with the folder's revision and root right before the automatic publish", async () => {
  const sync = syncApi();
  const { line } = mount({ auto: [CODE_ID], over: { syncApi: sync } });
  await waitFor(() => expect(line.publish).toHaveBeenCalledTimes(1));
  expect(sync.fetch).toHaveBeenCalledTimes(1);
  expect(sync.fetch.mock.calls[0]?.[0]).toBe(CODE_ID);
  expect(sync.fetch.mock.calls[0]?.[1]).toEqual({ policy_revision: 1, root_physical_id: "12:34" });
  expect(sync.fetch.mock.invocationCallOrder[0]).toBeLessThan(
    line.publish.mock.invocationCallOrder[0] ?? 0,
  );
  expect(line.publish.mock.calls[0]?.[1]).toEqual(publishedBody);
}, 30_000);

test.each([
  [
    "offline",
    () => Promise.resolve({ outcome: "offline", base: "origin/main", oid: null } as const),
  ],
  ["a thrown error", () => Promise.reject(new Error("lost"))],
])(
  "an automatic publish whose base fetch is %s publishes nothing and is asked again",
  async (_name, answer) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const sync = syncApi();
    sync.fetch.mockImplementation(answer);
    const { line } = mount({ auto: [CODE_ID], over: { syncApi: sync } });
    await waitFor(() => expect(sync.fetch).toHaveBeenCalledTimes(1));
    await settled();
    await settled();
    expect(line.publish).not.toHaveBeenCalled();
    expect(retryTimer(timeouts)).toBeDefined();
  },
  30_000,
);

test("the owner's Publish fetches nothing", async () => {
  const { line, sync } = mount();
  await openKanban();
  await click(await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" })));
  const confirm = await screen.findByRole("alertdialog");
  await click(within(confirm).getByRole("button", { name: "Publish" }));
  expect(line.publish).toHaveBeenCalledTimes(1);
  expect(sync.fetch).not.toHaveBeenCalled();
}, 30_000);

test("a project that is not switched on publishes nothing by itself", async () => {
  const { line, bots } = mount();
  await openKanban();
  await tileOf(REVIEW_REF).findByRole("button", { name: "Publish" });
  await settled();
  expect(bots.cardRun).not.toHaveBeenCalled();
  expect(line.publish).not.toHaveBeenCalled();
}, 30_000);

test("a card copy whose pull request read is unread publishes nothing, and the project's pull requests are asked for, once a minute at most", async () => {
  const pulls = fakePullsApi(WORKTREE_ID, null);
  pulls.api.project.mockRejectedValue(new PullsApiError("unavailable"));
  const { line } = mount({ auto: [CODE_ID], over: { pullsApi: pulls.api } });
  await waitFor(() => expect(pulls.api.project).toHaveBeenCalledTimes(1));
  expect(pulls.api.project.mock.calls[0]?.[0]).toBe(CODE_ID);
  await settled();
  await openKanban();
  await settled();
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(line.publish).not.toHaveBeenCalled();
}, 30_000);

test("a card copy whose pull request was closed is not published again by itself", async () => {
  const pulls = fakePullsApi(WORKTREE_ID, pullJson(HEAD, { state: "CLOSED" }));
  const { line } = mount({ auto: [CODE_ID], over: { pullsApi: pulls.api } });
  await waitFor(() => expect(pulls.api.project).toHaveBeenCalled());
  await settled();
  await openKanban();
  await settled();
  expect(line.publish).not.toHaveBeenCalled();
}, 30_000);

test("an open pull request is not published again by itself", async () => {
  const pulls = fakePullsApi(WORKTREE_ID, pullJson(HEAD));
  const { line } = mount({ auto: [CODE_ID], over: { pullsApi: pulls.api } });
  await waitFor(() => expect(pulls.api.project).toHaveBeenCalled());
  await settled();
  await openKanban();
  await settled();
  expect(line.publish).not.toHaveBeenCalled();
}, 30_000);

test.each([
  ["auto_held", true],
  ["auto_unchecked", false],
  ["card_busy", true],
  ["pr_busy", true],
  ["overloaded", true],
  ["unavailable", true],
  ["push_unknown", true],
  ["a plain Error", true],
  ["auto_off", false],
  ["pr_exists", false],
])(
  "a publish refused with %s is %s to be asked again",
  async (code, again) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({ auto: [CODE_ID] });
    line.publish.mockRejectedValue(
      code === "a plain Error" ? new Error("lost") : new CardLineApiError(code),
    );
    await waitFor(() => expect(line.publish).toHaveBeenCalledTimes(1));
    await settled();
    await settled();
    expect(line.publish).toHaveBeenCalledTimes(1);
    expect(retryTimer(timeouts) !== undefined).toBe(again);
  },
  30_000,
);

const mergeReview: ReviewApi = {
  review: pending,
  view: pending,
  commit: pending,
  integrate: pending,
  push: pending,
  check: pending,
};

/** The review card's copy on its worktree page, a pull request #41 ready to merge. */
async function openMergeConfirm(
  source?: (text: string) => string,
  outcome: "merged" | "queued" = "merged",
  extra: {
    /** What the merge cleaned up: null leaves the worktree (the page stays), a remove ends it. */
    cleanup?: "remove";
    /** The vault the card copy's card names, when not the active one. */
    cardVault?: string;
    /** The worktree is one a chat linked to the card, not the card's Bot copy. */
    linkedOnly?: boolean;
    /** Runs before the Merge click, with the mounted fakes. */
    before?: (mounted: ReturnType<typeof mount>) => void;
  } = {},
) {
  const prActions = fakePrActionsApi();
  prActions.merge.mockResolvedValue({
    outcome,
    number: 41,
    cleanup:
      extra.cleanup === "remove"
        ? {
            worktree_id: WORKTREE_ID,
            action: "remove",
            reason: "merged",
            idle_since: null,
            eligible_at: null,
            bytes: null,
          }
        : null,
  } as never);
  const cardVault = extra.cardVault;
  const { bot_copy: _copy, ...linked } = cardCopy;
  const mounted = mount({
    over: {
      pullsApi: fakePullsApi(WORKTREE_ID, pullJson(HEAD)).api,
      prActionsApi: prActions,
      reviewApi: mergeReview,
      ...(cardVault || extra.linkedOnly
        ? {
            rootsApi: {
              ...rootsApi,
              worktrees: async () => ({
                worktrees: [
                  {
                    ...(extra.linkedOnly ? { ...linked, origin: "ui" as const } : cardCopy),
                    card: { vault_id: cardVault ?? FAKE_WORKSPACE_ID, ref: REVIEW_REF },
                  },
                ],
                truncated: false,
              }),
            },
          }
        : {}),
    },
  });
  extra.before?.(mounted);
  if (source) {
    const original = mounted.vault.note as unknown as (id: string, ref: string) => Promise<unknown>;
    (mounted.vault as unknown as { note: unknown }).note = vi.fn(
      async (id: string, ref: string) => {
        const answer = (await original(id, ref)) as { note: { source: string; sha256: string } };
        return { note: { ...answer.note, source: source(answer.note.source) } };
      },
    );
  }
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(await waitFor(() => within(tree).getByRole("button", { name: "Merge #41" })));
  await settled();
  const page = screen.getByRole("region", { name: "fix-login" });
  await click(within(page).getByRole("button", { name: "Merge #41" }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Merge #41" }));
  await settled();
  return { ...mounted, prActions };
}

test("a merged card copy writes its card done with the Handoff line, then lets the worktree go", async () => {
  const { vault, line, prActions } = await openMergeConfirm();
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(vault.saveNote).toHaveBeenCalledTimes(1));
  const [vaultId, , , ref, text, expected] = vault.saveNote.mock.calls[0] as unknown as [
    string,
    number,
    string,
    string,
    string,
    string,
  ];
  expect(vaultId).toBe(FAKE_WORKSPACE_ID);
  expect(ref).toBe(REVIEW_REF);
  expect(expected).toBe("a".repeat(64));
  expect(text).toContain("status: done");
  expect(text).toMatch(
    /- \d{4}-\d{2}-\d{2} · owner · done · this card · merged PR #41 on its worktree page · none/,
  );
  expect(text).toContain(`${LINE}`);
  await waitFor(() =>
    expect(line.release).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, { ref: REVIEW_REF }),
  );
  expect(await screen.findByText(/The card is done\./)).toBeTruthy();
}, 30_000);

test("a queued merge writes nothing to the card", async () => {
  const { vault, line, prActions } = await openMergeConfirm(undefined, "queued");
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  await settled();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
}, 30_000);

test("a merged card that is not in review is left alone, with no card sentence at all", async () => {
  const { vault, line, prActions } = await openMergeConfirm((text) =>
    text.replace("status: review", "status: working"),
  );
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/^Merged PR #41\./)).toBeTruthy();
  expect(screen.queryByText(/Approve the card on Kanban to finish\./)).toBeNull();
  expect(screen.queryByText(/The card is done\./)).toBeNull();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
}, 30_000);

test("a merged card whose save hits a conflict says to approve on Kanban and keeps the worktree", async () => {
  const { vault, line } = await openMergeConfirm(undefined, "merged", {
    before: ({ vault: api }) => {
      api.saveNote.mockResolvedValueOnce({
        operation_id: "op-2",
        status: "conflict",
        cleanup_pending: false,
      } as never);
    },
  });
  expect(await screen.findByText(/Approve the card on Kanban to finish\./)).toBeTruthy();
  expect(screen.queryByText(/The card is done\./)).toBeNull();
  expect(vault.saveNote).toHaveBeenCalledTimes(1);
  await settled();
  expect(line.release).not.toHaveBeenCalled();
}, 30_000);

test("a merge that removes the worktree still tells the owner, on the Projects note, to approve a card that was not written", async () => {
  const { vault, line } = await openMergeConfirm(undefined, "merged", {
    cleanup: "remove",
    before: ({ vault: api }) => {
      api.saveNote.mockResolvedValueOnce({
        operation_id: "op-2",
        status: "conflict",
        cleanup_pending: false,
      } as never);
    },
  });
  const note = await screen.findByText(/The worktree is removed\./);
  expect(note.textContent).toBe("The worktree is removed. Approve the card on Kanban to finish.");
  expect(note.className).toContain("projects-note");
  expect(vault.saveNote).toHaveBeenCalledTimes(1);
  expect(line.release).not.toHaveBeenCalled();
}, 30_000);

test("a merge that removes the worktree says the card is done once it was written", async () => {
  const { vault } = await openMergeConfirm(undefined, "merged", { cleanup: "remove" });
  const note = await screen.findByText(/The worktree is removed\./);
  expect(note.textContent).toBe("The worktree is removed. The card is done.");
  expect(vault.saveNote).toHaveBeenCalledTimes(1);
}, 30_000);

test("a merge of a worktree a chat linked to the card, not its Bot copy, writes and releases nothing", async () => {
  const { vault, line, prActions } = await openMergeConfirm(undefined, "merged", {
    linkedOnly: true,
  });
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  await settled();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
  expect(screen.queryByText(/The card is done\./)).toBeNull();
}, 30_000);

test("a merged card of another vault is not written, and the page says to approve on Kanban", async () => {
  const { vault, line } = await openMergeConfirm(undefined, "merged", {
    cardVault: "99999999-9999-4999-8999-999999999999",
  });
  expect(await screen.findByText(/Approve the card on Kanban to finish\./)).toBeTruthy();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
}, 30_000);
