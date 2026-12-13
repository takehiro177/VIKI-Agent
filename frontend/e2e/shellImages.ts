import type { Page } from "playwright-core";
import { expect } from "vitest";

/** The streamed-content fixtures use only the local brand and decorative Claude icon. */
export async function expectOnlyShellImages(page: Page): Promise<void> {
  const unexpected = await page.locator("img").evaluateAll((images) =>
    images
      .filter(
        (image) =>
          !image.matches('.agent-icon[alt=""][aria-hidden="true"][src="/logos/agents/claude.svg"]'),
      )
      .map((image) => image.getAttribute("src") ?? "")
      .filter((src) => !/^\/brand\/mark\.png\?v=[0-9a-f]{8}$/.test(src)),
  );
  expect(unexpected).toEqual([]);
}
