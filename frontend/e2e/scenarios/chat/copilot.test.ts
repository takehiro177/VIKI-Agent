/** A GitHub Copilot chat from the agent menu to its record, against the scripted program. Each
 * message gets the next of the program's replies, and a new process starts again at the first:
 * which reply arrives tells whether the chat went on in the same process. */
import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, openApp, send } from "../../harness";
import { type Server, startServer } from "../../server";

const SESSION = "trial-session";
const QUESTION = {
  id: "which-tea",
  method: "elicitation/create",
  params: {
    sessionId: SESSION,
    mode: "form",
    message: "Which tea?",
    requestedSchema: {
      type: "object",
      properties: { tea: { type: "string", enum: ["Green", "Black"] } },
      required: ["tea"],
    },
  },
};
const LIMIT = {
  method: "github.com/copilot/sessionEvent",
  params: {
    sessionId: SESSION,
    type: "session.error",
    data: { errorType: "quota", message: "raw words of the program" },
  },
};

let browser: Browser;
let server: Server | undefined;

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

/** A new chat with Copilot, whose messages get these replies. */
async function start(...replies: object[][]): Promise<Page> {
  server = await startServer({
    bots: true,
    copilot: { "session/prompt": replies },
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  const page = await openApp(browser, { url: appUrl(server.port) });
  await page.getByRole("button", { name: "Agent: Claude Code" }).click();
  await page.getByRole("menuitemradio", { name: "GitHub Copilot", exact: true }).click();
  await page.getByRole("button", { name: "Agent: GitHub Copilot" }).waitFor();
  return page;
}

const replies = (page: Page) => page.locator(".reply .md").allTextContents();
const mode = (page: Page, name: string) =>
  page.getByRole("button", { name: `Mode: ${name}. Change mode` });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Nothing is cut off at the sides, at the narrowest width and at a wide one. */
async function expectFits(page: Page, selector: string): Promise<void> {
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const element = page.locator(selector).first();
    await element.scrollIntoViewIfNeeded();
    expect(await element.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  }
}

test("a Copilot chat asks before a command, goes on after Deny and keeps its record", async () => {
  const page = await start(
    [{ say: "Hello from Copilot." }],
    [{ call: "bash", args: { command: "echo ready" } }, { say: "Went on without it." }],
    [{ say: "Still the same process." }],
  );
  try {
    await mode(page, "Ask").waitFor();
    await send(page, "Say hello");
    await expect.poll(() => replies(page)).toEqual(["Hello from Copilot."]);

    await send(page, "Run it");
    const card = page.locator(".card").filter({ hasText: "echo ready" });
    await card.waitFor();
    await expectFits(page, ".card");
    // A narrow window leaves the agent's logo on its button, without the name.
    await page.setViewportSize({ width: 375, height: 800 });
    const agent = page.getByRole("button", { name: "Agent: GitHub Copilot" });
    await expect.poll(() => agent.locator("img:visible").count()).toBe(1);
    expect(await agent.getByText("GitHub Copilot").isVisible()).toBe(false);
    await page.setViewportSize({ width: 1440, height: 800 });
    await card.getByRole("button", { name: "Deny", exact: true }).click();
    const told = ["Hello from Copilot.", "Went on without it."];
    await expect.poll(() => replies(page)).toEqual(told);
    await page.locator(".tool-row--error").waitFor();
    expect(await page.locator(".card, .error-card").count()).toBe(0);

    await page.reload();
    await expect.poll(() => replies(page)).toEqual(told);
    expect(await page.locator(".user-turn").count()).toBe(2);
    await send(page, "Go on");
    await expect.poll(() => replies(page)).toEqual([...told, "Still the same process."]);
  } finally {
    await page.close();
  }
});

test("a question from Copilot is answered, and Stop ends a reply but not the chat", async () => {
  const page = await start(
    [{ send: QUESTION }, { late: true }],
    [{ say: "Counting" }, { reply: { stopReason: "cancelled" } }, { late: true }],
    [{ say: "Still the same process." }],
  );
  try {
    await send(page, "Make tea");
    const card = page.locator(".card").filter({ hasText: "Which tea?" });
    await card.waitFor();
    await expectFits(page, ".card");
    await card.getByText("Black", { exact: true }).click();
    await card.getByRole("button", { name: "Submit", exact: true }).click();
    await card.waitFor({ state: "detached" });
    await page.locator(".composer-stop").waitFor({ state: "hidden" });

    await send(page, "Count");
    await expect.poll(() => replies(page)).toEqual(["Counting"]);
    await button(page, "Stop").click();
    await page.locator(".reply-cancelled").getByText("Stopped").waitFor();
    expect(await page.locator(".card, .error-card").count()).toBe(0);

    await send(page, "Go on");
    await expect.poll(() => replies(page)).toEqual(["Counting", "Still the same process."]);
  } finally {
    await page.close();
  }
});

test("another permission mode starts Copilot again in the same chat", async () => {
  const page = await start([{ say: "A first reply." }], [{ say: "A second one." }]);
  try {
    await send(page, "Hello");
    await expect.poll(() => replies(page)).toEqual(["A first reply."]);
    await mode(page, "Ask").click();
    await page.getByRole("menu").getByText("Accept edits", { exact: true }).click();
    await mode(page, "Accept edits").waitFor();
    await send(page, "Go on");
    await expect.poll(() => replies(page)).toEqual(["A first reply.", "A first reply."]);
    await page.reload();
    await mode(page, "Accept edits").waitFor();
    await expect.poll(() => replies(page)).toEqual(["A first reply.", "A first reply."]);
    expect(await page.locator(".user-turn").count()).toBe(2);
  } finally {
    await page.close();
  }
});

test("a Copilot chat at its monthly limit says so and goes on with Claude Code", async () => {
  const page = await start([{ send: LIMIT }]);
  try {
    await send(page, "Sum up the plan");
    const card = page.locator(".error-card");
    await card.filter({ hasText: "GitHub Copilot" }).waitFor();
    expect(await card.textContent()).not.toContain("raw words of the program");
    await expectFits(page, ".error-card");
    await button(page, "Continue with Claude Code").click();
    await page.getByRole("button", { name: "Agent: Claude Code" }).waitFor();
    await button(page, "Send").click();
    await expect.poll(() => page.locator(".reply .md").count()).toBeGreaterThan(0);
    const sent = await page.locator(".user-turn").allTextContents();
    expect(sent).toEqual(["Sum up the plan", "Continue where this chat stopped."]);
  } finally {
    await page.close();
  }
});
