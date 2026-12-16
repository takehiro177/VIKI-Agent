/** Exercise the real account, session, approval and publication routes against scripted stdio. */
// @ts-expect-error The harness's node.d.ts covers only server.ts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error The harness's node.d.ts covers only server.ts.
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { appUrl, launchEdge, openApp, send } from "../../harness";
import { type Server, startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

let browser: Browser;
let server: Server;

beforeAll(async () => {
  browser = await launchEdge();
});
afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  server = await startServer({
    bots: true,
    codex: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
});
afterEach(async () => {
  await server?.stop();
});

test("New session keeps unsent tabs and sends the first turn with the chosen model and effort", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const start = page.getByRole("button", { name: "New session", exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const chip = page.locator('.model-chip[aria-haspopup="menu"]');
  const pick = async (label: string) => {
    await chip.click();
    await page.getByRole("menu").getByText(label, { exact: true }).click();
  };
  try {
    await start.click();
    await message.fill("Keep this Claude draft");
    await pick("sonnet");
    await pick("max");
    await start.click();
    expect(await message.inputValue()).toBe("");
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    await chip.filter({ hasText: "low" }).waitFor();
    await pick("gpt-x");
    await pick("high");
    await message.fill("Check my first message");
    const mcp = page.getByRole("button", { name: "MCP servers", exact: true });
    await mcp.click();
    const dialog = page.getByRole("dialog", { name: "MCP servers" });
    await dialog.getByText(/Send a message to start Codex/).waitFor();
    expect(await dialog.getByRole("button", { name: "Refresh" }).isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await message.inputValue()).toBe("Check my first message");
    await page.keyboard.press("Alt+n");
    await tab("Draft 3").waitFor();
    expect(await message.inputValue()).toBe("");
    await tab("Draft 2").click();
    expect(await message.inputValue()).toBe("Check my first message");
    await chip.filter({ hasText: "gpt-x · high" }).waitFor();
    expect(await page.locator(".user-turn").count()).toBe(0);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page
      .locator(".reply .md")
      .filter({ hasText: "First turn used gpt-x at high effort." })
      .waitFor();
    await tab("Draft 1").click();
    expect(await message.inputValue()).toBe("Keep this Claude draft");
    await chip.filter({ hasText: "sonnet · max" }).waitFor();
    expect(await page.locator(".session-tab-select").count()).toBe(3);
    const saved = page.waitForResponse(
      (response) => response.url().endsWith("/prefs") && response.request().method() === "PATCH",
    );
    await page.getByRole("button", { name: "Send", exact: true }).click();
    expect(await (await saved).json()).toMatchObject({ model: "sonnet", effort: "max" });
    await page.locator(".reply").filter({ hasText: "Never edit or overwrite" }).waitFor();
    await tab("Draft 3").click();
    expect(await message.inputValue()).toBe("");
  } finally {
    await page.close();
  }
});

test("Codex adds a skill from the current vault by path without sending it", async () => {
  const skill = join(server.scratch, "workspaces", "vault", ".claude", "skills", "scope-review");
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: scope-review\ndescription: Review adjacent actions\n---\n\nFixture instructions.\n",
    "utf-8",
  );
  const page = await openApp(browser, { url: appUrl(server.port) });
  try {
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Check the release.");
    await page.getByRole("tab", { name: "Connectors" }).click();
    await page.getByText("Vault skills by path", { exact: true }).click();
    await page.getByRole("button", { name: "Use scope-review by path" }).click();
    expect((await message.inputValue()).trim()).toBe(
      "Check the release. Use the skill at .claude/skills/scope-review/SKILL.md for this task.",
    );
    expect(await message.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await page.locator(".user-turn").count()).toBe(0);
  } finally {
    await page.close();
  }
});

test("Codex vault edits respect Auto, Manual and Plan across a reopened chat", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  const path = join(server.scratch, "workspaces", "vault", "notes", "agenda.md");
  const check = (day: string) =>
    expect(readFileSync(path, "utf-8")).toBe(`# Agenda\n\nMeet on ${day}.\n`);
  const mode = (name: string) => page.getByRole("button", { name: `Mode: ${name}. Change mode` });
  async function changeMode(from: string, to: string) {
    await mode(from).click();
    await page.getByRole("menu").getByText(to, { exact: true }).click();
    await mode(to).waitFor();
  }
  const saved = "Saved notes/agenda.md in the vault.";
  async function reply(index: number, message: string) {
    await page.locator(".reply .md").nth(index).filter({ hasText: message }).waitFor();
    await page.locator(".composer-stop").waitFor({ state: "hidden" });
  }

  await page.getByRole("button", { name: "Agent: Claude Code" }).click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await mode("Manual").waitFor();
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.locator('[data-page="chat"]').click();
  const setting = page.locator('[data-setting-key="chat.default_mode"]');
  await setting.locator("select").selectOption("auto");
  await setting.getByRole("status").filter({ hasText: "Saved" }).waitFor();
  const back = page.getByRole("button", { name: "Back", exact: true });
  await back.click();
  await page.locator('[data-page="general"][aria-selected="true"]').waitFor();
  await back.click();
  await mode("Auto").waitFor();
  await page.reload();
  await mode("Auto").waitFor();
  await page.getByRole("button", { name: "Agent: Claude Code" }).click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await mode("Auto").waitFor();
  expect(existsSync(path)).toBe(false);
  await send(page, "Create the agenda");
  await reply(0, saved);
  check("Monday");
  await send(page, "Move to Tuesday");
  await reply(1, saved);
  check("Tuesday");

  await changeMode("Auto", "Manual");
  for (const [day, decision] of [
    ["Wednesday", "Deny"],
    ["Thursday", "Allow once"],
  ] as const) {
    await send(page, `Move to ${day}`);
    const card = page.locator(".card").filter({ hasText: "notes/agenda.md" });
    const preview = card.getByRole("region", { name: "Note changes" });
    await preview.getByText("Tuesday", { exact: true }).waitFor();
    await preview.getByText(day, { exact: true }).waitFor();
    check("Tuesday");
    await card.getByRole("button", { name: decision, exact: true }).click();
    if (decision === "Deny") {
      await reply(2, "The user declined this vault edit.");
      check("Tuesday");
    } else {
      await reply(3, saved);
      check("Thursday");
    }
  }

  await changeMode("Manual", "Plan");
  await send(page, "Move to Friday");
  await reply(4, "No vault tool available.");
  check("Thursday");
  await page.locator(".session-tab-close").click();
  await page.getByText("New conversation", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^Agenda edits/ }).click();
  await reply(4, "No vault tool available.");
  await changeMode("Plan", "Accept edits");
  await send(page, "Move to Friday");
  await reply(5, saved);
  check("Friday");
  await page.close();
});

