import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotLaunch, BotRow } from "../../clients/messaging/botsApi";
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
  expect(await screen.findByText("Automatic vault tasks are paused.")).toBeTruthy();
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
  for (const query of ["Bots", "project routing", "Codex", "Claude Code", "Bot agents"]) {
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
  expect(
    await screen.findByText(
      "Couldn't switch the model. Try again, or edit the profile in Bot settings.",
    ),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Switch to opus" })).toBeTruthy();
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
      ids: ["active"],
      writable: true,
      pending: null,
      failed: null,
      account: {
        status: { state: "signed_out", models: [], login_pending: false },
        busy: false,
        error: null,
        check: vi.fn(),
        signIn: vi.fn(),
        cancel: vi.fn(),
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
  expect(choose).toHaveBeenCalledWith("active", false);
});

test("an empty vault can open Manage Bots directly, even with project routes", async () => {
  const onManageBots = vi.fn();
  setup({ onManageBots });
  fireEvent.click(await screen.findByRole("button", { name: "Manage Bots" }));
  expect(onManageBots).toHaveBeenCalledTimes(1);
});
