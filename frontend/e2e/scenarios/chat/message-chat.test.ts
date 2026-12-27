/**
 * A Claude Code chat sends a Codex chat a message: the card with the whole text, one click, the
 * line in the chat that sent it and the message in the one that got it. Both agents are scripted;
 * the tool, the list it finds the chat in and the send are the real ones.
 *
 * Set `VIKI_MESSAGE_SHOTS` to a folder to keep a picture of each state.
 */
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { appUrl, launchEdge, openApp, send } from "../../harness";
import { type Server, startServer } from "../../server";
import { newSidebarSession } from "../../sidebar-navigation";

declare const process: { env: Record<string, string | undefined> };

const OTHER = "Agenda edits"; // the name the scripted Codex gives its chat
const MESSAGE = "Add the budget to the agenda for Friday.";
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

async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.VIKI_MESSAGE_SHOTS;
  if (folder) await page.screenshot({ path: `${folder}/${name}.png` });
}

const button = (within: Page | Locator, name: string | RegExp): Locator =>
  within.getByRole("button", { name });

/** A Codex chat with that title, then a Claude Code chat whose agent asks to write to it. */
async function asked(): Promise<Page> {
  server = await startServer({
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/message-chat.jsonl",
  });
  const page = await openApp(browser, { url: appUrl(server.port) });
  const agent = async (from: string, to: string) => {
    await button(page, `Agent: ${from}`).click();
    await page.getByRole("menuitemradio", { name: to, exact: true }).click();
  };
  await newSidebarSession(page);
  await agent("Claude Code", "Codex");
  await send(page, "Plan the agenda");
  await page
    .getByText(/^Codex used /)
    .first()
    .waitFor();
  await newSidebarSession(page);
  if (await button(page, "Agent: Codex").count()) await agent("Codex", "Claude Code");
  await send(page, "Tell the agenda chat to add the budget");
  await page.getByText(`May I send this to "${OTHER}"?`).first().waitFor();
  await page.locator("[data-settling]").waitFor({ state: "detached" });
  return page;
}

test("the card shows who gets it and the whole text, and one click sends it there", async () => {
  const page = await asked();
  await page.getByText(`To: ${OTHER} (Codex, idle)`).first().waitFor();
  await page.getByText(MESSAGE).first().waitFor();
  await page.getByText("Say here when it is in.").first().waitFor();
  await shot(page, "card");
  await button(page, "Allow once").click();

  const line = page.locator(".handback").filter({ hasText: `Message to “${OTHER}”` });
  await line.getByText("sent").waitFor();
  await page.getByText("The message is on its way or was refused.").first().waitFor();
  await shot(page, "sent");

  await button(line, `Open: ${OTHER}`).click();
  const got = page.locator(".turn-from-text").filter({ hasText: MESSAGE });
  await got.waitFor();
  await page
    .getByText(/^From Claude Code/)
    .first()
    .waitFor();
  expect(await page.getByText("VIKI message from another chat").count()).toBe(0);
  await shot(page, "arrived");

  await page.reload();
  await got.waitFor();
  await page
    .getByText(/^From Claude Code/)
    .first()
    .waitFor();
  expect(await page.getByText("VIKI message from another chat").count()).toBe(0);
  await shot(page, "after-reload");
});

test("Deny sends nothing, and the line says who said no", async () => {
  const page = await asked();
  await button(page, "Deny").click();
  const line = page.locator(".handback").filter({ hasText: `Message to “` });
  await line.getByText(/not sent\. You said no/).waitFor();
  expect(await button(line, /Open/).count()).toBe(0);
  await shot(page, "denied");
  await page.getByText(OTHER).first().click();
  await page
    .getByText(/^Codex used /)
    .first()
    .waitFor();
  expect(await page.getByText(MESSAGE).count()).toBe(0);
});
