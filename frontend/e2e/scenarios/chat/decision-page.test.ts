/**
 * e2e: the Decision page answers what waits, against the real server. Three chats ask at once and
 * are answered in turn; a question, a plan and a Bot's request are answered there too; a request
 * answered in another window leaves nothing to press; and the list neither waits for the page's
 * settings nor goes when their read fails. `layer/decision-page.test.ts` drives the same page over
 * fakes, for its clicks, keys and layout.
 */
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { blankProfileDocument } from "../../../src/clients/profiles/profileApi";
import {
  appUrl,
  controlResponses,
  launchEdge,
  openApp,
  recordControlResponses,
  send,
  TEST_TOKEN,
  waitForCount,
  waitForText,
} from "../../harness";
import { type Server, type StartOptions, startServer } from "../../server";
import { navigateSidebar, newSidebarSession } from "../../sidebar-navigation";

const NOTES = "tests/fixtures/claude/slow-tool-permission.jsonl";
/** One entry of what waits; the page's suggestions are entries too. */
const WAITING = ".dqueue-entry:not([data-idea])";
const NOTHING = "Nothing needs you right now.";

let browser: Browser;

beforeAll(async () => {
  recordControlResponses(true);
  browser = await launchEdge();
});

afterAll(async () => {
  recordControlResponses(false);
  await browser?.close();
});

async function withServer(
  options: StartOptions,
  run: (server: Server, page: Page) => Promise<void>,
): Promise<void> {
  const server = await startServer(options);
  try {
    const page = await openApp(browser, { url: appUrl(server.port) });
    await run(server, page);
    await page.close();
  } finally {
    await server.stop();
  }
}

/** Sends `text` in the chat on screen, waits for its card and answers the chat's id. */
async function ask(page: Page, text: string): Promise<string> {
  await send(page, text);
  await page.locator(".card-column .card").waitFor();
  const id = await page.evaluate(() => sessionStorage.getItem("viki.selected"));
  if (!id) throw new Error("no chat is selected");
  return id;
}

async function decide(page: Page): Promise<void> {
  await page.locator(".needs-you").getByRole("button", { name: "Decide" }).click();
  await page.locator(".dqueue-pane .card").first().waitFor();
}

/** Lets the moment pass in which a newly opened entry takes no click and no key. */
async function ready(page: Page): Promise<void> {
  const until = (await page.evaluate(() => performance.now())) + 500;
  await page.waitForFunction((time) => performance.now() > time, until);
}

async function answer(page: Page, name: string): Promise<void> {
  await ready(page);
  await page.locator(".dqueue-pane").getByRole("button", { name, exact: true }).click();
}

const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true }).click();

