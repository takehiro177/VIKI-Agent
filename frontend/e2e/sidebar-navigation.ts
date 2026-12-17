import type { Locator, Page } from "playwright-core";

/** The same sidebar owns primary destinations in docked and drawer layouts. */
export async function sidebarNavigation(page: Page) {
  await page.locator("#launch").waitFor({ state: "detached" });
  // A resize delivers matchMedia changes during rendering. Let that frame commit before
  // deciding whether navigation is docked or needs its drawer.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const toggle = page.getByRole("button", { name: "Sessions and agents", exact: true });
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  const navigation = page.getByRole("navigation", { name: "Navigation and sessions" });
  await navigation.waitFor();
  await navigation.evaluate(async (element) => {
    const drawer = element.closest(".rail-drawer");
    if (!drawer) return;
    await Promise.all(drawer.getAnimations().map((animation) => animation.finished));
  });
  return navigation;
}

export async function navigateSidebar(page: Page, view: string) {
  const navigation = await sidebarNavigation(page);
  if (view === "Bots") {
    // No icon opens the Bots page any more: it sits in the Bots section's "+" menu, and the
    // section's own fold button starts with "Bots" too, so the name match below must not run.
    // The menu is portalled to the body, or into the drawer when the rail is one; the page
    // finds it either way.
    await navigation.getByRole("button", { name: "Add or manage Bots", exact: true }).click();
    await page.getByRole("menuitem", { name: "Manage Bots", exact: true }).click();
    return;
  }
  await navigation.getByRole("button", { name: new RegExp(`^${view}(?:[\\s,]|$)`) }).click();
}

/** The Bots section's "+" menu item "New shared thread": it creates a thread of the default
 * members and opens its tab in the centre strip. The item is disabled, and carries its reason in
 * its name, while the Bots or the saved threads still load, so the click waits for the plain name. */
export async function newSharedThread(page: Page) {
  const navigation = await sidebarNavigation(page);
  await navigation.getByRole("button", { name: "Add or manage Bots", exact: true }).click();
  await page.getByRole("menuitem", { name: "New shared thread", exact: true }).click();
}

/** The Projects tree: a landmark of its own, apart from the rail's "Navigation and sessions". */
export function projectsTree(page: Page): Locator {
  return page.getByRole("navigation", { name: "Projects", exact: true });
}

/** The Projects icon, then the tree. Where the window is narrow and a page is open, the page
 * replaces the tree, so "← Projects" brings the tree back first. */
export async function openProjects(page: Page): Promise<Locator> {
  await navigateSidebar(page, "Projects");
  await page.locator(".projects-view").waitFor();
  if ((await page.locator(".projects-tree-pane").count()) === 0)
    await page.getByRole("button", { name: "← Projects", exact: true }).first().click();
  const tree = projectsTree(page);
  await tree.waitFor();
  return tree;
}

/** A project's page or a worktree's page: its name in the tree. Both pages are a
 * `section.worktree-page` labelled with that name, so a worktree must not share its project's name. */
export async function openProjectsPage(page: Page, name: string): Promise<Locator> {
  const tree = await openProjects(page);
  await tree.getByRole("button", { name, exact: true }).click();
  const shown = page.locator(`section.worktree-page[aria-label="${name}"]`);
  await shown.waitFor();
  return shown;
}

/** New worktree from the Projects header, for the first project in the list. The dialog closes
 * at once and the app opens a chat in the new tree, which is what this waits for: the chat's
 * header names the project and the worktree. */
export async function newWorktree(page: Page, name: string): Promise<void> {
  await openProjects(page);
  await page
    .locator(".projects-tree-pane .page-actions")
    .getByRole("button", { name: "New worktree", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "New worktree", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create worktree", exact: true }).click();
  await page.locator(".conversation-title + .root-label", { hasText: `› ${name}` }).waitFor();
}

/** A shared thread's tab in the centre strip: the tab id is `b1`.. `b20`, never a chat's id. */
export function threadTab(page: Page, tab = "b1") {
  return page.locator(`#session-tab-${tab}`);
}

export async function newSidebarSession(page: Page) {
  const navigation = await sidebarNavigation(page);
  await navigation.getByRole("button", { name: "New session", exact: true }).click();
}

/** A visible shell control outside the conversation, without opening a modal drawer. */
export async function focusShellControl(page: Page) {
  const session = page.getByRole("button", { name: "New session", exact: true });
  if (await session.isVisible()) await session.focus();
  else await page.getByRole("button", { name: "Sessions and agents", exact: true }).focus();
}
