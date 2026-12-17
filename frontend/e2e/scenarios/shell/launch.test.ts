import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { settingsFixture } from "../../../src/testShell";
import { appUrl, launchEdge } from "../../harness";
import { type Server, startServer } from "../../server";

let browser: Browser;
let server: Server;
let page: Page;

beforeAll(async () => {
  browser = await launchEdge();
});
beforeEach(async () => {
  server = await startServer({});
  page = await browser.newPage();
});
afterEach(async () => {
  await page?.close();
  await server?.stop();
});
afterAll(async () => {
  await browser?.close();
});

const shell = '[data-region="shell"]';
const settings = '[data-region="settings"]';

test.each(["normal", "slow"])("launch protects the workspace during %s startup", async (mode) => {
  const slow = mode === "slow";
  if (slow) await page.setViewportSize({ width: 420, height: 660 });
  await page.emulateMedia({ reducedMotion: slow ? "reduce" : "no-preference" });
  // Pause before navigating so loading the bundles costs no animation time.
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 60_000);
  const gate = Promise.withResolvers<void>();
  const workspaces = "**/api/v2/workspaces";
  await page.route(workspaces, async (route) => {
    await gate.promise;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest(workspaces);
    await page.goto(appUrl(server.port));
    await requested;
    await page.locator(shell).waitFor({ state: "attached" });
    const launch = page.locator("#launch");
    expect(await launch.isVisible()).toBe(true);
    const label = launch.locator(".launch-label");
    expect(await label.isVisible()).toBe(true);
    expect((await label.textContent())?.trim()).toBe("Loading");
    expect(await launch.locator(".launch-dots > i").count()).toBe(3);
    expect(await launch.getByRole("button").count()).toBe(0);
    const art = launch.locator("canvas.launch-art");
    await launch
      .locator(`canvas.launch-art[data-motion="${slow ? "still" : "playing"}"]`)
      .waitFor();
    expect(await art.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() });

    await page.mouse.click(200, 300);
    await page.keyboard.press("Enter");
    await page.clock.fastForward(5_200);
    const status = launch.getByRole("status");
    await status.filter({ hasText: "Opening folders…" }).waitFor();
    expect(await status.evaluate((node) => node.getBoundingClientRect().width)).toBe(1);
    expect(await page.locator("#root").evaluate((root) => root.hasAttribute("inert"))).toBe(true);
    expect(await page.locator(shell).isVisible()).toBe(false);
    await page.keyboard.press("ControlOrMeta+Comma");
    expect(await page.locator(settings).count()).toBe(0);

    // A full-size canvas containing only a small central spinner would miss both sides.
    const sample = () =>
      art.evaluate((canvas: HTMLCanvasElement) => {
        const { width, height } = canvas;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Missing launch artwork");
        const bright = (x: number, y: number, w: number, h: number) => {
          const pixels = ctx.getImageData(width * x, height * y, width * w, height * h).data;
          let count = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            if ((pixels[i] ?? 0) > 128) count++;
          }
          return count;
        };
        return {
          left: bright(0, 0, 0.25, 1),
          right: bright(0.75, 0, 0.25, 1),
          face: bright(0.45, 0.38, 0.1, 0.12),
          letters: bright(0.3, width < height ? 0.52 : 0.59, 0.4, 0.07),
        };
      });
    const wave = await sample();
    await page.clock.fastForward(4_700);
    const mark = await sample();
    // Without the portrait the lettering by itself can still light up a central strip.
    expect(mark.face).toBeGreaterThan(20);
    expect(mark.letters).toBeGreaterThan(20);
    if (slow) {
      expect(mark).toEqual(wave);
    } else {
      expect(await art.getAttribute("data-motion")).toBe("settled");
      expect(wave.left).toBeGreaterThan(mark.left + 100);
      expect(wave.right).toBeGreaterThan(mark.right + 100);
    }
    // The recovery action must keep the already decoded portrait in place.
    await page.clock.fastForward(100);
    const show = launch.getByRole("button", { name: "Show app", exact: true });
    await show.waitFor();
    await launch.locator('canvas.launch-art[data-motion="still"]').waitFor();
    expect(await sample()).toEqual(mark);
    if (slow) {
      await show.click();
      await page.locator(shell).waitFor();
    }
  } finally {
    gate.resolve();
    await page.clock.resume();
  }
  await page.locator('[data-app-ready="true"]').waitFor();
  await page.locator("#launch").waitFor({ state: "hidden" });
  await page.locator(shell).waitFor();
  expect(await page.locator("#root").evaluate((root) => root.hasAttribute("inert"))).toBe(false);
  expect(await page.locator(settings).count()).toBe(0);
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.locator(settings).waitFor();
});

