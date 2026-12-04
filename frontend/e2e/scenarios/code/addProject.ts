/**
 * A shared step for the project scenarios: add a folder through the Projects view's Add project…
 * dialog, then trust it on the project page's Settings tab, acknowledging whatever the panel asks.
 * The dialog's Trust… button closes it and opens that project's page on its Settings tab; the
 * panel's own "Trust this folder" is there.
 *
 * The typed path field shows at once only where the OS folder picker is unavailable (a headless
 * runner); elsewhere it sits behind "Type a path instead". The server answers the status the page
 * read at load, so this branch never races that read.
 *
 * Every label used here is the `en` catalog row: the harness's Edge asks for English.
 */
import type { Locator, Page } from "playwright-core";
import { TEST_TOKEN } from "../../harness";
import { ORIGIN } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

export interface AddProjectOptions {
  /** Also check that the Trust step lands with the focus on "Trust this folder". */
  checkFocus?: boolean;
}

/** The project's name in the Projects tree: the last segment of its folder's path. */
export function projectName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
}

/**
 * Add Project… → typed path → Add → Trust… → Trust this folder with every acknowledgement → Apply.
 * Leaves the window on the project's page, Settings tab, trusted, and answers that page.
 */
export async function addProject(
  page: Page,
  folder: string,
  { checkFocus = false }: AddProjectOptions = {},
): Promise<Locator> {
  const name = projectName(folder);
  const picker = await page.request.get(`${ORIGIN}/api/v2/folders/pick`, {
    headers: { authorization: `Bearer ${TEST_TOKEN}` },
  });
  const { available } = (await picker.json()) as { available: boolean };

  // The Projects view, with its tree: an empty list has no tree landmark to wait for, and a page
  // open at a narrow width replaces the tree until "← Projects" brings it back.
  await navigateSidebar(page, "Projects");
  await page.locator(".projects-view").waitFor();
  if ((await page.locator(".projects-tree-pane").count()) === 0)
    await page.getByRole("button", { name: "← Projects", exact: true }).first().click();
  await page
    .locator(".projects-tree-pane .page-actions")
    .getByRole("button", { name: "Add project…", exact: true })
    .click();

  const dialog = page.getByRole("dialog", { name: "Add project…", exact: true });
  if (available)
    await dialog.getByRole("button", { name: "Type a path instead", exact: true }).click();
  await dialog.getByLabel("Project folder path").fill(folder);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.getByRole("button", { name: "Trust…", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  // The project's page opens on its Settings tab, the trust button focused once the panel shows it.
  const project = page.locator(`section.worktree-page[aria-label="${name}"]`);
  await project.waitFor();
  await project
    .locator('.worktree-tabs [role="tab"][aria-selected="true"]', { hasText: /^Settings$/ })
    .waitFor();
  const trust = project.getByRole("button", { name: "Trust this folder", exact: true });
  await trust.waitFor();
  if (checkFocus)
    await page.waitForFunction(() => document.activeElement?.textContent === "Trust this folder");
  await trust.click();
  const acknowledgements = project.locator(".policy-acknowledgements input[type=checkbox]");
  for (const box of await acknowledgements.all()) await box.check();
  await project
    .locator(".policy-acknowledgements")
    .getByRole("button", { name: "Apply", exact: true })
    .click();
  await project.locator(".worktree-head .chip", { hasText: /^Trusted$/ }).waitFor();
  return project;
}