/** What each chat was answered, from the ledger: the chat's id and whether it was allowed. */
async function answers(page: Page, server: Server): Promise<Map<string, unknown>> {
  const read = async (path: string) => {
    const response = await page.request.get(`${server.origin}/api/v2/approvals${path}`, {
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const { approvals } = (await read("")) as {
    approvals: { choice_id: string; session_id: string; state: string }[];
  };
  expect(approvals.map(({ state }) => state)).toEqual(approvals.map(() => "delivered_locally"));
  const found = new Map<string, unknown>();
  for (const { choice_id, session_id } of approvals) {
    expect(found.has(session_id)).toBe(false);
    found.set(session_id, (await read(`/${choice_id}/choice`)).choice.allow);
  }
  return found;
}

test("three chats that ask at once are answered in turn, and each one goes on", async () => {
  await withServer({ fixture: NOTES }, async (server, page) => {
    const asked: string[] = [];
    for (const text of ["count the notes", "count the projects", "count the people"]) {
      if (asked.length > 0) await newSidebarSession(page);
      asked.push(await ask(page, text));
    }
    await decide(page);
    await waitForCount(page, WAITING, 3);
    // The one that waited longest comes first, and each answer opens the next.
    for (const [index, name] of ["Allow once", "Deny", "Allow once"].entries()) {
      await answer(page, name);
      await waitForCount(page, WAITING, 2 - index);
    }
    await waitForText(page, ".dqueue-empty", NOTHING);
    expect(await answers(page, server)).toEqual(
      new Map([
        [asked[0], true],
        [asked[1], false],
        [asked[2], true],
      ]),
    );
    const sent = await controlResponses(server.port);
    expect(sent.map(({ behavior }) => behavior)).toEqual(["allow", "deny", "allow"]);
    expect(sent.some(({ updatedPermissions }) => updatedPermissions)).toBe(false);
    await back(page);
    for (const id of asked) {
      await page.locator(`[id="session-tab-${id}"]`).click();
      await waitForText(page, ".reply .md", "132 notes.");
      await waitForCount(page, ".composer-stop", 0);
    }
  });
});

test("a question is answered on the page with a digit and Enter", async () => {
  const fixture = "tests/fixtures/claude/ask-user-question.jsonl";
  await withServer({ fixture }, async (server, page) => {
    await ask(page, "tea or coffee?");
    await decide(page);
    await waitForText(page, WAITING, "Do you prefer Tea or Coffee?");
    await ready(page);
    await page.keyboard.press("1");
    await page.locator('.card-option[aria-pressed="true"]:has-text("Tea")').waitFor();
    await page.keyboard.press("Enter");
    await waitForText(page, ".dqueue-empty", NOTHING);
    const [sent, ...more] = await controlResponses(server.port);
    expect(sent?.updatedInput?.answers).toEqual({ "Do you prefer Tea or Coffee?": "Tea" });
    expect(more).toEqual([]);
    await back(page);
    await waitForText(page, ".reply .md", "You chose Tea.");
  });
});

test("a plan is read and approved on the page", async () => {
  const fixture = "tests/fixtures/claude/plan-mode-exit.jsonl";
  await withServer({ fixture }, async (server, page) => {
    await ask(page, "Make a two-step plan for listing the templates.");
    await decide(page);
    await waitForText(page, ".dqueue-pane .card", "Plan: List files in");
    await answer(page, "Approve");
    await waitForText(page, ".dqueue-empty", NOTHING);
    expect((await controlResponses(server.port)).map(({ behavior }) => behavior)).toEqual([
      "allow",
    ]);
    await back(page);
    await waitForText(page, ".reply .md", "Plan approved.");
  });
});

test("a Bot's request is answered on the page, and its chat goes on", async () => {
  await withServer({ fixture: NOTES, bots: true }, async (server, page) => {
    const profile = blankProfileDocument();
    profile.identity.name = "Linden";
    profile.instructions = "Count what the owner asks for.";
    const profileId = crypto.randomUUID();
    const saved = await page.request.post(`${server.origin}/api/v2/profiles`, {
      headers: { authorization: `Bearer ${TEST_TOKEN}`, origin: server.origin },
      data: { profile_id: profileId, command_id: crypto.randomUUID(), document: profile },
    });
    expect(saved.ok()).toBe(true);
    await page.reload();
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "New Bot", exact: true }).click();
    const create = page.getByRole("region", { name: "New Bot", exact: true });
    await create.getByRole("combobox", { name: "Profile", exact: true }).selectOption(profileId);
    await create.getByRole("button", { name: "Create Bot", exact: true }).click();
    const open = page.getByRole("button", { name: "Open conversation", exact: true });
    await expect.poll(() => open.isEnabled()).toBe(true);
    await open.click();
    const chat = await ask(page, "count the notes");
    await decide(page);
    await answer(page, "Allow once");
    await waitForText(page, ".dqueue-empty", NOTHING);
    expect(await answers(page, server)).toEqual(new Map([[chat, true]]));
    await back(page);
    await waitForText(page, ".reply .md", "132 notes.");
  });
});

test("a request answered in another window leaves nothing to press on the page", async () => {
  await withServer({ fixture: NOTES }, async (server, page) => {
    const chat = await ask(page, "count the notes");
    const other = await openApp(browser, { url: appUrl(server.port) });
    await decide(other);
    await ready(other);
    await other.locator('.dqueue-pane button:has-text("Allow once")').focus();

    await page.locator(".card-column").getByRole("button", { name: "Deny", exact: true }).click();
    await waitForText(other, ".dqueue-pane", "This one no longer waits.");
    expect(await other.locator(".dqueue-pane .card").count()).toBe(0);
    await other.keyboard.press("Enter");
    await other.keyboard.press("j");
    await waitForText(other, ".dqueue-empty", NOTHING);
    expect(await answers(page, server)).toEqual(new Map([[chat, false]]));
    await other.close();
  });
});

test("what waits is answered while the settings load, and after every other read failed", async () => {
  await withServer({ fixture: NOTES }, async (server, page) => {
    let fail = () => {};
    const slow = new Promise<void>((resolve) => {
      fail = resolve;
    });
    await page.route("**/api/v2/decision/page", async (route) => {
      await slow;
      await route.fulfill({ status: 503 });
    });
    await page.route("**/api/v2/decision/launcher*", (route) => route.fulfill({ status: 503 }));
    const chat = await ask(page, "count the notes");
    await decide(page);
    const tab = (name: string) => page.getByRole("tab", { name });
    await tab("How VIKI decides").click();
    await tab("Waiting for you").click();
    await page.locator(".dqueue-pane .card").waitFor();
    fail();
    await tab("How VIKI decides").click();
    await page.getByText("Decision is unavailable right now.").waitFor();
    await tab("Waiting for you").click();
    await answer(page, "Allow once");
    await waitForText(page, ".dqueue-empty", NOTHING);
    expect(await answers(page, server)).toEqual(new Map([[chat, true]]));
  });
});
