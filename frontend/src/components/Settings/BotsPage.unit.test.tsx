import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import { resetHelp, useHelpHost, useHelpTarget } from "../Help/helpStore";
import { BotsPage } from "./BotsPage";
import { searchSettings } from "./SettingsSearch";

beforeEach(resetHelp);
afterEach(cleanup);

function bot(
  id: string,
  name: string,
  folder?: { id: string; name: string; slug?: string },
): BotRow {
  return {
    bot_id: id,
    profile_id: `p-${id}`,
    workspace_id: "v1",
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "slate", shape: "rounded" },
    },
    ...(folder
      ? { code_folder: { workspace_id: folder.id, name: folder.name, slug: folder.slug } }
      : {}),
  } as BotRow;
}

const folders = [
  { workspace_id: "p1", name: "Alpha" },
  { workspace_id: "p2", name: "Beta" },
] as WorkspaceJson[];

function api(bots: BotRow[]) {
  return { list: vi.fn().mockResolvedValue({ bots }) };
}

function Host(props: { onHelp?: boolean }) {
  return props.onHelp ? <HelpHost /> : null;
}
function HelpHost() {
  useHelpHost();
  const target = useHelpTarget();
  return <output data-testid="help">{target ? JSON.stringify(target) : ""}</output>;
}

function setup(over: Partial<Parameters<typeof BotsPage>[0]> = {}, help = false) {
  const props = {
    botsApi: api([
      bot("e", "Engineer", { id: "p1", name: "Alpha", slug: "alpha" }),
      bot("w", "Writer"),
    ]),
    vaultId: "v1",
    folders,
    autoIds: new Set(["p1", "p2"]),
    onOpenProject: vi.fn(),
    onOpenBotSettings: vi.fn(),
    onOpenBots: vi.fn(),
    ...over,
  };
  render(
    <>
      <Host onHelp={help} />
      <BotsPage {...props} />
    </>,
  );
  return props;
}

test("lists rules, switched-on projects with holders, and Bots with project or None", async () => {
  setup();
  expect(screen.getByRole("heading", { level: 2, name: "Bots" })).toBeTruthy();
  expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(3);
  expect(await screen.findByText("Has it: Engineer")).toBeTruthy();
  expect(screen.getByText("No Bot of this vault has this project.")).toBeTruthy();
  expect(screen.getByText("Project: Alpha")).toBeTruthy();
  expect(screen.getByText("Card tag: project/alpha")).toBeTruthy();
  expect(screen.getByText("Project: None")).toBeTruthy();
});

test("only switched-on projects are listed; none shows the empty line", async () => {
  setup({ autoIds: new Set(["p2"]) });
  expect(await screen.findByText("No Bot of this vault has this project.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open Alpha settings" })).toBeNull();
  cleanup();
  setup({ autoIds: new Set() });
  expect(await screen.findByText("No project is switched to Bots work on their own.")).toBeTruthy();
});

test("the open buttons call their handlers", async () => {
  const props = setup();
  fireEvent.click(await screen.findByRole("button", { name: "Open Alpha settings" }));
  expect(props.onOpenProject).toHaveBeenCalledWith("p1");
  fireEvent.click(screen.getByRole("button", { name: "Open Writer's settings" }));
  expect(props.onOpenBotSettings).toHaveBeenCalledWith("p-w");
});

test("an empty vault says so and Open Bots calls onOpenBots", async () => {
  const props = setup({ botsApi: api([]) });
  expect(await screen.findByText("This vault has no Bots yet.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open Bots" }));
  expect(props.onOpenBots).toHaveBeenCalledTimes(1);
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
  expect(screen.queryByText("This vault has no Bots yet.")).toBeNull();
  cleanup();
  setup({ botsApi: { list: vi.fn().mockRejectedValue(new Error("x")) } });
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText(/couldn't be read/)).toBeTruthy();
});

test("the guide button shows only with a help host and opens the agents topic", async () => {
  setup();
  expect(screen.queryByRole("button", { name: "How cards start by themselves" })).toBeNull();
  cleanup();
  setup({}, true);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "How cards start by themselves" }));
  expect(screen.getByTestId("help").textContent).toBe('{"kind":"topic","id":"agents"}');
});

test("settings search for Bots and 'work on their own' finds the bots page", () => {
  for (const query of ["Bots", "work on their own"]) {
    expect(searchSettings({}, query).map((group) => group.page)).toContain("bots");
  }
});

test("the page makes no write call", async () => {
  const botsApi = api([]);
  setup({ botsApi });
  await screen.findByText("This vault has no Bots yet.");
  expect(Object.keys(botsApi)).toEqual(["list"]);
});

test("projects and Bots are Settings rows: name as label, status as description, button in the control", async () => {
  setup();
  await screen.findByText("Has it: Engineer");
  const row = (name: string) => {
    const found = screen.getByText(name, { selector: ".settings-row-label span" });
    return found.closest(".settings-row") as HTMLElement;
  };
  const alpha = row("Alpha");
  expect(alpha.querySelector(".settings-row-desc")?.textContent).toBe("Has it: Engineer");
  expect(alpha.querySelector(".settings-row-control button")?.textContent).toContain("Alpha");
  const engineer = row("Engineer");
  expect(engineer.querySelector(".settings-row-desc")?.textContent).toBe(
    "Project: Alpha · Card tag: project/alpha",
  );
  expect(engineer.querySelector(".settings-row-control button")).not.toBeNull();
  expect(document.querySelectorAll("ul").length).toBe(0);
});
