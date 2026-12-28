/**
 * The update notice in the app: newer vault files and differing team Bot text of the active vault,
 * on every page, with the page or chat that reviews each.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { emptyRails, fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { StarterPlan } from "../../clients/app/shellApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import type { ProfileLaunchApi } from "../../clients/profiles/profileLaunchApi";
import { TEAM } from "../../components/Bots/team";
import { TEAM_TEXT_HASH } from "../../components/Bots/teamText";
import { t, tf, tn } from "../../i18n/t";
import type { VaultApi } from "../../state/vaultApi";
import { SEEN_KEY } from "../../state/vaultUpdates";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  type FakeShellApi,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const STAMP = "2026-10-14T00:00:00.000Z";
const SEAT = TEAM[0] as (typeof TEAM)[number];

function plan(overrides: Partial<StarterPlan> = {}): StarterPlan {
  return {
    state: "available",
    from_version: 32,
    to_version: 33,
    notify: true,
    items: [],
    agents: null,
    ...overrides,
  };
}

const NO_RECORD = plan({ state: "none", from_version: null, notify: false });
const HAND_BUILT = plan({
  hand_built: true,
  items: [
    {
      path: "system/new-file.md",
      action: "add",
      text: "new text\n",
      diff: null,
    },
  ],
});

const SEATED: BotRow = {
  bot_id: "00000000-0000-4000-8000-000000000001",
  profile_id: SEAT.profileId,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: "00000000-0000-4000-8000-000000000003",
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: {
    revision: 1,
    archived: false,
    identity: { ...blankProfileDocument().identity, name: SEAT.starter.name },
  },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};

interface Setup {
  policy?: "ordinary" | "protected";
  plan?: (base?: number) => StarterPlan;
  bots?: BotRow[];
  /** The seat Bot's instructions; the shipped ones when absent. */
  instructions?: string;
  seen?: Record<string, unknown>;
  chatOnly?: boolean;
  code?: boolean;
}

function botApis({ bots = [], instructions = SEAT.starter.instructions }: Setup) {
  const botsApi = {
    list: vi.fn(async () => ({
      bots,
      scheduler: { state: "running", attended: true, paused: false },
    })),
    threads: vi.fn(async () => ({ threads: [], has_more: false })),
  } as unknown as BotsApi;
  const document = blankProfileDocument();
  document.identity.name = SEAT.starter.name;
  document.identity.purpose = SEAT.starter.purpose;
  document.instructions = instructions;
  const profileApi = {
    list: vi.fn(async () => []),
    get: vi.fn(async () => ({
      profile_id: SEAT.profileId,
      revision: 1,
      archived: false,
      document,
    })),
  } as unknown as ProfileApi;
  const launch = {
    capabilities: vi.fn(),
    models: vi.fn(async () => ({ models: [] })),
    prepare: vi.fn(),
    inspect: vi.fn(),
  } as unknown as ProfileLaunchApi;
  return { botsApi, profileApi, launch };
}

const vaultApi = () => {
  const pending = () => new Promise<never>(() => {});
  return {
    entries: pending,
    note: pending,
    backlinks: pending,
    history: pending,
    bookmarks: async () => ({ bookmarks: [] }),
    recovery: async () => [],
  } as unknown as VaultApi;
};

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

async function mount(setup: Setup = {}) {
  const policy = setup.policy ?? "ordinary";
  const workspace = workspaceFixture({
    policy,
    root_physical_id: "12:34",
    ...(setup.code ? { kind: "code" } : {}),
  });
  const settings = settingsFixture({ "onboarding.completed": true });
  (settings.effective as Record<string, unknown>)[SEEN_KEY] = JSON.stringify(
    setup.seen ? { [FAKE_WORKSPACE_ID]: setup.seen } : {},
  );
  const starterPlan = vi.fn(async (_id: string, base?: number) =>
    (setup.plan ?? (() => plan()))(base),
  );
  const shell: FakeShellApi = Object.assign(
    fakeShellApi({
      settings,
      capabilities: capabilitiesFixture({
        workspace: {
          shared_scratch: false,
          chat_only: setup.chatOnly === true,
          selected_id: FAKE_WORKSPACE_ID,
          active: {
            id: FAKE_WORKSPACE_ID,
            name: workspace.name,
            kind: workspace.kind,
            policy,
            source: "created",
            layout: "unknown",
            aliased: false,
            root_available: true,
          },
        },
      }),
      workspaces: {
        ...listingFixture([workspace]),
        active_id: FAKE_WORKSPACE_ID,
        selected_id: FAKE_WORKSPACE_ID,
        chat_only: setup.chatOnly === true,
      },
    }),
    { starterPlan },
  );
  const { viki, socket } = fakeViki();
  const { botsApi, profileApi, launch } = botApis(setup);
  render(
    <App
      viki={viki}
      rest={fakeRest({ rails: emptyRails() })}
      durable={fakeDurable()}
      shell={shell}
      vaultApi={vaultApi()}
      botsApi={botsApi}
      profileApi={profileApi}
      profileLaunchApi={launch}
    />,
  );
  await settled();
  const patches = () =>
    shell.calls
      .filter((call) => call.method === "patchSettings")
      .map((call) => call.args[2] as Record<string, unknown>)
      .filter((changes) => SEEN_KEY in changes)
      .map((changes) => JSON.parse(changes[SEEN_KEY] as string));
  return { shell, socket, starterPlan, patches };
}

