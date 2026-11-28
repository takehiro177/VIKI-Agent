/**
 * Terminals end-to-end. In a registered, trusted code folder the Terminals view starts a Shell,
 * which takes the keyboard: `echo viki-e2e-4""1` typed into it prints viki-e2e-41 in its rows.
 * The screen is laid out by xterm's own stylesheet: its helper textarea stays invisible, and at a
 * tall window the rows start at the top of their host and fill it to within one row, more than
 * xterm's default 24. Closing the tab takes the terminal off the list and disposes its screen.
 *
 * Every shell drops the empty quotes, so only the shell's answer holds viki-e2e-41, not the echo
 * of the typed line (`tests/test_terminals_ws.py` does the same).
 *
 * Every label asserted here is the `en` catalog row: the harness's Edge asks for English.
 *
 * Run from frontend/ (binds 8765; check it is free first, and build first):
 *   npm run e2e -- e2e/scenarios/code/terminals.test.ts
 */
// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here rather than added to it
// (`e2e/scenarios/code/checks.test.ts` does the same).
// @ts-expect-error see above
import { mkdirSync } from "node:fs";
// @ts-expect-error see above
import { homedir, tmpdir } from "node:os";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, TEST_TOKEN, waitForCount, waitForText } from "../../harness";
import { ORIGIN, type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

/** `scripts/e2e_server.py`'s own SCRATCH root, mirrored as `e2e/scenarios/code/checks.test.ts` does. */
const SCRATCH =
  process.platform === "win32" ? join(tmpdir(), "viki-e2e") : join(homedir(), ".cache", "viki-e2e");
const CODE = join(SCRATCH, "code");

let browser: Browser | undefined;
let server: Server | undefined;

beforeAll(async () => {
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

/** Settings → Workspaces and Vault → Add folders (typed path) → Trust…, acknowledging whatever
 * the panel asks, as `e2e/scenarios/code/checks.test.ts` does. */
async function registerAndTrust(page: Page): Promise<void> {
  const picker = await page.request.get(`${ORIGIN}/api/v2/folders/pick`, {
    headers: { authorization: `Bearer ${TEST_TOKEN}` },
  });
  const { available } = (await picker.json()) as { available: boolean };
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Comma" : "Control+Comma");
  await page.waitForSelector('[data-region="settings"]');
  await page.getByRole("tab", { name: "Workspaces and Vault" }).click();
  const addFolders = page.locator(".ws-add");
  if (available) await addFolders.getByRole("button", { name: "Type a path instead" }).click();
  await addFolders.getByLabel("Code folder path").fill(CODE);
  await addFolders.getByRole("button", { name: "Add", exact: true }).click();
  await page.locator(".workspace-row .chip", { hasText: /^Not trusted$/ }).waitFor();
  await page.getByRole("button", { name: "Trust…" }).first().click();
  await page.getByRole("button", { name: "Trust this folder" }).click();
  const acknowledgements = page.locator(".policy-acknowledgements input[type=checkbox]");
  for (const box of await acknowledgements.all()) await box.check();
  await page.locator(".policy-acknowledgements").getByRole("button", { name: "Apply" }).click();
  await page.locator(".workspace-row .chip", { hasText: /^Trusted$/ }).waitFor();
}

/** A page whose settings read has landed, which is what the app's own DOM writes wait for. A
 * 1000 px tall window gives the screen host its full 640 px. */
async function openApp(): Promise<Page> {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const settings = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v2/settings" &&
      response.request().method() === "GET",
  );
  await page.goto(appUrl());
  await page.waitForSelector('[data-region="shell"]');
  await settings;
  return page;
}

test("a Shell started in Terminals runs typed input, fills its screen and closes", async () => {
  server = await startServer({});
  mkdirSync(CODE, { recursive: true });
  const page = await openApp();
  await registerAndTrust(page);
  await navigateSidebar(page, "Terminals");
  await page.getByRole("heading", { name: "Terminals" }).waitFor();

  await page.getByRole("button", { name: "New terminal", exact: true }).click();
  await page.getByLabel("Program").selectOption({ label: "Shell" });
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.locator(".terminals-screen-host .xterm").waitFor();
  // The new screen takes the keyboard: xterm reads keys through its helper textarea.
  await page.waitForFunction(
    () => document.activeElement?.classList.contains("xterm-helper-textarea") === true,
  );
  await page.keyboard.type('echo viki-e2e-4""1');
  await page.keyboard.press("Enter");
  await waitForText(page, ".terminals-screen-host .xterm-rows", "viki-e2e-41", 30_000);

  const layout = await page.locator(".terminals-screen-host").evaluate((host) => {
    const holder = host.querySelector(".terminal-screen") as HTMLElement;
    const rows = host.querySelector(".xterm-rows") as HTMLElement;
    const textarea = host.querySelector(".xterm-helper-textarea") as HTMLElement;
    const top = host.getBoundingClientRect().top + host.clientTop;
    const box = rows.getBoundingClientRect();
    return {
      host: host.clientHeight,
      holder: holder.getBoundingClientRect().height,
      rowsTop: box.top - top,
      leftover: host.clientHeight - (box.bottom - top),
      rowHeight: box.height / rows.children.length,
      rows: rows.children.length,
      textareaOpacity: getComputedStyle(textarea).opacity,
    };
  });
  expect(layout.textareaOpacity).toBe("0");
  expect(Math.abs(layout.holder - layout.host)).toBeLessThanOrEqual(2);
  expect(Math.abs(layout.rowsTop)).toBeLessThanOrEqual(2);
  // Whole rows: what is left below the last one is less than one more row.
  expect(layout.leftover).toBeGreaterThanOrEqual(0);
  expect(layout.leftover).toBeLessThan(layout.rowHeight + 2);
  expect(layout.rows).toBeGreaterThan(24);

  await page.locator(".terminals-tab-close").click();
  await waitForCount(page, ".terminals-tab", 0);
  await waitForCount(page, ".terminal-screen", 0);
  await page.close();
}, 120_000);
