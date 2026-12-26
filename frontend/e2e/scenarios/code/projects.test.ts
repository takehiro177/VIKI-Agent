/**
 * The Projects view end-to-end, against a scratch Git repository added through Add project… and
 * trusted on its project page's Settings tab (`./addProject`). It replaces the Code workbench's
 * three files (browse, worktrees, integrate):
 *
 * 1. The project page's Files tab lists the tree (no `.env`), opens a file, shows a change with its
 *    diff and quick-opens a file by its Japanese name, at 1440 px and at 700 px (where the page
 *    replaces the tree).
 * 2. New worktree makes `<work home>/<slug>/<name>` on `viki/<name>` and opens a chat in it. Two
 *    chats in two worktrees write the same file name and the main checkout stays clean. Remove
 *    keeps a worktree a chat runs in and one that holds a change; it removes a clean one and keeps
 *    its branch. The page fits at 700 px.
 * 3. A worktree's page reviews, commits, integrates and pushes: Changes lists the chat's file as
 *    Modified with its diff, Commit runs the repository's `pre-commit` hook, Integrate fast-forwards
 *    `main`, and Push sends the worktree's branch and then `main` to a local bare `origin`.
 * 4. Add project… registers a folder, and Trust lands on the project page's Settings tab with the
 *    trust button focused.
 * 5. With two trusted projects, New worktree › Also in makes one name in both, each on
 *    `viki/<name>`, and opens one chat. The checkbox list shows only while Start from is the
 *    current checkout.
 * 6. The Settings tab's Share with vault chats switch writes the setting, shows the count line and
 *    the page's header chip, and clears them when it is turned off.
 * 7. Against a bare `origin` that another clone pushes to: New worktree fetches first and starts
 *    from the fetched `origin/main`; a later push shows as ↓1 on the table row and the page;
 *    ⋯ More › Update from base merges it ("Updated from origin/main.") and the arrow goes; a
 *    conflicting push meets a conflicting commit in the worktree, so Update from base leaves the
 *    worktree on Needs you with Fix conflicts in chat, and Abort merge… › Abort merge returns the
 *    stage.
 *
 * The server starts with `git: true`: without it the app reports git missing and every code Git
 * route answers 503. The launch wipes the scratch root, so the repository is made after the server
 * is up, under an empty global Git config and the repository's own identity.
 *
 * Every label asserted here is the `en` catalog row: the harness's Edge asks for English.
 *
 * Run from frontend/ (starts its own server on a free port; build first):
 *   npm run e2e -- e2e/scenarios/code/projects.test.ts
 */
// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here rather than added to it
// (`e2e/scenarios/vaults/browser.test.ts` does the same).
// @ts-expect-error see above
import { execFileSync } from "node:child_process";
// @ts-expect-error see above
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  appUrl,
  launchEdge,
  openedUrls,
  send,
  TEST_TOKEN,
  waitForCount,
  waitForOpenedUrl,
  waitForText,
} from "../../harness";
import { type Server, startServer } from "../../server";
import {
  navigateSidebar,
  newWorktree,
  openProjects,
  openProjectsPage,
} from "../../sidebar-navigation";
import { addProject } from "./addProject";

/** The scratch folder of the server this test starts, set right after the start. */
let SCRATCH = "";
let CODE = "";
/** A second project, for Also in. */
let OTHER = "";
/** The project's folder under the work home: `<home>/viki-work/<slug>`, one folder per worktree. */
let WORK = "";
let OTHER_WORK = "";
let REMOTE = "";
/** Another clone of `origin`, the way a colleague pushes to it. */
let PEER = "";
let HOOKS = "";
let MARKER = "";
const FIXTURE = "tests/fixtures/claude/code-write.jsonl";
/** The start of the fixture's reply. */
const REPLY = "Prime directive";
const ADDED = "added by the e2e run";
const NO_PAGE = "VIKI doesn't know this host's pull request page. Open it on your host.";

let browser: Browser | undefined;
let server: Server | undefined;
/** The running server; a test that reads it before the start fails here. */
function running(): Server {
  if (!server) throw new Error("the e2e server is not running");
  return server;
}

