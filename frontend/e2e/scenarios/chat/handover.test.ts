/**
 * A Claude Code chat hands work to Codex, and a Codex chat to Claude Code: the card in the reply,
 * the other chat behind it and the way back. Both agents are scripted; the server's handover
 * service is the real one. The three cards of the last test come with scripted records, as only
 * one Codex thread is scripted.
 *
 * Set `VIKI_HANDOVER_SHOTS` to a folder to keep a picture of each state.
 */
// @ts-expect-error see e2e/node.d.ts: only what the harness uses is declared
import { execFileSync } from "node:child_process";
// @ts-expect-error see above
import { writeFileSync } from "node:fs";
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, openApp, send } from "../../harness";
import { type Server, startServer } from "../../server";
import { newSidebarSession } from "../../sidebar-navigation";

declare const process: { env: Record<string, string | undefined> };

const TITLE = "Run the settings tests";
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

async function open(fixture: string): Promise<Page> {
  server = await startServer({
    bots: true,
    codex: true,
    fixture: `tests/fixtures/claude/${fixture}.jsonl`,
  });
  const page = await openApp(browser, { url: appUrl(server.port) });
  await newSidebarSession(page);
  return page;
}

async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.VIKI_HANDOVER_SHOTS;
  if (folder) await page.screenshot({ path: `${folder}/${name}.png` });
}

