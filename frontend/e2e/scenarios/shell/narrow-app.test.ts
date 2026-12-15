/**
 * The composer at 400 CSS pixels and at 200% zoom, against the real server and the fake CLI.
 * Actual App, Edge and Python APIs; synthetic scratch only, no native provider turns.
 *
 * e2e/scenarios/shell/narrow-layout.test.ts measures the same window against mocked REST with the socket down, which
 * can show the pill at rest but never while a turn runs: the Stop pill, the disabled submit and
 * the model chip's real label only exist once a session has answered. The label is the reason
 * this file is worth its server — its width is the CLI's to choose, not ours, and the fixture's
 * initialize reply names "Default (recommended)", which with the effort and the caret is about
 * 31 characters where the chip is allowed 110 pixels.
 *
 * interrupt-mid-stream.jsonl holds the turn open until Stop is pressed (its own script waits for
 * the interrupt control frame before sending a result), unlike text-two-turns.jsonl, which the
 * real server finishes so fast that the running-state assertions below never catch the pill up.
 *
 * Starts its own server on a free port:
 *   npx vitest run --config vitest.e2e.config.ts e2e/scenarios/shell/narrow-app.test.ts
 */
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { SettingsView } from "../../../src/clients/app/shellApi";
import { appUrl, launchEdge, send, stableLayout, waitForCount } from "../../harness";
import { type Server, startServer } from "../../server";
import { newSidebarSession } from "../../sidebar-navigation";

let server: Server | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
  server = await startServer({ fixture: "tests/fixtures/claude/interrupt-mid-stream.jsonl" });
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

interface Size {
  width: number;
  height: number;
  deviceScaleFactor?: number;
  fontScale?: number;
  agentMenu?: boolean;
}

async function open(size: Size): Promise<Page> {
  if (!browser) throw new Error("Edge did not launch");
  if (!server) throw new Error("the server did not start");
  const { width, height, deviceScaleFactor, fontScale = 1 } = size;
  const page = await browser.newPage({
    viewport: { width, height },
    ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }),
  });
  if (size.agentMenu) {
    // The scratch server omits Codex. Show the ordinary agent menu and keep the scripted
    // Claude as the chosen agent, so the controls match the desktop window.
    await page.route(`${server.origin}/api/v2/capabilities`, async (route) => {
      const response = await route.fetch();
      const caps = await response.json();
      await route.fulfill({
        response,
        json: { ...caps, features: { ...caps.features, codex: true } },
      });
    });
  }
  // The App applies `accessibility.font_scale` from its own settings read, a frame or more after
  // the response, so a scale written onto the root by hand gets written back. The
  // read answers with the wanted scale instead, and the wait below holds only once it is applied.
  if (fontScale !== 1) {
    await page.route(`${server.origin}/api/v2/settings`, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const settings = (await response.json()) as SettingsView;
      await route.fulfill({
        response,
        json: {
          ...settings,
          effective: { ...settings.effective, "accessibility.font_scale": fontScale },
        } satisfies SettingsView,
      });
    });
  }
  const settings = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v2/settings",
  );
  await page.goto(appUrl(server.port));
  await page.locator('[data-region="shell"]').waitFor();
  await settings;
  await page.waitForFunction(
    (wanted) => document.documentElement.style.getPropertyValue("--font-scale") === wanted,
    String(fontScale),
  );
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).zoom)).toBe(
    String(fontScale),
  );
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  // These are first-turn cases; a previous viewport may have saved a chat in layout.panes.
  // The explicit action owns the selection and prevents a late settings adoption retargeting it.
  const ready = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && response.url().includes("/api/v2/drafts/"),
  );
  await newSidebarSession(page);
  expect((await ready).status()).toBe(200);
  await page.getByLabel("Message", { exact: true }).waitFor();
  expect(await page.locator(".draft-status").count()).toBe(0);
  return page;
}

