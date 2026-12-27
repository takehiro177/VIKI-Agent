/**
 * The pages of a window with Bots and how a user gets to each, shared by the scenarios that visit
 * them all.
 */
import type { Page } from "playwright-core";
import { navigateSidebar } from "../../sidebar-navigation";

const sidebar = (name: string) => (page: Page) => navigateSidebar(page, name);

const botsSection = (name: string) => async (page: Page) => {
  await navigateSidebar(page, "Bots");
  await page
    .getByRole("navigation", { name: "Bots sections" })
    .getByRole("button", { name, exact: true })
    .click();
};

export type Visit = readonly [string, (page: Page) => Promise<unknown>];

/** Every page of a window with Bots: the words of its title, and how a user gets there. The first is the reference. */
export const PAGES: readonly Visit[] = [
  // First, while the chat the message was sent in is still the view.
  [
    "Context & loadout",
    async (page) => {
      const box = page.getByRole("textbox", { name: "Message", exact: true });
      await box.fill("Hello");
      await box.press("Enter");
      await page.getByRole("button", { name: /^Context window:/ }).click();
      await page.getByRole("button", { name: "Open Context & loadout", exact: true }).click();
    },
  ],
  ["Kanban", sidebar("Kanban")],
  ["Projects", sidebar("Projects")],
  ["Vault", sidebar("Vault")],
  ["Decision", sidebar("Decision")],
  ["Routines", sidebar("Routines")],
  ["Capabilities", sidebar("Capabilities")],
  ["Messaging", sidebar("Messaging")],
  ["Bots", botsSection("Team")],
  ["Bot settings", botsSection("Bot settings")],
  ["Bot usage", botsSection("Usage")],
  ["Settings", (page) => page.keyboard.press("ControlOrMeta+Comma")],
  [
    "Data",
    async (page) => {
      await page.getByRole("button", { name: "App menu", exact: true }).first().click();
      await page.getByRole("menuitem", { name: /^Data locations/ }).click();
    },
  ],
];

export const AGENTS: readonly Visit[] = [["Agents", sidebar("Agents")]];

/** The rail offers the Agents page only while the app store is not ready for Bots. */
export async function holdTheStoreBack(page: Page): Promise<void> {
  await page.route("**/api/v2/capabilities", async (route) => {
    const response = await route.fetch();
    const found = (await response.json()) as { storage: object };
    await route.fulfill({
      response,
      json: { ...found, storage: { ...found.storage, state: "read_only", reason: null } },
    });
  });
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.appReady === "true");
}
