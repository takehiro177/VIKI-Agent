// The harness owns `e2e/node.d.ts`; these modules are this file's own business.
// @ts-expect-error see above
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { decisionLoopExamples } from "../../../src/clients/decisionLoop/fake";
import { appUrl, launchEdge, openApp, stableLayout } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

let server: Server;
let browser: Browser;

beforeAll(async () => {
  server = await startServer({ fixture: "tests/fixtures/claude/text-two-turns.jsonl" });
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

async function openDecision(page: Page) {
  const dialog = page.getByRole("dialog", { name: "VIKI" });
  await dialog.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open Decision" }).click();
  const response = page.waitForResponse(`${server.origin}/api/v2/decision/page`);
  await page.getByRole("tab", { name: "How VIKI decides" }).click();
  expect((await response).status()).toBe(200);
  await page.locator(".dloop-page .dloop-card, .dloop-page [role=alert]").first().waitFor();
  expect(await page.locator(".dloop-page [role=alert]").allTextContents()).toEqual([]);
  await page.getByRole("region", { name: "Proactive VIKI" }).waitFor();
}

test("the launcher opens Decision and settings refresh against the scratch backend", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  expect(await page.locator(".dloop-launcher").boundingBox()).toMatchObject({
    width: 100,
    height: 100,
  });
  await page.locator(".dloop-launcher").click();
  await openDecision(page);
  const card = page.getByRole("region", { name: "Proactive VIKI" });
  const turnOn = card.getByRole("button", { name: "Turn proactive VIKI on" });
  await turnOn.click();
  await card.getByRole("button", { name: "Pause for 1 hour" }).click();
  await card.getByRole("button", { name: "Resume" }).click();
  await card.getByRole("button", { name: "Pause for 1 hour" }).waitFor();
  await card.getByRole("switch", { name: "Proactive VIKI" }).click();
  await turnOn.waitFor();
  await page.close();
});

test("Decision retries a failed load and accepts a weekly check with recorded context", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  let reads = 0;
  await page.route("**/api/v2/decision/page", async (route) => {
    if (++reads === 1) return route.fulfill({ status: 503 });
    const response = await route.fetch();
    const body = await response.json();
    const [weekly] = decisionLoopExamples().page.held_back;
    body.held_back = [{ ...weekly, context: "Weekly report", why: "A few inbox notes" }];
    await route.fulfill({ response, json: body });
  });
  await page.getByRole("button", { name: "Decision", exact: true }).click();
  await page.getByRole("tab", { name: "How VIKI decides" }).click();
  const decision = page.locator(".dloop-page");
  await decision.getByText("Decision is unavailable right now.").waitFor();
  await decision.getByRole("button", { name: "Retry" }).click();
  await decision.getByRole("button", { name: "How VIKI is doing", exact: true }).click();
  await decision.getByText("Weekly report", { exact: true }).waitFor();
  await decision.getByText(/A few inbox notes/).waitFor();
  expect(reads).toBe(2);
  await page.close();
});

test("Alt+V focuses Message VIKI and reopening keeps the local conversation", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  await page.locator(".dloop-launcher").waitFor();
  await page.keyboard.press("Alt+v");
  const box = page.getByRole("textbox", { name: "Message VIKI" });
  await box.waitFor();
  expect(await box.evaluate((node) => node === document.activeElement)).toBe(true);
  await box.fill("A long draft\n".repeat(30));
  const panel = page.locator(".dloop-panel");
  await panel.locator(".composer-submit:enabled").waitFor();
  expect(await panel.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(
    1,
  );
  await box.fill("What do you watch?");
  await box.press("Enter");
  const log = panel.getByRole("log", { name: "Decision conversation" });
  await log.getByText(/Topics turned on/).waitFor();
  await box.press("Escape");
  await box.waitFor({ state: "hidden" });
  await page.locator(".dloop-launcher").click();
  await log.getByText("What do you watch?", { exact: true }).waitFor();
  await log.getByRole("button", { name: "How often do you check?" }).click();
  await log.getByText(/VIKI checks all watched topics/).waitFor();
  expect(await page.locator(".user-turn").count()).toBe(0);
  await page.close();
});

