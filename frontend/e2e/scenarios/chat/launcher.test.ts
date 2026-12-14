import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { decisionLoopExamples } from "../../../src/clients/decisionLoop/fake";
import { appUrl, launchEdge, openApp } from "../../harness";
import { type Server, startServer } from "../../server";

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
  const response = page.waitForResponse(`${server.origin}/api/v2/decision/page`);
  await page.getByRole("menuitem", { name: "Open Decision" }).click();
  expect((await response).status()).toBe(200);
  await page.locator(".dloop-page .dloop-card, .dloop-page [role=alert]").first().waitFor();
  expect(await page.locator(".dloop-page [role=alert]").allTextContents()).toEqual([]);
  await page.getByRole("region", { name: "Proactive VIKI" }).waitFor();
}

test("the launcher opens Decision and settings refresh against the scratch backend", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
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
  const close = panel.getByRole("button", { name: "Close Decision" });
  expect(await close.isVisible()).toBe(true);
  await close.click();
  await panel.waitFor({ state: "hidden" });
  expect(await launcher.evaluate((node) => node === document.activeElement)).toBe(true);
  await page.close();
});

test("a draft survives a Decision outage and can be sent after Retry", async () => {
  const page = await browser.newPage();
  const launcherRoutes = "**/api/v2/decision/launcher{,/open}";
  await page.route(launcherRoutes, (route) =>
    route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Offline" } } }),
  );
  await page.goto(appUrl(server.port));
  await page.locator(".dloop-launcher").click();
  const dialog = page.getByRole("dialog", { name: "VIKI" });
  await dialog.getByText("Couldn't load suggestions.").waitFor();
  const box = dialog.getByRole("textbox", { name: "Message VIKI" });
  await box.fill("What do you watch?");
  await box.press("Enter");
  expect(await box.inputValue()).toBe("What do you watch?");
  expect(await dialog.locator(".dloop-chat-turn").count()).toBe(0);
  await page.unroute(launcherRoutes);
  const checked = page.waitForResponse(`${server.origin}/api/v2/decision/launcher/open`);
  await dialog.getByRole("button", { name: "Retry" }).click();
  expect((await checked).status()).toBe(200);
  await dialog.getByText("Nothing needs you right now.").waitFor();
  expect(await box.inputValue()).toBe("What do you watch?");
  await box.press("Enter");
  await dialog
    .getByRole("log")
    .getByText(/Topics turned on/)
    .waitFor();
  await openDecision(page);
  await page.close();
});
