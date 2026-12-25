import type { Locator, Page, Route } from "playwright-core";
import { expect } from "vitest";

/** Only the native dialog is simulated. The app still requests a pick, registers the
 * scratch folder and checks its identity and trust through the real server. */
export async function chooseFolder(page: Page, trigger: Locator, origin: string, folder: string) {
  const endpoint = `${origin}/api/v2/folders/pick`;
  const choose = (route: Route) =>
    route.request().method() === "POST"
      ? route.fulfill({ json: { paths: [folder] } })
      : route.continue();
  await page.route(endpoint, choose);
  try {
    const [request] = await Promise.all([
      page.waitForRequest((request) => request.method() === "POST" && request.url() === endpoint),
      trigger.click(),
    ]);
    return request.postDataJSON();
  } finally {
    await page.unroute(endpoint, choose);
  }
}

/** Fills a folder field the way this computer offers it: through the folder dialog, or typed
 * where the app says it has no dialog, as in the Linux test container. */
export async function enterFolder(
  page: Page,
  field: Locator,
  origin: string,
  folder: string,
  title: string,
) {
  const box = field.locator("xpath=ancestor::div[contains(@class, 'path-form-field')]");
  const browse = box.getByRole("button", { name: /Browse/ });
  const noDialog = box.locator(".settings-note");
  await browse.or(noDialog).waitFor();
  if (await browse.isVisible()) {
    expect(await field.isEditable()).toBe(false);
    const picked = await chooseFolder(page, browse, origin, folder);
    expect(picked).toMatchObject({ multiple: false, title });
  } else await field.fill(folder);
  await expect.poll(() => field.inputValue()).toBe(folder);
}
