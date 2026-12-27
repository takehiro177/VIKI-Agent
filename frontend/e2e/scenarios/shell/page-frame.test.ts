/**
 * One frame for every page: the title and Back stand at the same place on each of them, in
 * real Edge against the real backend. jsdom lays nothing out, so only a browser can say.
 *
 * Run from frontend/ (the server starts on a free port):
 *   npx vitest run -c vitest.e2e.config.ts e2e/scenarios/shell/page-frame.test.ts
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig
import { mkdirSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { HANG_GUARD_MS } from "../../../src/testing/hangGuard";
import { appUrl, launchEdge, openApp } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";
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

/** The title's first line of text, the Back button and whether anything scrolls sideways. */
const measure = (page: Page) =>
  page.evaluate(async () => {
    // The first page title on screen starts the load of its font weight. Until that has ended,
    // the title is drawn in a stand-in font, which starts 2 px lower on Linux.
    await document.fonts.ready;
    const view = document.querySelector<HTMLElement>("main.app-view");
    if (!view) throw new Error("no page");
    view.scrollTop = 0;
    const title = view.querySelector("h1");
    if (!title) throw new Error("no title");
    const range = document.createRange();
    range.selectNodeContents(title);
    const text = range.getClientRects()[0];
    const back = view.querySelector(".page-back > button")?.getBoundingClientRect();
    if (!text || !back) throw new Error("no title text or no Back");
    const root = document.documentElement;
    return {
      title: { left: text.left, top: text.top, middle: text.top + text.height / 2 },
      back: {
        right: back.right,
        middle: back.top + back.height / 2,
        width: back.width,
        height: back.height,
      },
      sideways: Math.max(root.scrollWidth - root.clientWidth, view.scrollWidth - view.clientWidth),
    };
  });

for (const width of [2133, 1000, 400]) {
  test(`every page has its title and Back at one place, ${width} px wide`, async () => {
    if (!browser || !server) throw new Error("not started");
    const off: string[] = [];
    let first: { left: number; top: number } | undefined;
    for (const pages of [PAGES, AGENTS]) {
      const page = await openApp(browser, {
        url: appUrl(server.port),
        viewport: { width, height: 900 },
      });
      page.setDefaultTimeout(HANG_GUARD_MS);
      try {
        if (pages === AGENTS) await holdTheStoreBack(page);
        for (const [name, open] of pages) {
          await open(page);
          await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
          // Fonts and the page's first read may still move the head.
          await page.waitForLoadState("networkidle");
          const found = await measure(page);
          const say = (what: string) => off.push(`${name}: ${what}`);
          first ??= { left: found.title.left, top: found.title.top };
          const dx = found.title.left - first.left;
          const dy = found.title.top - first.top;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
            say(`title is ${dx.toFixed(1)}, ${dy.toFixed(1)} from the first page's`);
          if (found.back.right > found.title.left) say("Back is not left of the title");
          const down = found.back.middle - found.title.middle;
          if (Math.abs(down) > 1) say(`Back is ${down.toFixed(1)} px off the title's middle`);
          if (found.back.width !== 32 || found.back.height !== 32)
            say(`Back is ${found.back.width} by ${found.back.height}`);
          const button = page.locator("main.app-view").getByRole("button", {
            name: "Back",
            exact: true,
          });
          if ((await button.count()) !== 1) say('no one button is named "Back"');
          if (found.sideways > 0) say(`scrolls ${found.sideways} px sideways`);
        }
      } finally {
        await page.close();
      }
    }
    expect(off).toEqual([]);
  }, 300_000);
}

test("the title of Projects stays there beside an open project, where its buttons take two lines", async () => {
  if (!browser || !server) throw new Error("not started");
  const page = await openApp(browser, {
    url: appUrl(server.port),
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(HANG_GUARD_MS);
  try {
    await navigateSidebar(page, "Kanban");
    await page.getByRole("heading", { level: 1, name: "Kanban", exact: true }).waitFor();
    const kanban = await measure(page);
    const folder = join(server.scratch, "app");
    mkdirSync(folder, { recursive: true });
    await addProject(page, server.origin, folder);
    const buttons = await page
      .locator(".page-actions")
      .first()
      .evaluate((row) => row.getBoundingClientRect().height);
    expect(buttons).toBeGreaterThan(40);
    const projects = await measure(page);
    expect(projects.title.left).toBeCloseTo(kanban.title.left, 0);
    expect(projects.title.top).toBeCloseTo(kanban.title.top, 0);
    expect(projects.back.middle).toBeCloseTo(projects.title.middle, 0);
  } finally {
    await page.close();
  }
}, 120_000);
