/** Exercise the real account, session and permission controls against scripted stdio. */
// @ts-expect-error The harness's node.d.ts covers only server.ts.
import { mkdirSync, writeFileSync } from "node:fs";
// @ts-expect-error The harness's node.d.ts covers only server.ts.
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { blankProfileDocument } from "../../../src/clients/profiles/profileApi";
import { appUrl, launchEdge, openApp, send, TEST_TOKEN } from "../../harness";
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

test("a Codex Bot starts with Full access and keeps its chat permission on reload", async () => {
  const profile = blankProfileDocument();
  profile.identity.name = "Linden";
  profile.instructions = "Summarize findings.";
  const profileId = crypto.randomUUID();
  const saved = await fetch(`${server.origin}/api/v2/profiles`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TEST_TOKEN}`,
      origin: server.origin,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      profile_id: profileId,
      command_id: crypto.randomUUID(),
      document: profile,
    }),
  });
  expect(saved.ok).toBe(true);
  const page = await openApp(browser, { url: appUrl(server.port) });
  try {
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "New Bot", exact: true }).click();
    const create = page.getByRole("region", { name: "New Bot", exact: true });
    await create.getByRole("combobox", { name: "Profile", exact: true }).selectOption(profileId);
    await create.getByRole("button", { name: "Create Bot", exact: true }).click();
    await page.getByRole("heading", { name: "Linden", exact: true }).waitFor();
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.locator("#settings-tab-bots").click();
    const agent = page.getByRole("combobox", { name: "Agent for Linden" });
    await agent.selectOption("codex");
    await expect.poll(() => agent.inputValue()).toBe("codex");
    await page
      .locator("section.rail-bots")
      .getByRole("button", { name: "Open Linden", exact: true })
      .click();
    const mode = (name: string) => page.getByRole("button", { name: `Mode: ${name}. Change mode` });
    const change = async (from: string, to: string) => {
      await mode(from).click();
      await page.getByRole("menu").getByText(to, { exact: true }).click();
      await mode(to).waitFor();
    };
    const reply = (text: string) => page.locator(".reply .md").filter({ hasText: text });
    await page.locator(".bot-mode").filter({ hasText: "Codex" }).waitFor();
    await mode("Full access").waitFor();
    await send(page, "Read this folder");
    await reply("Codex used full_access.").waitFor();
    expect(await page.locator('.model-chip[aria-haspopup="menu"]').count()).toBe(0);
    expect(await page.getByRole("button", { name: "MCP servers", exact: true }).count()).toBe(0);
    await change("Full access", "Ask for approval");
    await page.reload();
    await page.locator(".bot-mode").waitFor();
    await mode("Ask for approval").waitFor();
    await reply("Codex used full_access.").waitFor();
    await send(page, "Continue");
    await reply("Codex used ask.").waitFor();
    await change("Ask for approval", "Approve for me");
    await send(page, "Continue again");
    await reply("Codex used auto_review.").waitFor();
  } finally {
    await page.close();
  }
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

test("slash lists the selected agent's skills before sending and in an active chat", async () => {
  const skill = join(server.scratch, "workspaces", "vault", ".claude", "skills", "scope-review");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: scope-review\n---\n", "utf-8");
  const page = await openApp(browser, { url: appUrl(server.port) });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const items = page.locator(".composer-wrap .menu .mi-name");
  try {
    await page.getByRole("button", { name: "New session", exact: true }).click();
    await message.fill("/");
    await items.filter({ hasText: "/scope-review" }).click();
    expect(await message.inputValue()).toBe("/scope-review ");
    await page.getByRole("button", { name: "Agent: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    await message.fill("/");
    await items.filter({ hasText: "/plan-review" }).waitFor();
    expect(await items.count()).toBe(33);
    await message.press("ArrowUp");
    const last = page.locator(".composer-wrap .menu .mi.on").filter({ hasText: "/plan-review" });
    await last.waitFor();
    expect(
      await last.evaluate((row) => {
        const menu = row.closest(".menu")?.getBoundingClientRect();
        const item = row.getBoundingClientRect();
        return menu && item.top >= menu.top && item.bottom <= menu.bottom;
      }),
    ).toBe(true);
    await message.press("Enter");
    expect(await message.inputValue()).toBe("/plan-review ");
    expect(await page.locator(".user-turn").count()).toBe(0);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page
      .locator(".reply .md")
      .filter({ hasText: "Received the plan review mention." })
      .waitFor();
    await expect.poll(() => message.inputValue()).toBe("");
    expect(await page.locator(".user-turn").innerText()).toContain("/plan-review");
    await message.fill("/plan");
    await items.filter({ hasText: "/plan-review" }).click();
    expect(await message.inputValue()).toBe("/plan-review ");
    expect(await page.locator(".user-turn").count()).toBe(1);

    await navigateSidebar(page, "Capabilities");
    const hub = page.getByRole("region", { name: "Capabilities", exact: true });
    await hub.getByRole("button", { name: "Running chat skills" }).click();
    const chat = hub.getByRole("combobox", { name: "Running chat" });
    await chat
      .locator("option")
      .filter({ hasText: "Codex" })
      .first()
      .waitFor({ state: "attached" });
    await chat.selectOption({ index: 1 });
    await hub.getByRole("searchbox", { name: "Search skills" }).fill("/plan");
    await hub.getByRole("article", { name: "/plan-review" }).waitFor();
    const selected = await chat.inputValue();
    for (const name of ["Tools", "Plugins", "Skills"]) {
      await hub.getByRole("tab", { name, exact: true }).click();
      expect(await chat.inputValue()).toBe(selected);
    }
    await page.setViewportSize({ width: 375, height: 720 });
    await hub.getByRole("searchbox", { name: "Search skills" }).fill("/plan");
    await hub.getByRole("article", { name: "/plan-review" }).waitFor();
    expect(await hub.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await navigateSidebar(page, "Chat");
    expect(await message.inputValue()).toBe("/plan-review ");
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

test("Codex saves its own default and keeps the chat permission on reopen", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  const mode = (name: string) => page.getByRole("button", { name: `Mode: ${name}. Change mode` });
  async function changeMode(from: string, to: string) {
    await mode(from).click();
    await page.getByRole("menu").getByText(to, { exact: true }).click();
    await mode(to).waitFor();
  }
  async function reply(index: number, message: string) {
    await page.locator(".reply .md").nth(index).filter({ hasText: message }).waitFor();
    await page.locator(".composer-stop").waitFor({ state: "hidden" });
  }

  await page.getByRole("button", { name: "Agent: Claude Code" }).click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await mode("Full access").waitFor();
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.locator('[data-page="chat"]').click();
  const setting = page.locator('[data-setting-key="chat.codex_mode"]');
  await setting.locator("select").selectOption("auto_review");
  await setting.getByRole("status").filter({ hasText: "Saved" }).waitFor();
  const back = page.getByRole("button", { name: "Back", exact: true });
  await back.click();
  await page.locator('[data-page="general"][aria-selected="true"]').waitFor();
  await back.click();
  await mode("Approve for me").waitFor();
  await page.reload();
  await mode("Manual").waitFor();
  await page.getByRole("button", { name: "Agent: Claude Code" }).click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  await mode("Approve for me").waitFor();
  await send(page, "Check the default");
  await reply(0, "Codex used auto_review.");
  await changeMode("Approve for me", "Ask for approval");
  await send(page, "Check the override");
  await reply(1, "Codex used ask.");
  await page.locator(".session-tab-close").click();
  await page.getByText("New conversation", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^Agenda edits/ }).click();
  await reply(1, "Codex used ask.");
  await changeMode("Ask for approval", "Full access");
  await send(page, "Check the reopened chat");
  await reply(2, "Codex used full_access.");
  await page.close();
});

test("an unsent mode change keeps the draft editable and applies before the first send", async () => {
  const page = await openApp(browser, { url: appUrl(server.port) });
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  const choose = async (from: string, to: string) => {
    await page.getByRole("button", { name: `Agent: ${from}` }).click();
    await page.getByRole("menuitemradio", { name: to, exact: true }).click();
  };
  await choose("Claude Code", "Codex");
  await draft.fill("Check the draft");
  await page.getByRole("button", { name: "Mode: Full access. Change mode" }).click();
  await page.getByRole("menu").getByText("Ask for approval", { exact: true }).click();
  await page.getByRole("button", { name: "Mode: Ask for approval. Change mode" }).waitFor();
  await choose("Codex", "Claude Code");
  expect(await draft.inputValue()).toBe("Check the draft");
  await page.getByRole("button", { name: "Mode: Manual. Change mode" }).waitFor();
  await choose("Claude Code", "Codex");
  await page.getByRole("button", { name: "Mode: Ask for approval. Change mode" }).waitFor();
  expect(await page.locator(".user-turn").count()).toBe(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.locator(".reply .md").filter({ hasText: "Codex used ask." }).waitFor();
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
  async function checkAgents() {
    const cards = page.locator(".provider-pair > .settings-card");
    await cards.nth(1).waitFor();
    for (const [index, label, file] of [
      [0, "Claude Code", "claude"],
      [1, "Codex", "codex"],
    ] as const) {
      const card = cards.nth(index);
      const logo = card.getByRole("heading", { name: label, exact: true }).locator("img");
      await logo.waitFor();
      expect(await logo.getAttribute("src")).toBe(`/logos/agents/${file}.svg`);
      await logo.evaluate((image: HTMLImageElement) => image.decode());
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  }
  try {
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    await checkAgents();
    await change("Default chat agent", "codex");
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await expect.poll(() => select("Default chat agent").inputValue()).toBe("codex");
    await checkAgents();
    await page.setViewportSize({ width: 440, height: 760 });
    await checkAgents();
    await page.setViewportSize({ width: 1440, height: 900 });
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
