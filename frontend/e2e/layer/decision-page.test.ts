/**
 * The Decision page's Waiting for you tab in a real browser (scenes `decision-*`): the owner
 * answers one chat after the other there, and no click or key meant for one chat reaches the next.
 */
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { launchEdge } from "../harness";
import { openFakeApp } from "./open";
import { SCENES, type SceneId } from "./scenes";

const HEADING = ".dqueue-head h2";
const ALLOW = '.dqueue-pane button:has-text("Allow once")';
const [FIRST, SECOND, THIRD, FOURTH] = [
  "Publish the data dictionary",
  "Tag the 1.4 release",
  "Choose where the new site runs",
  "Choose where the backups go",
];

let browser: Browser;

beforeAll(async () => {
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
});

async function withScene(id: SceneId, run: (page: Page) => Promise<void>): Promise<void> {
  const { page, network, errors } = await openFakeApp(browser, SCENES[id]);
  try {
    expect([...network, ...errors]).toEqual([]);
    await run(page);
    expect([...network, ...errors]).toEqual([]);
  } finally {
    await page.close();
  }
}

const heading = (page: Page) => page.locator(HEADING).textContent();
const answered = (page: Page) => page.evaluate(() => window.__day?.answered);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent);

/** Past the moment in which a newly opened entry takes no click and no key. */
async function ready(page: Page): Promise<void> {
  const until = (await page.evaluate(() => performance.now())) + 500;
  await page.waitForFunction((time) => performance.now() > time, until);
}

/** Moves to the entry with this title in the list. */
async function open(page: Page, title: string): Promise<void> {
  await page.locator(`.dqueue-entry:has-text("${title}")`).click();
  await expect.poll(() => heading(page)).toBe(title);
}

test("a double click and a held Enter answer one chat, and the next one opens", async () => {
  await withScene("decision-asking", async (page) => {
    await ready(page);
    expect(await focused(page)).toBe(FIRST);
    await page.locator(ALLOW).dblclick();
    await expect.poll(() => heading(page)).toBe(SECOND);
    await ready(page);
    expect(await answered(page)).toEqual([FIRST]);

    // The key stays down while the next entry opens under it, well past the hold.
    await page.locator(ALLOW).focus();
    await page.keyboard.down("Enter");
    await expect.poll(() => heading(page)).toBe(THIRD);
    for (let n = 0; n < 5; n++) await page.keyboard.down("Enter");
    await ready(page);
    for (let n = 0; n < 5; n++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    expect(await answered(page)).toEqual([FIRST, SECOND]);
    expect(await focused(page)).toBe(THIRD);
  });
});

test("a question is answered with a digit and Enter, and a second Enter answers nothing", async () => {
  await withScene("decision-asking", async (page) => {
    await open(page, THIRD as string); // the mouse leaves the focus on its row
    await ready(page);
    await page.keyboard.press("2");
    await page.locator('.card-option[aria-pressed="true"]:has-text("Japan West")').waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect.poll(() => heading(page)).toBe(FOURTH);
    await ready(page);
    await page.keyboard.press("Enter");
    expect(await answered(page)).toEqual([THIRD]);
    expect(await page.locator('.card-option[aria-pressed="true"]').count()).toBe(0);
  });
});

test("Enter submits what the mouse chose, and chooses on an option reached with Tab", async () => {
  await withScene("decision-asking", async (page) => {
    const option = (label: string) => page.locator(`.card-option:has-text("${label}")`);
    await open(page, THIRD as string);
    await ready(page);
    await option("Japan East").click();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(() => option("Japan West").getAttribute("aria-pressed")).toBe("true");
    expect(await answered(page)).toEqual([]);
    await option("Japan East").click();
    await page.keyboard.press("Enter");
    await expect.poll(() => heading(page)).toBe(FOURTH);
    expect(await answered(page)).toEqual([THIRD]);
  });
});

test("when the same chat asks again, typed text goes in and the focus stays on the page", async () => {
  await withScene("decision-asking", async (page) => {
    await open(page, THIRD as string);
    await ready(page);
    await page.locator(".card-other-toggle").click();
    await page.keyboard.type("Japan ");
    // The hold that the second request starts never ends here, however slow the machine is.
    await page.evaluate((title) => {
      const at = performance.now();
      performance.now = () => at;
      window.__day?.askAgain(title);
    }, THIRD as string);
    await page.locator(ALLOW).waitFor();
    await page.keyboard.type("Central");
    await page.keyboard.press("Enter");
    expect(await page.locator(".card-other input").inputValue()).toBe("Japan Central");
    expect(await answered(page)).toEqual([]);
  });
  await withScene("decision-asking", async (page) => {
    await ready(page);
    await page.locator(ALLOW).focus();
    await page.evaluate((title) => {
      window.__day?.answerElsewhere(title);
      window.__day?.askAgain(title);
    }, FIRST as string);
    await page.locator('.dqueue-pane .card:has-text("git tag 1.4")').waitFor();
    expect(await focused(page)).toBe(FIRST);
    await page.keyboard.press("j");
    await expect.poll(() => heading(page)).toBe(SECOND);
  });
});

test("a refused answer stays on screen with its note until it goes through", async () => {
  await withScene("decision-asking", async (page) => {
    await ready(page);
    await page.evaluate(() => {
      if (window.__day) window.__day.refuse = "unavailable";
    });
    await page.locator(ALLOW).click();
    await page.locator('.dqueue-pane [role="status"]').waitFor();
    expect(await heading(page)).toBe(FIRST);
    expect(await answered(page)).toEqual([]);
    await page.locator(ALLOW).click();
    await expect.poll(() => heading(page)).toBe(SECOND);
    expect(await answered(page)).toEqual([FIRST]);
  });
});

test("a chat that ends in another window while its refused answer is tried again says so", async () => {
  await withScene("decision-asking", async (page) => {
    await ready(page);
    await page.evaluate(() => {
      if (window.__day) window.__day.refuse = "unavailable";
    });
    await page.locator(ALLOW).click();
    await page.locator('.dqueue-pane [role="status"]').waitFor();
    await page.locator(ALLOW).focus();
    await page.evaluate((title) => window.__day?.answerElsewhere(title), FIRST as string);
    await page.locator('.dqueue-pane:has-text("This one no longer waits.")').waitFor();
    await page.keyboard.press("Enter");
    expect(await answered(page)).toEqual([]);
  });
});

test("a chat answered in another window leaves no button under the hand that was about to press", async () => {
  await withScene("decision-asking", async (page) => {
    await ready(page);
    await page.locator(ALLOW).focus();
    await page.evaluate((title) => window.__day?.answerElsewhere(title), FIRST as string);
    await page.locator('.dqueue-pane:has-text("This one no longer waits.")').waitFor();
    expect(await page.locator(".dqueue-pane .card").count()).toBe(0);
    await page.keyboard.press("Enter");
    expect(await answered(page)).toEqual([]);
    await page.keyboard.press("j");
    await expect.poll(() => heading(page)).toBe(SECOND);
  });
});

test("a half-made answer is still there after another entry, and in the chat itself", async () => {
  await withScene("decision-asking", async (page) => {
    const picked = page.locator('.card-option[aria-pressed="true"]');
    await open(page, FOURTH as string);
    await ready(page);
    await page.locator('.card-option:has-text("Japan West")').click();
    await page.locator(HEADING).focus();
    await page.keyboard.press("k");
    await expect.poll(() => heading(page)).toBe(THIRD);
    expect(await picked.count()).toBe(0);
    await page.keyboard.press("j");
    await expect.poll(() => heading(page)).toBe(FOURTH);
    expect(await picked.textContent()).toContain("Japan West");

    await page.locator('.dqueue-head button:has-text("Open chat")').click();
    await page.locator(`[role=tab][aria-selected=true]:has-text("${FOURTH}")`).waitFor();
    expect(await page.locator(".card-column .card-target").count()).toBe(1);
    expect(await picked.textContent()).toContain("Japan West");
  });
});

test("a chat that stopped and a Kanban card open where they are answered", async () => {
  await withScene("decision-busy", async (page) => {
    await open(page, "Check the scanned guide");
    await page.locator('.dqueue-pane .btn.go:has-text("Open chat")').click();
    await page.locator('[role=tab][aria-selected=true]:has-text("Check the scanned")').waitFor();

    await page.locator('.needs-you button:has-text("Decide")').click();
    await open(page, "Plan the resume retry");
    expect(await page.locator(".dqueue-line").textContent()).toBe(
      "Approve the retry plan before Engineer starts?",
    );
    await page.locator('.dqueue-pane .btn.go:has-text("Open card")').click();
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.card))
      .toBe("kanban/plan-the-resume-retry.md");
  });
});

