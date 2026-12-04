/**
 * A Bot's Home in the right sidebar answers a card in place: a review card tagged for the Chief
 * seat is written on disk, Approve is clicked inside the "Bot activity" region (not in Kanban), and
 * the card file itself says `status: done`.
 *
 * Run from frontend/ (binds 8765; check it is free first):
 *   npm run e2e -- e2e/scenarios/messaging/bot-home.test.ts
 */
// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here (as `kanban-live.test.ts` does).
// @ts-expect-error see above
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { homedir, tmpdir } from "node:os";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

/** `scripts/e2e_server.py`'s own `--bots-team` SCRATCH root, mirrored from `kanban-live.test.ts`. */
const SCRATCH =
  process.platform === "win32" ? join(tmpdir(), "viki-e2e") : join(homedir(), ".cache", "viki-e2e");
const CARD = join(SCRATCH, "workspaces", "vault", "kanban", "home-card.md");
const TEST_TIMEOUT_MS = 90_000;

let server: Server | undefined;
let browser: Browser | undefined;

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

function writeCard(): void {
  mkdirSync(join(SCRATCH, "workspaces", "vault", "kanban"), { recursive: true });
  writeFileSync(
    CARD,
    "---\ntype: card\nstatus: review\ntags: [owner/chief]\n---\n\n# Home card\n\n" +
      "## Summary\n\nWhat: Answer this card from the Bot's Home.\n\n" +
      "## Done when\n\n- [x] The card is answered in the right sidebar.\n",
    "utf-8",
  );
}

function cardStatus(): string | null {
  try {
    return /^status: (\S+)$/m.exec(readFileSync(CARD, "utf-8") as string)?.[1] ?? null;
  } catch {
    return null;
  }
}

test(
  "Approve in Chief's Home writes the card file as done",
  async () => {
    if (!browser) throw new Error("Browser did not launch");
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    try {
      await page.goto(appUrl());
      await page.locator('[data-region="shell"]').waitFor();
      await navigateSidebar(page, "Bots");
      const roster = page.getByRole("group", { name: "Bot roster", exact: true });
      await roster.getByRole("button", { name: "Chief", exact: true }).click();
      const desk = page.getByRole("region", { name: "Selected Bot", exact: true });
      const open = desk.getByRole("button", { name: "Open conversation", exact: true });
      await expect.poll(() => open.isEnabled()).toBe(true);
      await open.click();
      const activity = page.getByRole("region", { name: "Bot activity", exact: true });
      await activity.waitFor();

      // The rail opens on Home; select it only when another tab is in front.
      const home = page
        .getByRole("tablist", { name: "Right sidebar", exact: true })
        .getByRole("tab", { name: "Home", exact: true });
      if ((await home.getAttribute("aria-selected")) !== "true") await home.click();

      // Written after the page is open: the live `kanban.changed` push brings the card in.
      writeCard();
      expect(cardStatus()).toBe("review");
      await activity
        .getByRole("button", { name: "Approve", exact: true })
        .click({ timeout: 30_000 });

      // The save is immediate; the 10 s undo window only delays a Bot's wake, which Approve skips.
      await expect.poll(cardStatus, { timeout: 15_000 }).toBe("done");
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);
