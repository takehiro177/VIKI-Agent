/**
 * Hands-free conversation in real Edge against the real server.
 *
 * Three stand-ins, all synthetic: Edge's fake capture plays a WAV this file writes (a 440 Hz tone,
 * never a voice or a real microphone), `scripts/e2e_server.py --voice` runs
 * `tests/fake_voice_worker.py` (`partial-<n>` every 16,000 bytes, `final-<bytes>` at the end), and
 * `addInitScript` swaps `speechSynthesis` for a recorder, as `e2e/scenarios/voice/read-aloud.test.ts` does. The
 * fake worker sends its final only at the end of a capture, so here a mic press ends the capture;
 * the segment-final trigger is covered by `useDictation.endOnFinal.unit.test.tsx` only.
 *
 * Every string asserted is the `en` catalog row (this harness's Edge asks for English).
 *
 * Run from frontend/ after a fresh build (the server starts on a free port):
 *   npx vitest run -c vitest.e2e.config.ts e2e/scenarios/voice/hands-free.test.ts
 */
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { waitForCount, waitForText } from "../../harness";
import { type Server, startServer } from "../../server";
import { enterHandsFree, registerVoiceBrowser, spokenOf, strip, toggle } from "./speechHarness";

const open = registerVoiceBrowser();

/** A pressed mic: a capture is open. */
function waitForOpenMic(page: Page): Promise<unknown> {
  return page.waitForFunction(
    () => document.querySelector(".voice-mic")?.getAttribute("aria-pressed") === "true",
    undefined,
  );
}

/** The mic is not pressed and not finishing or cancelling. */
function waitForIdleMic(page: Page): Promise<unknown> {
  return page.waitForFunction(() => {
    const mic = document.querySelector(".voice-mic");
    return mic?.getAttribute("aria-pressed") === "false" && !mic.hasAttribute("aria-disabled");
  });
}

/** End each utterance the controller speaks until the loop listens again. */
async function finishSpeaking(page: Page): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const listening = await page.evaluate(
      (selector) => (document.querySelector(selector)?.textContent ?? "").includes("Listening"),
      strip,
    );
    if (listening) return;
    await page.evaluate(() => {
      const speech = (window as unknown as { __speech: { current: unknown; finish(): void } })
        .__speech;
      if (speech.current) speech.finish();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("hands-free never listened again after the reply was spoken");
}

describe("a spoken reply", () => {
  let server: Server | undefined;
  beforeAll(async () => {
    server = await startServer({
      fixture: "tests/fixtures/claude/text-two-turns.jsonl",
      voice: true,
    });
  }, 60_000);
  afterAll(async () => {
    await server?.stop();
  });

  test("listens, sends the final itself, speaks the reply, listens again and leaves on Esc", async () => {
    const page = await open(server);
    try {
      await enterHandsFree(page);
      await waitForOpenMic(page);
      await waitForText(page, ".voice-provisional", "partial-");

      // A mic press ends the capture; its final sends itself, with no Enter and no Send click.
      await page.locator(".voice-mic").click();
      await waitForText(page, ".user-turn", "final-");
      await waitForText(page, ".reply", "Never edit or overwrite anything in");

      // The reply is spoken with the local voice, and no capture is open while it speaks.
      await waitForText(page, strip, "Speaking");
      expect(await page.locator(".voice-mic").getAttribute("aria-pressed")).toBe("false");
      const spoken = await spokenOf(page);
      expect(spoken.length).toBeGreaterThan(0);
      expect(spoken.map((entry) => entry.text).join(" ")).toContain("Never edit");
      for (const entry of spoken) expect(entry.voice).toBe("fake-zira");

      // The end of the speech re-arms the mic: a new capture records.
      await finishSpeaking(page);
      await waitForOpenMic(page);
      await waitForText(page, ".voice-provisional", "partial-");
      expect(await page.locator(".user-turn").count()).toBe(1);

      // Esc leaves the mode and cancels the capture: no final lands and nothing more is sent.
      await page.keyboard.press("Escape");
      await waitForIdleMic(page);
      await waitForCount(page, strip, 0);
      expect(await toggle(page).getAttribute("aria-pressed")).toBe("false");
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(await page.getByLabel("Message").inputValue()).toBe("");
      expect(await page.locator(".user-turn").count()).toBe(1);
    } finally {
      await page.close();
    }
  });
});

describe("a permission card", () => {
  let server: Server | undefined;
  beforeAll(async () => {
    server = await startServer({
      fixture: "tests/fixtures/claude/write-permission.jsonl",
      voice: true,
    });
  }, 60_000);
  afterAll(async () => {
    await server?.stop();
  });

  test("pauses the loop: it waits, says so once and opens no capture", async () => {
    const page = await open(server);
    try {
      await enterHandsFree(page);
      await waitForOpenMic(page);
      await waitForText(page, ".voice-provisional", "partial-");
      await page.locator(".voice-mic").click();
      await waitForText(page, ".user-turn", "final-");

      await page.locator(".card").first().waitFor();
      await waitForText(page, strip, "Waiting for you");
      await expect
        .poll(async () => (await spokenOf(page)).map((entry) => entry.text))
        .toContain("Approval needed on screen");

      // No capture opens while the card waits, and voice answers nothing.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(await page.locator(".voice-mic").getAttribute("aria-pressed")).toBe("false");
      expect(await page.locator(".card").count()).toBeGreaterThan(0);
      const approvals = (await spokenOf(page)).filter(
        (entry) => entry.text === "Approval needed on screen",
      );
      expect(approvals).toHaveLength(1);

      // The first Esc leaves the mode and leaves the turn (and its card) running.
      await page.keyboard.press("Escape");
      await waitForCount(page, strip, 0);
      expect(await toggle(page).getAttribute("aria-pressed")).toBe("false");
      expect(await page.locator(".card").count()).toBeGreaterThan(0);
      expect(await page.locator(".composer-stop").count()).toBe(1);
    } finally {
      await page.close();
    }
  });
});
