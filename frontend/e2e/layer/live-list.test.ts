/**
 * The live list, the tab strip and Ctrl+K on a busy window (scene `busy-window`: 18 chats in tabs
 * and three Kanban cards), in a real browser: what needs the user is in view, the longest first,
 * with one count of it, and every tab can be reached.
 */
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { launchEdge } from "../harness";
import { openFakeApp } from "./open";
import { SCENES } from "./scenes";

const NEEDS = '.live-now-group[data-group="needs"]';
/** Four chats and three cards, the longest wait first. */
const WAITING = [
  "Move the portal to the new cloud",
  "Fix the login test",
  "Keep decisions as notes",
  "Check the scanned guide",
  "Review the weekly summary",
  "Review the data dictionary",
  "Plan the resume retry",
];

let browser: Browser;

beforeAll(async () => {
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
});

async function withBusyWindow(
  width: number,
  height: number,
  run: (page: Page) => Promise<void>,
  expects = SCENES["busy-window"].expects,
): Promise<void> {
  const { page, network, errors } = await openFakeApp(browser, {
    ...SCENES["busy-window"],
    viewport: { width, height },
    expects,
  });
  try {
    expect([...network, ...errors]).toEqual([]);
    await run(page);
    expect([...network, ...errors]).toEqual([]);
  } finally {
    await page.close();
  }
}

/** The texts of the elements that are whole inside the window and every box that clips them. */
function wholeInView(page: Page, selector: string, text: string): Promise<string[]> {
  return page.evaluate(
    ([find, name]) =>
      [...document.querySelectorAll<HTMLElement>(find as string)].flatMap((node) => {
        const box = node.getBoundingClientRect();
        for (let up = node.parentElement; up; up = up.parentElement) {
          const style = getComputedStyle(up);
          if (style.overflowX === "visible" && style.overflowY === "visible") continue;
          const clip = up.getBoundingClientRect();
          if (
            box.top < clip.top - 1 ||
            box.bottom > clip.bottom + 1 ||
            box.left < clip.left - 1 ||
            box.right > clip.right + 1
          )
            return [];
        }
        const inWindow = box.top >= 0 && box.bottom <= window.innerHeight && box.height > 0;
        return inWindow ? [node.querySelector(name as string)?.textContent ?? ""] : [];
      }),
    [selector, text],
  );
}

test.each([
  [2133, 1225],
  [1440, 860],
  [1440, 700],
])("everything that needs the user is in view at %i by %i, the longest first", async (w, h) => {
  await withBusyWindow(w, h, async (page) => {
    await expect
      .poll(() => wholeInView(page, `${NEEDS} .live-now-row`, ".live-now-title"))
      .toEqual(WAITING);
    const counts = await page
      .locator(`${NEEDS} .live-now-count, .needs-you .rail-section-count`)
      .allTextContents();
    expect(counts).toEqual(["7", "7"]);
  });
});

test("the rows below scroll and what needs the user stays", async () => {
  await withBusyWindow(1440, 700, async (page) => {
    const rest = page.locator(".live-now-rest");
    await rest.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    expect(await rest.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    expect(await wholeInView(page, `${NEEDS} .live-now-row`, ".live-now-title")).toEqual(WAITING);
  });
});

test("a narrow window's buttons show the same count", async () => {
  await withBusyWindow(
    780,
    800,
    async (page) => {
      const counts = await page
        .locator('[data-region="left-rail-toggle"], [data-region="right-rail-toggle"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title")?.match(/\d+/)?.[0]));
      expect(counts).toEqual(["7", "7"]);
    },
    ['[data-region="left-rail-toggle"]', '[data-region="right-rail-toggle"]'],
  );
});

test("at the user's window size six of 18 tabs are whole, and the list reaches the rest", async () => {
  await withBusyWindow(2133, 1225, async (page) => {
    const whole = await wholeInView(page, ".session-tab", ".session-tab-label");
    expect(whole.length).toBeGreaterThanOrEqual(6);
    const trigger = page.locator(".tab-list-button");
    expect(await trigger.textContent()).toBe("All 18");

    await trigger.click();
    expect(await page.locator(".tab-list [role=menuitem]").count()).toBe(19);
    await page
      .locator('.tab-list [role=menuitem]:has-text("Research how agent teams fail")')
      .click();
    await page.locator('[role=tab][aria-selected=true]:has-text("Research how agent")').waitFor();
    await expect
      .poll(() => wholeInView(page, '.session-tab[data-selected="true"]', ".session-tab-label"))
      .toEqual(["Research how agent teams fail"]);

    // The tab in front has nothing new either, and stays.
    await trigger.click();
    await page.getByRole("menuitem", { name: "Close the 3 with nothing new" }).click();
    await expect.poll(() => trigger.textContent()).toBe("All 15");
    expect(await page.locator(".session-tab").count()).toBe(15);
  });
});

test("with text at 150% the strip still brings the tab in front into view", async () => {
  await withBusyWindow(2133, 1225, async (page) => {
    await page.evaluate(() => document.documentElement.style.setProperty("--font-scale", "1.5"));
    const front = () =>
      wholeInView(page, '.session-tab[data-selected="true"]', ".session-tab-label");
    await expect.poll(front).toEqual(["Retry only the failed rows"]);
    for (const title of ["Research how agent teams fail", "Move the portal to the new cloud"]) {
      await page.locator(".tab-list-button").click();
      await page.locator(`.tab-list [role=menuitem]:has-text("${title}")`).click();
      await expect.poll(front).toEqual([title]);
    }
  });
});

test("with text at 150% the list of tabs stays inside the window, and scrolls to its last item", async () => {
  await withBusyWindow(1440, 860, async (page) => {
    await page.evaluate(() => document.documentElement.style.setProperty("--font-scale", "1.5"));
    await page.locator(".tab-list-button").click();
    const list = page.locator(".tab-list");
    await expect
      .poll(() =>
        list.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return (
            box.top >= 0 &&
            box.left >= 0 &&
            box.right <= window.innerWidth + 1 &&
            box.bottom <= window.innerHeight + 1
          );
        }),
      )
      .toBe(true);
    await list.getByRole("menuitem").last().click({ trial: true });
  });
});

test("Ctrl+K and Enter go to the chat that has waited longest", async () => {
  await withBusyWindow(1440, 860, async (page) => {
    await page.keyboard.press("Control+K");
    const first = page.locator(".palette-chats .hit-chat").first();
    await first.waitFor();
    expect(await first.textContent()).toContain(WAITING[0]);
    await page.keyboard.press("Enter");
    await page.locator(`[role=tab][aria-selected=true]:has-text("Move the portal")`).waitFor();
    expect(await page.locator(".palette").count()).toBe(0);
  });
});
