import type { Browser } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar, newSharedThread, threadTab } from "../../sidebar-navigation";

/** A Bot-thread message row as a thread save sends it. */
type SavedRow = { member_key: string | null; session_id: string };

let server: Server | undefined;
let browser: Browser | undefined;
function running(): Server {
  if (!server) throw new Error("Server did not start");
  return server;
}
beforeAll(async () => {
  server = await startServer({ bots: true, fixture: "tests/fixtures/claude/text-two-turns.jsonl" });
  browser = await launchEdge();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

test("Bots search keeps its size beside Chief, and Kanban has status lanes", async () => {
  if (!browser) throw new Error("Browser did not launch");
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(appUrl(running().port));
    const rail = page.getByRole("navigation", { name: "Navigation and sessions" });
    await navigateSidebar(page, "Bots");
    const search = page.getByRole("searchbox", { name: "Find a Bot" });
    await page.getByText("Not started", { exact: true }).first().waitFor();
    const before = await search.boundingBox();
    await page.getByRole("button", { name: "Chief", exact: true }).click();
    await page.getByRole("region", { name: "Selected Bot" }).waitFor();
    const after = await search.boundingBox();
    expect(before?.height).toBe(40);
    expect(after).toEqual(before);
    const tops = await page
      .locator(".bots-body")
      .evaluate((node) => [...node.children].map((child) => child.getBoundingClientRect().top));
    expect(tops[0]).toBe(tops[1]);
    expect(await rail.getByRole("button", { name: "Agents", exact: true }).count()).toBe(0);
    await page.getByRole("button", { name: "Verifier", exact: true }).click();
    await page.getByRole("button", { name: "Open conversation", exact: true }).waitFor();
    await page.getByRole("button", { name: "Bot settings", exact: true }).click();
    await page.getByRole("heading", { name: "Bot settings", exact: true }).waitFor();
    await rail.getByRole("button", { name: /^Kanban(?:,|$)/ }).click();
    await page.getByRole("heading", { name: "To do (0)" }).waitFor();
    const laneBoxes = () =>
      page.locator(".kanban-lane").evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { x: box.x, top: box.top, width: box.width };
        }),
      );
    const lanes = await laneBoxes();
    expect(lanes).toHaveLength(5);
    expect(new Set(lanes.map((lane) => lane.top)).size).toBe(1);
    expect(
      lanes.every((lane, i) => lane.width >= 200 && (!i || lane.x > (lanes[i - 1]?.x ?? 0))),
    ).toBe(true);
    expect(
      await page.locator(".kanban-lanes").evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    for (const width of [900, 620]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    expect(new Set((await laneBoxes()).map((lane) => lane.x)).size).toBe(1);
  } finally {
    await page.close();
  }
});

