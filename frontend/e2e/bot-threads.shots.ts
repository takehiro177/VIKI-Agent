/**
 * Shared Bot threads, their independently visible states, and the remove confirmation. Synthetic
 * scratch vault and scripted Claude fixture only; this is a visual run, not part of scripts/check.py.
 *
 *   npx vitest run --config vitest.shots.config.ts e2e/bot-threads.shots.ts
 *
 * Run from frontend/ after a fresh build (the server takes a free port). PNGs land in
 * `test-results/bot-threads/` at 1440×1000 and 400×700 in light and dark themes.
 */
// @ts-expect-error the frontend harness omits Node's ambient types
import { Buffer } from "node:buffer";
// @ts-expect-error the shots harness declares only what server.ts needs
import { mkdirSync } from "node:fs";
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge } from "./harness";
import { type Server, startServer } from "./server";
import { newSharedThread } from "./sidebar-navigation";

const OUT = "test-results/bot-threads";
const SIZES = [
  { width: 1440, height: 1000 },
  { width: 400, height: 700 },
] as const;
const THEMES = ["light", "dark"] as const;

let browser: Browser | undefined;
let server: Server | undefined;

beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  browser = await launchEdge();
  server = await startServer({
    bots: true,
    team: true,
    fixture: "tests/fixtures/claude/ask-user-question.jsonl",
  });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

async function ready(page: Page): Promise<void> {
  await page.locator('[data-region="shell"]').waitFor({ timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
}

/** The shared threads' rows in the left sidebar's Bots section. */
function threadRows(page: Page): Locator {
  return page.locator(".rail-thread-open");
}

/** The selected tab's "Tab actions" menu; its Remove thread… item is returned, the menu left open. */
async function openRemoveItem(page: Page): Promise<Locator> {
  await page
    .locator(".session-tab")
    .filter({ has: page.locator('.session-tab-select[aria-selected="true"]') })
    .getByRole("button", { name: /^Tab actions: / })
    .click();
  return page.getByRole("menuitem", { name: "Remove thread…", exact: true });
}

/** Makes a thread of the default members through the Bots section's + menu, then sets its members
 * in the right sidebar's Participants block. Docked layout only: call it at the wide size. */
async function createGroup(page: Page, members: readonly string[]): Promise<void> {
  const firstMember = members[0];
  if (!firstMember) throw new Error("A thread needs at least one Bot");
  const expectedCount = (await threadRows(page).count()) + 1;
  await newSharedThread(page);
  const participants = page.locator(".thread-participants");
  await participants
    .getByRole("checkbox", { name: `Include ${firstMember}`, exact: true })
    .waitFor();
  for (const name of ["Chief", "Checker", "Research"]) {
    const checkbox = participants.getByRole("checkbox", { name: `Include ${name}`, exact: true });
    if (members.includes(name) !== (await checkbox.isChecked())) await checkbox.click();
  }
  await expect.poll(() => threadRows(page).count()).toBe(expectedCount);
}

async function capture(page: Page, name: string, prepare?: () => Promise<void>): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    for (const theme of THEMES) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForFunction(
        (value) => document.documentElement.dataset.theme === value,
        theme,
      );
      await page.evaluate(() => document.fonts.ready);
      await prepare?.();
      await page.screenshot({ path: `${OUT}/bot-threads-${name}-${size.width}-${theme}.png` });
    }
  }
}

async function assertFullyShown(locator: Locator, label: string): Promise<void> {
  await locator.waitFor({ state: "visible" });
  const geometry = await locator.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const viewport = {
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
    };
    const clip = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
    for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      const bounds = ancestor.getBoundingClientRect();
      const left = bounds.left + ancestor.clientLeft;
      const top = bounds.top + ancestor.clientTop;
      if (["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) {
        clip.left = Math.max(clip.left, left);
        clip.right = Math.min(clip.right, left + ancestor.clientWidth);
      }
      if (["auto", "scroll", "hidden", "clip"].includes(style.overflowY)) {
        clip.top = Math.max(clip.top, top);
        clip.bottom = Math.min(clip.bottom, top + ancestor.clientHeight);
      }
    }
    const inside = (bounds: typeof viewport) =>
      rect.width > 0 &&
      rect.height > 0 &&
      rect.left >= bounds.left - 0.5 &&
      rect.top >= bounds.top - 0.5 &&
      rect.right <= bounds.right + 0.5 &&
      rect.bottom <= bounds.bottom + 0.5;
    return {
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      viewport,
      clip,
      insideViewport: inside(viewport),
      insideAncestors: inside(clip),
    };
  });
  expect(geometry.insideViewport, `${label} outside viewport: ${JSON.stringify(geometry)}`).toBe(
    true,
  );
  expect(geometry.insideAncestors, `${label} clipped: ${JSON.stringify(geometry)}`).toBe(true);
}

