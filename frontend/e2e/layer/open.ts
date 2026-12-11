/**
 * Open one scene of the fakes page (`fakes.tsx`) on the run's shared Vite server and hand back
 * what a test needs to judge it: the page, the requests it made and the errors it raised.
 *
 * The network is closed: any request to `/api`, any request off the server's origin and any
 * WebSocket (but Vite's own client socket) is aborted or closed and written to `network`, so a
 * page that reaches for a backend fails with its own list. A page error, or the page's own `__scene.error`, goes to `errors`.
 * When either list is not empty after the first wait, this returns at once, so the test names
 * what happened instead of waiting for landmarks that will not come.
 *
 * Ready means two things: `__scene.ready` (the builder's `after()` finished, which opens the fake
 * socket) and `data-app-ready` on `<html>` (the app has read its shell, its session listing and
 * its socket, see `App.tsx`). Without the socket opened the second never comes.
 */
import type { Browser, Page } from "playwright-core";
import { inject } from "vitest";
import { HANG_GUARD_MS } from "../../src/testing/hangGuard";
import { stableLayout } from "../harness";
import type { SceneMeta } from "./scenes";

export interface FakeApp {
  page: Page;
  /** Requests the closed network refused, as `METHOD url` or `WS url`. */
  network: string[];
  /** Page errors and the scene's own first error. */
  errors: string[];
}

export async function openFakeApp(browser: Browser, meta: SceneMeta): Promise<FakeApp> {
  const origin = inject("viteOrigin");
  // The `ws:` form of the Vite origin (`wss:` for https).
  const viteSocketOrigin = origin.replace(/^http/, "ws");
  const page = await browser.newPage({ viewport: meta.viewport, reducedMotion: "reduce" });
  const network: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.route(
    (url) =>
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.origin !== origin || url.pathname === "/api" || url.pathname.startsWith("/api/")),
    (route) => {
      network.push(`${route.request().method()} ${route.request().url()}`);
      return route.abort();
    },
  );
  await page.routeWebSocket(
    () => true,
    (socket) => {
      // Vite's own client opens a socket to "/" with a `?token=` of its own on every dev page
      // (`hmr: false` does not stop it). Left routed and open, it does nothing; any other
      // WebSocket, the app's `/ws` included, is refused and recorded, and so is a socket of that
      // shape to any other origin than the run's Vite server.
      const url = new URL(socket.url());
      if (url.origin === viteSocketOrigin && url.pathname === "/" && url.searchParams.has("token"))
        return;
      network.push(`WS ${socket.url()}`);
      return socket.close();
    },
  );

  await page.goto(`${origin}/e2e/layer/fakes.html?scene=${meta.id}`);
  try {
    await page.waitForFunction(
      () => {
        const scene = window.__scene;
        // A scene error ends the wait: the test then names the error, not the missing flag.
        return (
          scene !== undefined &&
          (scene.error !== null ||
            (scene.ready && document.documentElement.dataset.appReady === "true"))
        );
      },
      null,
      { timeout: HANG_GUARD_MS },
    );
  } catch (error) {
    const seen = await page
      .evaluate(() => ({
        sceneReady: window.__scene?.ready ?? null,
        appReady: document.documentElement.dataset.appReady ?? null,
      }))
      .catch(() => "the page is gone");
    await page.close().catch(() => {});
    throw new Error(
      `scene ${meta.id}: never reached both __scene.ready and data-app-ready within ` +
        `${HANG_GUARD_MS} ms (${JSON.stringify(seen)}; network ${JSON.stringify(network)}, ` +
        `errors ${JSON.stringify(errors)})`,
      { cause: error },
    );
  }
  const sceneError = await page.evaluate(() => window.__scene?.error ?? null);
  if (sceneError !== null) errors.push(`scene: ${sceneError}`);
  if (network.length > 0 || errors.length > 0) return { page, network, errors };

  // A theme, step or landmark wait that times out names what was recorded and closes the page,
  // which the test never receives.
  const fail = async (what: string, error: unknown): Promise<never> => {
    await page.close().catch(() => {});
    throw new Error(
      `scene ${meta.id}: ${what} (network ${JSON.stringify(network)}, ` +
        `errors ${JSON.stringify(errors)})`,
      { cause: error },
    );
  };
  // The app reads its theme and scale from the fake shell's settings; a scene at scale 1.5 that
  // measured scale 1 would pass for the wrong reason.
  try {
    await page.waitForFunction(
      ([theme, scale]) =>
        document.documentElement.dataset.theme === theme &&
        document.documentElement.style.getPropertyValue("--font-scale") === scale,
      [meta.theme, String(meta.scale)] as [string, string],
      { timeout: HANG_GUARD_MS },
    );
  } catch (error) {
    return fail(
      `theme "${meta.theme}" and font scale ${meta.scale} not applied within ${HANG_GUARD_MS} ms`,
      error,
    );
  }
  await page.evaluate(() => document.fonts.ready);
  for (const step of meta.steps ?? []) {
    try {
      if (step.startsWith("press:")) await page.keyboard.press(step.slice("press:".length));
      else await page.locator(step).first().click({ timeout: HANG_GUARD_MS });
    } catch (error) {
      return fail(`step "${step}" failed within ${HANG_GUARD_MS} ms`, error);
    }
  }
  for (const selector of meta.expects) {
    try {
      await page.locator(selector).first().waitFor({ state: "visible", timeout: HANG_GUARD_MS });
    } catch (error) {
      return fail(`landmark "${selector}" not visible within ${HANG_GUARD_MS} ms`, error);
    }
  }
  try {
    await stableLayout(page, meta.expects);
  } catch (error) {
    return fail("the layout did not settle", error);
  }
  return { page, network, errors };
}
