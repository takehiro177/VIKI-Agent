/** One Bot, two settings entry points and a fresh server. No provider credentials. */
import type { Locator } from "playwright-core";
import { expect, test } from "vitest";
import { appUrl, launchEdge, send, TEST_TOKEN } from "../../harness";
import { startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

async function fits(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  const result = await control.evaluate((element) => {
    const view = element.closest(".app-view");
    if (!view) throw new Error("Missing view");
    const clip = view.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      visible:
        box.left >= clip.left &&
        box.right <= clip.right &&
        box.top >= clip.top &&
        box.bottom <= clip.bottom,
      pageMoved: scrollX !== 0 || scrollY !== 0,
      overflow: view.scrollWidth - view.clientWidth,
    };
  });
  expect(result).toEqual({ visible: true, pageMoved: false, overflow: 0 });
}

test("a Bot's agent survives reload and can be changed from either settings view at 150%", async () => {
  const server = await startServer({
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  const browser = await launchEdge();
  try {
    const url = `${server.origin}/api/v2/settings`;
    const headers = {
      authorization: `Bearer ${TEST_TOKEN}`,
      origin: server.origin,
      "content-type": "application/json",
    };
    const current = (await (await fetch(url, { headers })).json()) as { revision: number };
    const saved = await fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        command_id: crypto.randomUUID(),
        expected_revision: current.revision,
        changes: { "accessibility.font_scale": 1.5, "chat.codex_mode": "ask" },
      }),
    });
    expect(saved.ok).toBe(true);
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    // Supply a known native catalog without a live Claude account. Profile writes hit the server.
    await page.route("**/api/v2/providers/claude/models", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          status: "supported",
          models: [
            { value: "sonnet", label: "Sonnet", description: "" },
            { value: "opus", label: "Opus", description: "" },
          ],
        },
      });
    });
    await page.goto(appUrl(server.port));
    await page.waitForFunction(
      () => document.documentElement.style.getPropertyValue("--font-scale") === "1.5",
    );
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "Chief", exact: true }).click();
    await page.getByRole("button", { name: "Open conversation", exact: true }).click();
    await page.locator(".bot-chat-bar").waitFor();
    const main = await page.evaluate(() => sessionStorage.getItem("viki.selected"));
    expect(main).toBeTruthy();
    const agent = page.getByRole("combobox", { name: "Agent for Chief", exact: true });
    const openSettings = async () => {
      await page.locator("#launch").waitFor({ state: "detached" });
      await page.keyboard.press("ControlOrMeta+Comma");
      await page.locator('[data-page="bots"]').click();
      await agent.waitFor();
    };
    const model = page.getByRole("combobox", { name: "Model for Chief", exact: true });
    const thinking = page.getByRole("combobox", { name: "Thinking level for Chief", exact: true });
    await openSettings();
    expect(await agent.inputValue()).toBe("claude");
    await thinking.waitFor();
    await fits(model);
    await model.locator('option[value="sonnet"]').waitFor({ state: "attached" });
    const claudeModel = (await model.inputValue()) === "sonnet" ? "opus" : "sonnet";
    await model.selectOption(claudeModel);
    await expect.poll(() => model.inputValue()).toBe(claudeModel);
    const previous = await thinking.inputValue();
    const changed = previous === "high" ? "medium" : "high";
    await thinking.selectOption(changed);
    await expect.poll(() => thinking.inputValue()).toBe(changed);
    await page.getByText(/New Codex Bot chats start with Full access/).waitFor();
    await fits(agent);
    await page.setViewportSize({ width: 400, height: 760 });
    await fits(agent);
    await agent.selectOption("codex");
    await expect.poll(() => agent.inputValue()).toBe("codex");
    await model.selectOption("gpt-x");
    await expect.poll(() => model.inputValue()).toBe("gpt-x");
    await thinking.selectOption("low");
    await expect.poll(() => thinking.inputValue()).toBe("low");
    await fits(model);
    await fits(thinking);
    await fits(agent);
    await page.reload();
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "Bot settings", exact: true }).click();
    await page
      .getByRole("region", { name: "Profile overview" })
      .getByText("Full access", { exact: true })
      .waitFor();
    expect(await agent.inputValue()).toBe("codex");
    expect(await page.locator(".profile-runtime-line").count()).toBe(0);
    await expect.poll(() => model.inputValue()).toBe("gpt-x");
    await expect.poll(() => thinking.inputValue()).toBe("low");
    await fits(model);
    await fits(thinking);
    await thinking.selectOption("high");
    await expect.poll(() => thinking.inputValue()).toBe("high");
    await fits(agent);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("button", { name: "Open Bot", exact: true }).click();
    await page.getByRole("button", { name: "New task thread", exact: true }).click();
    await page.locator(".bot-mode").waitFor();
    const mode = page.getByRole("button", { name: "Mode: Full access. Change mode" });
    await mode.waitFor();
    await page.setViewportSize({ width: 400, height: 760 });
    await mode.click();
    const menu = page.locator(".permission-menu");
    await expect
      .poll(() =>
        menu.evaluate((element) => {
          const trigger = document
            .querySelector(".mode-chip[aria-expanded=true]")
            ?.getBoundingClientRect();
          const popup = element.getBoundingClientRect();
          return {
            fits: popup.left >= 0 && popup.right <= innerWidth && popup.bottom <= innerHeight,
            anchored: !!trigger && Math.abs(popup.top - trigger.bottom - 6) < 2,
          };
        }),
      )
      .toEqual({ fits: true, anchored: true });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator(".bot-chat-bar").getByText("Task thread", { exact: true }).waitFor();
    const task = await page.evaluate(() => sessionStorage.getItem("viki.selected"));
    expect(task).not.toBe(main);
    for (const [id, runtime] of [
      [main, "claude"],
      [task, "codex"],
    ]) {
      const response = await fetch(`${server.origin}/api/v2/profile-sessions/${id}`, { headers });
      expect(await response.json()).toMatchObject({
        runtime,
        started: false,
        ...(runtime === "codex"
          ? { prefs: { model: "gpt-x", effort: "high", mode: "full_access" } }
          : {}),
      });
    }
    await send(page, "Check my first message");
    await page
      .locator(".reply .md")
      .filter({ hasText: "First turn used gpt-x at high effort." })
      .waitFor();
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "Bot settings", exact: true }).click();
    await agent.selectOption("claude");
    await page.locator(".profile-runtime-line").waitFor();
    expect(await agent.inputValue()).toBe("claude");
    await expect.poll(() => thinking.inputValue()).toBe(changed);
    expect(await model.inputValue()).toBe(claudeModel);
    await page.setViewportSize({ width: 400, height: 760 });
    await fits(agent);
    await fits(model);
    await fits(thinking);
    const next = claudeModel === "sonnet" ? "opus" : "sonnet";
    await model.selectOption(next);
    await expect.poll(() => model.inputValue()).toBe(next);
    await thinking.selectOption("xhigh");
    await expect.poll(() => thinking.inputValue()).toBe("xhigh");
    await page.reload();
    await openSettings();
    expect(await agent.inputValue()).toBe("claude");
    await expect.poll(() => thinking.inputValue()).toBe("xhigh");
    expect(await model.inputValue()).toBe(next);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await agent.selectOption("codex");
    await expect.poll(() => agent.inputValue()).toBe("codex");
    await expect.poll(() => thinking.inputValue()).toBe("high");
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "Bot settings", exact: true }).click();
    await page.getByRole("button", { name: "Open Bot", exact: true }).click();
    await page.getByRole("button", { name: "Remove Bot", exact: true }).click();
    const refreshed = page.waitForResponse(
      (response) => response.url() === url && response.request().method() === "GET",
    );
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    expect(await (await refreshed).json()).toMatchObject({
      effective: { "bots.codex": "[]", "bots.codex_models": "{}" },
    });
  } finally {
    await browser.close();
    await server.stop();
  }
});
