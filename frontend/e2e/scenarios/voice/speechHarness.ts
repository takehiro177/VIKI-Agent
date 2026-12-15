// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here (e2e/scenarios/voice/voice.test.ts does the same).
// @ts-expect-error see above
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { tmpdir } from "node:os";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect } from "vitest";
import { appUrl, launchEdgeWithFakeMic, waitForText } from "../../harness";
import type { Server } from "../../server";

const RATE = 16_000;

/** 16 kHz mono s16le: 0.5 s of zeros, 2 s of a 440 Hz tone at -20 dBFS, 0.5 s of zeros. */
function toneWav(): Uint8Array {
  const samples = new Int16Array(RATE * 3);
  for (let i = RATE / 2; i < RATE * 2.5; i++) {
    samples[i] = Math.round(3277 * Math.sin((2 * Math.PI * 440 * i) / RATE));
  }
  const bytes = new Uint8Array(44 + samples.byteLength);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  tag(0, "RIFF");
  view.setUint32(4, 36 + samples.byteLength, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, samples.byteLength, true);
  samples.forEach((sample, i) => {
    view.setInt16(44 + 2 * i, sample, true);
  });
  return bytes;
}

/** Plain JS on purpose: the page runs this text, so no compiler helper can leak into it. */
const FAKE_ENGINE = `
(() => {
  const voice = (name, lang, uri, localService, isDefault) => ({
    name, lang, voiceURI: uri, localService, default: isDefault,
  });
  const voices = [
    voice("Fake Haruka", "ja-JP", "fake-haruka", true, false),
    voice("Fake Zira", "en-US", "fake-zira", true, true),
    voice("Fake David", "en-US", "fake-david", true, false),
    voice("Fake Aria Online (Natural)", "en-US", "fake-aria-online", false, false),
  ];
  const speech = { log: [], cancels: 0, current: null,
    finish() {
      const u = speech.current;
      speech.current = null;
      synth.speaking = false;
      if (u && u.onend) u.onend({});
    },
  };
  class FakeUtterance {
    constructor(text) {
      this.text = text; this.voice = null; this.lang = ""; this.rate = 1;
      this.onstart = null; this.onend = null; this.onerror = null;
    }
  }
  const synth = new EventTarget();
  synth.speaking = false;
  synth.paused = false;
  synth.pending = false;
  synth.getVoices = () => voices;
  synth.speak = (u) => {
    speech.log.push({ text: u.text, voice: u.voice ? u.voice.voiceURI : null, lang: u.lang, rate: u.rate });
    speech.current = u;
    synth.speaking = true;
    if (u.onstart) u.onstart({});
  };
  synth.cancel = () => {
    speech.cancels += 1;
    const u = speech.current;
    speech.current = null;
    synth.speaking = false;
    if (u && u.onerror) u.onerror({ error: "interrupted" });
  };
  synth.pause = () => { synth.paused = true; };
  synth.resume = () => { synth.paused = false; };
  window.__speech = speech;
  window.SpeechSynthesisUtterance = FakeUtterance;
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synth });
  setTimeout(() => synth.dispatchEvent(new Event("voiceschanged")), 50);
})();
`;

interface Spoken {
  text: string;
  voice: string | null;
  lang: string;
  rate: number;
}

/** Each scenario file owns its synthetic audio input and isolated browser. */
export function registerVoiceBrowser() {
  let browser: Browser | undefined;
  let scratch = "";

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "viki-e2e-hands-free-"));
    const wav = join(scratch, "tone.wav");
    writeFileSync(wav, toneWav());
    browser = await launchEdgeWithFakeMic(wav);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  return async function open(server: Server | undefined): Promise<Page> {
    if (!browser) throw new Error("Edge did not launch");
    if (!server) throw new Error("the server did not start");
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(FAKE_ENGINE);
    await page.goto(appUrl(server.port));
    await page.locator('[data-region="shell"]').waitFor();
    await page.locator(".voice-mic-ready").waitFor();
    return page;
  };
}

export const spokenOf = (page: Page): Promise<Spoken[]> =>
  page.evaluate(() => (window as unknown as { __speech: { log: Spoken[] } }).__speech.log);

export const toggle = (page: Page) => page.getByRole("button", { name: "Hands-free", exact: true });
export const strip = ".hands-free-strip";

export async function enterHandsFree(page: Page): Promise<void> {
  await toggle(page).click();
  await page.getByRole("button", { name: "Start hands-free", exact: true }).click();
  await waitForText(page, strip, "Listening");
  expect(await toggle(page).getAttribute("aria-pressed")).toBe("true");
}

export function cancellations(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __speech: { cancels: number } }).__speech.cancels,
  );
}
