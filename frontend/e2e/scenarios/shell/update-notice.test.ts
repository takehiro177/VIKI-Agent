/**
 * The vault update notice, against the real server and a synthetic team vault. The vault is made
 * hand-built (no starter record) with an older base saved in `vaults.updates_seen`, and one team
 * Bot's profile is given other text, so the notice offers both a file review and a Bot review.
 *
 * Run from frontend/ (binds a free port). `UPDATE_NOTICE_SHOTS` names a folder for screenshots.
 *   npm run e2e -- e2e/scenarios/shell/update-notice.test.ts
 */
// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here (as `bot-home.test.ts` does).
// @ts-expect-error see above
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, TEST_TOKEN } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

const TEST_TIMEOUT_MS = 120_000;
// The base a hand-built vault is compared from: old enough that files changed since.
const BASE = 30;
const SHOTS: string | undefined = (
  globalThis as { process?: { env: Record<string, string | undefined> } }
).process?.env.UPDATE_NOTICE_SHOTS;

let server: Server | undefined;
let browser: Browser | undefined;
let vaultId = "";
function running(): Server {
  if (!server) throw new Error("Server did not start");
  return server;
}

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${running().origin}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${TEST_TOKEN}`,
      origin: running().origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return JSON.parse(text) as T;
}

type Settings = { revision: number; effective: Record<string, unknown> };

async function patchSettings(changes: Record<string, unknown>): Promise<void> {
  const { revision } = await api<Settings>("/api/v2/settings");
  await api("/api/v2/settings", "PATCH", {
    command_id: crypto.randomUUID(),
    expected_revision: revision,
    changes,
  });
}

/** Undismisses: the saved entry is the base alone again. */
const seed = () =>
  patchSettings({ "vaults.updates_seen": JSON.stringify({ [vaultId]: { base: BASE } }) });

beforeAll(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  server = await startServer({
    bots: true,
    team: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  browser = await launchEdge();

  // Opening a seat's conversation is what creates its Bot.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(appUrl(running().port));
  await page.locator('[data-region="shell"]').waitFor();
  await navigateSidebar(page, "Bots");
  const roster = page.getByRole("group", { name: "Bot roster", exact: true });
  const open = page
    .getByRole("region", { name: "Selected Bot", exact: true })
    .getByRole("button", { name: "Open conversation", exact: true });
  await roster.getByRole("button", { name: "Chief", exact: true }).click();
  // click() waits for the button to be enabled.
  await open.click();
  await page.getByRole("region", { name: "Bot activity", exact: true }).waitFor();
  await page.close();

  const { bots } = await api<{ bots: { profile_id: string; workspace_id: string }[] }>(
    "/api/v2/bots",
  );
  const bot = bots[0];
  if (!bot) throw new Error("no Bot was created");
  vaultId = bot.workspace_id;

  const profile = await api<{ revision: number; document: Record<string, unknown> }>(
    `/api/v2/profiles/${bot.profile_id}`,
  );
  await api(`/api/v2/profiles/${bot.profile_id}`, "PATCH", {
    command_id: crypto.randomUUID(),
    expected_revision: profile.revision,
    document: { ...profile.document, instructions: "Synthetic older instructions." },
  });

  // Hand-built: the manifest stays, without its starter record.
  const manifest = join(running().scratch, "workspaces", "vault", ".viki", "vault.json");
  const { starter: _starter, ...rest } = JSON.parse(readFileSync(manifest, "utf-8") as string);
  writeFileSync(manifest, JSON.stringify(rest), "utf-8");
  await seed();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

const notice = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Dismiss until the next version" });
const button = (page: Page, name: string) =>
  notice(page).getByRole("button", { name, exact: true });
const NAMES = ["Review in a chat", "Review Bot text", "Dismiss until the next version"];

async function openApp(width = 1280, height = 800, scale = 1) {
  if (!browser) throw new Error("Browser did not launch");
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  const sent: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", (frame) => sent.push(String(frame.payload))),
  );
  await page.goto(appUrl(running().port));
  await page.locator('[data-region="shell"]').waitFor();
  return { page, sent };
}

async function openSettings(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.locator('[data-region="settings"]').waitFor();
}

/** Tab from where the page is until `target` holds focus, with a visible focus mark. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 200; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((node) => node === document.activeElement)) {
      const mark = await target.evaluate((node) => {
        const style = getComputedStyle(node);
        return `${style.outlineStyle} ${style.boxShadow}`;
      });
      expect(mark).not.toBe("none none");
      return;
    }
  }
  throw new Error("Tab never reached the button");
}

/** Every button is whole, on screen and uncovered, and the page does not scroll sideways. */
async function expectFits(page: Page): Promise<void> {
  for (const name of NAMES) {
    const state = await button(page, name).evaluate((node) => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return {
        clippedText: node.scrollWidth > node.clientWidth + 1,
        onScreen:
          box.left >= 0 &&
          box.top >= 0 &&
          box.right <= window.innerWidth + 1 &&
          box.bottom <= window.innerHeight + 1,
        uncovered: hit === node || node.contains(hit),
      };
    });
    expect({ name, ...state }).toEqual({
      name,
      clippedText: false,
      onScreen: true,
      uncovered: true,
    });
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test(
  "shows on chat and Settings, and both review buttons work by keyboard and send nothing",
  async () => {
    await seed();
    const { page, sent } = await openApp();
    try {
      await notice(page).waitFor();
      await shot(page, "chat-as-opened");
      console.log("notice:", await notice(page).innerText());
      await openSettings(page);
      await notice(page).waitFor();
      await shot(page, "settings-general");

      await tabTo(page, button(page, "Review Bot text"));
      await shot(page, "settings-focus-bots");
      await page.keyboard.press("Enter");
      await page
        .locator('[data-region="settings"] [data-page="bots"][aria-selected="true"]')
        .waitFor();
      const card = page.getByRole("heading", { name: /Team/i }).first();
      await card.waitFor();
      await expect.poll(() => button(page, "Review Bot text").count()).toBe(0);
      await shot(page, "after-review-bots");

      await tabTo(page, button(page, "Review in a chat"));
      await page.keyboard.press("Enter");
      const message = page.getByLabel("Message", { exact: true });
      await message.waitFor();
      await expect.poll(() => message.inputValue()).toContain("Change nothing yet.");
      expect(await message.inputValue()).toContain(`starter version ${BASE} to `);
      await shot(page, "after-review-chat");
      await page.waitForTimeout(1_000);
      expect(sent.filter((frame) => frame.includes('"turn.send"'))).toEqual([]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "fits narrow and at 200% zoom in light and dark",
  async () => {
    await seed();
    const sizes = [
      { label: "normal", width: 1280, height: 800, scale: 1 },
      { label: "narrow", width: 400, height: 800, scale: 1 },
      // Browser zoom 200% of a 1280x800 window.
      { label: "zoom200", width: 640, height: 400, scale: 2 },
    ];
    try {
      for (const theme of ["light", "dark"]) {
        await patchSettings({ "appearance.theme": theme });
        for (const { label, width, height, scale } of sizes) {
          const { page } = await openApp(width, height, scale);
          try {
            await notice(page).waitFor();
            await page.waitForFunction(
              (wanted: string) => document.documentElement.dataset.theme === wanted,
              theme,
            );
            await shot(page, `${theme}-${label}-chat`);
            await expectFits(page);
            for (const name of NAMES) await tabTo(page, button(page, name));
            await openSettings(page);
            await notice(page).waitFor();
            await shot(page, `${theme}-${label}-settings`);
            await expectFits(page);
          } finally {
            await page.close();
          }
        }
      }
    } finally {
      await patchSettings({ "appearance.theme": "system" });
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "Dismiss by keyboard removes it, and a reload does not bring it back",
  async () => {
    await seed();
    const { page } = await openApp();
    try {
      await notice(page).waitFor();
      await tabTo(page, button(page, "Dismiss until the next version"));
      await page.keyboard.press("Enter");
      await notice(page).waitFor({ state: "detached" });
      await expect
        .poll(async () => {
          const { effective } = await api<Settings>("/api/v2/settings");
          return JSON.parse(String(effective["vaults.updates_seen"]))[vaultId];
        })
        .toMatchObject({ base: BASE, starter: expect.any(Number), team: expect.any(String) });

      const read = page.waitForResponse((response) =>
        response.url().includes(`/api/v2/vaults/${vaultId}/starter?base=`),
      );
      await page.reload();
      await read;
      await page.locator('[data-region="shell"]').waitFor();
      await page.waitForTimeout(1_500);
      expect(await notice(page).count()).toBe(0);
      await openSettings(page);
      await page.waitForTimeout(1_500);
      expect(await notice(page).count()).toBe(0);
      await shot(page, "after-dismiss-reload");
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);
