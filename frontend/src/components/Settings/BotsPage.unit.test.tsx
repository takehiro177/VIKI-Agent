import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import { resetHelp, useHelpHost, useHelpTarget } from "../Help/helpStore";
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
    botsApi: api([]),
    vaultId: "v1",
    folders,
    autoIds: new Set(["p1", "p2"]),
    onOpenProject: vi.fn(),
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

test("lists the three rules and each switched-on project with its card tag", async () => {
  setup();
  expect(screen.getByRole("heading", { level: 2, name: "Bots" })).toBeTruthy();
  expect(screen.getAllByRole("listitem").length).toBe(3);
  expect(
    screen.getByText(
      "The card is in To do with exactly one project/<slug> tag naming a registered project.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("Its owner seat has a Bot.")).toBeTruthy();
  expect(await screen.findByText("Card tag: project/alpha")).toBeTruthy();
  expect(screen.getByText("Card tag: project/beta")).toBeTruthy();
  expect(screen.queryByText(/gamma/)).toBeNull();
  expect(screen.queryByText("Bots of this vault")).toBeNull();
});

test("only switched-on projects are listed; none shows the empty line", async () => {
  setup({ autoIds: new Set(["p2"]) });
  expect(await screen.findByText("Card tag: project/beta")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open Alpha settings" })).toBeNull();
  cleanup();
  setup({ autoIds: new Set() });
  expect(await screen.findByText("No project is switched to Bots work on their own.")).toBeTruthy();
});

test("an older server's list without projects shows the empty line", async () => {
  setup({ botsApi: api([], false) });
  expect(await screen.findByText("No project is switched to Bots work on their own.")).toBeTruthy();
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
  await screen.findByText("Card tag: project/alpha");
  expect(Object.keys(botsApi)).toEqual(["list"]);
});

test("projects are Settings rows: name as label, tag as description, button in the control", async () => {
  setup();
  await screen.findByText("Card tag: project/alpha");
  const found = screen.getByText("Alpha", { selector: ".settings-row-label span" });
  const alpha = found.closest(".settings-row") as HTMLElement;
  expect(alpha.querySelector(".settings-row-desc")?.textContent).toBe("Card tag: project/alpha");
  expect(alpha.querySelector(".settings-row-control button")?.textContent).toContain("Alpha");
  expect(document.querySelectorAll("ul").length).toBe(0);
});