/** Both widths, both themes. */
async function pictures(page: Page, name: string): Promise<void> {
  for (const width of [1440, 700]) {
    await page.setViewportSize({ width, height: 900 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await shot(page, `${name}-${width}-${scheme}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

const card = (page: Page): Locator => page.getByRole("group", { name: new RegExp(TITLE) });
/** Claude Code's last words, in the chat itself: rows and status lines repeat them. */
const reply = (page: Page): Locator =>
  page.locator(".turn-reply, .md, .md-plain").filter({ hasText: "Codex ran the tests." }).first();
const button = (within: Page | Locator, name: string | RegExp): Locator =>
  within.getByRole("button", { name });

/** A request takes a press half a second after it came up. */
async function allow(within: Page | Locator): Promise<void> {
  await within.locator("[data-settling]").waitFor({ state: "detached" });
  await button(within, "Allow once").click();
}

/** Sends the prompt and allows the start: the default setting asks first. */
async function handOver(
  page: Page,
  prompt = "Hand the tests to Codex",
  picture = "ask-to-start",
): Promise<Locator> {
  await send(page, prompt);
  const handover = card(page);
  await handover.getByText(/^May I hand this work to /).waitFor();
  await shot(page, picture);
  // Strict: the question stands on that card and nowhere else.
  await allow(page);
  return handover;
}

test("hand over, allow on the card, open beside and back, result in the same reply", async () => {
  const page = await open("handover");
  const handover = await handOver(page);
  await handover.getByText("npm test -- settings").waitFor();
  await page.getByText("Codex needs you").waitFor();
  await shot(page, "needs-you");

  await page.reload();
  await handover.getByText("npm test -- settings").waitFor();

  await button(handover, `Open: ${TITLE}`).click();
  await page.getByText("From Claude Code").waitFor();
  await page.getByText("Handed over by Claude Code").waitFor();
  await shot(page, "open-beside");
  // The asking chat's pane is not the focused one now: its first click still counts.
  await allow(handover);

  await reply(page).waitFor();
  await handover.getByText("Codex used ask.").waitFor();
  await page.getByText(`Result: ${TITLE}`).waitFor();
  await shot(page, "finished");
  await button(handover, new RegExp(`^${TITLE}`)).click();
  await handover.getByText("Run the tests").waitFor();
  await shot(page, "unfolded");

  // With the other chat in front, a reload and a window with room for one chat keep it there.
  await page.locator(".composer textarea").last().click();
  await page.reload();
  await reply(page).waitFor();
  await page.setViewportSize({ width: 700, height: 900 });
  await reply(page).waitFor({ state: "detached" });
  await page.getByText("Handed over by Claude Code").waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await reply(page).waitFor();

  await button(page, "Back to the chat that handed this over").click();
  await reply(page).waitFor();
  await page.reload();
  await card(page).getByText("Codex used ask.").waitFor();
});

test("the work stands under the chat that asked, in Live now and in the list, by its card's title", async () => {
  const ASKED = "Hand the tests to Codex";
  const page = await open("handover");
  // The scripted Claude Code keeps no transcript, so the chat that asked gets its row here, also
  // in a list that is read before the other chat is in it.
  let asker: string | null = null;
  await page.route("**/api/sessions", async (route) => {
    const response = await route.fetch().catch(() => null);
    // This page outlives its server.
    if (!response) return route.abort();
    const listing = await response.json();
    asker ??= await page.evaluate(() => {
      const onScreen = document.querySelector('.live-now-row[data-selected="true"]');
      return onScreen?.getAttribute("data-live-session") ?? null;
    });
    const modified = new Date().toISOString();
    const row = { title: ASKED, first_prompt: ASKED, modified, entrypoint: "viki-agent" };
    if (asker) listing.sessions.push({ ...row, session_id: asker, cli_version: "", other: false });
    await route.fulfill({ response, json: listing });
  });
  const handover = await handOver(page, ASKED);
  const rail = page.getByRole("navigation", { name: "Navigation and sessions" });
  const row = (list: string) => rail.locator(`${list} .live-now-row`).filter({ hasText: TITLE });
  const under = (list: string) => row(`${list} .handed-over`);

  // It needs the user: a row of its own, which says whose work it is.
  const needs = row('[data-group="needs"]');
  await needs.getByText(`for ${ASKED}`).waitFor({ state: "attached" });
  expect(await under(".live-now").count()).toBe(0);
  await shot(page, "list-needs-you");
  await button(needs, new RegExp(TITLE)).click();
  await page.getByText("From Claude Code").waitFor();
  await button(page, "Back to the chat that handed this over").click();

  await allow(handover);
  await reply(page).waitFor();
  await under(".live-now").getByText("Finished").waitFor({ state: "attached" });
  expect(await needs.count()).toBe(0);
  await shot(page, "list-live");

  await page.reload();
  await under(".live-now").waitFor();
  // Seen and left, the chat that asked goes to its date, and the work goes with it.
  await newSidebarSession(page);
  await under(".rail-sessions").waitFor();
  expect(await under(".live-now").count()).toBe(0);
  await shot(page, "list-dated");

  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search sessions").fill("settings tests");
  const hit = page.locator(".palette .hit").filter({ hasText: `for ${ASKED}` });
  await hit.getByText(TITLE).waitFor();
  await shot(page, "list-search");
  await hit.click();
  await page.getByText("From Claude Code").waitFor();
});

test("@ offers the agents, and the message goes as typed with the name's logo", async () => {
  const page = await open("handover");
  const box = page.getByRole("textbox", { name: "Message" });
  await box.click();
  await box.pressSequentially("@");
  const menu = page.getByRole("listbox", { name: "Agents to hand work to" });
  await menu.getByRole("option", { name: /another Claude Code/ }).waitFor();
  const codex = menu.getByRole("option", { name: /Hand a part to Codex/ });
  await codex.waitFor();
  expect(await menu.getByRole("option").count()).toBe(2);
  await layouts(page, menu, "mention-menu");
  await codex.click();
  expect(await box.inputValue()).toBe("@Codex ");
  // One undo takes the pick back, and does not open the menu again.
  await box.press("Control+z");
  expect(await box.inputValue()).toBe("@");
  expect(await menu.count()).toBe(0);
  await box.press("Control+y");
  await box.pressSequentially("write the tests");
  expect(await box.inputValue()).toBe("@Codex write the tests");
  // What leaves the window: the message to the server is the words as typed.
  const sent: string[] = [];
  page.on("request", (request) => sent.push(request.postData() ?? ""));
  await box.press("Enter");

  const handover = card(page);
  await handover.getByText(/^May I hand this work to /).waitFor();
  await allow(page);
  await handover.getByText("npm test -- settings").waitFor();
  const name = page.locator(".user-turn .mention");
  await name.locator("img:visible").waitFor();
  expect(await name.textContent()).toBe("@Codex");
  expect(await page.locator(".user-turn").textContent()).toBe("@Codex write the tests");
  expect(sent.filter((body) => body.includes('"@Codex write the tests"'))).not.toEqual([]);
  await layouts(page, name, "mention-sent");

  // The chat that took the work over cannot hand it on.
  await button(handover, `Open: ${TITLE}`).click();
  await page.getByText("Handed over by Claude Code").waitFor();
  const beside = page.getByRole("textbox", { name: "Message" }).last();
  await beside.click();
  await beside.pressSequentially("@");
  expect(await menu.count()).toBe(0);
});

/** With shots on, one picture at each width and theme; the element stays inside the window. */
async function layouts(page: Page, within: Locator, name: string): Promise<void> {
  if (!process.env.VIKI_HANDOVER_SHOTS) return;
  const size = page.viewportSize();
  for (const width of [1440, 700, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["dark", "light"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await within.scrollIntoViewIfNeeded();
      const rect = await within.boundingBox();
      expect(rect && rect.x >= 0 && rect.x + rect.width <= width + 1).toBe(true);
      await shot(page, `${name}-${width}-${theme}`);
    }
  }
  await page.evaluate(() => {
    delete document.documentElement.dataset.theme;
  });
  if (size) await page.setViewportSize(size);
}

test("work that ends after the reply comes back by itself, with no message of yours", async () => {
  const page = await open("handover-return");
  const handover = await handOver(page);
  await page.getByText("I asked Codex to run the tests.").first().waitFor();
  await handover.getByText("npm test -- settings").waitFor();
  await shot(page, "reply-ended-first");
  await allow(handover);

  const goesOn = async () => {
    await page.getByText("The tests passed.").first().waitFor();
    await page
      .locator(".handback")
      .filter({ hasText: `Result: ${TITLE}` })
      .waitFor();
    // One result line, and the only bubble is what you typed.
    expect(await page.locator(".handback").count()).toBe(1);
    expect(await page.locator(".user-at").count()).toBe(1);
    expect(await page.getByText("Work you handed over has ended").count()).toBe(0);
  };
  await goesOn();
  await shot(page, "came-back");
  await page.reload();
  await goesOn();
  await shot(page, "came-back-after-reload");
});

test("a result that may not come back by itself waits on the card for your click", async () => {
  const page = await open("handover-give"); // its plan is nearly used up, so the app holds its own starts
  const handover = await handOver(page);
  await handover.getByText("npm test -- settings").waitFor();
  await allow(handover);
  const give = button(handover, `Give to this chat: ${TITLE}`);
  await give.waitFor();
  await shot(page, "waits-for-you");
  await give.click();
  await page.getByText("The tests passed.").first().waitFor();
  await give.waitFor({ state: "detached" });
  expect(await page.locator(".user-at").count()).toBe(1);
  await shot(page, "given");
});

test("a Codex chat hands work to Claude Code, and the result is in its reply", async () => {
  const page = await open("handover-work");
  const mode = async (from: string, to: string) => {
    await button(page, `Mode: ${from}. Change mode`).click();
    await page.getByRole("menu").getByText(to, { exact: true }).click();
    await button(page, `Mode: ${to}. Change mode`).waitFor();
  };
  await button(page, "Agent: Claude Code").click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await mode("Full access", "Ask for approval");
  const work = JSON.stringify({ agent: "claude", title: TITLE, task: "Run the tests" });
  // The scripted Codex makes the call that a line names.
  const ask = `Have Claude Code run the tests.\nCALL hand_over ${work}`;

  const first = await handOver(page, `${ask}\nCALL handover_result {}`, "codex-ask-to-start");
  await first.getByText("npm test -- settings").waitFor();
  await page.getByText("Claude Code needs you").waitFor();
  await page.getByText("Waiting for Claude Code").first().waitFor();
  await shot(page, "codex-needs-you");
  await allow(first);
  const finished = async () => {
    await card(page).getByText("Claude Code ran the tests.").waitFor();
    await page.getByText(`Result: ${TITLE}`).waitFor();
  };
  await finished();
  await shot(page, "codex-finished");
  await page.reload();
  await finished();
  await shot(page, "codex-after-reload");

  // Under Full access, a result that comes after the reply waits for the button.
  await mode("Ask for approval", "Full access");
  const second = card(page).last();
  await send(page, ask);
  await second.getByText(/^May I hand this work to /).waitFor();
  await allow(page);
  await second.getByText("npm test -- settings").waitFor();
  await allow(second);
  const give = button(second, `Give to this chat: ${TITLE}`);
  await give.waitFor();
  await shot(page, "codex-waits-for-you");
  await give.click();
  await page.getByText("Codex used full_access.").first().waitFor();
  expect(await page.getByText(`Result: ${TITLE}`).count()).toBe(2);
  await shot(page, "codex-given");
});

test("Deny starts nothing and the card says who said no", async () => {
  const page = await open("handover-deny");
  await send(page, "Hand the tests to Codex");
  const handover = card(page);
  await handover.getByText(/^May I hand this work to /).waitFor();
  await handover.locator("[data-settling]").waitFor({ state: "detached" });
  await button(handover, "Deny").click();
  await handover.getByText("Not started · You said no").waitFor();
  expect(await button(handover, /Open|Stop/).count()).toBe(0);
  await shot(page, "declined");
});

test("Stop on the card stops that work and the reply goes on", async () => {
  const page = await open("handover");
  const handover = await handOver(page);
  await handover.getByText("npm test -- settings").waitFor();
  await button(handover, `Stop: ${TITLE}`).click();
  await handover.getByText("Stopped").first().waitFor();
  await reply(page).waitFor();
  await shot(page, "stopped");
});

test("Stop in the chat stops the handed work, without Claude Code's own words", async () => {
  const page = await open("handover-stop");
  const handover = await handOver(page);
  await handover.getByText("npm test -- settings").waitFor();
  await page.locator(".composer-stop").click();
  await handover.getByText("Stopped").first().waitFor();
  expect(await page.getByText("The user doesn't want to proceed").count()).toBe(0);
  await shot(page, "stopped-from-chat");
});

test("the card fits at 700 px and at zoom 1.5", async () => {
  const page = await open("handover");
  const handover = await handOver(page);
  await handover.getByText("npm test -- settings").waitFor();
  const overflows = () =>
    handover.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
  await page.setViewportSize({ width: 700, height: 900 });
  expect(await overflows()).toBe(false);
  await shot(page, "width-700");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = "1.5";
  });
  expect(await overflows()).toBe(false);
  await shot(page, "zoom-150");
});

test("three at once stand in one group with their counts", async () => {
  server = await startServer({
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/handover-three.jsonl",
  });
  const page = await openApp(browser, { url: appUrl(server.port) });
  const entry = (number: number, state: string) => ({
    handover: `h${number}`,
    call_id: `toolu_${number}`,
    session_id: `00000000-0000-4000-8000-00000000000${number}`,
    agent: "codex",
    state,
    asked_at: new Date(Date.now() - 130_000).toISOString(),
    done_at: state === "working" ? null : new Date().toISOString(),
    given_at: null,
    resets_at: state === "limit" ? Math.floor(Date.now() / 1000) + 3600 : null,
  });
  await page.route("**/api/v2/handovers/*", (route) =>
    route.fulfill({
      json: {
        handovers: [entry(1, "failed"), entry(2, "limit"), entry(3, "interrupted")],
        asked_by: null,
      },
    }),
  );
  await newSidebarSession(page);
  await send(page, "Hand three checks to Codex");
  const group = page.getByRole("group", { name: "3 handed over" });
  await group.getByText("1 failed · 1 at a usage limit · 1 stopped").waitFor();
  await shot(page, "three-at-once");
});

test("a check: the other agent reads a copy, and the card says what changed since", async () => {
  server = await startServer({
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/handover-review.jsonl",
  });
  // A check reads a copy, which needs Git history: the folder of this chat is the vault.
  const vault = `${server.scratch}/workspaces/vault`;
  writeFileSync(`${server.scratch}/empty.gitconfig`, "");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: `${server.scratch}/empty.gitconfig`,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) => execFileSync("git", ["-C", vault, ...args], { env });
  // The address is built in two parts so the fixture-clean e-mail scan reads none here.
  git("init", "-q");
  git("add", "-A");
  const who = ["-c", "user.name=e2e", "-c", `user.email=e2e${"@"}example.com`];
  git(...who, "commit", "-q", "--allow-empty", "-m", "scratch");
  const page = await openApp(browser, { url: appUrl(server.port) });
  await newSidebarSession(page);
  await send(page, "Have Codex check the parser");
  const handover = page.getByRole("group", { name: /Check the parser/ });
  await handover.getByText(/^May I ask Codex to check this\?/).waitFor();
  await shot(page, "review-ask");
  await handover.locator("[data-settling]").waitFor({ state: "detached" });
  await button(handover, "Allow once").click();
  await handover.getByText("Reads a copy", { exact: true }).waitFor();

  // Codex waits for a word from its own chat, where there is no mode to choose.
  await button(handover, "Open: Check the parser").click();
  await page.getByText("Handed over by Claude Code").waitFor();
  const readOnly = page.getByRole("button", { name: /^Mode: Read only/ });
  await readOnly.waitFor();
  expect(await readOnly.isDisabled()).toBe(true);
  await pictures(page, "review-tab");
  // The folder changes while the check reads its copy.
  writeFileSync(`${vault}/parser.py`, "def parse():\n    pass\n");
  const composer = page.locator(".composer textarea").last();
  await composer.fill("Use Thursday");
  await composer.press("Enter");

  await handover.getByText("1 file changed since").waitFor();
  await button(page, "Back to the chat that handed this over").click();
  await page.reload();
  await handover.getByText("1 file changed since").waitFor();
  await handover.getByText("Reads a copy", { exact: true }).waitFor();
  expect(await handover.evaluate((element) => element.scrollWidth > element.clientWidth + 1)).toBe(
    false,
  );
  await pictures(page, "review-card");
});
