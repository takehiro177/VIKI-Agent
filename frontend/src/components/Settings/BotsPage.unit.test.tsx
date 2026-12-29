import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotLaunch, BotRow } from "../../clients/messaging/botsApi";
import { ProfileApiError } from "../../clients/profiles/profileApi";
import { TEAM } from "../Bots/team";
import { resetHelp, useHelpHost } from "../Help/helpStore";
import { BotsPage } from "./BotsPage";
import { searchSettings } from "./SettingsSearch";

beforeEach(resetHelp);
afterEach(cleanup);

const projects = [
  { workspace_id: "p1", slug: "alpha" },
  { workspace_id: "p2", slug: "beta" },
  { workspace_id: "p3", slug: "gamma" },
];

const folders = [
  { workspace_id: "p1", name: "Alpha" },
  { workspace_id: "p2", name: "Beta" },
] as WorkspaceJson[];

function api(bots: BotRow[], withProjects = true) {
  return {
    list: vi.fn().mockResolvedValue({ bots, ...(withProjects ? { projects } : {}) }),
  };
}

function HelpHost() {
  useHelpHost();
  return null;
}

function setup(over: Partial<Parameters<typeof BotsPage>[0]> = {}, help = false) {
  const props = {
    botsApi: api([]),
    vaultId: "v1",
    folders,
    autoIds: new Set(["p1", "p2"]),
    onOpenProject: vi.fn(),
    ...over,
  };
  render(
    <>
      {help && <HelpHost />}
      <BotsPage {...props} />
    </>,
  );
  return props;
}

test("lists enabled projects without the rule list", async () => {
  setup();
  expect(screen.getByRole("heading", { level: 2, name: "Bots" })).toBeTruthy();
  expect(screen.queryByRole("listitem")).toBeNull();
  expect(await screen.findByText("project/alpha")).toBeTruthy();
  expect(screen.getByText("project/beta")).toBeTruthy();
  expect(screen.queryByText(/gamma/)).toBeNull();
  expect(screen.queryByText("Bots of this vault")).toBeNull();
});

