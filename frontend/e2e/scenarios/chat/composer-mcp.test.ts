import type { Browser, Locator, Page } from "playwright-core";
import { expect, test } from "vitest";
import {
  appUrl,
  launchEdge,
  openApp,
  send,
  stableLayout,
  waitForCount,
  waitForText,
} from "../../harness";
import { startServer } from "../../server";
import { newSidebarSession } from "../../sidebar-navigation";

async function expectAnchored(page: Page, composer: Locator) {
  await stableLayout(page, [".composer-wrap", ".mcp-servers-dialog"]);
  const bounds = await composer.evaluate((host) => {
    const dialog = host.querySelector(".mcp-servers-dialog");
    if (!dialog) throw new Error("Expected the dialog in the opening composer");
    const box = dialog.getBoundingClientRect();
    const anchor = host.getBoundingClientRect();
    return {
      right: box.right,
      anchorRight: anchor.right,
      left: box.left,
      anchorLeft: anchor.left,
      gap: anchor.top - box.bottom,
      top: box.top,
      width: box.width,
    };
  });
  expect(bounds.right).toBeCloseTo(bounds.anchorRight, 0);
  expect(bounds.left).toBeGreaterThanOrEqual(bounds.anchorLeft - 1);
  expect(bounds.width).toBeGreaterThan(200);
  expect(bounds.gap).toBeCloseTo(6, 0);
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  const filter = composer.getByRole("textbox", { name: "Filter servers" });
  expect(
    await filter.evaluate((input) => {
      const box = input.getBoundingClientRect();
      return (
        document.activeElement === input &&
        document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === input
      );
    }),
  ).toBe(true);
}

test("MCP opens above its own composer in either split pane and follows a resize", async () => {
  const server = await startServer({ fixture: "tests/fixtures/claude/text-two-turns.jsonl" });
  let browser: Browser | undefined;
  try {
    browser = await launchEdge();
    const page = await openApp(browser, { url: appUrl(server.port) });
    await send(page, "hello");
    await waitForText(page, ".reply .md", "Prime directive");
    await waitForCount(page, ".composer-stop", 0);
    await newSidebarSession(page);
    await waitForCount(page, ".session-tabs [role=tab]", 2);
    await page
      .getByRole("button", { name: /^Tab actions:/ })
      .last()
      .click();
    await page.getByRole("menuitem", { name: "Split right", exact: true }).click();
    await waitForCount(page, ".pane .composer-wrap", 2);

    for (const index of [0, 1]) {
      const composer = page.locator(".pane .composer-wrap").nth(index);
      const trigger = composer.getByRole("button", { name: "MCP servers", exact: true });
      await trigger.click();
      await expectAnchored(page, composer);
      await page.setViewportSize({ width: index === 0 ? 1670 : 1440, height: 760 });
      await expectAnchored(page, composer);
      await page.keyboard.press("Shift+Tab");
      const close = composer.getByRole("button", { name: "Close", exact: true });
      expect(await close.evaluate((button) => document.activeElement === button)).toBe(true);
      await page.keyboard.press("Escape");
      await waitForCount(page, ".mcp-servers-dialog", 0);
      expect(await trigger.evaluate((button) => document.activeElement === button)).toBe(true);
    }

    await page.setViewportSize({ width: 400, height: 450 });
    await waitForCount(page, ".pane .composer-wrap", 0);
    const composer = page.locator(".composer-wrap");
    await composer.getByRole("button", { name: "MCP servers", exact: true }).press("Enter");
    await expectAnchored(page, composer);
  } finally {
    await browser?.close();
    await server.stop();
  }
});
