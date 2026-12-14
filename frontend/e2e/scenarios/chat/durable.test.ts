/** Real browser + Python storage/API + synthetic provider. No user data or native model. */
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { appUrl, launchEdge, openApp, send, TEST_TOKEN, waitForText } from "../../harness";
import { type Server, startServer } from "../../server";

let server: Server;
let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchEdge();
});
afterAll(async () => {
  await browser?.close();
});
// A fresh browser page can reopen the preceding test's live chat and its restored draft.
beforeEach(async () => {
  server = await startServer({ fixture: "tests/fixtures/claude/text-two-turns.jsonl" });
  return () => server.stop();
});

test("a saved draft survives reload without repopulating a new chat or sending text", async () => {
  if (!browser) throw new Error("missing browser");
  const page = await browser.newPage();
  await page.goto(appUrl(server.port));
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && response.url().includes("/api/v2/drafts/"),
  );
  await page.getByLabel("Message", { exact: true }).fill("Unsent note 🥚");
  const response = await saved;
  expect(response.status()).toBe(200);
  const draft = await response.json();
  expect(draft.text).toBe("Unsent note 🥚");
  expect(await page.locator(".draft-status").count()).toBe(0);
  await page.reload();
  expect(await page.getByLabel("Message", { exact: true }).inputValue()).toBe("");
  const stored = await page.request.get(`${server.origin}/api/v2/drafts/${draft.key}`, {
    headers: { authorization: `Bearer ${TEST_TOKEN}` },
  });
  expect(stored.status()).toBe(200);
  expect(await stored.json()).toMatchObject({ text: draft.text, revision: draft.revision });
  expect(await page.getByLabel(`Restore text from draft ${draft.key}`).count()).toBe(0);
  const commands = await page.request.get(`${server.origin}/api/v2/commands`, {
    headers: { authorization: `Bearer ${TEST_TOKEN}` },
  });
  expect((await commands.json()).commands).toHaveLength(0);
  await page.close();
});

test("submission saves its exact revision and survives reload without another POST", async () => {
  if (!browser) throw new Error("missing browser");
  const page = await browser.newPage();
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v2/commands"))
      posts.push(request.postData() ?? "");
  });
  await page.goto(appUrl(server.port));
  const accepted = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().endsWith("/api/v2/commands"),
  );
  await page.getByLabel("Message", { exact: true }).fill("durable synthetic prompt");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  const response = await accepted;
  expect(response.status()).toBe(202);
  const receipt = await response.json();
  expect(receipt.state).toBe("accepted");
  expect(receipt.draft_revision).toBeGreaterThan(0);
  await page.waitForFunction(
    () => document.querySelector<HTMLTextAreaElement>("textarea")?.value === "",
  );
  const submission = await page.request.get(
    `${server.origin}/api/v2/commands/${receipt.command_id}/submission`,
    { headers: { authorization: `Bearer ${TEST_TOKEN}` } },
  );
  expect((await submission.json()).text).toBe("durable synthetic prompt");
  await page.reload();
  await page.getByRole("button", { name: /^(Send history|Find, select and export)/ }).click();
  await page
    .locator("summary")
    .filter({ hasText: /^Send history$/ })
    .click();
  await page.getByLabel(`Restore text from send ${receipt.command_id}`, { exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLTextAreaElement>("textarea")?.value === "durable synthetic prompt",
  );
  expect(posts).toHaveLength(1);
  await page.close();
});

test("closing the only tab sends the next message to a different session", async () => {
  if (!browser) throw new Error("missing browser");
  const page = await openApp(browser, { url: appUrl(server.port) });
  await page.getByText("New conversation", { exact: true }).waitFor();
  async function firstTurn() {
    const accepted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && response.url().endsWith("/api/v2/commands"),
    );
    await send(page, "prime directive 1?");
    const receipt = await (await accepted).json();
    expect(receipt.state).toBe("accepted");
    expect(receipt.session_id).toBeTruthy();
    return receipt.session_id;
  }
  const first = await firstTurn();
  await waitForText(page, ".reply", "Never edit or overwrite anything in");
  await page.locator(".composer-stop").waitFor({ state: "hidden" });
  await page.locator(".session-tab-close").click();
  await page.getByText("New conversation", { exact: true }).waitFor();
  expect(await firstTurn()).not.toEqual(first);
  await waitForText(page, ".reply", "Never edit or overwrite anything in");
  await page.close();
});