test("the full-window launcher can be dismissed without a keyboard", async () => {
  const page = await openApp(browser, {
    url: appUrl(server.port),
    viewport: { width: 400, height: 450 },
  });
  const launcher = page.locator(".dloop-launcher");
  await launcher.waitFor();
  const bounds = await launcher.boundingBox();
  const toggle = await page.locator(".topbar > .rail-toggle").first().boundingBox();
  if (!bounds || !toggle) throw new Error("Expected the launcher and navigation toggle");
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(toggle.x);
  await launcher.click();
  const panel = page.getByRole("dialog", { name: "VIKI" });
  await panel.waitFor();
  expect(await panel.getAttribute("aria-modal")).toBe("true");
  expect(await launcher.evaluate((node) => node.closest("[inert]") !== null)).toBe(true);
  await page.keyboard.press("Shift+Tab");
  expect(await panel.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  const close = panel.getByRole("button", { name: "Close Decision" });
  expect(await close.isVisible()).toBe(true);
  await close.click();
  await panel.waitFor({ state: "hidden" });
  expect(await launcher.evaluate((node) => node === document.activeElement)).toBe(true);
  await page.close();
});

test("an outage allows local answers and preserves the suggestions question for Retry", async () => {
  const page = await browser.newPage();
  const launcherRoutes = "**/api/v2/decision/launcher{,/open}";
  await page.route(launcherRoutes, (route) =>
    route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Offline" } } }),
  );
  await page.goto(appUrl(server.port));
  await page.locator('html[data-app-ready="true"]').waitFor();
  await page.locator(".dloop-launcher").click();
  const dialog = page.getByRole("dialog", { name: "VIKI" });
  await dialog.getByText("Couldn't load suggestions.").waitFor();
  const box = dialog.getByRole("textbox", { name: "Message VIKI" });
  const log = dialog.getByRole("log", { name: "Decision conversation" });
  const unavailable = dialog.getByText("Send unavailable", { exact: true });
  const retry = dialog.getByText("Retry loading suggestions before sending your question.");
  await box.fill("What needs me?");
  await box.press("Enter");
  await retry.waitFor();
  await unavailable.waitFor({ state: "hidden" });
  expect(await box.inputValue()).toBe("What needs me?");
  expect(await log.locator(".dloop-chat-turn").count()).toBe(0);

  await box.fill("What do you watch?");
  await box.press("Enter");
  await log.getByText(/Topics turned on/).waitFor();
  await retry.waitFor({ state: "hidden" });
  await unavailable.waitFor({ state: "hidden" });
  expect(await box.inputValue()).toBe("");
  expect(await dialog.getByText("Couldn't load suggestions.").isVisible()).toBe(true);

  await box.fill("What needs me?");
  await box.press("Enter");
  await retry.waitFor();
  expect(await box.inputValue()).toBe("What needs me?");
  expect(await log.locator(".dloop-chat-turn").count()).toBe(1);
  await page.unroute(launcherRoutes);
  const checked = page.waitForResponse(`${server.origin}/api/v2/decision/launcher/open`);
  await dialog.getByRole("button", { name: "Retry" }).click();
  expect((await checked).status()).toBe(200);
  await dialog.getByText("Nothing needs you right now.").waitFor();
  expect(await box.inputValue()).toBe("What needs me?");
  await retry.waitFor({ state: "hidden" });
  await unavailable.waitFor({ state: "hidden" });
  await box.press("Enter");
  await log.getByText("What needs me?", { exact: true }).waitFor();
  expect(await box.inputValue()).toBe("");
  await openDecision(page);
  await page.close();
});

test("one click in the main composer dismisses floating Decision and lets the user type", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  const panel = page.getByRole("dialog", { name: "VIKI" });
  const main = page.getByRole("textbox", { name: "Message", exact: true });
  await page.locator(".dloop-launcher").click();
  await panel.waitFor();
  expect(await panel.getAttribute("aria-modal")).toBeNull();
  expect(await main.evaluate((node) => node.closest("[inert]") === null)).toBe(true);
  const decisionBox = panel.getByRole("textbox", { name: "Message VIKI" });
  await decisionBox.fill("Unsent Decision question");
  await main.click();
  await panel.waitFor({ state: "hidden" });
  expect(await main.evaluate((node) => node === document.activeElement)).toBe(true);
  // Type on the keyboard so the test cannot move focus to the composer for the app.
  await page.keyboard.type("Unsent main draft");
  expect(await main.inputValue()).toBe("Unsent main draft");
  await page.keyboard.press("Alt+v");
  await decisionBox.waitFor();
  expect(await decisionBox.inputValue()).toBe("Unsent Decision question");
  expect(await decisionBox.evaluate((node) => node === document.activeElement)).toBe(true);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  expect(await main.evaluate((node) => node === document.activeElement)).toBe(true);
  expect(await main.inputValue()).toBe("Unsent main draft");
  expect(await page.locator(".user-turn").count()).toBe(0);
  await page.close();
});

