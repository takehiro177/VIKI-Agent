/**
 * A Bot's Home in the right sidebar answers a card in place: a review card tagged for the Chief
 * seat is written on disk, Approve is clicked inside the "Bot activity" region (not in Kanban), and
 * the card file itself says `status: done`.
 *
 * Run from frontend/ (binds a free port):
 *   npm run e2e -- e2e/scenarios/messaging/bot-home.test.ts
 */
// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here (as `kanban-live.test.ts` does).
// @ts-expect-error see above
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

const CARD = () => join(running().scratch, "workspaces", "vault", "kanban", "home-card.md");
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

function writeCard(legacy = false): void {
  mkdirSync(join(running().scratch, "workspaces", "vault", "kanban"), { recursive: true });
  writeFileSync(
    CARD(),
    "---\ntype: card\nstatus: review\ntags: [owner/chief]\n---\n\n# Home card\n\n" +
      "## Summary\n\nWhat: Answer this card from the Bot's Home.\n\n" +
      "## Done when\n\n- [x] The card is answered in the right sidebar.\n" +
      (legacy ? "\n## Check\nVerdict: PASS\n" : "\n## Check\nVerdict: PROVEN\n"),
    "utf-8",
  );
}

function cardStatus(): string | null {
  try {
    return /^status: (\S+)$/m.exec(readFileSync(CARD(), "utf-8") as string)?.[1] ?? null;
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
      await page.goto(appUrl(running().port));
      await page.locator('[data-region="shell"]').waitFor();
      await navigateSidebar(page, "Bots");
      const roster = page.getByRole("group", { name: "Bot roster", exact: true });
      const desk = page.getByRole("region", { name: "Selected Bot", exact: true });
      const open = desk.getByRole("button", { name: "Open conversation", exact: true });
      const activity = page.getByRole("region", { name: "Bot activity", exact: true });
      // A team with no Verifier leaves a review to the owner, so this one has a Verifier.
      for (const seat of ["Verifier", "Chief"]) {
        await navigateSidebar(page, "Bots");
        await roster.getByRole("button", { name: seat, exact: true }).click();
        await expect.poll(() => open.isEnabled()).toBe(true);
        await open.click();
        await activity.waitFor();
      }

      // The rail opens on Home; select it only when another tab is in front.
      const home = page
        .getByRole("tablist", { name: "Right sidebar", exact: true })
        .getByRole("tab", { name: "Home", exact: true });
      if ((await home.getAttribute("aria-selected")) !== "true") await home.click();

      // Written after the page is open: the live `kanban.changed` push brings the card in.
      writeCard();
      expect(cardStatus()).toBe("review");
      await activity.getByRole("button", { name: "Request evidence…", exact: true }).waitFor();
      expect(await activity.getByRole("button", { name: "Approve", exact: true }).count()).toBe(0);

      // Only an old-format review retains the explicit owner completion path.
      writeCard(true);
      await activity
        .getByRole("button", { name: "Approve", exact: true })
        .click({ timeout: 30_000 });

      // The save is immediate; the 10 s undo window only delays a Bot's wake, which Approve skips.
      await expect.poll(cardStatus).toBe("done");
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);
