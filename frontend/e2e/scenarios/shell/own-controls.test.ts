/**
 * No field or button looks like the browser's own and no column's name breaks inside a word, on any
 * page, in real Edge against the real backend. jsdom applies no stylesheet, so only a browser can say.
 *
 * Run from frontend/ (the server starts on a free port):
 *   npx vitest run -c vitest.e2e.config.ts e2e/scenarios/shell/own-controls.test.ts
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig
import { execFileSync } from "node:child_process";
// @ts-expect-error see above
import { mkdirSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { HANG_GUARD_MS } from "../../../src/testing/hangGuard";
import { appUrl, launchEdge, openApp } from "../../harness";
import { type Server, startServer } from "../../server";
import {
  navigateSidebar,
  newWorktree,
  openProjects,
  openProjectsPage,
} from "../../sidebar-navigation";
import { addProject } from "../code/addProject";
import { AGENTS, holdTheStoreBack, PAGES } from "./pages";

let browser: Browser | undefined;
let server: Server | undefined;

beforeAll(async () => {
  browser = await launchEdge();
  server = await startServer({
    bots: true,
    git: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
}, 90_000);

afterAll(async () => {
  await server?.stop();
  await browser?.close();
});

/**
 * The visible fields and buttons that still have the browser's own box: the background, border
 * style and border colour of a bare control of that kind. The bare ones stand in a shadow root,
 * which the app's stylesheets do not reach.
 */
const bareControls = (page: Page) =>
  page.evaluate(() => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = host.attachShadow({ mode: "open" });
    const box = (el: Element) => {
      const style = getComputedStyle(el);
      return [style.backgroundColor, style.borderTopStyle, style.borderTopColor].join("|");
    };
    const found: string[] = [];
    for (const el of document.querySelectorAll<HTMLInputElement>(
      "button, select, textarea, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file])",
    )) {
      const rect = el.getBoundingClientRect();
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      if (rect.width <= 1 || rect.height <= 1) continue;
      const bare = document.createElement(el.localName) as HTMLInputElement;
      if (el.localName === "input") bare.type = el.type;
      bare.disabled = el.matches(":disabled");
      root.append(bare);
      if (box(el) === box(bare)) {
        const label =
          el.getAttribute("aria-label") ??
          el.labels?.[0]?.textContent ??
          (el.textContent || el.getAttribute("placeholder"));
        found.push(`<${el.localName}> "${label?.trim().slice(0, 60)}" class="${el.className}"`);
      }
      bare.remove();
    }
    host.remove();
    return found;
  });

/** What a page keeps folded that holds fields; each step leaves more of them on screen. */
const UNFOLD: Record<string, (page: Page, look: () => Promise<void>) => Promise<void>> = {
  Vault: async (page, look) => {
    await page.locator(".vault-row-label > button", { hasText: "Welcome" }).first().click();
    await page.getByRole("button", { name: "Edit note", exact: true }).waitFor();
    await look();
    await page.getByRole("button", { name: "Edit note", exact: true }).click();
    await page.getByRole("button", { name: "Save note", exact: true }).waitFor();
    await look();
    // The note's text has the reader's width, not the browser's 20 letters.
    const width = (selector: string) =>
      page.locator(selector).evaluate((el) => el.getBoundingClientRect().width);
    expect(await width(".vault-editor textarea")).toBeCloseTo(await width(".vault-editor"), 0);
  },
  Capabilities: async (page, look) => {
    for (const tab of await page.locator(".capabilities-tabs [role=tab]").all()) {
      await tab.click();
      await look();
    }
  },
  Routines: async (page, look) => {
    await page.getByRole("button", { name: "New routine", exact: true }).click();
    await look();
  },
  "Bot settings": async (page, look) => {
    await page.getByRole("button", { name: "New profile", exact: true }).first().click();
    await look();
  },
};

/** The words of the tables' column names that stand on two lines. */
const brokenNames = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const cell of document.querySelectorAll("thead th")) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        for (const word of (node.textContent ?? "").matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (range.getClientRects().length > 1) found.push(`column "${cell.textContent}"`);
        }
    }
    return found;
  });

/** A project with one worktree, and that worktree's page with each of its tabs. */
async function visitWorktree(
  page: Page,
  origin: string,
  scratch: string,
  look: (where: string) => Promise<void>,
): Promise<void> {
  const code = join(scratch, "app");
  mkdirSync(code, { recursive: true });
  const emptyConfig = join(scratch, "empty.gitconfig");
  writeFileSync(emptyConfig, "", "utf-8");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => execFileSync("git", ["-C", code, ...args], { env });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "e2e@example.com");
  git("config", "user.name", "e2e");
  writeFileSync(join(code, "a.txt"), "first line\n", "utf-8");
  git("add", "-A");
  git("commit", "-q", "-m", "scratch");
  await addProject(page, origin, code);
  await look("Project settings");
  await newWorktree(page, "search-box");
  await openProjects(page);
  await page
    .locator(".projects-row-name", { hasText: /^search-box$/ })
    .first()
    .click();
  const worktree = page.locator('section.worktree-page[aria-label="search-box"]');
  await worktree.waitFor();
  for (const tab of await worktree.getByRole("tab").all()) {
    await tab.click();
    await page.waitForLoadState("networkidle");
    await look(`Worktree ${await tab.textContent()}`);
  }
  const project = await openProjectsPage(page, "app");
  await project.getByRole("tab", { name: "Worktrees", exact: true }).click();
  await project.getByRole("columnheader", { name: "Stage", exact: true }).waitFor();
  await look("Project worktrees");
  await project.getByRole("tab", { name: "Files", exact: true }).click();
  await project
    .locator(".workbench-tree")
    .getByRole("button", { name: "a.txt", exact: true })
    .click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator('.cm-content[aria-label="Edit a.txt"]').waitFor();
  await look("Code editor");
}

test("no page has a field or button with the browser's own look, or a broken column name", async () => {
  if (!browser || !server) throw new Error("not started");
  const found = new Set<string>();
  for (const pages of [PAGES, AGENTS]) {
    const page = await openApp(browser, {
      url: appUrl(server.port),
      viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(HANG_GUARD_MS);
    const look = async (where: string) => {
      for (const control of await bareControls(page)) found.add(`${where}: ${control}`);
      for (const name of await brokenNames(page)) found.add(`${where}: ${name}`);
    };
    try {
      if (pages === AGENTS) await holdTheStoreBack(page);
      for (const [name, open] of pages) {
        await open(page);
        await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
        await page.waitForLoadState("networkidle");
        await look(name);
        await UNFOLD[name]?.(page, () => look(name));
      }
      if (pages === PAGES) {
        await navigateSidebar(page, "Projects");
        await visitWorktree(page, server.origin, server.scratch, look);
      }
    } finally {
      await page.close();
    }
  }
  expect([...found]).toEqual([]);
}, 480_000);
