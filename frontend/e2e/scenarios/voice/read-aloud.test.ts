/** The saved local voice belongs to hands-free playback. Replies have no speech controls. */
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { waitForText } from "../../harness";
import { startServer } from "../../server";
import { newSidebarSession } from "../../sidebar-navigation";
import {
  cancellations,
  enterHandsFree,
  registerVoiceBrowser,
  spokenOf,
  strip,
  toggle,
} from "./speechHarness";

const open = registerVoiceBrowser();

async function openSettingsChat(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.waitForSelector('[data-region="settings"]');
  await page.locator("#settings-tab-chat").click();
}

async function backToChat(page: Page): Promise<void> {
  if (await page.locator('[data-region="conversation"]').isVisible()) return;
  const settings = page.locator('[data-region="settings"]');
  const selected = await settings
    .locator('[role="tab"][aria-selected="true"]')
    .getAttribute("data-page");
  expect(["general", "chat"]).toContain(selected);
  const back = settings.getByRole("button", { name: "Back", exact: true });
  expect(await back.isVisible()).toBe(true);
  expect(await back.isEnabled()).toBe(true);
  await back.focus();
  await page.keyboard.press("Escape");
  if (selected === "chat") {
    await settings.locator('[data-page="general"][aria-selected="true"]').waitFor();
    expect(await settings.isVisible()).toBe(true);
    expect(await back.isVisible()).toBe(true);
    expect(await back.isEnabled()).toBe(true);
    await back.focus();
    await page.keyboard.press("Escape");
  }
  await page.waitForSelector('[data-region="conversation"]');
}

test.each(["Settings", "New chat"])(
  "hands-free uses the saved local voice and stops on leaving for %s",
  async (destination) => {
    const server = await startServer({
      fixture: "tests/fixtures/claude/text-two-turns.jsonl",
      voice: true,
    });
    let page: Page | undefined;
    try {
      page = await open(server);
      // Settings → Chat: speed and the English voice, saved, and no online voice offered.
      await openSettingsChat(page);
      const rate = page.locator('[data-setting-key="voice.read_aloud_rate"]');
      await rate.locator("select").selectOption("1.5");
      await waitForText(page, '[data-setting-key="voice.read_aloud_rate"]', "Saved");
      const voices = page.locator('[data-setting-key="voice.read_aloud_voices"]');
      await voices.getByLabel("English", { exact: true }).selectOption("fake-david");
      await waitForText(page, '[data-setting-key="voice.read_aloud_voices"]', "Saved");
      const options = await voices.locator("option").allTextContents();
      expect(options).toContain("Fake David");
      expect(options.filter((name) => /Online|Aria/.test(name))).toEqual([]);
      await backToChat(page);

      await enterHandsFree(page);
      await waitForText(page, ".voice-provisional", "partial-");
      await page.locator(".voice-mic").click();
      await waitForText(page, ".reply", "Prime directive 1");
      await waitForText(page, strip, "Speaking");
      expect(await page.getByRole("button", { name: "Read this reply aloud" }).count()).toBe(0);
      const log = await spokenOf(page);
      expect(log.map((entry) => entry.text).join(" ")).toContain("Prime directive 1");
      for (const entry of log) {
        expect(entry.voice).toBe("fake-david");
        expect(entry.rate).toBe(1.5);
        expect(entry.lang).toBe("en-US");
      }

      const before = await cancellations(page);
      if (destination === "Settings") await openSettingsChat(page);
      else await newSidebarSession(page);
      const current = page;
      await expect.poll(() => cancellations(current)).toBeGreaterThan(before);
      if (destination === "New chat") {
        await waitForText(page, strip, "Hands-free stopped because you switched chats.");
        expect(await toggle(page).getAttribute("aria-pressed")).toBe("false");
      } else {
        expect(await page.locator(strip).count()).toBe(0);
      }
    } finally {
      await page?.close();
      await server.stop();
    }
  },
);
