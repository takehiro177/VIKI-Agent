/**
 * A card file written straight into the vault's kanban/ folder, with no click once Kanban is
 * open: the live `kanban.changed` push (the server's 1 s watch on kanban/) is what moves it
 * through To do, Ready for review and Needs you, never a manual refresh.
 *
 * Run from frontend/ (binds a free port):
 *   npm run e2e -- e2e/scenarios/messaging/kanban-live.test.ts
 */
// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here rather than added to it
// (`e2e/kanban.shots.ts` and `e2e/scenarios/vaults/browser.test.ts` do the same).
// @ts-expect-error see above
import { mkdirSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { HANG_GUARD_MS } from "../../../src/testing/hangGuard";
import { appUrl, launchEdge } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

const VAULT = () => join(running().scratch, "workspaces", "vault");
const TEST_TIMEOUT_MS = 90_000;

let server: Server | undefined;
let browser: Browser | undefined;
function running(): Server {
  if (!server) throw new Error("Server did not start");
  return server;
}

beforeAll(async () => {
  server = await startServer({
    bots: true,
    team: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  browser = await launchEdge();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

/** Writes (or rewrites) the one card this scenario watches, direct fs the way `kanban.shots.ts`'s
 * own `writeCard` does, so the live watch sees it exactly as a human editing the note would. */
async function writeCard(status: string): Promise<void> {
  const folder = join(VAULT(), "kanban");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "live-card.md");
  // The watcher can still hold the previous revision open on Windows.
  await vi.waitUntil(() => {
    try {
      writeFileSync(
        file,
        `---\ntype: card\nstatus: ${status}\ntags: [owner/research]\n---\n\n# Live card\n`,
        "utf-8",
      );
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EBUSY") return false;
      throw error;
    }
  }, HANG_GUARD_MS);
}

test(
  "a card written on disk reaches To do, then Ready for review and Needs you, with no click",
  async () => {
    if (!browser) throw new Error("Browser did not launch");
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    try {
      await page.goto(appUrl(running().port));
      await navigateSidebar(page, "Kanban");
      await page.getByRole("heading", { name: "To do (0)" }).waitFor();
      const kanban = page.locator(".kanban-page");
      expect(await kanban.getByRole("button", { name: /refresh/i }).count()).toBe(0);

      await writeCard("todo");
      await page.getByRole("heading", { name: "To do (1)" }).waitFor();
      const liveCard = page.getByRole("button", { name: "Live card", exact: true });
      await liveCard.waitFor();

      await writeCard("review");
      const reviewHeading = page.getByRole("heading", { name: "Ready for review (1)" });
      await reviewHeading.waitFor();
      await page.getByRole("region", { name: /^Needs you/ }).waitFor();
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);
