/**
 * Terminal tabs end-to-end. In a registered, trusted code folder, after one chat message, the New
 * terminal menu beside New session opens from the keyboard (Alt+Shift+N) and starts a Shell: a
 * terminal tab appears beside the chat tab, its pane shows the screen with no message box, and the
 * screen takes the keyboard. `echo viki-e2e-4""1` typed into it prints viki-e2e-41 in its rows.
 *
 * The screen is laid out by xterm's own stylesheet: its helper textarea stays invisible, and the
 * host fills its pane's body, its rows starting at the top and filling it to within one row, more
 * than xterm's default 24. Then Ctrl+K from the focused terminal opens the palette and Escape
 * closes it; the tab menu's Split right moves the terminal to pane 2 with its printed text; a
 * reload keeps the tab and replays the text; at 1100 px wide one pane shows both tabs; `exit`
 * shows the ended line, and Close removes the tab and its screen.
 *
 * Every shell drops the empty quotes, so only the shell's answer holds viki-e2e-41, not the echo
 * of the typed line (`tests/test_terminals_ws.py` does the same).
 *
 * The routing behind these controls (which pane a split lands in, the tab menu's items, the
 * ended banner's buttons) is pinned in jsdom by src/app-tests/code/terminalPanes.unit.test.tsx
 * and terminalEntry.unit.test.tsx; this file covers what only a browser shows: a real shell, a
 * real xterm layout, real keys and a real reload.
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
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, send, TEST_TOKEN, waitForCount, waitForText } from "../../harness";
import { ORIGIN, type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

/** `scripts/e2e_server.py`'s own SCRATCH root, mirrored as `e2e/scenarios/code/checks.test.ts` does. */
const SCRATCH =
  process.platform === "win32" ? join(tmpdir(), "viki-e2e") : join(homedir(), ".cache", "viki-e2e");
const CODE = join(SCRATCH, "code");

const FIXTURE = "tests/fixtures/claude/text-two-turns.jsonl";
/** The start of the fixture's reply. */
const REPLY = "Prime directive";
/** A pane body's screen host and the text its rows hold once the echo has run. */
const HOST = ".terminal-pane-host";
const ROWS = `${HOST} .xterm-rows`;
const PRINTED = "viki-e2e-41";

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

/** The settings read a page makes at load, which is what the app's own DOM writes wait for. */
function settingsRead(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v2/settings" &&
      response.request().method() === "GET",
  );
}

/** A page whose settings read has landed. A 1000 px tall window leaves the pane body room for
 * well over xterm's default 24 rows. */
async function openApp(): Promise<Page> {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const settings = settingsRead(page);
  await page.goto(appUrl());
  await page.waitForSelector('[data-region="shell"]');
  await settings;
  return page;
}

/** The pane tab ids (`t1..t16` for terminals) of one strip, or of every strip in the window. */
function tabIds(scope: Page | Locator): Promise<string[]> {
  return scope
    .locator(".session-tabs [role=tab]")
    .evaluateAll((tabs) => tabs.map((tab) => tab.id.replace("session-tab-", "")));
}

/** xterm reads keys through its helper textarea, so that is where the keyboard is. */
function waitForKeyboard(page: Page): Promise<unknown> {
  return page.waitForFunction(
    () => document.activeElement?.classList.contains("xterm-helper-textarea") === true,
  );
}