async function assertSelectedList(page: Page): Promise<void> {
  // The Bots section's rows are on screen only while the left sidebar is docked; below that it is
  // a drawer that is closed here.
  if ((page.viewportSize()?.width ?? 0) >= 800) {
    const rows = threadRows(page);
    expect(await rows.count()).toBe(3);
    for (let index = 0; index < 3; index++) {
      await assertFullyShown(rows.nth(index), `thread row ${index + 1}`);
    }
    await assertFullyShown(
      page.locator('.rail-thread-open[aria-current="true"]'),
      "selected thread row",
    );
  }
  await assertFullyShown(
    page.locator('.session-tab-select[aria-selected="true"]'),
    "selected thread tab",
  );
  await assertFullyShown(
    page.locator(".bot-thread-pane .bot-thread-composer"),
    "message box of the tab in front",
  );
  const horizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(horizontalOverflow, "document has horizontal overflow").toBe(false);
}

async function assertDeleteDialog(dialog: Locator, hasDraft: boolean): Promise<void> {
  await assertFullyShown(dialog, "remove confirmation");
  const body = dialog.locator("p").first();
  await assertFullyShown(body, "remove title and consequence");
  const text = await body.textContent();
  expect(text).toMatch(/Remove “.+”\?/);
  expect(text).toContain("Only the thread is removed.");
  expect(text).toContain("The Bots' chats and their Claude Code transcripts stay.");
  expect(text?.includes("Unsent text and files in this thread are discarded.")).toBe(hasDraft);
  await assertFullyShown(
    dialog.getByRole("button", { name: "Remove thread", exact: true }),
    "remove action",
  );
  await assertFullyShown(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
    "cancel action",
  );
}

test("selected list states and the thread remove confirmation", async () => {
  if (!browser) throw new Error("Edge did not launch");
  if (!server) throw new Error("the server did not start");
  const page = await browser.newPage({ viewport: SIZES[0], colorScheme: "light" });
  try {
    await page.goto(appUrl(server.port));
    await ready(page);

    // Create every thread before starting the scripted turn, which keeps New shared thread
    // available.
    await createGroup(page, ["Chief"]);
    await createGroup(page, ["Chief", "Research"]);
    await createGroup(page, ["Chief", "Checker"]);
    const rows = threadRows(page);
    expect(await rows.count()).toBe(3);

    await page
      .locator(".bot-thread-pane")
      .getByRole("textbox", { name: "Message the thread", exact: true })
      .fill("Show a scripted question for this visual example.");
    await page.getByRole("button", { name: "Send to team", exact: true }).click();
    await page.locator(".bot-thread-questions .card").waitFor({ timeout: 30_000 });
    await assertSelectedList(page);
    await capture(page, "selected-list", async () => {
      await assertSelectedList(page);
    });

    // Removing a thread is unavailable while any thread runs: the tab menu's item is disabled.
    // Capture the active thread first, then stop its scripted question turn before opening
    // another thread's confirmation.
    const blockedItem = await openRemoveItem(page);
    expect(await blockedItem.getAttribute("aria-disabled")).toBe("true");
    await page.keyboard.press("Escape");
    const stop = page
      .locator(".bot-thread-composer")
      .getByRole("button", { name: "Stop", exact: true });
    await stop.click();
    await stop.waitFor({ state: "hidden" });
    const freeItem = await openRemoveItem(page);
    await expect.poll(() => freeItem.getAttribute("aria-disabled")).not.toBe("true");
    await page.keyboard.press("Escape");

    // Use an idle thread for both draft states: its row in the Bots section opens its tab. The
    // rows are on screen only at the wide size, where the sidebar is docked.
    await page.setViewportSize(SIZES[0]);
    await rows.nth(1).click();
    await page.setViewportSize(SIZES[1]);
    await (await openRemoveItem(page)).click();
    const dialog = page.getByRole("alertdialog");
    await assertDeleteDialog(dialog, false);
    await capture(page, "delete-empty-draft", async () => {
      await dialog.scrollIntoViewIfNeeded();
      await assertDeleteDialog(dialog, false);
    });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await page
      .locator(".bot-thread-pane")
      .getByRole("textbox", { name: "Message the thread", exact: true })
      .fill("Keep this unsent draft with its attachment.");
    await page.locator('.bot-thread-composer input[type="file"]').setInputFiles({
      name: "synthetic-reference.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await page.locator(".attachment-item").waitFor();
    await page
      .locator(".attachment-item-status")
      .filter({ hasText: "Ready" })
      .waitFor({ state: "visible" });
    await page.setViewportSize(SIZES[1]);
    await (await openRemoveItem(page)).click();
    const draftDialog = page.getByRole("alertdialog");
    await assertDeleteDialog(draftDialog, true);
    await capture(page, "delete-unsent-draft", async () => {
      await draftDialog.scrollIntoViewIfNeeded();
      await assertDeleteDialog(draftDialog, true);
    });
  } finally {
    await page.close();
  }
});
