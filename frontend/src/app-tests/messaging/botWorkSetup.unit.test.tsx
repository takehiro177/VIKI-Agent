/**
 * Bot work setup as App wires it: Settings > Bots lists the switched-on project with its card tag
 * (from the Bots list's `projects`), and a tagged todo card whose owner seat has a Bot with no
 * project shows Start, with no Bot-settings button on the card.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { CardLineApi } from "../../clients/code/cardLineApi";
import type { CodeApi } from "../../clients/code/codeApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import { TEAM } from "../../components/Bots/team";
import { resetRoots } from "../../state/sessionRoots";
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

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const ENGINEER = "00000000-0000-4000-8000-0000000000e1";
const AT = "2026-12-05T00:00:00Z";
const TODO_REF = "kanban/start-me.md";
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

/** The Engineer seat's Bot, with no project. */
function engineerBot(): BotRow {
  const identity = blankProfileDocument().identity;
  identity.name = "Engineer";
  return {
    bot_id: ENGINEER,
    profile_id: seatProfile("engineer"),
    workspace_id: FAKE_WORKSPACE_ID,
    chat_session_id: `${ENGINEER.slice(0, -2)}55`,
    state_revision: 1,
    created_at: AT,
    updated_at: AT,
    profile: { revision: 1, archived: false, identity },
    workspace: { name: "My notes", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "not_connected" },
    latest_delivery: null,
    card_runs: [],
  } as unknown as BotRow;
}

const botsApi = {
  groups: vi.fn(),
  removeGroup: vi.fn().mockResolvedValue(undefined),
  threads: vi.fn().mockResolvedValue({ bot_id: ENGINEER, threads: [], has_more: false }),
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  chat: vi.fn(),
  newChat: vi.fn(),
  setDelivery: vi.fn(),
  remove: vi.fn(),
  reset: vi.fn(),
  cardRun: vi.fn(),
} as unknown as BotsApi;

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

const launchApi = {
  capabilities: vi.fn(),
  models: vi.fn(),
  prepare: vi.fn(async () => {
    throw new ProfileLaunchApiError(409, "conflict");
  }),
  inspect: async () => {
    throw new ProfileLaunchApiError(404, "not_found");
  },
} as unknown as ProfileLaunchApi;

const cardLineApi = {
  start: vi.fn(),
  publish: vi.fn(),
  release: vi.fn(),
} as unknown as CardLineApi;

const todoSource =
  "---\ntype: card\nstatus: todo\nmodified: 2026-12-05\n---\n\n## Summary\nWhat: Start me.\n";

/** One todo card owned by the Engineer, tagged project/app. */
function vaultApi() {
  return {
    entries: vi.fn().mockResolvedValue({
      entries: [{ ref: TODO_REF, modified: Date.parse("2026-12-05T10:00:00.000Z") / 1000 }],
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
          display_title: "Start me",
          title_source: "title",
          tags: ["owner/engineer", "project/app"],
          type: "card",
          status: "todo",
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi.fn(async () => ({ note: { source: todoSource, sha256: "a".repeat(64) } })),
    saveNote: vi.fn(),
    backlinks: vi.fn(pending),
    history: vi.fn(pending),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
    recovery: async () => [],
  } as unknown as VaultApi;
}

function shellApi() {
  const vault = workspaceFixture({ root_physical_id: "1:2" });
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
      effective: {
        ...fixture.effective,
        "bots.max_tasks": 3,
        "bots.auto_projects": JSON.stringify([CODE_ID]),
      },
    },
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: vault.name,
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
      ...listingFixture([vault, code]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
}

function mount() {
  vi.mocked(botsApi.list).mockResolvedValue({
    bots: [engineerBot()],
    projects: [{ workspace_id: CODE_ID, slug: "app" }],
    scheduler: { state: "running", attended: true, paused: false },
  } as unknown as Awaited<ReturnType<BotsApi["list"]>>);
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [] })}
      durable={fakeDurable()}
      shell={shellApi()}
      codeApi={codeApi}
      botsApi={botsApi}
      profileApi={profileApi}
      profileLaunchApi={launchApi}
      cardLineApi={cardLineApi}
      vaultApi={vaultApi()}
    />,
  );
  act(() => socket.open());
}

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

async function openSettingsBots(): Promise<void> {
  await settled();
  await click(screen.getByRole("button", { name: "App menu" }));
  await click(screen.getByRole("menuitem", { name: /^Settings/ }));
  await click(screen.getByRole("tab", { name: "Bots" }));
}

test("Settings > Bots lists the switched-on project with its card tag", async () => {
  mount();
  await openSettingsBots();
  await waitFor(() => expect(screen.getByText("Card tag: project/app")).toBeTruthy());
  expect(screen.queryByText("No Bot of this vault has this project.")).toBeNull();
});

test("a tagged todo card of a Bot with no project shows Start and no Bot-settings button", async () => {
  mount();
  await settled();
  await click(icons().getByRole("button", { name: /^Kanban/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeTruthy());
  expect(screen.queryByRole("button", { name: "Open Engineer's settings" })).toBeNull();
});