async function click(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
  await settled();
}

const filesLine = (version = 33) => tf("vault_updates.files", { version });
const handLine = tf("vault_updates.files_hand_built", { version: 33 });
const botsLine = tn("vault_updates.bots", 1, { count: 1 });
const strip = (text: string) => screen.queryByText(text, { exact: false });

test.each(["ordinary", "protected"] as const)(
  "a starter vault behind (%s) is told on the chat and on another page",
  async (policy) => {
    await mount({ policy, bots: [SEATED], instructions: "changed by the owner" });
    expect(strip(filesLine())).toBeTruthy();
    expect(strip(botsLine)).toBeTruthy();

    await click(t("vault_updates.review_bots"));
    const selected = () =>
      screen.getByRole("tab", { selected: true, name: /Bots|Instructions/ }).textContent;
    expect(selected()?.startsWith(t("settings.tab.bots"))).toBe(true);
    expect(strip(filesLine())).toBeTruthy();
    expect(strip(botsLine)).toBeNull();

    await click(t("vault_updates.review_files"));
    expect(screen.getByRole("heading", { name: t("settings.starter.heading") })).toBeTruthy();
    expect(strip(filesLine())).toBeNull();
  },
);

test("Instructions and Persona plans a hand-built vault from its saved base", async () => {
  const { starterPlan } = await mount({
    plan: (base) => (base === undefined ? NO_RECORD : HAND_BUILT),
    bots: [SEATED],
    seen: { base: 32, starter: 33 },
  });
  expect(strip(handLine)).toBeNull();
  starterPlan.mockClear();
  await act(async () => {
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name: t("settings.tab.persona") }));
  });
  await settled();
  expect(starterPlan).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, 32);
  expect(screen.getByRole("button", { name: t("settings.starter.review_in_chat") })).toBeTruthy();
});

test("a hand-built vault that uses the team reviews in a new chat and sends nothing", async () => {
  const { socket } = await mount({
    plan: (base) => (base === undefined ? NO_RECORD : HAND_BUILT),
    bots: [SEATED],
    seen: { base: 32 },
  });
  expect(strip(handLine)).toBeTruthy();
  const sent = socket.sent.length;

  await click(t("vault_updates.review_chat"));
  const drafts = [...document.querySelectorAll("textarea")].map((box) => box.value);
  expect(drafts.some((text) => text.includes("Change nothing yet."))).toBe(true);
  expect(strip(handLine)).toBeNull();
  expect(socket.sent.slice(sent).filter((frame) => String(frame).includes("turn.send"))).toEqual(
    [],
  );
});

test("a hand-built vault without a seat Bot is told nothing and saves nothing", async () => {
  const { patches, starterPlan } = await mount({ plan: () => NO_RECORD });
  expect(starterPlan).toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: t("vault_updates.dismiss") })).toBeNull();
  expect(patches()).toEqual([]);
});

test("with no base yet, today's version is saved and no file notice shows", async () => {
  const { patches } = await mount({ plan: () => NO_RECORD, bots: [SEATED] });
  expect(patches()).toEqual([{ [FAKE_WORKSPACE_ID]: { base: 33 } }]);
  expect(screen.queryByRole("button", { name: t("vault_updates.dismiss") })).toBeNull();
});

test("Dismiss saves the version and the shipped Bot text", async () => {
  const { patches } = await mount({ bots: [SEATED], instructions: "changed by the owner" });
  await click(t("vault_updates.dismiss"));
  expect(patches()).toEqual([{ [FAKE_WORKSPACE_ID]: { starter: 33, team: TEAM_TEXT_HASH } }]);
  expect(screen.queryByRole("button", { name: t("vault_updates.dismiss") })).toBeNull();
});

test.each([
  ["Chat only", { chatOnly: true }],
  ["a code folder", { code: true }],
] as const)("%s gets no notice and no plan read", async (_name, setup) => {
  const { starterPlan } = await mount({
    ...setup,
    bots: [SEATED],
    instructions: "changed by the owner",
  });
  expect(screen.queryByRole("button", { name: t("vault_updates.dismiss") })).toBeNull();
  expect(starterPlan).not.toHaveBeenCalled();
});