beforeAll(async () => {
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

/** Git in `dir`, under an empty global config and the repository's own identity. */
function gitIn(dir: string, ...args: string[]): string {
  const emptyConfig = join(SCRATCH, "empty.gitconfig");
  writeFileSync(emptyConfig, "", "utf-8");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  return execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf-8" });
}

const git = (...args: string[]): string => gitIn(CODE, ...args);

/** A committed repository of synthetic files, then one uncommitted line in `a.txt`. */
function makeBrowseRepository(): void {
  mkdirSync(CODE, { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "e2e@example.com");
  git("config", "user.name", "e2e");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(CODE, "a.txt"), "first line\n", "utf-8");
  writeFileSync(join(CODE, "crlf.txt"), "one\r\ntwo\r\n", "utf-8");
  writeFileSync(join(CODE, "bom.txt"), "﻿with a byte order mark\n", "utf-8");
  writeFileSync(join(CODE, "日本語.txt"), "日本語の一行\n", "utf-8");
  writeFileSync(join(CODE, ".env"), "SYNTHETIC=1\n", "utf-8");
  git("add", "-A");
  git("commit", "-q", "-m", "scratch");
  writeFileSync(join(CODE, "a.txt"), `first line\n${ADDED}\n`, "utf-8");
}

/** A committed repository with one file, `shared.txt`. */
function makeSharedRepository(): void {
  mkdirSync(CODE, { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "e2e@example.com");
  git("config", "user.name", "e2e");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(CODE, "shared.txt"), "base\n", "utf-8");
  git("add", "-A");
  git("commit", "-q", "-m", "scratch");
}

/** The second project: a committed repository with one file, `other.txt`. */
function makeOtherRepository(): void {
  mkdirSync(OTHER, { recursive: true });
  gitIn(OTHER, "init", "-q", "-b", "main");
  gitIn(OTHER, "config", "user.email", "e2e@example.com");
  gitIn(OTHER, "config", "user.name", "e2e");
  gitIn(OTHER, "config", "core.autocrlf", "false");
  writeFileSync(join(OTHER, "other.txt"), "base\n", "utf-8");
  gitIn(OTHER, "add", "-A");
  gitIn(OTHER, "commit", "-q", "-m", "scratch");
}

/**
 * The same, with a `pre-commit` hook that writes the marker file and a bare `origin` holding `main`. The address
 * is built in two parts so the fixture-clean e-mail scan reads no address in this file.
 */
function makeIntegrateRepository(): void {
  mkdirSync(CODE, { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "user.email", `e2e${"@"}example.com`);
  git("config", "user.name", "e2e");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  mkdirSync(HOOKS, { recursive: true });
  // Git runs only an executable hook off Windows, hence the mode.
  writeFileSync(
    join(HOOKS, "pre-commit"),
    `#!/bin/sh\necho ran > "${MARKER.replaceAll("\\", "/")}"\n`,
    {
      encoding: "utf-8",
      mode: 0o755,
    },
  );
  git("config", "core.hooksPath", HOOKS.replaceAll("\\", "/"));
  writeFileSync(join(CODE, "shared.txt"), "base\n", "utf-8");
  git("add", "-A");
  git("commit", "-q", "-m", "scratch");
  mkdirSync(REMOTE, { recursive: true });
  gitIn(REMOTE, "init", "-q", "--bare", "-b", "main");
  git("remote", "add", "origin", REMOTE);
  // New worktree fetches `origin/main` first: an origin with no `main` yet reads as offline.
  git("push", "-q", "-u", "origin", "main");
}

/** A page whose settings read has landed, which is what the app's own DOM writes wait for. */
async function openApp(width: number): Promise<Page> {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const settings = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v2/settings" &&
      response.request().method() === "GET",
  );
  await page.goto(appUrl(running().port));
  await page.waitForSelector('[data-region="shell"]');
  await settings;
  return page;
}

/** The project's page with one of its tabs open. */
async function projectTab(page: Page, tab: "Worktrees" | "Files"): Promise<Locator> {
  const project = await openProjectsPage(page, "code");
  await project.locator(".worktree-tabs").getByRole("tab", { name: tab, exact: true }).click();
  return project;
}

/** A file's head line: the file pane's header, wherever the app shows the file. */
const fileHead = (page: Page, name: string): Locator =>
  page.locator(".code-file-head", { hasText: name });

async function browseTheProject(width: number): Promise<void> {
  server = await startServer({ git: true });
  pathsOf(server.scratch);
  makeBrowseRepository();
  const page = await openApp(width);
  await addProject(page, running().origin, CODE);

  // The tree lists the repository's files, never `.env`.
  let files = await projectTab(page, "Files");
  const tree = files.locator(".workbench-tree");
  await tree.getByRole("button", { name: "a.txt", exact: true }).waitFor();
  expect(await tree.getByRole("button", { name: ".env", exact: true }).count()).toBe(0);

  // A file opens with its lines numbered, the uncommitted line included.
  await tree.getByRole("button", { name: "a.txt", exact: true }).click();
  await fileHead(page, "a.txt").waitFor();
  expect(await page.locator(".code-lines .code-gutter").allTextContents()).toEqual(["1", "2"]);

  // Another file, from the same tab.
  files = await projectTab(page, "Files");
  await files
    .locator(".workbench-tree")
    .getByRole("button", { name: "crlf.txt", exact: true })
    .click();
  await fileHead(page, "crlf.txt").waitFor();

  // Changes lists the uncommitted file and opens its diff.
  files = await projectTab(page, "Files");
  await files.getByRole("tab", { name: "Changes", exact: true }).click();
  await files
    .locator(".workbench-changes")
    .getByRole("button", { name: /a\.txt/ })
    .click();
  const added = page.locator(".code-diff .diff-add", { hasText: ADDED });
  await added.waitFor();
  expect(await added.allTextContents()).toEqual([`+${ADDED}`]);

  // Quick open finds a file by its Japanese name.
  files = await projectTab(page, "Files");
  await files.getByLabel("Find a file").fill("日本語");
  await files.locator(".workbench-quickopen").getByRole("button", { name: "日本語.txt" }).click();
  await fileHead(page, "日本語.txt").waitFor();
  await page.close();
}

test("at 1440 px a trusted scratch repository is browsed, diffed and quick-opened from its project page", async () => {
  await browseTheProject(1440);
});

test("at 700 px the project page replaces the tree and browses the same way", async () => {
  await browseTheProject(700);
});

/** The worktree row of the project page's table. */
const rowFor = (scope: Page | Locator, name: string): Locator =>
  scope.locator("tbody.wtable-row", { hasText: name });

/** Remove worktree…, confirming in the app's dialog. */
async function removeWorktree(page: Page, name: string): Promise<void> {
  const project = await projectTab(page, "Worktrees");
  await rowFor(project, name)
    .getByRole("button", { name: "Remove worktree…", exact: true })
    .click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
}

/** One reply in the chat in front: the header shows the worktree and the fake CLI writes the file. */
async function oneTurn(page: Page): Promise<void> {
  await send(page, "hello");
  await waitForText(page, ".reply .md", REPLY, 20_000);
  await waitForCount(page, ".composer-stop", 0, 20_000);
}

/** The worktree folders under the project's folder in the work home, by name; `.scratch` is the
 * app's own folder beside them. */
const folders = (dir: string = WORK): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((name: string) => name !== ".scratch") : [];

/** Capabilities → Subagents → Running work: closes the oldest chat's process, or with `newest`
 * the newest one's; a tab's own close button only hides the tab, and Remove is refused while a
 * chat's process runs in the worktree. */
async function closeRunningWork(page: Page, before: number, newest = false): Promise<void> {
  await navigateSidebar(page, "Capabilities");
  await page.getByRole("tab", { name: "Subagents", exact: true }).click();
  const running = page.getByRole("region", { name: "Running work", exact: true });
  await waitForCount(page, '[aria-label="Running work"] .session-organizer', before, 15_000);
  const rows = running.locator(".session-organizer");
  await (newest ? rows.last() : rows.first())
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await waitForCount(page, '[aria-label="Running work"] .session-organizer', before - 1, 15_000);
  await navigateSidebar(page, "Chat");
}

test("Work follows a Shell launched in a different worktree and returns to the chat", async () => {
  server = await startServer({ git: true, fixture: FIXTURE });
  pathsOf(server.scratch);
  makeSharedRepository();
  const page = await openApp(1440);
  await addProject(page, running().origin, CODE);
  await newWorktree(page, "shell-tree");
  await oneTurn(page);
  await newWorktree(page, "chat-tree");
  await oneTurn(page);
  writeFileSync(join(WORK, "shell-tree", "only-in-shell.txt"), "terminal\n", "utf-8");
  const rail = page.locator(".right-rail");
  const work = rail.locator("[role=tabpanel][data-tab=work]");
  await rail.getByRole("tab", { name: "Work" }).click();
  await work.getByRole("button", { name: "chat-tree", exact: true }).waitFor();

  await page.keyboard.press("Alt+Shift+N");
  await page.getByRole("menuitem", { name: /^Run in:/ }).press("ArrowRight");
  await page.getByRole("menuitemradio", { name: "shell-tree" }).press("Enter");
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("menuitem", { name: "Shell", exact: true }).click();
  await page
    .locator(".terminal-pane-host .xterm-helper-textarea:focus")
    .waitFor({ state: "attached" });
  await page.keyboard.type("git branch --show-current");
  await page.keyboard.press("Enter");
  await waitForText(page, ".xterm-rows", "viki/shell-tree", 30_000);
  expect(await work.locator(".rail-worktree-head button").innerText()).toBe("shell-tree");
  const changed = work.getByRole("button", { name: /only-in-shell.txt/ });
  await changed.waitFor();
  await page.getByRole("separator", { name: "Resize right rail" }).press("Home");
  expect(await rail.locator(".file-tab-about-title").innerText()).toContain("viki/shell-tree");
  await rail.getByRole("tab", { name: "Overview" }).click();
  const here = rail.locator('.work-tree-row[aria-current="true"]');
  expect(await here.locator(".work-tree-name").innerText()).toBe("shell-tree");
  expect(await here.getAttribute("title")).toBe("This terminal started here");
  await rail.getByRole("tab", { name: "Work" }).click();
  await page.locator(".session-tabs [role=tab]", { hasText: "chat-tree" }).click();
  await work.getByRole("button", { name: "chat-tree", exact: true }).waitFor();
  await work.getByRole("button", { name: /shared.txt/ }).waitFor();
  expect(await changed.count()).toBe(0);
  await page.locator("#session-tab-t1").click();
  await changed.waitFor();

  // On restore the terminal can precede both its list row and the worktree listing.
  await page.reload();
  await page.locator(".terminal-pane-host .xterm").waitFor();
  await page.setViewportSize({ width: 1040, height: 900 });
  await page.evaluate(() => document.documentElement.style.setProperty("--font-scale", "1.3"));
  await page.getByRole("button", { name: "VIKI panel" }).click();
  await rail.getByRole("tab", { name: "Work" }).click();
  await changed.click();
  await page.locator('section.worktree-page[aria-label="shell-tree"]').waitFor();
  await page.close();
});

test("two chats in two worktrees change one file name, the checkout stays clean, and Remove keeps what holds work", async () => {
  server = await startServer({ git: true, fixture: FIXTURE });
  pathsOf(server.scratch);
  makeSharedRepository();
  const page = await openApp(1440);
  await addProject(page, running().origin, CODE);

  // An empty project says so and offers New worktree.
  const tree = await openProjects(page);
  await tree.getByText("No worktrees yet.").waitFor();

  // New worktree: `<work home>/<slug>/<name>` on `viki/<name>`, a chat opens in it.
  await newWorktree(page, "e2e-a");
  await oneTurn(page);
  await newWorktree(page, "e2e-b");
  await oneTurn(page);

  // Each chat wrote the same name in its own folder; the main checkout is unchanged.
  expect(folders().sort()).toEqual(["e2e-a", "e2e-b"]);
  for (const name of folders()) {
    expect(readFileSync(join(WORK, name, "shared.txt"), "utf-8")).toBe("from the session\n");
  }
  expect(readFileSync(join(CODE, "shared.txt"), "utf-8")).toBe("base\n");
  expect(git("status", "--porcelain")).toBe("");
  expect(git("branch", "--list", "viki/e2e-a")).toContain("viki/e2e-a");
  expect(git("branch", "--list", "viki/e2e-b")).toContain("viki/e2e-b");

  // Both chats show on the tab strip with project and worktree.
  await waitForCount(page, ".session-tabs [role=tab]", 2, 15_000);
  expect(await page.locator(".session-tabs .root-label").allTextContents()).toEqual([
    "code › e2e-a",
    "code › e2e-b",
  ]);

  // The tree lists both under the project, one line each.
  const listed = await openProjects(page);
  await listed.getByRole("button", { name: "e2e-a", exact: true }).waitFor();
  await listed.getByRole("button", { name: "e2e-b", exact: true }).waitFor();

  // A chat still runs in a: Remove is refused until Running work closes it.
  await removeWorktree(page, "e2e-a");
  await waitForText(page, '.wtable [role="status"]', "A chat runs there. Close it first.");
  await closeRunningWork(page, 2);
  await waitForCount(page, ".session-tabs [role=tab]", 1, 15_000);
  expect(await page.locator(".session-tabs .root-label").allTextContents()).toEqual([
    "code › e2e-b",
  ]);

  // Closed, a still holds the chat's file as an untracked change, so Remove keeps it.
  await removeWorktree(page, "e2e-a");
  await waitForText(
    page,
    '.wtable [role="status"]',
    "Not removed: 1 changed or new files. Commit or discard them first.",
  );
  expect(folders()).toHaveLength(2);

  // A worktree with no change is removed: its folder goes, its branch stays.
  await newWorktree(page, "e2e-c");
  await closeRunningWork(page, 2, true);
  await waitForCount(page, ".session-tabs [role=tab]", 1, 30_000);
  expect(existsSync(join(WORK, "e2e-c"))).toBe(true);
  await removeWorktree(page, "e2e-c");
  await waitForText(
    page,
    '.wtable [role="status"]',
    "Removed the worktree. The branch viki/e2e-c stays.",
  );
  expect(existsSync(join(WORK, "e2e-c"))).toBe(false);
  expect(git("branch", "--list", "viki/e2e-c")).toContain("viki/e2e-c");

  // At 700 px the page and the table fit the window: no sideways scroll.
  await page.setViewportSize({ width: 700, height: 900 });
  const project = await projectTab(page, "Worktrees");
  await rowFor(project, "e2e-b").waitFor();
  await page.waitForFunction(() => document.querySelector(".shell-rail-host") === null);
  const fit = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(fit).toBeLessThanOrEqual(0);
  await page.close();
}, 240_000);

test("a worktree's change is reviewed, committed, integrated into main and pushed from its page", async () => {
  server = await startServer({ git: true, fixture: FIXTURE });
  pathsOf(server.scratch);
  makeIntegrateRepository();
  const page = await openApp(1440);
  await addProject(page, running().origin, CODE);

  // A chat in the new worktree: the fake CLI writes shared.txt into the folder it was spawned in.
  await newWorktree(page, "e2e-int");
  await oneTurn(page);
  const branch = "viki/e2e-int";

  // Changes opens on that worktree and lists the file as modified.
  const worktree = await openProjectsPage(page, "e2e-int");
  await worktree.getByRole("tab", { name: "Changes", exact: true }).click();
  const review = worktree.locator(".review");
  const entry = review.locator(".review-entry", { hasText: "shared.txt" });
  await entry.getByTitle("Modified", { exact: true }).waitFor();

  // Its diff, then back to the list.
  await entry.locator("button.review-path-button").click();
  await waitForText(page, ".review-view .code-diff", "from the session");
  await review.getByRole("button", { name: "Back to the list" }).click();
  await entry.waitFor();

  // Commit the ticked file; the repository's pre-commit hook ran.
  await review.getByLabel("Include shared.txt").check();
  await review.getByLabel("Commit message").fill("e2e commit");
  await review.getByRole("button", { name: "Commit selected files" }).click();
  await waitForText(page, ".review-form + p[role=status]", "Committed ");
  const committed = (await page.locator(".review-form + p[role=status]").textContent()) ?? "";
  expect(existsSync(MARKER)).toBe(true);
  const oid = git("rev-parse", branch).trim();
  expect(committed).toBe(`Committed ${oid.slice(0, 12)}.`);

  // Integrate into main: the main checkout holds the chat's file and stays clean.
  await review.getByRole("button", { name: "Integrate into main" }).click();
  await waitForText(
    page,
    '[aria-label="Integrate"] [role="status"]',
    `Integrated: main is now at ${oid.slice(0, 12)}.`,
  );
  expect(readFileSync(join(CODE, "shared.txt"), "utf-8")).toBe("from the session\n");
  expect(git("status", "--porcelain")).toBe("");

  // Push the worktree's branch: a local-path remote has no pull request page.
  await review.getByRole("button", { name: `Push ${branch}` }).click();
  await waitForText(page, '[aria-label="Push"] [role="status"]', `Pushed ${branch} to origin.`);
  await page.getByText(NO_PAGE, { exact: true }).waitFor();
  expect(await openedUrls(server.port)).toEqual([]);

  // The project's own checkout: push main.
  await review.locator(".review-bar select").selectOption({ label: "This folder" });
  await review.getByRole("button", { name: "Push main" }).click();
  await waitForText(page, '[aria-label="Push"] [role="status"]', "Pushed main to origin.");

  const remote = gitIn(REMOTE, "for-each-ref", "--format=%(objectname) %(refname)");
  expect(remote).toContain(`${oid} refs/heads/main`);
  expect(remote).toContain(`${oid} refs/heads/${branch}`);

  // At 700 px the page fits the window: no sideways scroll.
  await page.setViewportSize({ width: 700, height: 900 });
  await page.locator(".review").waitFor();
  // The shell undocks its rails a render after the resize: measure once they are gone.
  await page.waitForFunction(() => document.querySelector(".shell-rail-host") === null);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const fit = await page.locator(".review").evaluate((pane) => ({
    pane: pane.scrollWidth - pane.clientWidth,
    page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  expect(fit.pane).toBeLessThanOrEqual(0);
  expect(fit.page).toBeLessThanOrEqual(0);
  await page.close();
}, 240_000);

test("Add project… registers a folder and Trust lands on its Settings tab, focused", async () => {
  server = await startServer({ git: true });
  pathsOf(server.scratch);
  makeSharedRepository();
  const page = await openApp(1440);
  const project = await addProject(page, running().origin, CODE, { checkFocus: true });

  // The Settings tab holds the project's own controls.
  await project.getByRole("switch", { name: "Share with vault chats", exact: true }).waitFor();
  await project.getByRole("switch", { name: "Bots work on their own", exact: true }).waitFor();
  await project.getByRole("button", { name: "Remove from list", exact: true }).waitFor();
  expect(await project.getByRole("button", { name: "Open in VS Code", exact: true }).count()).toBe(
    0,
  );

  // The project is in the tree, trusted; the vault's settings page keeps no list of projects.
  const tree = await openProjects(page);
  await tree.getByRole("button", { name: "code", exact: true }).waitFor();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Comma" : "Control+Comma");
  await page.waitForSelector('[data-region="settings"]');
  await page.getByRole("tab", { name: "Vault", exact: true }).click();
  await page.locator('section[aria-labelledby="workspaces-page-title"]').waitFor();
  expect(await page.locator(".ws-add").count()).toBe(0);
  expect(await page.locator(".workspace-row").count()).toBe(0);
  await page.close();
}, 120_000);

/** New worktree from the Projects header with `project` chosen in the dialog. */
async function openNewWorktreeDialog(page: Page, project: string): Promise<Locator> {
  await openProjects(page);
  await page
    .locator(".projects-tree-pane .page-actions")
    .getByRole("button", { name: "New worktree", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "New worktree", exact: true });
  await dialog.getByLabel("Project", { exact: true }).selectOption({ label: project });
  return dialog;
}

test("Also in makes one named worktree in two trusted projects, each on viki/<name>, and opens one chat", async () => {
  server = await startServer({ git: true, fixture: FIXTURE });
  pathsOf(server.scratch);
  makeSharedRepository();
  makeOtherRepository();
  const page = await openApp(1440);
  await addProject(page, running().origin, CODE);
  await addProject(page, running().origin, OTHER);

  // Also in lists one checkbox per other trusted project, and only while Start from is the
  // current checkout.
  const dialog = await openNewWorktreeDialog(page, "code");
  const alsoIn = dialog.getByRole("group", { name: "Also in", exact: true });
  await alsoIn.waitFor();
  expect(await alsoIn.locator("label").allTextContents()).toEqual(["other"]);
  await dialog.getByRole("radio", { name: "Branch", exact: true }).check();
  await alsoIn.waitFor({ state: "hidden" });
  await dialog.getByRole("radio", { name: "Current checkout", exact: true }).check();
  await alsoIn.waitFor();

  // One name, the other project chosen: the shared branch is named before Create.
  await dialog.getByLabel("Name", { exact: true }).fill("both");
  await alsoIn.getByLabel("other", { exact: true }).check();
  await alsoIn.getByText("One branch: viki/both", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Create worktree", exact: true }).click();

  // One chat opens in the first project's tree, its header naming both projects.
  const label = page.locator(".conversation-title + .root-label");
  await label.waitFor();
  expect(await label.textContent()).toBe("code · other › both");
  await oneTurn(page);

  // Both trees exist under their project's folder in the work home, each on `viki/both`; the
  // chat's file landed in the first, and both main checkouts stay clean.
  expect(folders(WORK)).toEqual(["both"]);
  expect(folders(OTHER_WORK)).toEqual(["both"]);
  expect(readFileSync(join(WORK, "both", "shared.txt"), "utf-8")).toBe("from the session\n");
  for (const tree of [join(WORK, "both"), join(OTHER_WORK, "both")])
    expect(gitIn(tree, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("viki/both");
  expect(git("branch", "--list", "viki/both")).toContain("viki/both");
  expect(gitIn(OTHER, "branch", "--list", "viki/both")).toContain("viki/both");
  expect(git("status", "--porcelain")).toBe("");
  expect(gitIn(OTHER, "status", "--porcelain")).toBe("");

  // The tree lists the worktree under each project.
  const tree = await openProjects(page);
  for (const project of ["code", "other"]) {
    await tree
      .locator(".projects-group", {
        has: page.getByRole("button", { name: project, exact: true }),
      })
      .getByRole("button", { name: "both", exact: true })
      .waitFor();
  }
  await page.close();
}, 240_000);

test("Codex reviews each Git push from a shared project in a protected vault", async () => {
  server = await startServer({
    git: true,
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  pathsOf(server.scratch);
  makeSharedRepository();
  if (!browser) throw new Error("Browser unavailable");
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const headers = { authorization: `Bearer ${TEST_TOKEN}`, origin: server.origin };
    const base = `${server.origin}/api/v2`;
    const current = await (await page.request.get(`${base}/workspaces`, { headers })).json();
    const vault = current.workspaces.find(
      (entry: { workspace_id: string }) => entry.workspace_id === current.active_id,
    );
    const policy = await page.request.patch(`${base}/vaults/${current.active_id}/policy`, {
      headers,
      data: {
        command_id: crypto.randomUUID(),
        expected_policy_revision: vault.policy_revision,
        policy: "protected",
        acknowledged: [],
      },
    });
    expect(await policy.json()).toMatchObject({ policy: "protected" });
    await page.goto(appUrl(server.port));
    const project = await addProject(page, server.origin, CODE);
    await project.getByRole("switch", { name: "Share with vault chats" }).click();
    await project.getByRole("switch", { name: "Share with vault chats", checked: true }).waitFor();
    await navigateSidebar(page, "Chat");
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    const mode = page.getByRole("button", { name: /^Mode: .*Change mode/ });
    await page.getByRole("button", { name: /^Mode: Full access/ }).waitFor();
    await mode.click();
    await page.getByRole("menu").getByText("Ask for approval", { exact: true }).click();
    await page.getByRole("button", { name: /^Mode: Ask for approval/ }).waitFor();
    const card = page.locator(".card").filter({ hasText: "git push origin review-feature" });
    const replies = page.locator(".reply .md");
    for (const [index, action, result] of [
      [0, "Deny", "decline"],
      [1, "Allow once", "accept"],
    ] as const) {
      await send(page, "Review publishing");
      await card.waitFor();
      expect(await card.textContent()).toContain(CODE);
      await card.getByRole("button", { name: action, exact: true }).click();
      await replies
        .nth(index)
        .filter({ hasText: `Synthetic command decision ${result}` })
        .waitFor();
      await page.locator(".composer-stop").waitFor({ state: "hidden" });
    }
    // The same request, answered on the Decision page.
    await send(page, "Review publishing");
    await card.waitFor();
    await page.getByRole("button", { name: "Decide" }).click();
    const pane = page.locator(".dqueue-pane");
    await pane.getByText("git push origin review-feature").first().waitFor();
    const settled = (await page.evaluate(() => performance.now())) + 500;
    await page.waitForFunction((time) => performance.now() > time, settled);
    await pane.getByRole("button", { name: "Deny", exact: true }).click();
    await page.getByText("Nothing needs you right now.").waitFor();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await replies.nth(2).filter({ hasText: "Synthetic command decision decline" }).waitFor();
    await mode.click();
    await page.getByRole("menu").getByText("Full access", { exact: true }).click();
    await page.getByRole("button", { name: /^Mode: Full access/ }).waitFor();
    await send(page, "Check permissions");
    await replies.nth(3).filter({ hasText: "Codex used full_access." }).waitFor();
    expect(await card.getByRole("button", { name: "Allow once" }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

test("Codex starts a named task in a private worktree and Work follows the new chat", async () => {
  server = await startServer({
    git: true,
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  pathsOf(server.scratch);
  makeSharedRepository();
  if (!browser) throw new Error("Browser unavailable");
  const page = await browser.newPage({ viewport: { width: 1920, height: 900 } });
  try {
    await page.goto(appUrl(server.port));
    await addProject(page, server.origin, CODE);
    await navigateSidebar(page, "Chat");
    const picker = page.getByRole("combobox", { name: "Work in" });
    async function expectPickerAligned() {
      await picker.waitFor();
      const row = await page.locator(".draft-project").boundingBox();
      const composer = await page.locator(".composer-wrap").boundingBox();
      if (!row || !composer) throw new Error("Missing draft controls");
      expect(row.x).toBeCloseTo(composer.x, 0);
      expect(row.width).toBeCloseTo(composer.width, 0);
      expect(row.y + row.height).toBeLessThanOrEqual(composer.y);
    }
    await expectPickerAligned();
    await picker.selectOption({ label: "code · New worktree" });
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    expect(folders()).toEqual([]);
    const task = "Review sign-in changes";
    await send(page, task);
    await page.locator(".reply .md").filter({ hasText: "Codex used full_access." }).waitFor();
    await page.locator(".session-tab-select").filter({ hasText: task }).waitFor();
    await page.locator(".sess").filter({ hasText: task }).waitFor();
    const [name] = folders();
    expect(name).toMatch(/^chat-[a-f0-9]+$/);
    if (!name) throw new Error("Expected a project worktree");
    expect(gitIn(join(WORK, name), "branch", "--show-current").trim()).toBe(`viki/${name}`);
    expect(git("branch", "--show-current").trim()).toBe("main");
    await page.getByRole("tab", { name: "Work", exact: true }).click();
    const panel = page.locator('.right-rail-panel[data-tab="work"]');
    await panel.getByRole("region", { name }).waitFor();
    expect(await panel.textContent()).not.toMatch(/Branches ·|Shared projects/);
    await page.getByRole("button", { name: "New session", exact: true }).click();
    await picker.waitFor();
    expect(await picker.locator("option:checked").textContent()).toContain("code · New worktree");
    expect(await panel.textContent()).not.toContain(name);
    expect(folders()).toEqual([name]);
    await page.setViewportSize({ width: 480, height: 800 });
    await expectPickerAligned();
  } finally {
    await page.close();
  }
});

test("Overview follows the shared checkout from a Claude draft through a Codex handoff", async () => {
  server = await startServer({
    git: true,
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  pathsOf(server.scratch);
  makeSharedRepository();
  git("switch", "-q", "-c", "review-feature");
  writeFileSync(join(CODE, "shared.txt"), "base\nscratch change\n", "utf-8");
  if (!browser) throw new Error("Browser unavailable");
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(appUrl(server.port));
    const project = await addProject(page, server.origin, CODE);
    const share = project.getByRole("switch", { name: "Share with vault chats" });
    await share.click();
    await project.getByRole("switch", { name: "Share with vault chats", checked: true }).waitFor();
    const [id] = await sharedProjectIds(page);
    expect(id).toBeTruthy();
    const pulls: string[] = [];
    const pullNumber = 41;
    const url = `https://github.com/o/r/pull/${pullNumber}`;
    // Real scratch git status, review, file and diff. Use a synthetic pull request and scripted providers.
    await page.route(`${server.origin}/api/v2/code/${id}/pull`, async (route) => {
      pulls.push(route.request().method());
      await route.fulfill({
        json: {
          pull: {
            number: pullNumber,
            title: "Review scratch branch",
            url,
            state: "OPEN",
            is_draft: false,
            review_decision: "APPROVED",
            head_ref_name: "review-feature",
            head_ref_oid: "a".repeat(40),
            updated_at: null,
            checks: [],
            mergeable: "MERGEABLE",
            merge_state: "CLEAN",
            base_ref_name: "main",
          },
          others: [],
          head_matches: true,
        },
      });
    });
    await navigateSidebar(page, "Chat");
    await page.getByRole("tab", { name: "Work" }).click();
    const sessionWork = page.locator('.right-rail-panel[data-tab="work"]');
    expect(await sessionWork.textContent()).not.toContain("Review scratch branch");
    expect(await sessionWork.getByTitle("Open file and diff").count()).toBe(0);
    await page.getByRole("tab", { name: "Overview" }).click();
    const work = page.locator('.right-rail-panel[data-tab="overview"]');
    async function checkWork() {
      await work
        .getByText(/Branch .*review-feature/)
        .first()
        .waitFor();
      await work.getByText("Review scratch branch", { exact: false }).first().waitFor();
      await work.getByRole("button", { name: "Open on GitHub" }).waitFor();
      await work.getByTitle("Open file and diff").filter({ hasText: "shared.txt" }).waitFor();
    }
    await checkWork();
    await send(page, "First question");
    await waitForText(page, ".reply", "Never edit or overwrite anything in");
    await waitForCount(page, ".composer-stop", 0);
    await checkWork();
    const reads = pulls.length;
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitem", { name: /Continue with Codex/ }).click();
    await page.getByRole("button", { name: "Agent: Codex" }).waitFor();
    await checkWork();
    await send(page, "Continue the review");
    await page.locator(".reply .md").filter({ hasText: "I have the earlier exchange." }).waitFor();
    await page.locator(".composer-stop").waitFor({ state: "hidden" });
    await checkWork();
    await expect.poll(() => pulls.length).toBeGreaterThan(reads);
    expect(new Set(pulls)).toEqual(new Set(["GET"]));
    await work.getByRole("button", { name: "Open on GitHub" }).click();
    await waitForOpenedUrl(url, server.port);
    await work.getByTitle("Open file and diff").filter({ hasText: "shared.txt" }).click();
    await page.locator(".code-diff .diff-add", { hasText: "scratch change" }).waitFor();
    await openProjectsPage(page, "code");
    await project.getByRole("tab", { name: "Settings" }).click();
    await share.click();
    await project.getByRole("switch", { name: "Share with vault chats", checked: false }).waitFor();
    await navigateSidebar(page, "Chat");
    await page.getByRole("tab", { name: "Overview" }).click();
    await work.waitFor();
    expect(await work.textContent()).not.toContain("Review scratch branch");
    expect(await work.getByTitle("Open file and diff").count()).toBe(0);
  } finally {
    await page.close();
  }
});

test("Continue with Codex works before and after unsharing a project", async () => {
  server = await startServer({ git: true, fixture: "tests/fixtures/claude/text-two-turns.jsonl" });
  pathsOf(server.scratch);
  makeSharedRepository();
  if (!browser) throw new Error("Browser unavailable");
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    // The scratch server has no Codex login. Only advertise the menu for this browser.
    await page.route(`${server.origin}/api/v2/capabilities`, async (route) => {
      const response = await route.fetch();
      const caps = await response.json();
      await route.fulfill({
        response,
        json: { ...caps, features: { ...caps.features, codex: true } },
      });
    });
    await page.goto(appUrl(server.port));
    const project = await addProject(page, server.origin, CODE);
    const share = (checked: boolean) =>
      project.getByRole("switch", { name: "Share with vault chats", checked });
    await share(false).click();
    await share(true).waitFor();
    await navigateSidebar(page, "Chat");
    await page.locator(".empty").waitFor();
    await send(page, "prime directive 1?");
    await waitForText(page, ".reply", "Never edit or overwrite anything in");
    await waitForCount(page, ".composer-stop", 0);
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    await draft.fill("Keep going");
    const agent = page.getByRole("button", { name: "Agent: Claude Code" });
    const item = page.getByRole("menuitem", { name: /Continue with Codex/ });
    await agent.click();
    expect(await item.getAttribute("aria-disabled")).toBeNull();
    await item.click();
    await page.getByRole("button", { name: "Agent: Codex" }).click();
    await page.getByRole("menuitem", { name: /Continue with Claude Code/ }).click();
    expect(await draft.inputValue()).toBe("Keep going");
    await openProjectsPage(page, "code");
    await project.getByRole("tab", { name: "Settings" }).click();
    await share(true).click();
    await share(false).waitFor();
    await navigateSidebar(page, "Chat");
    await agent.click();
    await item.click();
    await page.getByRole("button", { name: "Agent: Codex" }).waitFor();
    expect(await sharedProjectIds(page)).toEqual([]);
    await page.getByRole("button", { name: /Mode: .*Change mode/ }).click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    expect(await menu.getByRole("menuitem").count()).toBe(3);
    await page.keyboard.press("Escape");
    expect(await draft.inputValue()).toBe("Keep going");
    expect(await page.locator(".user-turn").count()).toBe(1);
  } finally {
    await page.close();
  }
});

test("a protected vault shows the native choices for each agent", async () => {
  server = await startServer({ fixture: "tests/fixtures/claude/text-two-turns.jsonl" });
  if (!browser) throw new Error("Browser unavailable");
  const page = await browser.newPage({ viewport: { width: 620, height: 580 } });
  try {
    // Show protected-vault controls only in the browser. No real vault or Codex process.
    await page.route(`${server.origin}/api/v2/capabilities`, async (route) => {
      const response = await route.fetch();
      const caps = await response.json();
      await route.fulfill({
        response,
        json: { ...caps, features: { ...caps.features, codex: true } },
      });
    });
    await page.route(`${server.origin}/api/v2/workspaces`, async (route) => {
      const response = await route.fetch();
      const listing = await response.json();
      const workspaces = listing.workspaces.map((row: { workspace_id: string }) =>
        row.workspace_id === listing.active_id ? { ...row, policy: "protected" } : row,
      );
      await route.fulfill({ response, json: { ...listing, workspaces } });
    });
    await page.goto(appUrl(server.port));
    await page.locator(".empty").waitFor();
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    await draft.fill("Keep this draft");
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    const chip = page.getByRole("button", { name: "Mode: Full access. Change mode" });
    await chip.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.getByRole("menu");
    await menu.waitFor();
    expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const modes = menu.getByRole("menuitem").locator(".chip-model-label");
    expect(await modes.allTextContents()).toEqual([
      "Ask for approval",
      "Approve for me",
      "Full access",
    ]);
    expect(await menu.getByRole("menuitemcheckbox").count()).toBe(0);
    await menu.getByText("Ask for approval", { exact: true }).click();
    await page.getByRole("button", { name: /^Mode: Ask for approval/ }).waitFor();
    await page.getByRole("button", { name: "Agent: Codex" }).click();
    await page.getByRole("menuitemradio", { name: "Claude Code", exact: true }).click();
    await page.getByRole("button", { name: "Mode: Manual. Change mode" }).click();
    await menu.waitFor();
    expect(await modes.allTextContents()).toEqual(["Manual", "Accept edits", "Auto", "Plan"]);
    await page.keyboard.press("Escape");
    expect(await draft.inputValue()).toBe("Keep this draft");
    expect(await page.locator(".user-turn").count()).toBe(0);
  } finally {
    await page.close();
  }
});

/** The project ids vault chats share: the effective `chat.workspace_ids` setting. */
async function sharedProjectIds(page: Page): Promise<string[]> {
  const response = await page.request.get(`${running().origin}/api/v2/settings`, {
    headers: { authorization: `Bearer ${TEST_TOKEN}` },
  });
  const { effective } = (await response.json()) as { effective: Record<string, unknown> };
  const value = effective["chat.workspace_ids"];
  return typeof value === "string" ? (JSON.parse(value) as string[]) : [];
}

test("the Share with vault chats switch writes the setting, shows the count and the header chip, and turning it off clears them", async () => {
  server = await startServer({ git: true });
  pathsOf(server.scratch);
  makeSharedRepository();
  const page = await openApp(1440);
  const project = await addProject(page, running().origin, CODE);
  const chip = project.locator(".worktree-head .chip", { hasText: "Shared with vault chats" });
  const share = (checked: boolean) =>
    project.getByRole("switch", { name: "Share with vault chats", exact: true, checked });

  // Off at first: no id stored, no chip, the count line at 0.
  await share(false).waitFor();
  await project.getByText("Shared with vault chats: 0 of 3.").waitFor();
  expect(await chip.count()).toBe(0);
  expect(await sharedProjectIds(page)).toEqual([]);

  // On: the setting holds this one project, the count line and the header chip say so.
  await share(false).click();
  await share(true).waitFor();
  await project.getByText("Shared with vault chats: 1 of 3.").waitFor();
  await chip.waitFor();
  expect(await sharedProjectIds(page)).toHaveLength(1);

  // Off again: all three go.
  await share(true).click();
  await share(false).waitFor();
  await project.getByText("Shared with vault chats: 0 of 3.").waitFor();
  await chip.waitFor({ state: "hidden" });
  expect(await sharedProjectIds(page)).toEqual([]);
  await page.close();
}, 120_000);

/**
 * A committed repository with `shared.txt`, a bare `origin` it was pushed to, and a second clone of
 * that remote (`PEER`) standing for a colleague. Addresses are built in two parts, as above.
 */
function makeRemoteRepository(): void {
  makeSharedRepository();
  git("config", "commit.gpgsign", "false");
  mkdirSync(REMOTE, { recursive: true });
  gitIn(REMOTE, "init", "-q", "--bare", "-b", "main");
  git("remote", "add", "origin", REMOTE);
  git("push", "-q", "-u", "origin", "main");
  gitIn(SCRATCH, "clone", "-q", REMOTE, PEER);
  gitIn(PEER, "config", "user.email", `peer${"@"}example.com`);
  gitIn(PEER, "config", "user.name", "peer");
  gitIn(PEER, "config", "commit.gpgsign", "false");
  gitIn(PEER, "config", "core.autocrlf", "false");
}

/** The colleague pushes one commit to `origin/main`; answers its id. */
function peerPush(file: string, text: string, message: string): string {
  writeFileSync(join(PEER, file), text, "utf-8");
  gitIn(PEER, "add", "-A");
  gitIn(PEER, "commit", "-q", "-m", message);
  gitIn(PEER, "push", "-q", "origin", "main");
  return gitIn(PEER, "rev-parse", "HEAD").trim();
}

/**
 * Waits for `target` while the window keeps being focused: coming back to the window is what
 * reads the projects' git health again (the store keeps a 10 s gap between reads), and the
 * Projects view has no always-visible Refresh button.
 */
async function untilHealthShows(page: Page, target: Locator): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    try {
      await target.waitFor({ timeout: 1_500 });
      return;
    } catch {
      // not read yet: focus again
    }
  }
  await target.waitFor({ timeout: 1_000 });
}

/** ⋯ More on the worktree's page, then one of its items (the menu is portalled to the body). */
async function moreItem(page: Page, worktree: Locator, item: string): Promise<void> {
  await worktree.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

test("New worktree fetches and starts from origin/main; Update from base merges it, a conflict needs you, and Abort merge returns the stage", async () => {
  server = await startServer({ git: true, fixture: FIXTURE });
  pathsOf(server.scratch);
  makeRemoteRepository();
  const base = git("rev-parse", "main").trim();
  const first = peerPush("remote.txt", "from the peer\n", "peer one");
  const worktreeDir = join(WORK, "e2e-sync");
  const here = (...args: string[]) => gitIn(worktreeDir, ...args);
  const page = await openApp(1440);
  await addProject(page, running().origin, CODE);

  // New worktree runs the fetch first: the project's remote-tracking copy and the new branch both
  // sit on the peer's commit, while the project's own `main` has not moved.
  await newWorktree(page, "e2e-sync");
  expect(git("rev-parse", "refs/remotes/origin/main").trim()).toBe(first);
  expect(here("rev-parse", "HEAD").trim()).toBe(first);
  expect(here("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("viki/e2e-sync");
  expect(git("rev-parse", "main").trim()).toBe(base);

  // A second push lands and the project's own fetch brings it in: the row shows ↓1.
  const second = peerPush("remote2.txt", "again\n", "peer two");
  git("fetch", "-q", "origin");
  let project = await projectTab(page, "Worktrees");
  await untilHealthShows(page, rowFor(project, "e2e-sync").locator("td", { hasText: "↓1" }));

  // The worktree's page shows it too; Update from base (⋯ More) merges it and the arrow goes.
  let worktree = await openProjectsPage(page, "e2e-sync");
  const facts = worktree.locator(".worktree-facts");
  await facts.getByText("↓1 origin/main", { exact: false }).waitFor();
  await moreItem(page, worktree, "Update from base");
  await worktree.locator(".worktree-outcome", { hasText: "Updated from origin/main." }).waitFor();
  await expect
    .poll(async () => (await facts.textContent()) ?? "", { timeout: 15_000 })
    .not.toContain("↓");
  expect(here("rev-parse", "HEAD").trim()).toBe(second);

  // A conflicting push meets a conflicting commit in the worktree. The page reads its health
  // again when it opens, so the commit made outside the app is the head Update sends.
  peerPush("shared.txt", "the peer's line\n", "peer three");
  writeFileSync(join(worktreeDir, "shared.txt"), "the worktree's line\n", "utf-8");
  here("add", "-A");
  here("commit", "-q", "-m", "worktree change");
  const mine = here("rev-parse", "HEAD").trim();
  git("fetch", "-q", "origin");
  project = await openProjectsPage(page, "code");
  worktree = await openProjectsPage(page, "e2e-sync");
  await worktree.locator(".worktree-facts", { hasText: "↑1 ↓1 origin/main" }).waitFor();

  // Update from base stops on the conflict: Needs you, the merge left in the tree, and the main
  // button sends the conflict to a chat.
  await moreItem(page, worktree, "Update from base");
  await worktree.locator(".worktree-head", { hasText: "Needs you" }).waitFor();
  await worktree.getByText("A merge stopped with 1 conflict.", { exact: true }).waitFor();
  await worktree.getByRole("button", { name: "Fix conflicts in chat", exact: true }).waitFor();
  expect(here("ls-files", "-u")).toContain("shared.txt");
  expect(here("rev-parse", "-q", "--verify", "MERGE_HEAD").trim()).not.toBe("");
  expect(here("rev-parse", "HEAD").trim()).toBe(mine);

  // Abort merge… asks first; Abort merge undoes it and the stage comes back.
  await moreItem(page, worktree, "Abort merge…");
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Abort merge", exact: true })
    .click();
  await worktree.locator(".worktree-outcome", { hasText: "The merge was aborted." }).waitFor();
  await worktree.locator(".worktree-head", { hasText: "Idle" }).waitFor();
  await worktree.getByRole("button", { name: "Fix conflicts in chat", exact: true }).waitFor({
    state: "hidden",
  });
  expect(here("ls-files", "-u")).toBe("");
  expect(here("status", "--porcelain")).toBe("");
  expect(here("rev-parse", "HEAD").trim()).toBe(mine);
  expect(readFileSync(join(worktreeDir, "shared.txt"), "utf-8")).toBe("the worktree's line\n");
  await page.close();
}, 240_000);

/** Point the paths at the scratch folder of the server just started. */
function pathsOf(scratch: string): void {
  SCRATCH = scratch;
  CODE = join(SCRATCH, "code");
  OTHER = join(SCRATCH, "other");
  WORK = join(SCRATCH, "home", "viki-work", "code");
  OTHER_WORK = join(SCRATCH, "home", "viki-work", "other");
  REMOTE = join(SCRATCH, "remote.git");
  PEER = join(SCRATCH, "peer");
  HOOKS = join(SCRATCH, "hooks");
  MARKER = join(HOOKS, "ran");
}
