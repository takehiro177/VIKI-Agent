import { createServer, type InlineConfig, type Plugin } from "vite";
import type { TestProject } from "vitest/node";
import appConfig from "../../vite.config";

declare module "vitest" {
  interface ProvidedContext {
    viteOrigin: string;
  }
}

/**
 * Vitest `globalSetup`: one Vite server for the whole e2e run, on a free 127.0.0.1 port, built
 * from the app's own `vite.config.ts` (same plugins, resolve conditions and env lock) minus its
 * `server` and `test` blocks. No backend stands behind it: the app's proxy to port 8765 is left
 * out, so a page that calls `/api` or opens a WebSocket (other than Vite's own) reaches nothing
 * (see `noBackend`). Its optimizer cache is `node_modules/.vite-e2e`, apart from `npm run dev`'s
 * and the live test's.
 *
 * A test file reads the server's origin with `inject("viteOrigin")` (no trailing slash).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const server = await createServer(serverConfig(project.config.root));
  await server.listen();
  const local = server.resolvedUrls?.local[0];
  if (!local) throw new Error("the e2e Vite server has no local URL");
  project.provide("viteOrigin", new URL(local).origin);
  return () => server.close();
}

/** The inline config of the shared server; `vite.test.ts` pins that it holds no proxy. */
export function serverConfig(root: string): InlineConfig {
  const { server: _server, test: _test, plugins = [], ...shared } = appConfig;
  return {
    ...shared,
    configFile: false,
    root,
    cacheDir: "node_modules/.vite-e2e",
    logLevel: "error",
    clearScreen: false,
    plugins: [...plugins, noBackend()],
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, watch: null },
  };
}

/**
 * `/api` answers 404 with no body, from this server's own middleware, ahead of Vite's own (whose
 * single-page fallback would answer a request that accepts anything with index.html). Every
 * WebSocket upgrade that Vite's own upgrade listener does not take is destroyed at once (`/ws`,
 * `/ws/voice` and any other path): left alone, it would hang until the page closes.
 */
function noBackend(): Plugin {
  return {
    name: "viki-e2e-no-backend",
    configureServer(server) {
      server.middlewares.use("/api", (_req, res) => {
        res.statusCode = 404;
        res.end();
      });
      // Mirrors Vite's own listener (createWebSocketServer): it takes an upgrade whose
      // `sec-websocket-protocol` is `vite-hmr` or `vite-ping` and whose path is the config base.
      // This listener destroys the complement, so the two split every upgrade between them.
      const { base } = server.config;
      server.httpServer?.on(
        "upgrade",
        (
          req: { url?: string; headers: Record<string, string | string[] | undefined> },
          socket: { destroy(): void },
        ) => {
          const protocol = req.headers["sec-websocket-protocol"];
          const path = new URL(`http://example.com${req.url}`).pathname;
          const viteTakes = (protocol === "vite-hmr" || protocol === "vite-ping") && path === base;
          if (!viteTakes) socket.destroy();
        },
      );
    },
  };
}