test("wide, the list and the pane scroll beside each other and the page stays", async () => {
  await withScene("decision-busy", async (page) => {
    const list = page.locator(".dqueue-list");
    const top = () => page.locator(HEADING).evaluate((node) => node.getBoundingClientRect().top);
    const before = await top();
    await list.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    expect(await list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    expect(await top()).toBe(before);
    expect(
      await page.locator("main.app-view").evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBe(0);
  });
});

test("narrow, the entry to answer comes first, and choosing one below brings it back in view", async () => {
  await withScene("decision-many", async (page) => {
    const box = (selector: string) =>
      page.locator(selector).evaluate((node) => {
        const { top, bottom } = node.getBoundingClientRect();
        return { top, bottom, height: window.innerHeight };
      });
    const pane = await box(".dqueue-pane");
    expect(pane.bottom).toBeLessThan((await box(".dqueue-list")).top);
    await open(page, "Choose where the backups go");
    const heading = await box(HEADING);
    expect(heading.top).toBeGreaterThanOrEqual(0);
    expect(heading.bottom).toBeLessThanOrEqual(heading.height);
  });
});

test("only the suggestions that were on screen count as seen", async () => {
  await withScene("decision-busy", async (page) => {
    const listed = () =>
      page.locator(".dqueue-entry[data-idea]").evaluateAll((nodes) =>
        nodes.map((node) => {
          const { top, bottom, height } = node.getBoundingClientRect();
          const inView = Math.min(bottom, window.innerHeight) - Math.max(top, 0);
          return { key: (node as HTMLElement).dataset.idea, inView: inView >= height * 0.6 };
        }),
      );
    const seen = () => page.evaluate(() => window.__day?.seen());
    const atFirst = await listed();
    const visible = atFirst.filter((entry) => entry.inView).map((entry) => entry.key);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(atFirst.length);
    await expect.poll(seen).toEqual(visible);

    const last = atFirst.at(-1)?.key;
    await page.locator(`.dqueue-entry[data-idea="${last}"]`).scrollIntoViewIfNeeded();
    await expect.poll(seen).toContain(last);
    expect(new Set(await seen()).size).toBe((await seen())?.length);
  });
});