test.each(["allow", "reduce"])(
  "late appearance settings keep Loading visible at 150% with motion set to %s",
  async (preference) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 60_000);
    const appearance = Promise.withResolvers<void>();
    const folders = Promise.withResolvers<void>();
    await page.route("**/api/v2/settings", async (route) => {
      await appearance.promise;
      await route.fulfill({
        json: settingsFixture({
          "onboarding.completed": true,
          "accessibility.font_scale": 1.5,
          "accessibility.reduce_motion": preference,
        }),
      });
    });
    await page.route("**/api/v2/workspaces", async (route) => {
      await folders.promise;
      await route.continue();
    });
    try {
      const requested = page.waitForRequest("**/api/v2/settings");
      await page.goto(appUrl(server.port));
      await requested;
      const label = page.locator("#launch .launch-label");
      await label.waitFor();
      await page.clock.fastForward(2_000);
      const pulses = () => label.evaluate((el) => el.getAnimations({ subtree: true }).length);
      expect(await pulses()).toBe(0);
      expect(await page.locator('.launch-art[data-motion="playing"]').count()).toBe(0);
      const tile = await page.locator("#launch").evaluate((el) => {
        const { width, height, content } = getComputedStyle(el, "::before");
        return content !== "none" && width === height && parseFloat(width) > 0;
      });
      expect(tile).toBe(true);

      appearance.resolve();
      const reduced = preference === "reduce";
      await page.locator(`.launch-art[data-motion="${reduced ? "still" : "playing"}"]`).waitFor();
      await page.clock.fastForward(2_000);
      expect(await pulses()).toBe(reduced ? 0 : 3);
      expect(
        await label.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight && box.height > 0;
        }),
      ).toBe(true);
    } finally {
      appearance.resolve();
      folders.resolve();
      await page.clock.resume();
    }
    await page.locator(shell).waitFor();
  },
);

test("the first tile keeps moving and the workspace opens while the portrait is pending", async () => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 60_000);
  const portrait = "**/assets/sphere-*.webp";
  const image = Promise.withResolvers<void>();
  const folders = Promise.withResolvers<void>();
  await page.route(portrait, async (route) => {
    await image.promise;
    await route.continue();
  });
  await page.route("**/api/v2/workspaces", async (route) => {
    await folders.promise;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest(portrait);
    await page.goto(appUrl(server.port), { waitUntil: "domcontentloaded" });
    await requested;
    const art = page.locator("#launch canvas.launch-art");
    await art.waitFor({ state: "attached" });
    // Compare the silhouette, so a change in glow alone cannot count as movement.
    const tile = () =>
      art.evaluate((canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Missing launch artwork");
        const x = canvas.width / 2;
        const y = canvas.height * 0.468;
        const pixels = ctx.getImageData(x - 48, y - 48, 96, 96).data;
        const bright = [];
        for (let i = 0; i < pixels.length; i += 4) {
          if ((pixels[i] ?? 0) > 128) bright.push(i);
        }
        return bright;
      });
    await page.clock.fastForward(125);
    expect(await art.isVisible()).toBe(true);
    const first = await tile();
    expect(first.length).toBeGreaterThan(100);
    await page.clock.fastForward(375);
    const middle = await tile();
    expect(middle.length).toBeGreaterThan(100);
    expect(middle).not.toEqual(first);
    await page.clock.fastForward(250);
    const last = await tile();
    expect(last.length).toBeGreaterThan(100);
    expect(last).not.toEqual(middle);

    folders.resolve();
    await page.locator('[data-app-ready="true"]').waitFor();
    await page.locator(shell).waitFor();
    expect(await page.locator("#launch").count()).toBe(0);
    const delivered = page.waitForResponse(portrait);
    image.resolve();
    await (await delivered).finished();
    await page.clock.fastForward(1_000);
    expect(await page.locator("#launch").count()).toBe(0);
    expect(await page.locator("#root").evaluate((root) => root.hasAttribute("inert"))).toBe(false);
  } finally {
    folders.resolve();
    image.resolve();
    await page.clock.resume();
  }
});

test("a pending animation download does not hold up the workspace", async () => {
  const renderer = "**/assets/renderer-*.js";
  const gate = Promise.withResolvers<void>();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route(renderer, async (route) => {
    await gate.promise;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest(renderer);
    await page.goto(appUrl(server.port), { waitUntil: "domcontentloaded" });
    await requested;
    await page.locator('[data-app-ready="true"]').waitFor();
    await page.locator(shell).waitFor();
    expect(await page.locator("#launch").count()).toBe(0);
  } finally {
    gate.resolve();
  }
});

test.each(["main-*.js", "index-*.css"])(
  "Reload window retries a failed %s download",
  async (file) => {
    // Block both the preload and the import until the user can retry.
    const bundle = `**/assets/${file}`;
    await page.route(bundle, (route) => route.abort());
    await page.goto(appUrl(server.port));
    const launch = page.locator("#launch");
    const reload = launch.getByRole("button", { name: "Reload window", exact: true });
    await reload.waitFor();
    expect(await launch.getByRole("status").textContent()).toBe("VIKI Agent couldn't open.");
    expect(await page.locator(shell).isVisible()).toBe(false);
    await page.unroute(bundle);
    await reload.click();
    await page.locator(shell).waitFor();
    expect(await launch.isVisible()).toBe(false);
  },
);
