/**
 * Each scene of the fakes page (`scenes.ts`) opens: the real App under StrictMode over fakes, with
 * the network closed. A scene fails by name when it made a request (network), threw (errors) or
 * never reached `data-app-ready` (`openFakeApp` throws). Then the layout audit runs on it
 * (`audit.ts`): what it finds must match the scene's entries in `allowlist.ts`, no more, no fewer.
 * With `VIKI_LAYOUT_SHOTS` set to a folder, each scene's picture is written there as `<id>.png`.
 */
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { launchEdge } from "../harness";
import { ALLOWLIST } from "./allowlist";
import { auditLayout } from "./audit";
import { openFakeApp } from "./open";
import { SCENES } from "./scenes";

let browser: Browser;

beforeAll(async () => {
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
});

test("every allowlist entry names a scene in SCENES", () => {
  const unknown = ALLOWLIST.filter((entry) => !(entry.scene in SCENES)).map((entry) => entry.scene);
  expect(unknown, `allowlist.ts names scenes that scenes.ts does not hold: ${unknown}`).toEqual([]);
});

for (const meta of Object.values(SCENES)) {
  test(meta.id, async () => {
    const { page, network, errors } = await openFakeApp(browser, meta);
    try {
      const shots = process.env.VIKI_LAYOUT_SHOTS;
      if (shots) {
        await page.screenshot({ path: `${shots}/${meta.id}.png` });
      }
      // Asserted before the audit, so a refused request names itself, and again after it, so one
      // that arrives while the audit runs still fails the scene.
      const quiet = () => {
        expect(
          network,
          `scene ${meta.id} made requests over the closed network: ${network.join(", ")}`,
        ).toEqual([]);
        expect(errors, `scene ${meta.id} raised errors: ${errors.join(" | ")}`).toEqual([]);
      };
      quiet();
      const mounts = await page.evaluate(() => window.__scene?.mounts);
      expect(
        mounts,
        `scene ${meta.id}: the StrictMode probe mounted ${mounts} time(s), not 2: StrictMode is off`,
      ).toBe(2);

      const offenders = await auditLayout(page);
      const allowed = ALLOWLIST.filter((entry) => entry.scene === meta.id);
      const matches = (
        entry: (typeof allowed)[number],
        offender: (typeof offenders)[number],
      ): boolean => entry.check === offender.check && entry.element === offender.element;
      const stale = allowed.filter((entry) => !offenders.some((o) => matches(entry, o)));
      expect(
        stale.map((entry) => `${entry.check} ${entry.element}`),
        `scene ${meta.id}: allowlist entries that no longer match an offender (delete them)`,
      ).toEqual([]);
      const unexpected = offenders.filter((o) => !allowed.some((entry) => matches(entry, o)));
      expect(
        unexpected.map((o) => `${o.check} ${o.element}: ${o.detail}`),
        `scene ${meta.id}: layout offenders`,
      ).toEqual([]);
      quiet();
    } finally {
      await page.close();
    }
  });
}
