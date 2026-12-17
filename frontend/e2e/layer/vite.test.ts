/**
 * The run's shared Vite server (e2e/layer/vite.ts), seen the way a browser file sees it: through
 * `inject("viteOrigin")`. It must sit on a free loopback port and have no backend behind it, so a
 * page that calls `/api` or opens `/ws` reaches nothing, in particular not an app on port 8765.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig (src/app-tests/decisionLoop/noJev.unit.test.tsx does the same)
import { fileURLToPath } from "node:url";
import { resolveConfig } from "vite";
import { expect, inject, test } from "vitest";
import { HANG_GUARD_MS } from "../../src/testing/hangGuard";
import { serverConfig } from "./vite";

const origin = inject("viteOrigin");

test("the run's Vite server is on a free loopback port", async () => {
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(`${origin}/`);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("/src/launch.tsx");
});

test("/api answers 404 with no backend behind it", async () => {
  const response = await fetch(`${origin}/api/v2/capabilities`);
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type") ?? "").not.toContain("text/html");
  // The server's own answer has no body; a backend's 404 would carry one.
  expect(await response.text()).toBe("");
});

test("the shared server holds no proxy and no fixed port", async () => {
  // Structural, so it holds whatever is or is not listening on 8765.
  // `here` must be a variable: an inline `new URL("...", import.meta.url)` is Vite's asset-URL pattern.
  const here = import.meta.url;
  const root = fileURLToPath(new URL("../..", here)) as string;
  const config = serverConfig(root);
  expect(config.server?.proxy).toBeUndefined();
  // A plugin `config` hook could still add a proxy, so the resolved config is pinned as well.
  expect((await resolveConfig(config, "serve")).server.proxy).toBeUndefined();
  expect(config.server?.port).toBe(0);
  expect(config.server?.host).toBe("127.0.0.1");
  expect(config.configFile).toBe(false);
  const names = (config.plugins ?? []).flat().map((plugin) => (plugin as { name?: string })?.name);
  expect(names.filter((name) => name === "viki-e2e-no-backend")).toHaveLength(1);
});

/** Opens a WebSocket on the run's server and reports how it settles: open, error, close, or still pending. */
function probe(path: string, protocol?: string) {
  const socket = new WebSocket(`${origin.replace("http:", "ws:")}${path}`, protocol);
  let outcome = "pending";
  socket.addEventListener("open", () => {
    outcome = "open";
  });
  socket.addEventListener("error", () => {
    outcome = "error";
  });
  socket.addEventListener("close", () => {
    if (outcome === "pending") outcome = "close";
  });
  return { socket, outcome: () => outcome };
}

test.each(["/ws", "/ws/voice?heard=1", "/ws/", "/other"])(
  "an upgrade to %s never opens",
  async (path) => {
    const { socket, outcome } = probe(path);
    try {
      // A hung upgrade (nothing answers and nothing destroys it) stays "pending" until the guard.
      await expect
        .poll(outcome, { timeout: HANG_GUARD_MS, message: `the ${path} upgrade was never refused` })
        .not.toBe("pending");
      expect(outcome()).not.toBe("open");
    } finally {
      socket.close();
    }
  },
);

test("Vite's own client socket still opens", async () => {
  // The way the page's Vite client connects: protocol `vite-hmr`, the base path, and the `token`
  // query that the served `/@vite/client` module carries as `const wsToken = "..."`.
  const client = await (await fetch(`${origin}/@vite/client`)).text();
  const token = /const wsToken = "([^"]+)"/.exec(client)?.[1];
  expect(token).toBeTruthy();
  const { socket, outcome } = probe(`/?token=${token}`, "vite-hmr");
  try {
    await expect
      .poll(outcome, { timeout: HANG_GUARD_MS, message: "Vite's client socket never settled" })
      .not.toBe("pending");
    expect(outcome()).toBe("open");
  } finally {
    socket.close();
  }
});