test("an unsent mode change keeps the draft editable and applies before the first send", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  const choose = async (from: string, to: string) => {
    await page.getByRole("button", { name: `Agent: ${from}` }).click();
    await page.getByRole("menuitemradio", { name: to, exact: true }).click();
  };
  const plan = async () => {
    await page.getByRole("button", { name: "Mode: Manual. Change mode" }).click();
    await page.getByRole("menu").getByText("Plan", { exact: true }).click();
    await page.getByRole("button", { name: "Mode: Plan. Change mode" }).waitFor();
  };
  await choose("Claude Code", "Codex");
  await draft.fill("Create the agenda");
  await plan();
  await choose("Codex", "Claude Code");
  expect(await draft.inputValue()).toBe("Create the agenda");
  await page.getByRole("button", { name: "Mode: Plan. Change mode" }).waitFor();
  await choose("Claude Code", "Codex");
  await page.getByRole("button", { name: "Mode: Plan. Change mode" }).waitFor();
  expect(await page.locator(".user-turn").count()).toBe(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.locator(".reply .md").filter({ hasText: "No vault tool available." }).waitFor();
  expect(existsSync(join(server.scratch, "workspaces", "vault", "notes", "agenda.md"))).toBe(false);
  await page.close();
});

test("a running Codex turn accepts a follow-up and another can be stopped", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  await page.getByRole("button", { name: "Agent: Claude Code" }).click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await send(page, "Wait for a follow-up");
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await stop.waitFor();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await expect.poll(() => draft.inputValue()).toBe("");
  await draft.fill("Use Thursday");
  // The reply can beat the HTTP receipt. Deliver the real command, then hold the
  // receipt until the reply has rendered. Only the subsequent draft save may clear it.
  const receipt = Promise.withResolvers<void>();
  await page.route(
    "**/api/v2/commands",
    async (route) => {
      const response = await route.fetch();
      await receipt.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await page.getByRole("button", { name: "Steer" }).click();
    await page
      .locator(".reply .md")
      .filter({ hasText: "Follow-up accepted for Thursday." })
      .waitFor();
    expect(await draft.inputValue()).toBe("Use Thursday");
  } finally {
    receipt.resolve();
  }
  await expect.poll(() => draft.inputValue()).toBe("");
  await send(page, "Wait for a follow-up");
  await stop.click();
  await stop.waitFor({ state: "hidden" });
  expect(await page.locator(".user-turn").count()).toBe(3);
  await page.close();
});