test("the agent selector leaves room to write at desktop widths", async () => {
  const page = await open({ width: 800, height: 900, agentMenu: true });
  try {
    await page.locator(".agent-chip").waitFor();
    const checkField = async (width: number) => {
      await page.setViewportSize({ width, height: 900 });
      await stableLayout(page, [".composer", ".composer-box", ".composer-actions"]);
      await expectInsideComposer(page, ".composer-box");
      await expectInsideComposer(page, ".agent-chip");
      expect((await box(page, ".composer-box")).width).toBeGreaterThanOrEqual(120);
    };
    await checkField(800);
    await send(page, "hello");
    await page.locator(".composer-stop").waitFor();
    await checkField(1000);
    await page.getByLabel("Stop").click();
    await waitForCount(page, ".composer-stop", 0);
    await checkField(900);
  } finally {
    await page.close();
  }
});

async function box(page: Page, selector: string) {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not rendered`);
  return found;
}

/**
 * The pill holds everything it draws, and `child` is inside it. Both rectangles are read in one
 * page evaluation, so they are one frame's layout: for about half a second after the Stop pill
 * goes, the pill and the transcript above it move in several steps, and two separate round
 * trips can land either side of a step.
 */
async function expectInsideComposer(page: Page, child: string): Promise<void> {
  const { overflowing, composer, inner } = await page.evaluate(
    ([composerSelector, childSelector]) => {
      const rect = (selector: string) => {
        const found = document.querySelector(selector);
        if (!found) throw new Error(`${selector} is not rendered`);
        const { x, y, width, height } = found.getBoundingClientRect();
        return { x, y, width, height };
      };
      const pill = document.querySelector(".composer");
      return {
        overflowing: pill ? pill.scrollWidth > pill.clientWidth + 1 : false,
        composer: rect(composerSelector),
        inner: rect(childSelector),
      };
    },
    ['[data-region="composer"]', child] as const,
  );
  expect(overflowing).toBe(false);
  expect(inner.x).toBeGreaterThanOrEqual(composer.x);
  expect(inner.x + inner.width).toBeLessThanOrEqual(composer.x + composer.width);
  expect(inner.y).toBeGreaterThanOrEqual(composer.y);
  expect(inner.y + inner.height).toBeLessThanOrEqual(composer.y + composer.height);
}

const sizes: [string, Size][] = [
  ["400x900", { width: 400, height: 900 }],
  ["400x900 at font scale 1.5", { width: 400, height: 900, fontScale: 1.5 }],
  ["720x450 at 2x (1440x900 zoomed to 200%)", { width: 720, height: 450, deviceScaleFactor: 2 }],
];

for (const [name, size] of sizes) {
  test(`the pill holds its controls at ${name}, running and at rest`, async () => {
    const page = await open(size);
    try {
      await send(page, "hello");

      // While the turn runs: Stop replaces Send, and both it and the textarea fit the pill.
      await page.locator(".composer-stop").waitFor({ timeout: 30_000 });
      await expectInsideComposer(page, ".composer-stop");
      await expectInsideComposer(page, ".composer-box");
      // The Esc hint is the one thing the pill drops at this width; the key still works.
      expect(await page.locator(".composer-stop .kbd").isVisible()).toBe(false);

      // The fixture's turn only ends once it sees our interrupt, same as e2e/scenarios/chat/stop.test.ts.
      await page.getByLabel("Stop").click();
      await waitForCount(page, ".composer-stop", 0);

      // After it: the model chip is back, truncated but complete to a screen reader, and Send
      // is inside the pill with it.
      await page.waitForFunction(
        () => document.querySelector(".composer-stop") === null,
        undefined,
        {
          timeout: 30_000,
        },
      );
      await expectInsideComposer(page, ".composer-submit");
      await expectInsideComposer(page, '.model-chip[aria-haspopup="menu"]');
      await expectInsideComposer(page, ".composer-box");
      const message = await box(page, ".composer-box");
      expect(message.width).toBeGreaterThanOrEqual(120 * (size.fontScale ?? 1));
      const chip = await box(page, '.model-chip[aria-haspopup="menu"]');
      expect(chip.width).toBeLessThanOrEqual(110 * (size.fontScale ?? 1));
      const label = (await page.locator('.model-chip[aria-haspopup="menu"]').textContent()) ?? "";
      // Truncation is the browser's ellipsis over the whole string, never a shorter string.
      expect(label.length).toBeGreaterThan(20);
      expect(label).toContain("·");

      // And the window itself still holds everything.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        size.width,
      );
    } finally {
      await page.close();
    }
  }, 120_000);
}