test("a Verifier and recent VIKI chats share one stable launcher", async () => {
  const vault = await startServer({
    bots: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    // Keep the real routes and settings. Seed the one piece of history absent in a new vault.
    const { started } = decisionLoopExamples().launcher;
    let reads = 0;
    await page.route("**/api/v2/decision/launcher{,/open}", async (route) => {
      if (route.request().method() === "GET" && ++reads > 3) {
        // Bound the old remount loop even if the regression returns.
        await route.fulfill({ status: 503 });
        return;
      }
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), started } });
    });
    await page.goto(appUrl(vault.port));
    await page.locator('html[data-app-ready="true"]').waitFor();
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "Verifier", exact: true }).waitFor();
    const launcher = page.locator(".dloop-launcher");
    const original = await launcher.elementHandle();
    await launcher.click();
    const dialog = page.getByRole("dialog", { name: "VIKI" });
    await dialog.getByText("Nothing needs you right now.").waitFor();
    const box = dialog.getByRole("textbox", { name: "Message VIKI" });
    await box.fill("What do you watch?");
    await dialog.locator(".composer-submit").click();
    await dialog.getByText(/Topics turned on/).waitFor();
    await dialog.getByRole("button", { name: "Close Decision" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(await launcher.count()).toBe(1);
    expect(await original?.evaluate((button) => button.isConnected)).toBe(true);
    expect(reads).toBeLessThanOrEqual(3);
  } finally {
    await page.close();
    await vault.stop();
  }
});

test("a decision left open for a day is listed, and going through it only fills the message box", async () => {
  const vault = await startServer({
    bots: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const folder = join(vault.scratch, "workspaces", "vault", "decisions");
    mkdirSync(folder, { recursive: true });
    const note = (title: string, status: string) => {
      const path = join(folder, `${title}.md`);
      writeFileSync(path, `---\ntype: decision\nstatus: ${status}\n---\n\n# ${title}\n`, "utf-8");
      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      utimesSync(path, twoDaysAgo, twoDaysAgo);
    };
    note("Invoices go out on the first working day", "proposed");
    note("Refunds need a second person", "accepted");

    await page.goto(appUrl(vault.port));
    await page.locator('html[data-app-ready="true"]').waitFor();
    await page.getByRole("button", { name: "Decision", exact: true }).click();
    await page.getByRole("tab", { name: "How VIKI decides" }).click();
    await page.getByRole("button", { name: "Turn proactive VIKI on" }).click();
    await page.locator(".dloop-launcher").click();
    const panel = page.getByRole("dialog", { name: "VIKI" });
    await panel.getByText("A decision waits for your answer.").waitFor();
    await panel.getByRole("button", { name: /Invoices go out on the first working day/ }).waitFor();
    expect(await panel.getByText(/Refunds need a second person/).count()).toBe(0);
    await panel.getByRole("button", { name: "Go through it", exact: true }).click();
    const main = page.getByRole("textbox", { name: "Message", exact: true });
    await main.waitFor();
    expect(await main.inputValue()).toContain("Go through the decisions in this vault");
    expect(await page.locator(".user-turn").count()).toBe(0);
  } finally {
    await page.close();
    await vault.stop();
  }
});

test("Search keeps keyboard focus as a floating Decision window narrows", async () => {
  const page = await openApp(browser, {
    url: appUrl(server.port),
    viewport: { width: 1024, height: 600 },
  });
  try {
    await page.locator(".dloop-launcher").click();
    await page.getByRole("dialog", { name: "VIKI" }).waitFor();
    await page.keyboard.press("Control+k");
    const input = page.getByPlaceholder("Search sessions");
    await input.waitFor();
    await page.setViewportSize({ width: 450, height: 600 });
    await stableLayout(page, [".palette"]);
    expect(await page.locator(".dloop-panel").count()).toBe(0);
    await page.keyboard.type("synthetic");
    expect(await input.inputValue()).toBe("synthetic");
    await page.keyboard.press("Escape");
    await input.waitFor({ state: "hidden" });
    expect(
      await page.locator(".dloop-launcher").evaluate((node) => node.closest("[inert]") === null),
    ).toBe(true);
  } finally {
    await page.close();
  }
});

test("in a short desktop window the open panel follows the launcher and leaves it clickable", async () => {
  const page = await openApp(browser, {
    url: appUrl(server.port),
    viewport: { width: 1024, height: 600 },
  });
  const launcher = page.locator(".dloop-launcher");
  const panel = page.getByRole("dialog", { name: "VIKI" });
  await launcher.click();
  await panel.waitFor();
  const before = await launcher.boundingBox();
  const left = await panel.boundingBox();
  if (!before || !left) throw new Error("Expected the launcher and panel");
  expect(left.x + left.width).toBeLessThanOrEqual(before.x);
  await launcher.hover();
  await page.mouse.down();
  await page.mouse.move(96, 180, { steps: 12 });
  await page.mouse.up();
  expect(await launcher.getAttribute("aria-expanded")).toBe("true");
  await stableLayout(page, [".dloop-launcher", ".dloop-panel"]);
  const after = await launcher.boundingBox();
  const right = await panel.boundingBox();
  if (!after || !right) throw new Error("Expected the launcher and panel after dragging");
  expect(Math.abs(after.x + after.width / 2 - 96)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.y + after.height / 2 - 180)).toBeLessThanOrEqual(1);
  expect(right.x).toBeGreaterThanOrEqual(after.x + after.width);
  await launcher.click();
  await panel.waitFor({ state: "hidden" });
  expect(await launcher.evaluate((node) => node === document.activeElement)).toBe(true);
  await page.close();
});
