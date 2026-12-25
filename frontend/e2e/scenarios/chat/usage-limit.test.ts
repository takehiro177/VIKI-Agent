/** A chat stopped at its usage limit goes on with the other agent, in both directions, against
 * the scripted agents. */
import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, openApp, send } from "../../harness";
import { type Server, startServer } from "../../server";

let browser: Browser;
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

async function start(fixture: string): Promise<Page> {
  server = await startServer({ bots: true, codex: true, fixture });
  return openApp(browser, { url: appUrl(server.port) });
}

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

/** The whole card and its button can be brought into the window, with nothing cut off. */
async function expectCardVisible(page: Page, button: string): Promise<void> {
  const card = page.locator(".error-card");
  await page.getByRole("button", { name: button, exact: true }).scrollIntoViewIfNeeded();
  await card.scrollIntoViewIfNeeded();
  expect(
    await card.evaluate((el) => {
      const inside = (node: Element) => {
        const box = node.getBoundingClientRect();
        return [
          [box.left + 10, box.top + 10],
          [box.right - 10, box.bottom - 10],
        ].every(([x, y]) => node.contains(document.elementFromPoint(x as number, y as number)));
      };
      const control = el.querySelector("button");
      return (
        el.scrollWidth <= el.clientWidth + 1 && inside(el) && control !== null && inside(control)
      );
    }),
  ).toBe(true);
}

/** Reload keeps the card; the click arms the other agent and nothing goes until Send. */
async function continueWith(page: Page, other: string, title: string): Promise<void> {
  const button = `Continue with ${other}`;
  const card = page.locator(".error-card");
  await card.filter({ hasText: title }).waitFor();
  await page.reload();
  await card.filter({ hasText: title }).waitFor();
  expect(await card.count()).toBe(1);
  await page.getByRole("button", { name: button, exact: true }).waitFor();
  await expectCardVisible(page, button);
  await page.setViewportSize({ width: 700, height: 900 });
  await expectCardVisible(page, button);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = "1.5";
  });
  await expectCardVisible(page, button);
  await page.evaluate(() => {
    document.documentElement.style.zoom = "";
  });
  await page.getByRole("button", { name: button, exact: true }).click();
  expect(await message(page).inputValue()).toBe("Continue where this chat stopped.");
  expect(await message(page).evaluate((el) => el === document.activeElement)).toBe(true);
  await page.getByRole("button", { name: `Agent: ${other}` }).waitFor();
  expect(await page.locator(".earlier-user").count()).toBe(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

test("Codex stops at its limit and Claude Code goes on with the earlier message", async () => {
  const page = await start("tests/fixtures/claude/text-two-turns.jsonl");
  try {
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    await send(page, "Reach the usage limit");
    await continueWith(page, "Claude Code", "Codex has reached its usage limit");
    await page.locator(".earlier-user").filter({ hasText: "Reach the usage limit" }).waitFor();
    await page.locator(".reply .md").filter({ hasText: "Never edit or overwrite" }).waitFor();
  } finally {
    await page.close();
  }
});

test("Claude Code stops at its limit and Codex goes on with the earlier message", async () => {
  const page = await start("tests/fixtures/claude/usage-limit.jsonl");
  try {
    await send(page, "Tidy up the notes in my inbox.");
    await continueWith(page, "Codex", "Claude Code has reached its usage limit");
    await page.locator(".earlier-user").filter({ hasText: "Tidy up the notes" }).waitFor();
    await page.getByRole("button", { name: "Agent: Codex" }).waitFor();
    await page.locator(".reply .md").first().waitFor();
    await page.locator(".composer-stop").waitFor({ state: "hidden" });
  } finally {
    await page.close();
  }
});

test("the way to an agent that is at its own limit is off and says so", async () => {
  const page = await start("tests/fixtures/claude/usage-limit.jsonl");
  try {
    await send(page, "Tidy up the notes in my inbox.");
    await page
      .locator(".error-card")
      .filter({ hasText: "Claude Code has reached its usage limit" })
      .waitFor();
    await page.getByText("New session", { exact: true }).click();
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    await send(page, "Reach the usage limit");
    const card = page
      .locator(".error-card")
      .filter({ hasText: "Codex has reached its usage limit" });
    await card.getByText(/Claude Code is at its usage limit too, until /).waitFor();
    const button = card.getByRole("button", { name: "Continue with Claude Code", exact: true });
    expect(await button.getAttribute("aria-disabled")).toBe("true");
  } finally {
    await page.close();
  }
});