test("a standalone thread starts a core Bot without settings and shows the real reply", async () => {
  if (!browser) throw new Error("Browser did not launch");
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const submittedSessions: string[] = [];
  // The message rows of each thread save (PUT /api/v2/bot-threads/<vault>/<thread>).
  const savedRows: SavedRow[][] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v2/commands"))
      submittedSessions.push((request.postDataJSON() as { session_id: string }).session_id);
    if (request.method() === "PUT" && request.url().includes("/api/v2/bot-threads/"))
      savedRows.push(
        (request.postDataJSON() as { state: { messages: SavedRow[] } }).state.messages,
      );
  });
  try {
    await page.goto(appUrl(running().port));
    const rail = page.getByRole("navigation", { name: "Navigation and sessions" });
    // The thread is made from the Bots section's + menu with the default members, Chief and
    // Verifier, and opens as a tab; Research joins from the Participants block of the right sidebar.
    await newSharedThread(page);
    const tab = threadTab(page);
    await tab.waitFor();
    const participants = page.locator(".thread-participants");
    const include = (name: string) =>
      participants.getByRole("checkbox", { name: `Include ${name}`, exact: true });
    // The Bots section's row for the thread: its accessible name is its content (state word,
    // title, "· thread", age), so it is found by class and by the title the first message gave it.
    const threadRow = rail
      .locator(".rail-thread-open")
      .filter({ has: page.locator(".rail-thread-title", { hasText: "Review this example." }) });
    const messageBox = page
      .locator(".bot-thread-pane")
      .getByRole("textbox", { name: "Message the thread", exact: true });
    const log = page.locator(".bot-thread-pane .bot-thread-log");
    await include("Chief").waitFor();
    await include("Research").check();
    await messageBox.fill("Review this example.");
    await page.getByRole("button", { name: "Send to team", exact: true }).click();
    // Neither of the fixture's two turns ends with a VIKI_RESULT line: Chief's first reply gets
    // the relay's one repair in the same chat, and its second reply pauses the thread.
    await page
      .locator(".bot-thread-pane")
      .getByText(
        "Paused: the Bot ended its turn twice without a result. Read its reply, then send a message to go on.",
        { exact: true },
      )
      .waitFor();
    await expect.poll(() => log.locator(".reply-name").first().textContent()).toBe("Chief");
    expect(await log.locator(".reply").count()).toBe(2);
    expect(submittedSessions).toHaveLength(2);
    expect(new Set(submittedSessions).size).toBe(1);
    expect(await include("Chief").isChecked()).toBe(true);
    expect(await include("Research").isChecked()).toBe(true);
    await include("Research").uncheck();
    expect(await include("Research").isChecked()).toBe(false);
    await messageBox.fill("Keep this unsent message.");
    // Leave the chat for the Bots page, then come back through the thread's row in the Bots
    // section: the tab, its draft and its log are still there.
    await navigateSidebar(page, "Bots");
    await threadRow.click();
    await messageBox.waitFor();
    expect(await messageBox.inputValue()).toBe("Keep this unsent message.");
    expect(await log.locator(".reply").count()).toBe(2);
    // The thread's last save holds one more row than the log shows: the repair, as Chief's
    // continuation in the same chat. (Read from the request: after a reload, Playwright found no
    // body for the thread list's GET response.)
    await expect
      .poll(() => savedRows.at(-1)?.map((row) => row.member_key))
      .toEqual([null, "chief", "chief"]);
    expect(new Set(savedRows.at(-1)?.map((row) => row.session_id))).toEqual(
      new Set(submittedSessions),
    );
    await page.reload();
    // The tab comes back from the saved layout; clicking it puts it in front whichever way the
    // restore left the focus.
    await tab.waitFor();
    await tab.click();
    await page
      .getByText(
        "Some source messages are unavailable. Reload saved threads to try again, or open the individual Bot chat to review its history.",
        { exact: true },
      )
      .waitFor();
    // The fake CLI keeps no transcript, so the restored continuation has no turn to show and
    // renders nothing: the log still holds the request and Chief's row.
    expect(await log.locator(":scope > li").count()).toBe(2);
    expect(await page.locator(".bot-thread-user-text").textContent()).toBe("Review this example.");
    expect(await page.getByRole("button", { name: "Send to team", exact: true }).isDisabled()).toBe(
      true,
    );
    await include("Research").waitFor();
    expect(await include("Research").isChecked()).toBe(false);
    expect(await messageBox.inputValue()).toBe("");
    expect(await page.getByRole("button", { name: "Stop thread", exact: true }).count()).toBe(0);
    // Remove thread… is in the tab's own menu. The tab and the Bots section's row go with it.
    await page
      .locator(".session-tab")
      .filter({ has: tab })
      .getByRole("button", { name: /^Tab actions: / })
      .click();
    await page.getByRole("menuitem", { name: "Remove thread…", exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: "Remove “Review this example.”?" });
    await dialog.getByRole("button", { name: "Remove thread", exact: true }).click();
    await tab.waitFor({ state: "detached" });
    await threadRow.waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
});
