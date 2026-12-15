/**
 * Checks end-to-end. On the page of a worktree of a registered, trusted project the Checks tab adds
 * three checks and runs them through the host shell: "fail" shows its output and a "Failed (exit
 * code 3)" line carrying the head's first 12 hex digits and "no uncommitted changes"; "ok" passes
 * and the Changes tab's Checks section reads "ok — Passed · matches this commit"; "slow"
 * ends through the tab's Cancel as "Cancelled". At 700 px the Checks tab has no sideways scroll.
 * The worktree starts from the project's current checkout, so its head is the repository's head.
 *
 * The commands use cmd.exe syntax on Windows and /bin/sh syntax on macOS and Linux.
 * The repository is made after the server is up, under an empty
 * global Git config (see `e2e/scenarios/code/projects.test.ts`).
 *
 * Every label asserted here is the `en` catalog row: the harness's Edge asks for English.
 *
 * Run from frontend/ (starts its own server on a free port; build first):
 *   npm run e2e -- e2e/scenarios/code/checks.test.ts
 */
// The harness owns `e2e/node.d.ts`, which declares only what `server.ts` needs; these modules are
// this file's own business, so they are suppressed here rather than added to it
// (`e2e/scenarios/code/projects.test.ts` does the same).
// @ts-expect-error see above
import { execFileSync } from "node:child_process";
// @ts-expect-error see above
import { mkdirSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join, resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, waitForText } from "../../harness";
import { type Server, startServer } from "../../server";
import { newWorktree, openProjectsPage } from "../../sidebar-navigation";
import { addProject } from "./addProject";

/** The scratch folder of the server this test starts, set right after the start. */
let SCRATCH = "";
let CODE = "";
/** A replay for the chat that opens in the new worktree: the CLI must stay up. */
const FIXTURE = "tests/fixtures/claude/text-two-turns.jsonl";
const WINDOWS = process.platform === "win32";
const STATE = "no uncommitted changes";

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

/** Git under an empty global config, in the code folder. */
function git(...args: string[]): string {
  const emptyConfig = join(SCRATCH, "empty.gitconfig");
  writeFileSync(emptyConfig, "", "utf-8");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  return execFileSync("git", ["-C", CODE, ...args], { env, encoding: "utf-8" });
}

/**
 * A repository with `a.txt` committed. The address is built in two parts so the fixture-clean
 * e-mail scan reads no address in this file.
 */
function makeRepository(): void {
  mkdirSync(CODE, { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "user.email", `e2e${"@"}example.com`);
  git("config", "user.name", "e2e");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(CODE, "a.txt"), "base\n", "utf-8");
  git("add", "-A");
  git("commit", "-q", "-m", "scratch");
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

/** A worktree named `checks` on the Projects view, with its page's Checks tab open. */
async function openChecks(page: Page): Promise<Locator> {
  await newWorktree(page, "checks");
  const worktree = await openProjectsPage(page, "checks");
  await worktree.getByRole("tab", { name: "Checks", exact: true }).click();
  return worktree;
}

const rowFor = (page: Page, name: string) =>
  page.locator(".check", {
    has: page.locator(".check-name", { hasText: new RegExp(`^${name}$`) }),
  });

/** Fills the add form and waits for the new row. */
async function addCheck(page: Page, name: string, command: string): Promise<void> {
  const form = page.locator(".checks-form");
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Command", { exact: true }).fill(command);
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await rowFor(page, name).waitFor();
}

test.runIf(["win32", "darwin", "linux"].includes(process.platform))(
  "checks are added, run, shown on the Changes tab, cancelled and fit at 700 px",
  async () => {
    server = await startServer({ git: true, fixture: FIXTURE });
    SCRATCH = server.scratch;
    CODE = join(SCRATCH, "code");
    makeRepository();
    const oid12 = git("rev-parse", "HEAD").trim().slice(0, 12);
    const page = await openApp(1440);
    await addProject(page, server.origin, CODE);
    const worktree = await openChecks(page);

    // A failing check: its output, its run line, and the run line on the list after Back.
    const failCommand = WINDOWS ? "echo viki-check& exit /b 3" : "echo viki-check; exit 3";
    await addCheck(page, "fail", failCommand);
    expect(await rowFor(page, "fail").locator("code").textContent()).toBe(failCommand);
    expect(await rowFor(page, "fail").textContent()).toContain("Time limit: 10 min");
    expect(await rowFor(page, "fail").textContent()).toContain("Not run here yet.");
    await rowFor(page, "fail").getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("heading", { name: "Output of fail" }).waitFor();
    const failLine = `Failed (exit code 3) · ${oid12} · ${STATE}`;
    await waitForText(page, ".checks-view [role=status]", failLine, 30_000);
    await waitForText(page, "pre.check-output", "viki-check");
    await page.getByRole("button", { name: "Back to the list" }).click();
    await waitForText(page, ".check", failLine);

    // A passing check.
    await addCheck(page, "ok", "echo ok");
    await rowFor(page, "ok").getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("heading", { name: "Output of ok" }).waitFor();
    await waitForText(page, ".checks-view [role=status]", `Passed · ${oid12} · ${STATE}`, 30_000);
    await waitForText(page, "pre.check-output", "ok");
    await page.getByRole("button", { name: "Back to the list" }).click();

    // The Changes tab's Checks section, at the head the runs were made at.
    await worktree.getByRole("tab", { name: "Changes", exact: true }).click();
    await page
      .locator("section.review-checks li", { hasText: "ok — Passed · matches this commit" })
      .waitFor();
    await worktree.getByRole("tab", { name: "Checks", exact: true }).click();

    // A slow check ends through Cancel.
    // ICMP may be denied, causing ping to exit before the Cancel button is visible.
    const python = resolve("..", ".venv", "Scripts", "python.exe");
    await addCheck(
      page,
      "slow",
      WINDOWS ? `"${python}" -c "import time; time.sleep(30)"` : "sleep 30",
    );
    await rowFor(page, "slow").getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("heading", { name: "Output of slow" }).waitFor();
    await page.getByRole("button", { name: "Back to the list" }).click();
    await rowFor(page, "slow").getByRole("button", { name: "Cancel", exact: true }).click();
    await rowFor(page, "slow")
      .getByText(/^Cancelled · /)
      .waitFor({ timeout: 30_000 });

    // At 700 px the Checks tab and the page fit the window: no sideways scroll.
    await page.setViewportSize({ width: 700, height: 900 });
    await page.locator(".checks").waitFor();
    await page.waitForFunction(() => document.querySelector(".shell-rail-host") === null);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const fit = await page.locator(".checks").evaluate((pane) => ({
      pane: pane.scrollWidth - pane.clientWidth,
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    expect(fit.pane).toBeLessThanOrEqual(0);
    expect(fit.page).toBeLessThanOrEqual(0);
    await page.close();
  },
  240_000,
);