test("a Shell started from the New terminal menu is a tab that runs typed input, splits, survives a reload and closes", async () => {
  server = await startServer({ fixture: FIXTURE });
  mkdirSync(CODE, { recursive: true });
  const page = await openApp();
  await registerAndTrust(page);
  await navigateSidebar(page, "Chat");

  // 1. One chat message, so the strip holds a chat tab; then the New terminal menu from the
  // keyboard and Shell: a terminal tab beside the chat tab, its screen with the keyboard and
  // no message box in its pane.
  await send(page, "hello");
  await waitForText(page, ".reply .md", REPLY, 20_000);
  await waitForCount(page, ".composer-stop", 0, 20_000);
  expect(await tabIds(page)).toHaveLength(1);
  const [chat] = await tabIds(page);
  if (chat === undefined) throw new Error("the chat's tab was expected");

  await page.getByRole("button", { name: "New terminal", exact: true }).waitFor();
  await page.keyboard.press("Alt+Shift+N");
  const shell = page.getByRole("menuitem", { name: "Shell", exact: true });
  await shell.waitFor();
  await shell.press("Enter");
  await waitForCount(page, ".session-tabs [role=tab]", 2, 30_000);
  expect(await tabIds(page)).toEqual([chat, "t1"]);
  await page.locator(`${HOST}[data-terminal-tab="t1"] .xterm`).waitFor({ timeout: 30_000 });
  expect(await page.locator("#session-tab-t1").getAttribute("aria-selected")).toBe("true");
  expect(await page.getByRole("textbox", { name: "Message", exact: true }).count()).toBe(0);
  await waitForKeyboard(page);

  // 2. Typing echo prints its answer, and the screen fills its pane: the host is as tall as the
  // pane body, and the rows start at the top of it and fill it to within one row.
  await page.keyboard.type('echo viki-e2e-4""1');
  await page.keyboard.press("Enter");
  await waitForText(page, ROWS, PRINTED, 30_000);

  const layout = await page.locator(HOST).evaluate((host) => {
    const body = host.closest(".pane-body") as HTMLElement;
    const holder = host.querySelector(".terminal-screen") as HTMLElement;
    const rows = host.querySelector(".xterm-rows") as HTMLElement;
    const textarea = host.querySelector(".xterm-helper-textarea") as HTMLElement;
    const top = host.getBoundingClientRect().top + host.clientTop;
    const box = rows.getBoundingClientRect();
    return {
      body: body.clientHeight,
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
  expect(Math.abs(layout.host - layout.body)).toBeLessThanOrEqual(2);
  expect(Math.abs(layout.holder - layout.host)).toBeLessThanOrEqual(2);
  expect(Math.abs(layout.rowsTop)).toBeLessThanOrEqual(2);
  // Whole rows: what is left below the last one is less than one more row.
  expect(layout.leftover).toBeGreaterThanOrEqual(0);
  expect(layout.leftover).toBeLessThan(layout.rowHeight + 2);
  expect(layout.rows).toBeGreaterThan(24);

  // 3. Ctrl+K from the focused terminal reaches the app: the palette opens, Escape closes it.
  const palette = page.getByPlaceholder("Search sessions");
  await page.keyboard.press("Control+k");
  await palette.waitFor();
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });

  // 4. The tab menu's Split right puts the terminal in pane 2, with its printed text.
  await page
    .locator(".session-tab:has(#session-tab-t1)")
    .getByRole("button", { name: /^Tab actions:/ })
    .click();
  await page.getByRole("menuitem", { name: "Split right", exact: true }).click();
  await waitForCount(page, "section.conversation.pane", 2, 15_000);
  const panes = page.locator("section.conversation.pane");
  expect(await tabIds(panes.nth(0))).toEqual([chat]);
  expect(await tabIds(panes.nth(1))).toEqual(["t1"]);
  await panes.nth(1).locator(`${HOST}[data-terminal-tab="t1"]`).waitFor();
  await waitForText(page, ROWS, PRINTED, 30_000);

  // 5. A reload keeps the tab, in the same pane, and replays the text.
  const settings = settingsRead(page);
  await page.reload();
  await settings;
  await waitForCount(page, "section.conversation.pane", 2, 20_000);
  expect(await tabIds(panes.nth(0))).toEqual([chat]);
  expect(await tabIds(panes.nth(1))).toEqual(["t1"]);
  await panes.nth(1).locator(`${HOST}[data-terminal-tab="t1"]`).waitFor({ timeout: 30_000 });
  await waitForText(page, ROWS, PRINTED, 30_000);

  // 6. At 1100 px wide the panes fold into one, and its strip shows both tabs; widening brings
  // the two panes back.
  await page.setViewportSize({ width: 1100, height: 1000 });
  await waitForCount(page, "section.conversation.pane", 0, 15_000);
  expect(await page.locator('[role="tablist"].session-tabs').count()).toBe(1);
  expect(await tabIds(page)).toEqual([chat, "t1"]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await waitForCount(page, "section.conversation.pane", 2, 15_000);

  // 7. `exit` ends the shell: the ended line shows in its pane; Close takes the tab off the strip
  // and disposes its screen.
  await page.locator(HOST).click();
  await waitForKeyboard(page);
  await page.keyboard.type("exit");
  await page.keyboard.press("Enter");
  const ended = page.locator(`.terminal-ended[data-terminal-tab="t1"]`);
  await ended.waitFor({ timeout: 30_000 });
  expect(await ended.textContent()).toContain("ended");
  await ended.getByRole("button", { name: /^Close / }).click();
  await waitForCount(page, "#session-tab-t1", 0, 15_000);
  await waitForCount(page, ".terminal-ended", 0, 15_000);
  await waitForCount(page, ".terminal-screen", 0, 15_000);
  expect(await tabIds(page)).toEqual([chat]);
  await page.close();
}, 180_000);