test("both continuations send the next message with the earlier exchange", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  await send(page, "First question");
  await page.locator(".reply").filter({ hasText: "Never edit or overwrite" }).waitFor();
  await page.locator(".composer-stop").waitFor({ state: "hidden" });
  for (const [from, to, message, reply] of [
    ["Claude Code", "Codex", "Continue the review", "I have the earlier exchange."],
    ["Codex", "Claude Code", "Finish the review", "Never edit or overwrite"],
  ] as const) {
    await page.getByRole("button", { name: `Agent: ${from}` }).click();
    await page.getByRole("menuitem", { name: new RegExp(`Continue with ${to}`) }).click();
    const picker = page.locator('.model-chip[aria-haspopup="menu"]');
    if (to === "Codex") await picker.filter({ hasText: "low" }).waitFor();
    await picker.click();
    const effort = to === "Codex" ? "high" : "max";
    await page.getByRole("menu").getByText(effort, { exact: true }).click();
    await picker.filter({ hasText: effort }).waitFor();
    const preferenceSave =
      to === "Claude Code"
        ? page.waitForResponse(
            (response) =>
              response.url().endsWith("/prefs") && response.request().method() === "PATCH",
          )
        : null;
    await send(page, message);
    if (preferenceSave) expect(await (await preferenceSave).json()).toMatchObject({ effort });
    await page.locator(".earlier-user").filter({ hasText: "First question" }).waitFor();
    if (from === "Codex") {
      const latest = page.locator(".earlier-pair").filter({ hasText: "Continue the review" });
      expect(await latest.locator(".earlier-answer").innerText()).toContain(
        "I have the earlier exchange.",
      );
    }
    await page.locator(".reply .md").filter({ hasText: reply }).waitFor();
    await page.locator(".composer-stop").waitFor({ state: "hidden" });
    expect(await page.locator(".user-turn").count()).toBe(1);
    expect(await page.locator(".user-turn").innerText()).toContain(message);
  }
  await page.close();
});

test("Providers and Chat share a Codex default that survives reload and reaches the first turn", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  const select = (name: string) => page.getByRole("combobox", { name, exact: true });
  const change = async (name: string, value: string) => {
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v2/settings") &&
        response.request().method() === "PATCH" &&
        response.request().postData()?.includes(value) === true,
    );
    await select(name).selectOption(value);
    expect((await saved).status()).toBe(200);
  };
  try {
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    await change("Default chat agent", "codex");
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await expect.poll(() => select("Default chat agent").inputValue()).toBe("codex");
    await change("Codex model", "gpt-x");
    await change("Codex effort", "high");
    await page.reload();
    await page.waitForSelector('[data-app-ready="true"]');
    await navigateSidebar(page, "Chat");
    await page.getByRole("button", { name: "New session", exact: true }).click();
    await page.getByRole("button", { name: "Agent: Codex" }).waitFor();
    await send(page, "Check my first message");
    await page
      .locator(".reply .md")
      .filter({ hasText: "First turn used gpt-x at high effort." })
      .waitFor();
  } finally {
    await page.close();
  }
});
