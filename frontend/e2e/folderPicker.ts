import type { Locator, Page, Route } from "playwright-core";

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