test("only switched-on projects are listed; none shows the empty line", async () => {
  setup({ autoIds: new Set(["p2"]) });
  expect(await screen.findByText("project/beta")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open Alpha settings" })).toBeNull();
  cleanup();
  setup({ autoIds: new Set() });
  expect(await screen.findByText("Add a Bot from the Bots menu in the sidebar.")).toBeTruthy();
});

test("an older server's list without projects shows the empty line", async () => {
  setup({ botsApi: api([], false) });
  expect(await screen.findByText("Add a Bot from the Bots menu in the sidebar.")).toBeTruthy();
});

test("only a paused vault shows the link to its settings", async () => {
  const onOpenVault = vi.fn();
  setup({ onOpenVault });
  const paused = await screen.findByText("Automatic vault tasks are paused.");
  expect(paused.parentElement?.className).toBe("settings-row-label");
  expect(screen.getByRole("button", { name: "Open Vault settings" }).parentElement?.className).toBe(
    "settings-row-control",
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Vault settings" }));
  expect(onOpenVault).toHaveBeenCalledTimes(1);
  cleanup();
  setup({ vaultAuto: true, onOpenVault });
  await screen.findByText("project/alpha");
  expect(screen.queryByRole("button", { name: "Open Vault settings" })).toBeNull();
});

test("the open button calls its handler", async () => {
  const props = setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open Alpha settings" }));
  expect(props.onOpenProject).toHaveBeenCalledWith("p1");
});

test("no vault, no api, loading and error states", async () => {
  setup({ vaultId: null });
  expect(screen.getByText("Open a vault to see its Bots.")).toBeTruthy();
  cleanup();
  setup({ botsApi: null });
  expect(screen.getByText("Bots aren't available in this window.")).toBeTruthy();
  cleanup();
  setup({ botsApi: { list: vi.fn(() => new Promise<never>(() => {})) } });
  expect(screen.getByRole("status")).toBeTruthy();
  cleanup();
  setup({ botsApi: { list: vi.fn().mockRejectedValue(new Error("x")) } });
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText(/couldn't be read/)).toBeTruthy();
});

test("Bots settings omit the card guide even when Help is available", async () => {
  setup({}, true);
  await screen.findByText("project/alpha");
  expect(screen.queryByRole("button", { name: "How cards start by themselves" })).toBeNull();
});

test("settings search for Bots and project routing finds the bots page", () => {
  for (const query of [
    "Bots",
    "project routing",
    "Codex",
    "Claude Code",
    "Bot agents",
    "thinking level",
    "Bot models",
  ]) {
    expect(searchSettings({}, query).map((group) => group.page)).toContain("bots");
  }
});

test("the page makes no write call", async () => {
  const botsApi = api([]);
  setup({ botsApi });
  await screen.findByText("project/alpha");
  expect(Object.keys(botsApi)).toEqual(["list"]);
});

test("a seat Bot whose profile differs from its starter shows the Team text card; Compare opens it", async () => {
  const seat = TEAM.find((s) => s.starter && s.profileId) as (typeof TEAM)[number];
  const bot = {
    bot_id: "seat-bot",
    workspace_id: "v1",
    profile_id: seat.profileId,
    profile: { revision: 1, archived: false, identity: { name: seat.name } },
    launch: null,
  } as BotRow;
  const read = {
    profile_id: seat.profileId,
    revision: 1,
    archived: false,
    document: {
      identity: { name: seat.name, purpose: `${seat.starter?.purpose} old` },
      instructions: seat.starter?.instructions,
    },
  };
  const profileApi = { get: vi.fn().mockResolvedValue(read), revise: vi.fn() };
  const onOpenProfile = vi.fn();
  setup({ botsApi: api([bot]), profileApi, onOpenProfile });
  expect(await screen.findByText("Team text")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(onOpenProfile).toHaveBeenCalledWith(seat.profileId);
});

const PROFILE = "11111111-1111-4111-8111-111111111111";

function stuck(over: Partial<BotLaunch> = {}, id = "b1"): BotRow {
  return {
    bot_id: id,
    workspace_id: "v1",
    profile_id: PROFILE,
    profile: { revision: 3, archived: false, identity: { name: "Engineer" } },
    launch: {
      code: "model_unlisted",
      field: "runtime.model",
      reason: "model_unobserved",
      model: "opus[1m]",
      closest: "opus",
      ...over,
    },
  } as BotRow;
}

function definition(revision = 3, model: string | null = "opus[1m]") {
  return {
    profile_id: PROFILE,
    revision,
    document: { instructions: "keep", runtime: { provider: "claude", model, effort: "high" } },
  };
}

function profiles(get = definition()) {
  return {
    get: vi.fn().mockResolvedValue(get),
    revise: vi.fn().mockResolvedValue({ profile_id: PROFILE, revision: 4, state_revision: 1 }),
  };
}

test("Bots that can't start are listed with their words; a startable Bot is not", async () => {
  const ready = { ...stuck(), bot_id: "b2", launch: null } as BotRow;
  const rows = [
    stuck(),
    stuck({ code: "models_unread", closest: null }, "b3"),
    stuck({ code: "provider_unavailable", closest: null }, "b4"),
    stuck(
      { code: "launch_blocked", field: "runtime.effort", reason: "unsupported", closest: null },
      "b5",
    ),
    ready,
  ];
  setup({ botsApi: api(rows), profileApi: profiles() });
  expect(await screen.findByText("Bots that can't start a chat")).toBeTruthy();
  expect(
    screen.getByText("Its profile pins opus[1m], which Claude Code doesn't list now."),
  ).toBeTruthy();
  expect(screen.getByText(/hasn't read Claude Code's model list/)).toBeTruthy();
  expect(screen.getByText(/Claude Code isn't ready to start chats/)).toBeTruthy();
  expect(screen.getByText(/profile can't start a chat now/)).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Switch to opus" }).length).toBe(1);
  cleanup();
  setup({ botsApi: api([ready]) });
  await screen.findByText("project/alpha");
  expect(screen.queryByText("Bots that can't start a chat")).toBeNull();
});

test("Switch to opus revises once at the read revision with only the model changed", async () => {
  const profileApi = profiles();
  setup({ botsApi: api([stuck()]), profileApi });
  const button = await screen.findByRole("button", { name: "Switch to opus" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText("Switched to opus.")).toBeTruthy();
  expect(profileApi.get).toHaveBeenCalledWith(PROFILE);
  expect(profileApi.revise).toHaveBeenCalledTimes(1);
  expect(profileApi.revise).toHaveBeenCalledWith(
    PROFILE,
    expect.stringMatching(/^[0-9a-f-]{36}$/),
    3,
    { instructions: "keep", runtime: { provider: "claude", model: "opus", effort: "high" } },
  );
});

test("a changed revision or model saves nothing", async () => {
  for (const changed of [definition(4), definition(3, "sonnet")]) {
    const profileApi = profiles(changed);
    setup({ botsApi: api([stuck()]), profileApi });
    fireEvent.click(await screen.findByRole("button", { name: "Switch to opus" }));
    expect(await screen.findByText("This profile changed. Open this page again.")).toBeTruthy();
    expect(profileApi.revise).not.toHaveBeenCalled();
    cleanup();
  }
});

test("a failed save says so and leaves the button for another try", async () => {
  const profileApi = profiles();
  profileApi.revise.mockRejectedValue(new Error("x"));
  setup({ botsApi: api([stuck()]), profileApi });
  fireEvent.click(await screen.findByRole("button", { name: "Switch to opus" }));
  expect(await screen.findByText(/^Couldn't confirm the switch\./)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Switch to opus" })).toBeTruthy();
});

test("a switch that landed without its answer leaves the list of Bots that can't start", async () => {
  const profileApi = {
    ...profiles(),
    list: vi.fn().mockResolvedValue([]),
  };
  profileApi.revise.mockRejectedValue(new ProfileApiError(408, "intake_timeout"));
  const botsApi = api([stuck()]);
  setup({ botsApi, profileApi });
  const button = await screen.findByRole("button", { name: "Switch to opus" });
  botsApi.list.mockResolvedValue({ bots: [{ ...stuck(), launch: null }], projects });
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByText("Bots that can't start a chat")).toBeNull());
});

test("no button without a closest model or without a profile client", async () => {
  setup({ botsApi: api([stuck({ closest: null })]), profileApi: profiles() });
  await screen.findByText("Bots that can't start a chat");
  expect(screen.queryByRole("button", { name: /Switch to/ })).toBeNull();
  cleanup();
  setup({ botsApi: api([stuck()]) });
  await screen.findByText("Bots that can't start a chat");
  expect(screen.queryByRole("button", { name: /Switch to/ })).toBeNull();
});

test("projects are Settings rows: name as label, tag as description, button in the control", async () => {
  setup();
  await screen.findByText("project/alpha");
  const found = screen.getByText("Alpha", { selector: ".settings-row-label span" });
  const alpha = found.closest(".settings-row") as HTMLElement;
  expect(alpha.querySelector(".settings-row-desc")?.textContent).toBe("project/alpha");
  expect(alpha.querySelector(".settings-row-control button")?.textContent).toContain("Alpha");
  expect(document.querySelectorAll("ul").length).toBe(0);
});

test("without routes, the active vault can edit its Bot profiles directly", async () => {
  const onOpenProfile = vi.fn();
  const current = { ...stuck(), launch: null };
  const other = { ...current, workspace_id: "other", bot_id: "other" };
  setup({ botsApi: api([current, other], false), onOpenProfile });
  fireEvent.click(await screen.findByRole("button", { name: "Edit Engineer profile" }));
  expect(onOpenProfile).toHaveBeenCalledWith(PROFILE);
  expect(screen.queryByText("Project routing")).toBeNull();
});

test("selects agents only in this vault and drops stale Claude model warnings", async () => {
  const choose = vi.fn();
  const openProviders = vi.fn();
  const bot = stuck({}, "active");
  const elsewhere = { ...bot, workspace_id: "another", bot_id: "other" };
  setup({
    botsApi: api([bot, elsewhere]),
    profileApi: profiles(),
    agents: {
      picked: new Map([["active", "codex"]]),
      writable: true,
      pending: null,
      failed: null,
      accounts: {
        codex: {
          status: { state: "signed_out", models: [], login_pending: false },
          busy: false,
          error: null,
          check: vi.fn(),
          signIn: vi.fn(),
          cancel: vi.fn(),
        },
      },
      openProviders,
      choose,
    },
  });
  const agent = (await screen.findByRole("combobox", {
    name: "Agent for Engineer",
  })) as HTMLSelectElement;
  expect(agent.value).toBe("codex");
  expect(screen.queryByRole("button", { name: "Switch to opus" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open Providers" }));
  expect(openProviders).toHaveBeenCalledTimes(1);
  fireEvent.change(agent, { target: { value: "claude" } });
  expect(choose).toHaveBeenCalledWith("active", "claude");
});

test("an empty vault can open Manage Bots directly, even with project routes", async () => {
  const onManageBots = vi.fn();
  setup({ onManageBots });
  fireEvent.click(await screen.findByRole("button", { name: "Manage Bots" }));
  expect(onManageBots).toHaveBeenCalledTimes(1);
});

test("Codex choices follow this model and reset effort when switching models", async () => {
  const save = vi.fn();
  const option = (value: string, efforts: string[]) => ({
    value,
    label: value,
    description: "",
    reasoning_efforts: efforts,
    default_reasoning_effort: efforts[0] ?? null,
    is_default: value === "first",
  });
  setup({
    botsApi: api([{ ...stuck(), launch: null }]),
    agents: {
      picked: new Map([["b1", "codex"]]),
      writable: true,
      pending: null,
      failed: null,
      choose: vi.fn(),
      openProviders: vi.fn(),
      models: new Map([["b1", { codex: { model: "second", effort: "high" } }]]),
      chooseModel: save,
      accounts: {
        codex: {
          status: {
            state: "ready",
            login_pending: false,
            models: [option("first", ["low"]), option("second", ["medium", "high"])],
          },
          busy: false,
          error: null,
          check: vi.fn(),
          signIn: vi.fn(),
          cancel: vi.fn(),
        },
      },
    },
  });
  const model = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Model for Engineer",
  });
  const effort = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Thinking level for Engineer",
  });
  expect(model.value).toBe("second");
  expect(effort.value).toBe("high");
  expect(Array.from(effort.options, (o) => o.value)).toEqual(["", "medium", "high"]);
  fireEvent.change(effort, { target: { value: "medium" } });
  expect(save).toHaveBeenCalledWith("b1", { model: "second", effort: "medium" });
  fireEvent.change(model, { target: { value: "first" } });
  expect(save).toHaveBeenCalledWith("b1", { model: "first", effort: null });
});

test("Claude model edits preserve the profile, use the current revision and refuse stale writes", async () => {
  const saved = definition(3, "opus");
  const profileApi = {
    ...profiles(saved),
    list: vi
      .fn()
      .mockResolvedValue([{ profile_id: PROFILE, revision: 3, runtime: saved.document.runtime }]),
  };
  const models = vi.fn().mockResolvedValue({
    status: "supported",
    models: [
      { value: "opus", label: "Opus" },
      { value: "sonnet", label: "Sonnet" },
    ],
  });
  setup({
    botsApi: api([{ ...stuck(), launch: null }]),
    profileApi,
    launchApi: { models },
    onOpenProfile: vi.fn(),
  });
  const model = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Model for Engineer",
  });
  await screen.findByRole("option", { name: "Sonnet" });
  expect(model.value).toBe("opus");
  const effort = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Thinking level for Engineer",
  });
  expect(effort.value).toBe("high");
  fireEvent.change(model, { target: { value: "sonnet" } });
  await waitFor(() =>
    expect(profileApi.revise).toHaveBeenCalledWith(PROFILE, expect.any(String), 3, {
      ...saved.document,
      runtime: { ...saved.document.runtime, model: "sonnet" },
    }),
  );
  await waitFor(() => expect(model.value).toBe("sonnet"));
  profileApi.get.mockResolvedValueOnce(definition(5, "other"));
  fireEvent.change(effort, { target: { value: "medium" } });
  await screen.findByText(/profile changed/i);
  expect(profileApi.revise).toHaveBeenCalledTimes(1);
});

test("updating team text refreshes the revision before the next thinking level change", async () => {
  const seat = TEAM.find((s) => s.starter && s.profileId);
  if (!seat?.profileId || !seat.starter) throw new Error("Missing seat");
  const id = seat.profileId;
  const bot = { ...stuck(), profile_id: id, launch: null };
  const saved = definition();
  const current = {
    ...saved,
    profile_id: id,
    document: { ...saved.document, identity: { name: "Engineer", purpose: "Old text" } },
  };
  const profileApi = {
    get: vi.fn().mockImplementation(async () => ({ ...current })),
    revise: vi.fn().mockImplementation(async (_id, _command, _revision, document) => {
      current.document = document;
      current.revision += 1;
      return { profile_id: id, revision: current.revision, state_revision: 1 };
    }),
    list: vi
      .fn()
      .mockImplementation(async () => [
        { profile_id: id, revision: current.revision, runtime: current.document.runtime },
      ]),
  };
  setup({ botsApi: api([bot]), profileApi, onOpenProfile: vi.fn() });
  await screen.findByRole("combobox", { name: "Thinking level for Engineer" });
  fireEvent.click(await screen.findByRole("button", { name: "Update all" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Update all" })).toBeNull());
  fireEvent.change(screen.getByRole("combobox", { name: "Thinking level for Engineer" }), {
    target: { value: "low" },
  });
  await waitFor(() => expect(profileApi.revise).toHaveBeenCalledTimes(2));
  expect(current.document.identity.purpose).toBe(seat.starter.purpose);
  expect(current.document.runtime.effort).toBe("low");
});

test("a pending refresh keeps the other Bot's controls in place and explains an unverified catalog", async () => {
  const first = { ...stuck(), launch: null };
  if (!first.profile) throw new Error("Missing Bot profile");
  const second = {
    ...stuck({}, "b2"),
    profile_id: "second",
    profile: { ...first.profile, identity: { ...first.profile.identity, name: "Writer" } },
    launch: null,
  };
  const saved = definition(3, null);
  const profileApi = {
    ...profiles(saved),
    list: vi
      .fn()
      .mockResolvedValueOnce(
        [PROFILE, "second"].map((profile_id) => ({
          profile_id,
          revision: 3,
          runtime: saved.document.runtime,
        })),
      )
      .mockImplementation(() => new Promise<never>(() => {})),
  };
  setup({
    botsApi: api([first, second]),
    profileApi,
    launchApi: { models: vi.fn().mockResolvedValue({ status: "unverified", models: [] }) },
    onOpenProfile: vi.fn(),
  });
  const untouched = await screen.findByRole("combobox", { name: "Thinking level for Writer" });
  fireEvent.change(screen.getByRole("combobox", { name: "Thinking level for Engineer" }), {
    target: { value: "low" },
  });
  await waitFor(() => expect(profileApi.list).toHaveBeenCalledTimes(2));
  expect(untouched.isConnected).toBe(true);
  expect(screen.getAllByText("Claude Code models are unverified.")).toHaveLength(2);
});

test("the agent stays on Claude until a pending save settles and errors stay on the row", async () => {
  const saved = definition(3, "opus");
  let reject!: (error: Error) => void;
  const pending = new Promise<never>((_, fail) => {
    reject = fail;
  });
  const profileApi = {
    ...profiles(saved),
    list: vi
      .fn()
      .mockResolvedValue([{ profile_id: PROFILE, revision: 3, runtime: saved.document.runtime }]),
    revise: vi.fn().mockReturnValue(pending),
  };
  setup({
    botsApi: api([{ ...stuck(), launch: null }]),
    profileApi,
    agents: {
      picked: new Map(),
      writable: true,
      pending: null,
      failed: null,
      choose: vi.fn(),
      openProviders: vi.fn(),
      accounts: {
        codex: {
          status: null,
          busy: false,
          error: null,
          check: vi.fn(),
          signIn: vi.fn(),
          cancel: vi.fn(),
        },
      },
    },
  });
  const level = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Thinking level for Engineer",
  });
  const agent = screen.getByRole<HTMLSelectElement>("combobox", { name: "Agent for Engineer" });
  fireEvent.change(level, { target: { value: "medium" } });
  await waitFor(() => expect(profileApi.revise).toHaveBeenCalledOnce());
  expect(agent.disabled).toBe(true);
  reject(new Error("write failed"));
  await screen.findByText(/Couldn't save this profile/);
  expect(agent.disabled).toBe(false);
  expect(level.value).toBe("high");
});

test("the profile list starts with the Bot rows instead of after them", () => {
  const profileApi = { ...profiles(), list: vi.fn(() => new Promise<never>(() => {})) };
  setup({
    botsApi: { list: vi.fn(() => new Promise<never>(() => {})) },
    profileApi,
    onOpenProfile: vi.fn(),
  });
  expect(profileApi.list).toHaveBeenCalledTimes(1);
});

test("no catalog request when the saved profile is unavailable", async () => {
  const models = vi.fn().mockResolvedValue({ status: "unverified", models: [] });
  setup({
    botsApi: api([{ ...stuck(), launch: null }]),
    profileApi: { ...profiles(), list: vi.fn().mockResolvedValue([]) },
    onOpenProfile: vi.fn(),
    launchApi: { models },
  });
  await screen.findByText("Profile unavailable");
  expect(models).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Edit Engineer profile" })).toBeTruthy();
});

test("profiles that can't be read say so and can be read again", async () => {
  const list = vi.fn().mockRejectedValue(new Error("busy"));
  setup({
    botsApi: api([{ ...stuck(), launch: null }]),
    profileApi: { ...profiles(), list },
    onOpenProfile: vi.fn(),
  });
  await screen.findByText("The profiles couldn't be read.");
  expect(screen.queryByText("Profile unavailable")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
});
