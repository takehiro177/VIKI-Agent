/** Local route fixtures exercise the real sidebar without reading a code folder. */
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import type {
  Capabilities,
  SettingsView,
  WorkspaceJson,
  WorkspacesListing,
} from "../../../src/clients/app/shellApi";
import type {
  CodeChanges,
  CodeDiff,
  CodeFile,
  CodeSaveBody,
  CodeTree,
} from "../../../src/clients/code/codeApi";
import { appUrl, launchEdge, TEST_TOKEN } from "../../harness";
import { type Server, startServer } from "../../server";
import { newSidebarSession, sidebarNavigation } from "../../sidebar-navigation";

const ACTIVE = "55555555-5555-4555-8555-555555555555";
const REF = "src/a b.ts";
const NEXT_REF = "src/a-long-file-name-that-stays-readable-in-the-narrow-code-sidebar.ts";
const DRAFT = "Keep this draft exactly.";
const AT = "2026-01-01T00:00:00Z";
let server: Server | undefined;
/** The running server; a test that reads it before the start fails here. */
function running(): Server {
  if (!server) throw new Error("the e2e server is not running");
  return server;
}
let browser: Browser | undefined;

beforeAll(async () => {
  server = await startServer({ fixture: "tests/fixtures/claude/text-two-turns.jsonl" });
  browser = await launchEdge();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

function folder(id: string, name: string): WorkspaceJson {
  return {
    workspace_id: id,
    kind: "code",
    root: `/synthetic/${name}`,
    root_physical_id: "1:2",
    root_available: true,
    aliased: false,
    name,
    policy: "ordinary",
    policy_revision: 1,
    revision: 1,
    source: "created",
    layout: "unknown",
    portable_id: null,
    identity: { established: false, git_root_oids: 0, inherits_from: null, probed_at: AT },
    face_dir: null,
    bootstrap: "none",
    persistent: true,
    created_at: AT,
    updated_at: AT,
  };
}

async function fixture(page: Page, fileText?: string, editable = false) {
  const calls: string[] = [];
  const sends: string[] = [];
  const escapes: string[] = [];
  const opens: string[] = [];
  const workspaceWrites: string[] = [];
  const saves: { workspaceId: string; path: string; body: CodeSaveBody }[] = [];
  // Files with a git letter. A file the Explorer shows with a letter opens with its diff, so the
  // flows of the plain file view run with none and the Changed only flow sets one.
  const changed: string[] = [];
  const files = new Map<string, { text: string; sha256: string }>();
  for (const id of [ACTIVE]) {
    files.set(`${id}/${REF}`, {
      text: fileText ?? "first line\nsecond line\n",
      sha256: "a".repeat(64),
    });
    files.set(`${id}/${NEXT_REF}`, { text: "export const other = 2;\n", sha256: "c".repeat(64) });
  }
  let fileHold: { started: () => void; released: Promise<void>; completed: () => void } | null =
    null;
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname.startsWith("/api/v2/workspaces") &&
      request.method() !== "GET"
    )
      workspaceWrites.push(request.method());
  });
  const alpha = folder(ACTIVE, "Alpha");
  const listing: WorkspacesListing = {
    workspaces: [alpha],
    active_id: ACTIVE,
    selected_id: ACTIVE,
    selected_by: "registration",
    chat_only: false,
    scratch: {
      workspace_id: "77777777-7777-4777-8777-777777777777",
      kind: "scratch",
      shared: true,
    },
  };
  await page.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin === running().origin) await route.continue();
    else {
      escapes.push("http");
      await route.abort();
    }
  });
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).host !== new URL(running().origin).host) escapes.push("websocket");
    socket.on("framesent", ({ payload }) => {
      const frame = JSON.parse(String(payload)) as { type?: string };
      if (frame.type === "turn.send") sends.push(frame.type);
      if (frame.type === "session.open") opens.push(frame.type);
    });
  });
  await page.route(`${running().origin}/api/v2/workspaces`, async (route) => {
    expect(route.request().headers().authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(route.request().method()).toBe("GET");
    await route.fulfill({ json: listing });
  });
  await page.route(`${running().origin}/api/v2/capabilities`, async (route) => {
    expect(route.request().headers().authorization).toBe(`Bearer ${TEST_TOKEN}`);
    const response = await route.fetch();
    const capabilities = (await response.json()) as Capabilities;
    capabilities.workspace = {
      active: {
        id: ACTIVE,
        kind: "code",
        name: alpha.name,
        policy: alpha.policy,
        layout: "unknown",
        source: alpha.source,
        aliased: false,
        root_available: true,
      },
      selected_id: ACTIVE,
      selected_by: "registration",
      chat_only: false,
      shared_scratch: false,
      restart_required: false,
    };
    await route.fulfill({ response, json: capabilities });
  });
  await page.route(`${running().origin}/api/v2/settings`, async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const settings = (await response.json()) as SettingsView;
    const values =
      settings.values === null
        ? null
        : Object.fromEntries(
            Object.entries(settings.values).filter(([key]) => key !== "layout.panes"),
          );
    await route.fulfill({
      response,
      json: {
        ...settings,
        effective: { ...settings.effective, "layout.panes": null },
        values,
      } satisfies SettingsView,
    });
  });
  await page.route(`${running().origin}/api/v2/vault-publications/recovery`, async (route) => {
    expect(route.request().headers().authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(route.request().method()).toBe("GET");
    await route.fulfill({ json: { publications: [] } });
  });
  await page.route(`${running().origin}/api/v2/code/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.headers().authorization).toBe(`Bearer ${TEST_TOKEN}`);
    const [id, operation] = url.pathname.slice("/api/v2/code/".length).split("/");
    expect(id).toBe(ACTIVE);
    const path = url.searchParams.get("path");
    if (request.method() === "PUT") {
      expect(editable).toBe(true);
      expect(operation).toBe("file");
      expect(path).toBe(REF);
      expect(url.search).toBe(`?path=${encodeURIComponent(REF)}`);
      expect(request.headers()["content-type"]).toBe("application/json");
      const body = request.postDataJSON() as CodeSaveBody;
      saves.push({ workspaceId: id ?? "", path: path ?? "", body });
      files.set(`${id}/${path}`, { text: body.content, sha256: "b".repeat(64) });
      await route.fulfill({
        json: {
          operation_id: "88888888-8888-4888-8888-888888888888",
          status: "saved",
          sha256: "b".repeat(64),
          cleanup_pending: false,
        },
      });
      return;
    }
    expect(request.method()).toBe("GET");
    expect(request.postData()).toBeNull();
    calls.push(`${id}/${operation}/${path ?? ""}`);
    let json: CodeTree | CodeFile | CodeChanges | CodeDiff;
    switch (operation) {
      case "tree":
        expect(["", "src"]).toContain(path);
        json = {
          path: path ?? "",
          entries: [
            {
              name: path === "src" ? "a b.ts" : "src",
              type: path === "src" ? "file" : "dir",
              size: path === "src" ? 22 : null,
            },
            ...(editable && path === "src"
              ? [{ name: NEXT_REF.slice("src/".length), type: "file" as const, size: 24 }]
              : []),
          ],
          truncated: false,
        };
        break;
      case "file": {
        expect(editable ? [REF, NEXT_REF] : [REF]).toContain(path);
        expect(url.search).toBe(`?path=${encodeURIComponent(path ?? "")}`);
        const source = files.get(`${id}/${path}`);
        if (!source) throw new Error("Unexpected synthetic file");
        json = {
          path: path ?? "",
          size: new TextEncoder().encode(source.text).byteLength,
          sha256: source.sha256,
          encoding: "utf-8",
          newline: "lf",
          text: source.text,
          reason: null,
        };
        break;
      }
      case "changes":
        expect(url.search).toBe("");
        json = {
          state: "ready",
          branch: "main",
          head: "abcdef123456",
          detached: false,
          upstream: null,
          ahead: null,
          behind: null,
          entries: changed.map((changedPath) => ({
            path: changedPath,
            orig_path: null,
            index: ".",
            worktree: "M",
            kind: "tracked" as const,
            private: false,
          })),
          truncated: false,
        };
        break;
      case "diff":
        expect(path).toBe(REF);
        json = { path: REF, text: "@@ -1 +1 @@\n-first line\n+changed line\n", reason: null };
        break;
      default:
        throw new Error("Unexpected Code route");
    }
    const held = operation === "file" ? fileHold : null;
    if (held) {
      fileHold = null;
      held.started();
      await held.released;
    }
    try {
      await route.fulfill({ json });
    } catch (error) {
      if (request.failure()?.errorText !== "net::ERR_ABORTED") throw error;
    } finally {
      held?.completed();
    }
  });
  return {
    calls,
    changed,
    saves,
    sends,
    opens,
    workspaceWrites,
    escapes,
    holdFile() {
      if (fileHold) throw new Error("a file reply is already held");
      let start!: () => void, release!: () => void, finish!: () => void;
      const started = new Promise<void>((done) => {
        start = done;
      });
      const released = new Promise<void>((done) => {
        release = done;
      });
      const completed = new Promise<void>((done) => {
        finish = done;
      });
      fileHold = { started: start, released, completed: finish };
      return { started, release, completed };
    },
  };
}

/** A new chat in front, with nothing sent: the right sidebar's Files tab holds the Explorer on the
 * code folder for the chat in front, which the window never has before one is started or opened.
 * The Git chip reports the vault only, so no code route is read here and `calls` starts empty. */
async function startChat(page: Page, wire: { calls: string[] }) {
  await newSidebarSession(page);
  await page.locator('textarea[aria-label="Message"]').waitFor();
  wire.calls.length = 0;
}

async function explorer(page: Page) {
  const toggle = page.getByRole("button", { name: "VIKI panel", exact: true });
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  const tabs = page.getByRole("tablist", { name: "Right sidebar", exact: true });
  await tabs.getByRole("tab", { name: "Files", exact: true }).click();
  const sidebar = page.getByRole("region", { name: "Explorer", exact: true });
  await sidebar.waitFor();
  return sidebar;
}

async function noPrimaryCode(page: Page) {
  const navigation = await sidebarNavigation(page);
  expect(await navigation.getByRole("button", { name: "Code", exact: true }).count()).toBe(0);
  expect(await navigation.getByRole("button", { name: "Projects", exact: true }).count()).toBe(1);
  const drawer = page.getByRole("dialog", { name: "Sessions and agents", exact: true });
  if (await drawer.isVisible())
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(
    await page.evaluate(() => document.activeElement?.closest("[hidden], [inert]") === null),
  ).toBe(true);
}

/** The tab-strip entry for the file `ref`: a file tab's label carries the ref as its title. */
function fileTab(page: Page, ref: string) {
  return page.locator(".session-tab", { has: page.locator(`.session-tab-label[title="${ref}"]`) });
}

/** Opens an Explorer row as a kept tab. A click opens a preview tab the next preview replaces; a
 * double click or Enter keeps it. Below 1280 px the first click of a double click shuts the
 * drawer, so the rest of it would land on the page: Enter keeps the file there. */
async function keep(row: Locator, width: number) {
  if (width < 1280) await row.press("Enter");
  else await row.dblclick();
}

async function walk(width: number) {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    const wire = await fixture(page);
    await page.goto(appUrl(running().port));
    await startChat(page, wire);
    const conversation = await page.locator('[data-region="conversation"]').elementHandle();
    const composer = page.locator('textarea[aria-label="Message"]');
    await composer.fill(DRAFT);
    await noPrimaryCode(page);
    expect(wire.calls).toEqual([]);
    const initialOpens = [...wire.opens];
    let sidebar = await explorer(page);
    const dir = sidebar.getByRole("button", { name: "src", exact: true });
    const folderIcon = dir.locator("svg");
    expect(await dir.getAttribute("aria-expanded")).toBe("false");
    expect(await folderIcon.getAttribute("aria-hidden")).toBe("true");
    expect(await folderIcon.getAttribute("focusable")).toBe("false");
    const closedPath = await folderIcon.locator("path").getAttribute("d");
    await dir.press("Enter");
    const file = sidebar.getByRole("button", { name: "a b.ts", exact: true });
    await file.waitFor();
    expect(await dir.getAttribute("aria-expanded")).toBe("true");
    expect(await folderIcon.locator("path").getAttribute("d")).not.toBe(closedPath);
    expect(await file.locator("svg").getAttribute("aria-hidden")).toBe("true");
    expect(await file.locator("svg").getAttribute("focusable")).toBe("false");
    expect(await file.locator("svg path").getAttribute("d")).not.toBe(closedPath);
    await dir.press("Space");
    await file.waitFor({ state: "detached" });
    expect(await folderIcon.locator("path").getAttribute("d")).toBe(closedPath);
    await dir.press("Enter");
    // Space is the row's click: a preview tab of the chat's own strip, shown in the chat's pane,
    // with no middle preview.
    await file.press("Space");
    const main = page.locator('[data-region="conversation"]');
    const content = main.getByRole("region", { name: "Code content", exact: true });
    await content.getByRole("listbox", { name: REF, exact: true }).waitFor();
    expect(await content.getByRole("heading", { name: REF, exact: true }).textContent()).toBe(REF);
    expect(await content.locator(".code-text").allTextContents()).toEqual([
      "first line",
      "second line",
    ]);
    expect(await content.locator(".code-gutter").allTextContents()).toEqual(["1", "2"]);
    expect(await page.locator(".explorer .code-file, .explorer .code-diff").count()).toBe(0);
    expect(await page.locator('[data-region="center-pane"]').count()).toBe(0);
    expect(await fileTab(page, REF).getByRole("tab").getAttribute("aria-selected")).toBe("true");
    // A click opens a preview tab; a kept one has no such mark.
    expect(await fileTab(page, REF).getAttribute("data-preview")).toBe("true");
    // The file takes the chat's body, so its Message box is out of the page until the chat is back;
    // the draft waits in the editor store.
    expect(
      await conversation?.evaluate(
        (node) => node.isConnected && !node.hasAttribute("hidden") && !node.hasAttribute("inert"),
      ),
    ).toBe(true);
    expect(await composer.count()).toBe(0);
    if (width < 1280)
      expect(await page.getByRole("dialog", { name: "VIKI panel", exact: true }).count()).toBe(0);
    else expect(await sidebar.isVisible()).toBe(true);
    expect(await page.locator("section.conversation.pane .code-file-head").count()).toBe(0);
    await fits(page);

    // The tab's × shows the chat again with its draft.
    await fileTab(page, REF).locator(".session-tab-close").click();
    await content.waitFor({ state: "detached" });
    expect(await fileTab(page, REF).count()).toBe(0);
    expect(await composer.isVisible()).toBe(true);
    expect(await composer.inputValue()).toBe(DRAFT);

    // Changed only lists the files with a git letter and opens one with its diff (the old Changes
    // tab); the diff holds for a kept tab as for a preview.
    wire.changed.push(REF);
    sidebar = await explorer(page);
    let changedOnly = sidebar.getByRole("button", { name: "Changed only", exact: true });
    expect(await changedOnly.getAttribute("aria-pressed")).toBe("false");
    await changedOnly.click();
    expect(await changedOnly.getAttribute("aria-pressed")).toBe("true");
    const changedFile = sidebar.getByRole("button", { name: "a b.ts", exact: true });
    await changedFile.waitFor();
    expect(await changedFile.locator(".explorer-letter").textContent()).toBe("M");
    await keep(changedFile, width);
    await content.locator(".diff-add", { hasText: "+changed line" }).waitFor();
    expect(await content.getByRole("heading", { name: REF, exact: true }).textContent()).toBe(REF);
    expect(await fileTab(page, REF).getAttribute("data-preview")).toBeNull();
    expect(await composer.count()).toBe(0);
    expect(await conversation?.evaluate((node) => node.isConnected)).toBe(true);
    await content.getByRole("button", { name: "File", exact: true }).click();
    await content
      .getByRole("listbox", { name: REF, exact: true })
      .getByRole("option")
      .first()
      .click();
    expect(
      await content
        .getByRole("button", { name: "Quote in chat", exact: true })
        .getAttribute("aria-disabled"),
    ).toBe("false");
    await content.getByRole("button", { name: "Quote in chat", exact: true }).click();
    // Quote in chat shows the chat with the draft; the file's tab stays in the strip behind it.
    await content.waitFor({ state: "detached" });
    expect(await composer.isVisible()).toBe(true);
    expect(await composer.evaluate((node) => node === document.activeElement)).toBe(true);
    const expectedDraft = `${DRAFT}\n\`${REF}:1\`\n`;
    expect(await composer.inputValue()).toBe(expectedDraft);
    expect(await fileTab(page, REF).getByRole("tab").getAttribute("aria-selected")).toBe("false");
    // Closing it drops its request, so the Explorer's open below reads the file without the diff.
    await fileTab(page, REF).locator(".session-tab-close").click();
    expect(await fileTab(page, REF).count()).toBe(0);

    // Changed only is remembered for the chat across the drawer's close; the plain tree needs it off.
    wire.changed.length = 0;
    sidebar = await explorer(page);
    changedOnly = sidebar.getByRole("button", { name: "Changed only", exact: true });
    expect(await changedOnly.getAttribute("aria-pressed")).toBe("true");
    await changedOnly.click();
    expect(await changedOnly.getAttribute("aria-pressed")).toBe("false");
    await sidebar.getByRole("button", { name: "src", exact: true }).click();
    await keep(sidebar.getByRole("button", { name: "a b.ts", exact: true }), width);
    await content.getByRole("listbox", { name: REF, exact: true }).waitFor();
    expect(await composer.count()).toBe(0);
    const preview = await content.elementHandle();
    sidebar = await explorer(page);
    expect(
      await sidebar
        .getByRole("button", { name: "This chat", exact: true })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(await sidebar.locator(".explorer-caption").textContent()).toBe("Alpha");
    if (width < 1280) await sidebar.getByRole("button", { name: "src", exact: true }).click();
    expect(
      await sidebar
        .getByRole("button", { name: "a b.ts", exact: true })
        .getAttribute("aria-current"),
    ).toBe("true");
    const tabs = page.getByRole("tablist", { name: "Right sidebar", exact: true });
    await tabs.getByRole("tab", { name: "Home", exact: true }).click();
    expect(await preview?.evaluate((node) => node.isConnected)).toBe(true);
    if (width < 1280) {
      await page
        .getByRole("dialog", { name: "VIKI panel", exact: true })
        .getByRole("button", { name: "Close", exact: true })
        .click();
      // Home is the selected tab, so the docked Explorer is hidden and reads nothing.
      await page.setViewportSize({ width: 1440, height: 900 });
      await tabs.waitFor();
    }
    expect(await preview?.evaluate((node) => node.isConnected)).toBe(true);
    await content.getByRole("button", { name: "Close file", exact: true }).click();
    await content.waitFor({ state: "detached" });
    expect(await fileTab(page, REF).count()).toBe(0);
    expect(await composer.isVisible()).toBe(true);
    // The keyboard goes back to the chat's Message box, not the page body.
    expect(await composer.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(
      await conversation?.evaluate(
        (node) => node.isConnected && !node.hasAttribute("hidden") && !node.hasAttribute("inert"),
      ),
    ).toBe(true);
    expect(await composer.inputValue()).toBe(expectedDraft);
    await fits(page);
    // Every show reads the root, then the trusted folder's changes; a folder opened since is read
    // once. Below 1280 the drawer remounts the Explorer, so each reopen starts with a show.
    const show = [`${ACTIVE}/tree/`, `${ACTIVE}/changes/`];
    expect(wire.calls).toEqual([
      ...show,
      `${ACTIVE}/tree/src`,
      `${ACTIVE}/file/${REF}`,
      ...(width < 1280 ? show : []),
      `${ACTIVE}/file/${REF}`,
      `${ACTIVE}/diff/${REF}`,
      ...(width < 1280 ? show : []),
      `${ACTIVE}/tree/src`,
      `${ACTIVE}/file/${REF}`,
      ...(width < 1280 ? [...show, `${ACTIVE}/tree/src`] : []),
    ]);
    expect(wire.sends).toEqual([]);
    expect(wire.opens).toEqual(initialOpens);
    expect(wire.workspaceWrites).toEqual([]);
    expect(wire.escapes).toEqual([]);
  } finally {
    await page.close();
  }
}

test("at 1200 px a file from the explorer opens as a tab in the chat's strip and its pane, and closing or quoting shows the chat with its draft", async () => {
  await walk(1200);
});

test("at 700 px a file from the explorer opens as a tab in the chat's strip, the explorer closes and keeps its folder on reopen, and the tab closes back to the chat", async () => {
  await walk(700);
});

test("the wide explorer opens files as tabs of the chat's pane, adds one per file, never duplicates one, and edits in it", async () => {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({ viewport: { width: 1800, height: 900 } });
  try {
    const wire = await fixture(page, undefined, true);
    await page.goto(appUrl(running().port));
    await startChat(page, wire);
    const composer = page.locator('textarea[aria-label="Message"]');
    await composer.fill(DRAFT);
    const initialOpens = [...wire.opens];
    const sidebar = await explorer(page);
    expect(await page.locator('[data-region="left-rail"]').isVisible()).toBe(true);
    expect(await page.locator('[data-region="right-rail"]').isVisible()).toBe(true);
    await sidebar.locator(".explorer-rows").first().waitFor();
    expect(await sidebar.locator(".explorer-rows").first().isVisible()).toBe(true);
    await sidebar.getByRole("button", { name: "src", exact: true }).click();
    const firstFile = sidebar.getByRole("button", { name: "a b.ts", exact: true });
    const nextFile = sidebar.getByRole("button", {
      name: NEXT_REF.slice("src/".length),
      exact: true,
    });
    // A double click keeps the tab; the chat's own pane takes it at the end of its strip: no second
    // pane.
    await keep(firstFile, 1800);
    const filePane = page.locator('[data-region="conversation"]');
    await filePane.locator(".code-file-head", { hasText: REF }).waitFor();
    expect(await page.locator("section.conversation.pane").count()).toBe(0);
    expect(await page.locator('[data-region="center-pane"]').count()).toBe(0);
    expect(await composer.count()).toBe(0);
    const leftRailBox = await page.locator('[data-region="left-rail"]').boundingBox();
    const rightRailBox = await page.locator('[data-region="right-rail"]').boundingBox();
    const filePaneBox = await filePane.boundingBox();
    if (!leftRailBox || !rightRailBox || !filePaneBox)
      throw new Error("The file pane and both rails must be visible");
    expect(filePaneBox.x).toBeGreaterThanOrEqual(leftRailBox.x + leftRailBox.width);
    expect(filePaneBox.x + filePaneBox.width).toBeLessThanOrEqual(rightRailBox.x);
    expect(rightRailBox.x + rightRailBox.width).toBeLessThanOrEqual(1800);
    const fileTabs = filePane.locator(".session-tabs");
    // The strip holds the chat's tab first; the file tabs are the ones named `f<number>`.
    const fileRefs = () =>
      fileTabs
        .getByRole("tab")
        .evaluateAll((tabs) =>
          tabs
            .filter((tab) => /^session-tab-f\d+$/.test(tab.id))
            .map((tab) => tab.querySelector(".session-tab-label")?.getAttribute("title")),
        );
    expect(await fileRefs()).toEqual([REF]);
    await keep(nextFile, 1800);
    await filePane.locator(".code-file-head", { hasText: NEXT_REF }).waitFor();
    expect(await fileRefs()).toEqual([REF, NEXT_REF]);
    // A click on a file whose tab is open brings that tab to the front and adds none, and a kept
    // tab stays kept.
    await firstFile.click();
    await filePane.locator(".code-file-head", { hasText: REF }).waitFor();
    expect(await fileTabs.getByRole("tab").count()).toBe(3);
    expect(await fileRefs()).toEqual([REF, NEXT_REF]);
    expect(await fileTab(page, REF).getByRole("tab").getAttribute("aria-selected")).toBe("true");
    expect(await fileTab(page, REF).getAttribute("data-preview")).toBeNull();

    const edit = filePane.getByRole("button", { name: "Edit", exact: true });
    await edit.click();
    const code = filePane.locator(`.cm-content[aria-label="Edit ${REF}"]`);
    await code.waitFor();
    const editorBox = await filePane.locator(".cm-editor").boundingBox();
    const sidebarBox = await sidebar.boundingBox();
    if (!editorBox || !sidebarBox) throw new Error("The editor and sidebar must be visible");
    expect(editorBox.width).toBeGreaterThan(200);
    expect(sidebarBox.x).toBeGreaterThanOrEqual(editorBox.x + editorBox.width);
    expect(await sidebar.locator(".explorer-rows").first().isVisible()).toBe(true);
    await fits(page);
    expect(wire.calls).toEqual([
      `${ACTIVE}/tree/`,
      `${ACTIVE}/changes/`,
      `${ACTIVE}/tree/src`,
      `${ACTIVE}/file/${REF}`,
      `${ACTIVE}/file/${NEXT_REF}`,
      `${ACTIVE}/file/${REF}`,
    ]);
    expect(wire.saves).toEqual([]);
    expect(wire.sends).toEqual([]);
    expect(wire.opens).toEqual(initialOpens);
    expect(wire.workspaceWrites).toEqual([]);
    expect(wire.escapes).toEqual([]);
  } finally {
    await page.close();
  }
});

test.each([1200, 700])(
  "Closing the file's tab before a held file response keeps the same chat and cannot reopen the file at %s px",
  async (width) => {
    if (!browser) throw new Error("Edge did not launch");
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    let held: { release: () => void } | undefined;
    try {
      const wire = await fixture(page);
      await page.goto(appUrl(running().port));
      await startChat(page, wire);
      const composer = page.locator('textarea[aria-label="Message"]');
      const chat = await page.locator('[data-region="conversation"]').elementHandle();
      await composer.fill(DRAFT);
      const initialOpens = [...wire.opens];
      const sidebar = await explorer(page);
      await sidebar.getByRole("button", { name: "src", exact: true }).click();
      const pending = wire.holdFile();
      held = pending;
      await keep(sidebar.getByRole("button", { name: "a b.ts", exact: true }), width);
      await pending.started;
      const main = page.locator('[data-region="conversation"]');
      await main.getByRole("status").filter({ hasText: "Loading file…" }).waitFor();
      expect(await composer.count()).toBe(0);
      if (width < 1280)
        expect(await page.getByRole("dialog", { name: "VIKI panel", exact: true }).count()).toBe(0);
      await fileTab(page, REF).locator(".session-tab-close").click();
      await fileTab(page, REF).waitFor({ state: "detached" });
      expect(await composer.isVisible()).toBe(true);
      pending.release();
      await pending.completed;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      expect(await page.locator('[data-region="center-pane"]').count()).toBe(0);
      expect(await fileTab(page, REF).count()).toBe(0);
      expect(await main.getByRole("region", { name: "Code content", exact: true }).count()).toBe(0);
      expect(await composer.inputValue()).toBe(DRAFT);
      expect(await chat?.evaluate((node) => node.isConnected)).toBe(true);
      await fits(page);
      expect(wire.calls).toEqual([
        `${ACTIVE}/tree/`,
        `${ACTIVE}/changes/`,
        `${ACTIVE}/tree/src`,
        `${ACTIVE}/file/${REF}`,
      ]);
      expect(wire.sends).toEqual([]);
      expect(wire.opens).toEqual(initialOpens);
      expect(wire.workspaceWrites).toEqual([]);
      expect(wire.escapes).toEqual([]);
    } finally {
      held?.release();
      await page.close();
    }
  },
);

const COLOR_SOURCE =
  'const message = "<b>hello</b>";\nfunction greet(name: string) {\n  // synthetic preview source\n  return message + name;\n}\n';
const COLOR_ROLES = [
  [".tok-keyword", "function"],
  [".tok-function", "greet"],
  [".tok-variableName", "message"],
  [".tok-string", '"<b>hello</b>"'],
] as const;

function channels(color: string): number[] {
  const match = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(color);
  if (!match || Number(match[4] ?? "1") !== 1) throw new Error(`Expected opaque RGB: ${color}`);
  return match.slice(1, 4).map(Number);
}
function luminance(color: string): number {
  const rgb = channels(color).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0);
}
function contrast(foreground: string, background: string): number {
  const fg = luminance(foreground),
    bg = luminance(background);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

test("a file tab shows exact TypeScript with distinct syntax colors and readable selections in both themes", async () => {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({
    viewport: { width: 1200, height: 900 },
    colorScheme: "dark",
  });
  try {
    const wire = await fixture(page, COLOR_SOURCE);
    await page.goto(appUrl(running().port));
    await startChat(page, wire);
    const composer = page.locator('textarea[aria-label="Message"]');
    const chat = await page.locator('[data-region="conversation"]').elementHandle();
    await composer.fill(DRAFT);
    const initialOpens = [...wire.opens];
    const sidebar = await explorer(page);
    await sidebar.getByRole("button", { name: "src", exact: true }).click();
    await keep(sidebar.getByRole("button", { name: "a b.ts", exact: true }), 1200);
    const content = page
      .locator('[data-region="conversation"]')
      .getByRole("region", { name: "Code content", exact: true });
    const lines = content.getByRole("listbox", { name: REF, exact: true });
    await content.locator(".tok-function").first().waitFor();
    expect(await content.locator(".code-syntax").count()).toBe(1);
    const preview = await content.elementHandle();
    for (const theme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForFunction(
        (theme) => document.documentElement.dataset.theme === theme,
        theme,
      );
      expect(await content.locator(".code-text").allTextContents()).toEqual(
        COLOR_SOURCE.trimEnd().split("\n"),
      );
      expect(await content.locator(".code-gutter").allTextContents()).toEqual([
        "1",
        "2",
        "3",
        "4",
        "5",
      ]);
      expect(await content.locator(".tok-comment").textContent()).toBe(
        "// synthetic preview source",
      );
      expect(await content.locator("b, img, script").count()).toBe(0);
      expect(await content.getByRole("textbox").count()).toBe(0);
      expect(await content.getByRole("button", { name: "Edit", exact: true }).count()).toBe(1);
      expect(await content.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);
      await lines.getByRole("option").last().click();
      const foregrounds: string[] = [];
      for (const [selector, text] of COLOR_ROLES) {
        const token = content.locator(selector).filter({ hasText: text }).first();
        expect(await token.textContent()).toBe(text);
        const foreground = await token.evaluate((node) => getComputedStyle(node).color);
        const rgb = channels(foreground);
        expect(Math.max(...rgb) - Math.min(...rgb)).toBeGreaterThan(20);
        foregrounds.push(foreground);
      }
      expect(new Set(foregrounds).size).toBe(4);
      await lines.getByRole("option").first().click();
      const selectedBackground = await lines
        .getByRole("option")
        .first()
        .evaluate((node) => getComputedStyle(node).backgroundColor);
      for (const [index, [selector, text]] of COLOR_ROLES.entries()) {
        const foreground = await content
          .locator(selector)
          .filter({ hasText: text })
          .first()
          .evaluate((node) => getComputedStyle(node).color);
        expect(foreground).toBe(foregrounds[index]);
        expect(contrast(foreground, selectedBackground)).toBeGreaterThanOrEqual(4.5);
      }
      const native = await content
        .locator(".tok-variableName")
        .filter({ hasText: "message" })
        .first()
        .evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          const style = getComputedStyle(node, "::selection");
          return {
            text: selection?.toString(),
            foreground: style.color,
            background: style.backgroundColor,
          };
        });
      expect(native.text).toBe("message");
      expect(contrast(native.foreground, native.background)).toBeGreaterThanOrEqual(4.5);
      expect(await preview?.evaluate((node) => node.isConnected)).toBe(true);
      expect(await chat?.evaluate((node) => node.isConnected)).toBe(true);
      expect(await composer.count()).toBe(0);
      await fits(page);
    }
    await content.getByRole("button", { name: "Quote in chat", exact: true }).click();
    await content.waitFor({ state: "detached" });
    expect(await composer.inputValue()).toBe(`${DRAFT}\n\`${REF}:1\`\n`);
    expect(await composer.inputValue()).not.toContain("hello");
    expect(await composer.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(wire.calls).toEqual([
      `${ACTIVE}/tree/`,
      `${ACTIVE}/changes/`,
      `${ACTIVE}/tree/src`,
      `${ACTIVE}/file/${REF}`,
    ]);
    expect(wire.sends).toEqual([]);
    expect(wire.opens).toEqual(initialOpens);
    expect(wire.workspaceWrites).toEqual([]);
    expect(wire.escapes).toEqual([]);
  } finally {
    await page.close();
  }
});

test.each([1200, 700])(
  "explicit editing in a file tab saves and resumes a retained draft at %s px",
  async (width) => {
    if (!browser) throw new Error("Edge did not launch");
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "dark" });
    try {
      const wire = await fixture(page, COLOR_SOURCE, true);
      await page.goto(appUrl(running().port));
      await startChat(page, wire);
      const composer = page.locator('textarea[aria-label="Message"]');
      const chat = await page.locator('[data-region="conversation"]').elementHandle();
      await composer.fill(DRAFT);
      const initialOpens = [...wire.opens];
      let sidebar = await explorer(page);
      await sidebar.getByRole("button", { name: "src", exact: true }).click();
      await keep(sidebar.getByRole("button", { name: "a b.ts", exact: true }), width);
      const content = page
        .locator('[data-region="conversation"]')
        .getByRole("region", { name: "Code content", exact: true });
      await content.getByRole("listbox", { name: REF, exact: true }).waitFor();
      expect(await content.locator(".cm-editor").count()).toBe(0);
      expect(await content.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);
      expect(wire.saves).toEqual([]);
      const edit = content.getByRole("button", { name: "Edit", exact: true });
      const pencil = edit.locator("svg");
      const editBox = await edit.boundingBox();
      const pencilBox = await pencil.boundingBox();
      expect(editBox?.height).toBe(32);
      expect(pencilBox?.width).toBe(16);
      expect(pencilBox?.height).toBe(16);
      expect(await pencil.getAttribute("aria-hidden")).toBe("true");
      expect(await pencil.getAttribute("focusable")).toBe("false");
      await edit.click();
      const code = content.locator(`.cm-content[aria-label="Edit ${REF}"]`);
      await code.locator(".tok-function").filter({ hasText: "greet" }).waitFor();
      await code.focus();
      expect(await code.evaluate((node) => node === document.activeElement)).toBe(true);
      const editorBox = await content.locator(".cm-editor").boundingBox();
      expect(editorBox?.width).toBeGreaterThan(200);
      expect(editorBox?.height).toBeGreaterThan(100);
      expect(await page.locator(".explorer .cm-editor").count()).toBe(0);
      if (width >= 1280) {
        const sidebarBox = await sidebar.boundingBox();
        expect(await sidebar.locator(".explorer-rows").first().isVisible()).toBe(true);
        expect(sidebarBox?.x).toBeGreaterThanOrEqual((editorBox?.x ?? 0) + (editorBox?.width ?? 0));
      } else {
        expect(await page.getByRole("dialog", { name: "VIKI panel", exact: true }).count()).toBe(0);
      }
      const colors: string[] = [];
      for (const [selector, text] of COLOR_ROLES) {
        const token = code.locator(selector).filter({ hasText: text }).first();
        expect(await token.textContent()).toBe(text);
        const color = await token.evaluate((node) => getComputedStyle(node).color);
        const rgb = channels(color);
        expect(Math.max(...rgb) - Math.min(...rgb)).toBeGreaterThan(20);
        colors.push(color);
      }
      expect(new Set(colors).size).toBe(4);
      expect(await code.locator("b, img, script").count()).toBe(0);
      await page.keyboard.press("Control+End");
      await page.keyboard.type("// saved in center");
      const savedText = `${COLOR_SOURCE}// saved in center`;
      await content.getByRole("button", { name: "Save", exact: true }).click();
      await content.locator(".code-editor-status", { hasText: "Saved." }).waitFor();
      expect(wire.saves).toEqual([
        {
          workspaceId: ACTIVE,
          path: REF,
          body: {
            policy_revision: 1,
            root_physical_id: "1:2",
            content: savedText,
            expected_sha256: "a".repeat(64),
            encoding: "utf-8",
            newline: "lf",
          },
        },
      ]);
      await content.getByRole("button", { name: "Close", exact: true }).click();
      await content.getByRole("listbox", { name: REF, exact: true }).waitFor();
      expect(await content.locator(".code-text").allTextContents()).toEqual(savedText.split("\n"));
      expect(wire.calls.filter((call) => call === `${ACTIVE}/file/${REF}`)).toHaveLength(2);
      await expect
        .poll(() =>
          content
            .getByRole("button", { name: "Edit", exact: true })
            .evaluate((node) => node === document.activeElement),
        )
        .toBe(true);

      await content.getByRole("button", { name: "Edit", exact: true }).click();
      await code.waitFor();
      await code.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" latest A draft");
      const dirtyText = `${savedText} latest A draft`;
      sidebar = await explorer(page);
      await sidebar
        .getByRole("group", { name: "Unsaved changes", exact: true })
        .getByRole("button", { name: REF, exact: true })
        .waitFor();
      const dir = sidebar.getByRole("button", { name: "src", exact: true });
      if ((await dir.getAttribute("aria-expanded")) !== "true") await dir.click();
      const next = sidebar.getByRole("button", {
        name: NEXT_REF.slice("src/".length),
        exact: true,
      });
      const geometry = await next.evaluate((node) => ({
        fits: node.scrollWidth <= node.clientWidth,
        iconWidth: node.querySelector("svg")?.getBoundingClientRect().width,
      }));
      expect(geometry.fits).toBe(true);
      // The Explorer's row icon is its first grid column, 13 px wide.
      expect(geometry.iconWidth).toBe(13);
      await next.press("Enter");
      await content.getByRole("listbox", { name: NEXT_REF, exact: true }).waitFor();
      expect(await content.locator(".cm-editor").count()).toBe(0);
      // The next file is a second tab; the first keeps its unsaved text in this window.
      expect(await fileTab(page, NEXT_REF).count()).toBe(1);
      expect(await fileTab(page, REF).count()).toBe(1);
      expect(await composer.count()).toBe(0);
      sidebar = await explorer(page);
      await sidebar
        .getByRole("group", { name: "Unsaved changes", exact: true })
        .getByRole("button", { name: REF, exact: true })
        .click();
      await content.getByRole("listbox", { name: REF, exact: true }).waitFor();
      await content
        .getByRole("status")
        .filter({ hasText: "Unsaved changes are kept in this window." })
        .waitFor();
      expect(await content.locator(".cm-editor").count()).toBe(0);
      expect(await content.locator(".code-text").allTextContents()).toEqual(savedText.split("\n"));
      await content.getByRole("button", { name: "Edit", exact: true }).click();
      await expect
        .poll(() => code.locator(".cm-line").allTextContents())
        .toEqual(dirtyText.split("\n"));
      expect(wire.saves).toHaveLength(1);
      // D-11: closing the file in front brings the tab beside it to the front. That is the next
      // file here, so the chat stays behind it until that tab closes too.
      await content.getByRole("button", { name: "Close file", exact: true }).click();
      await fileTab(page, REF).waitFor({ state: "detached" });
      await content.getByRole("listbox", { name: NEXT_REF, exact: true }).waitFor();
      expect(await composer.count()).toBe(0);
      await content.getByRole("button", { name: "Close file", exact: true }).click();
      await content.waitFor({ state: "detached" });
      expect(await fileTab(page, NEXT_REF).count()).toBe(0);
      expect(await composer.isVisible()).toBe(true);
      expect(await composer.inputValue()).toBe(DRAFT);
      expect(await chat?.evaluate((node) => node.isConnected)).toBe(true);
      await fits(page);
      expect(wire.sends).toEqual([]);
      expect(wire.opens).toEqual(initialOpens);
      expect(wire.workspaceWrites).toEqual([]);
      expect(wire.escapes).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
