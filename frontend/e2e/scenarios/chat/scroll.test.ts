/**
 * e2e: scrolling up a chat stays where the reader put it. A chat at its end once snapped back or
 * jumped in three ways: a wheel up was pinned back a frame later (a smooth wheel moves the column
 * after its `wheel` event), small touchpad steps up could not leave the end while a reply streamed
 * (each step stayed inside the follow zone, so the next delta pinned the column again), and
 * narrowing the window threw a followed chat thousands of pixels up (the first layout at the new
 * width still has the rails docked, and scroll anchoring keeps an old line in view).
 *
 * `Conversation.unit.test.tsx` pins the decisions, but jsdom has no frame timing, no smooth
 * scrolling and no scroll anchoring, so only a real browser shows any of the three. Each check
 * reads where the scroll box ends up once it settles, never frame timing, with margins of hundreds
 * of pixels, so a slow machine is unlikely to flip it. `scroll-long-replies.jsonl` gives a long
 * first answer and a second one that streams a paragraph every 80 ms; its text is plain
 * paragraphs, so no block inside the reply takes a wheel.
 */
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, send, waitForCount, waitForText } from "../../harness";
import { PORT, type Server, startServer } from "../../server";

const WIDE = { width: 1280, height: 800 };

let server: Server | undefined;
let browser: Browser | undefined;
let page: Page | undefined;

beforeAll(async () => {
  server = await startServer({ fixture: "tests/fixtures/claude/scroll-long-replies.jsonl" });
  browser = await launchEdge();
  page = await browser.newPage({ viewport: WIDE });
  await page.goto(appUrl(PORT));
  await page.locator('[data-region="shell"]').waitFor({ timeout: 15_000 });
  await send(page, "write a long answer");
  await waitForText(page, ".reply .md", "Paragraph 160.", 20_000);
  await waitForCount(page, ".composer-stop", 0);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

function chat(): Page {
  if (!page) throw new Error("the chat page did not open");
  return page;
}

function settle(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** How far the chat's scroll box sits from its end, and whether Jump to latest shows. */
function column(target: Page): Promise<{ distance: number; pill: boolean }> {
  return target.evaluate(() => {
    const host = document.querySelector<HTMLElement>(".conversation-scroll");
    if (!host) throw new Error("the chat has no .conversation-scroll");
    return {
      distance: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight),
      pill: document.querySelector(".jump-pill") !== null,
    };
  });
}

/** Back on the end and following, the way a reader gets there: Jump to latest when it shows. */
async function toEnd(target: Page): Promise<void> {
  const pill = target.locator(".jump-pill");
  if ((await pill.count()) > 0) await pill.click();
  await settle(300);
  const at = await column(target);
  expect(at.pill).toBe(false);
  expect(at.distance).toBeLessThanOrEqual(2);
}

/** The pointer over the middle of the chat, so a wheel goes to its scroll box. */
async function pointAtChat(target: Page): Promise<void> {
  const box = await target.locator(".conversation-scroll").boundingBox();
  if (!box) throw new Error("the chat's scroll box has no bounds");
  await target.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

test("a wheel up at the end of a chat stays where it scrolled", async () => {
  const target = chat();
  await toEnd(target);
  await pointAtChat(target);
  for (let step = 0; step < 5; step += 1) {
    await target.mouse.wheel(0, -100);
    await settle(60);
  }
  await settle(700);
  const after = await column(target);
  expect(after.pill).toBe(true);
  expect(after.distance).toBeGreaterThan(200);
});

test("narrowing the window at the end of a chat keeps it on its end", async () => {
  const target = chat();
  await toEnd(target);
  try {
    await target.setViewportSize({ width: 760, height: WIDE.height });
    await settle(700);
    const after = await column(target);
    expect(after.pill).toBe(false);
    expect(after.distance).toBeLessThanOrEqual(2);
  } finally {
    // The next check starts from the wide window, also when this one fails.
    await target.setViewportSize(WIDE);
    await settle(700);
  }
});

test("small touchpad steps up while a reply streams leave the end and stay", async () => {
  const target = chat();
  await toEnd(target);
  await send(target, "stream another long answer");
  await waitForText(target, ".reply .md", "Stream line 010.", 20_000);
  expect((await column(target)).pill).toBe(false);
  await pointAtChat(target);
  for (let step = 0; step < 16; step += 1) {
    await target.mouse.wheel(0, -12);
    await settle(16);
  }
  // About a dozen more paragraphs land below meanwhile: a followed column would sit on them.
  await settle(1_000);
  const after = await column(target);
  expect(after.pill).toBe(true);
  expect(after.distance).toBeGreaterThan(150);
});
