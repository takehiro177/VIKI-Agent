/** Actual App with synthetic REST/socket data. No provider, vault or screenshots. */
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, beforeAll, expect, inject, test } from "vitest";
import * as events from "../../../src/accept/m2b/fakes";
import { GENERATION, sessionRow, snapshotData } from "../../../src/accept/m3b/fakes";
import type { SessionMetadata } from "../../../src/clients/conversations/sessionMetadataApi";
import type { SnapshotItem, SnapshotState } from "../../../src/protocol";
import { capabilitiesFixture, settingsFixture } from "../../../src/testShell";
import {
  ACCEPTED_MEDIA_TYPES,
  MAX_ATTACHMENTS,
  MAX_FILE_BYTES,
  MAX_TURN_BYTES,
} from "../../../src/turnInput";
import { launchEdge } from "../../harness";
import { sidebarNavigation } from "../../sidebar-navigation";

const ORIGIN = inject("viteOrigin");
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let browser: Browser | undefined;

beforeAll(async () => {
  browser = await launchEdge();
});
afterAll(async () => {
  await browser?.close();
});

async function open(width: number, height: number, scale = 1, dirty = false) {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({ viewport: { width, height } });
  let metadata: SessionMetadata = {
    session_id: ID,
    title: "Design session",
    revision: 1,
    pinned: false,
    archived: false,
  };
  let update: (events: SnapshotItem[], state?: Partial<SnapshotState>) => void = () => {
    throw new Error("no subscribed session");
  };
  // Closing asks nothing (App.tsx requestClose): the real proof a click reached Close is the
  // close request it sends, mirroring closeChat.unit.test.tsx's own closeSends helper.
  const closeRequests: string[] = [];
  const commands: string[] = [];
  await page.routeWebSocket("**/ws", (socket) => {
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.command_id) commands.push(message.type);
      if (message.type === "session.close") {
        closeRequests.push(String(message.session_id));
        return;
      }
      if (message.type !== "session.open") return;
      let seq = 0;
      update = (events, state) => {
        const identity = {
          v: 2,
          session_id: ID,
          generation: GENERATION,
          request_id: message.request_id,
          seq: ++seq,
        };
        socket.send(
          JSON.stringify({
            ...identity,
            type: "session.snapshot",
            data: {
              ...snapshotData(),
              events,
              state: { ...snapshotData().state, live: true, ...state },
            },
          }),
        );
        socket.send(JSON.stringify({ ...identity, type: "session.synced", data: {} }));
      };
      update([]);
    });
  });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v2/commands" && route.request().method() === "POST") commands.push(path);
    if (path === `/api/v2/session-metadata/${ID}` && route.request().method() === "PATCH") {
      const input = route.request().postDataJSON();
      metadata = { ...metadata, ...input.patch, revision: metadata.revision + 1 };
      return route.fulfill({ json: metadata });
    }
    const bodies: Record<string, unknown> = {
      "/api/sessions": {
        sessions: [sessionRow({ session_id: ID, title: "Design session" })],
        state: "ready",
        reason: "",
        omitted: 0,
      },
      "/api/rails": {
        agents: [],
        gates: [],
        routines: [],
        counts: { knowledge: 0, sources: 0, inbox: 0 },
        git: {
          state: "known",
          ref_state: "branch",
          branch: "test",
          head: "1234567",
          committed_at: "",
          dirty: dirty ? 1 : 0,
        },
      },
      "/api/v2/attachment-capabilities": {
        provider: "claude",
        media_types: ACCEPTED_MEDIA_TYPES,
        max_files: MAX_ATTACHMENTS,
        max_file_bytes: MAX_FILE_BYTES,
        max_turn_bytes: MAX_TURN_BYTES,
        max_dimension: 8192,
      },
      "/api/v2/capabilities": capabilitiesFixture(),
      "/api/v2/settings": settingsFixture({
        "onboarding.completed": true,
        "appearance.theme": "dark",
        "accessibility.font_scale": scale,
      }),
      "/api/v2/session-metadata": { sessions: [metadata] },
      "/api/v2/drafts": { drafts: [], next_after: null },
      "/api/v2/routines": {
        routines: [],
        scheduler: { state: "running", attended: true, paused: false },
      },
    };
    const key = /^\/api\/v2\/drafts\/(.+)$/.exec(path)?.[1];
    const body = key ? { key, revision: 0, text: "", saved_at: null } : bodies[path];
    return route.fulfill({ status: body === undefined ? 404 : 200, json: body ?? {} });
  });
  await page.goto(`${ORIGIN}/#token=session-design-synthetic`);
  await page.locator(".empty-brand").waitFor();
  await page.waitForFunction(
    (wanted) =>
      document.documentElement.style.getPropertyValue("--font-scale") === wanted &&
      getComputedStyle(document.documentElement).zoom === wanted,
    String(scale),
  );
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return {
    page,
    update: (...args: Parameters<typeof update>) => update(...args),
    closeRequests,
    commands,
  };
}

async function rail(page: Page) {
  await sidebarNavigation(page);
  return page.locator(`[data-session-id="${ID}"]`);
}

test.each([
  [1440, 900, 1],
  [400, 700, 1],
  [400, 700, 1.5],
  [320, 600, 1],
])("organized menu and keyboard rename fit %s×%s at scale %s", async (width, height, scale) => {
  const { page } = await open(width, height, scale);
  try {
    const brand = page.locator(".empty-brand");
    expect(await brand.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const row = await rail(page);
    const trigger = row.getByRole("button", { name: "Session menu" });
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.getByRole("menu");
    await menu.waitFor();
    const fit = await menu.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return (
        box.left >= -1 &&
        box.top >= -1 &&
        box.right <= innerWidth + 1 &&
        box.bottom <= innerHeight + 1 &&
        node.scrollWidth <= node.clientWidth + 1
      );
    });
    expect(fit).toBe(true);
    expect(await menu.evaluate((node) => !node.closest("[inert]"))).toBe(true);
    await menu.getByRole("menuitem", { name: "Rename…" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Rename session" });
    await dialog.waitFor();
    expect(await dialog.evaluate((node) => !node.closest("[inert]"))).toBe(true);
    await dialog.getByRole("textbox", { name: "Session name" }).fill("Renamed session");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    const destination = page.getByRole("button", { name: "Sessions and agents" });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
      (await destination.isVisible()) ? "Sessions and agents" : "Session menu",
    );
    const current = await rail(page);
    await current.getByRole("button", { name: "Session menu" }).click();
    await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
    await page
      .locator(".sess-group")
      .filter({ hasText: "Pinned" })
      .locator(`[data-session-id="${ID}"]`)
      .waitFor();
    expect(await page.locator(".sess-selected").count()).toBe(0);
  } finally {
    await page.close();
  }
});

test.each([
  [1440, 900, 1],
  [1920, 1080, 1],
  [400, 700, 1.5],
  [320, 600, 1],
  [320, 600, 1.5],
  [1280, 450, 1.5],
])(
  "new-conversation wordmark scales with the pane and the message field fits %s×%s at scale %s",
  async (width, height, scale) => {
    const { page } = await open(width, height, scale);
    try {
      const probe = await page.locator(".empty-brand").evaluate((brand) => {
        const word = brand.querySelector<HTMLElement>(".empty-wordmark");
        const tiles = word?.querySelector<SVGSVGElement>("svg.tile-wordmark-large");
        const pane = brand.closest<HTMLElement>(".conversation");
        if (!word || !tiles || !pane) throw new Error("missing new-chat branding");
        const paneBox = pane.getBoundingClientRect();
        const tileBox = tiles.getBoundingClientRect();
        return {
          text: word.textContent?.replace(/\s/g, ""),
          label: word.getAttribute("aria-label"),
          tileCount: tiles.querySelector("path")?.getAttribute("d")?.split("M").length ?? 0,
          height: tileBox.height,
          width: tileBox.width,
          paneWidth: paneBox.width,
          acronym: Boolean(brand.querySelector(".empty-acronym")),
          fits: [...brand.querySelectorAll<Element>(".tile-wordmark")].every((node) => {
            const box = node.getBoundingClientRect();
            return (
              box.left >= paneBox.left - 1 &&
              box.right <= paneBox.right + 1 &&
              node.scrollWidth <= node.clientWidth + 1
            );
          }),
          horizontalScroll: pane.scrollWidth > pane.clientWidth + 1,
        };
      });
      expect(probe.text).toBe("VIKIAGENT");
      expect(probe.label).toBe("VIKI Agent");
      expect(probe.tileCount).toBeGreaterThan(800);
      expect(probe.fits).toBe(true);
      expect(probe.horizontalScroll).toBe(false);
      expect(probe.acronym).toBe(false);
      if (width >= 1440 && scale === 1) {
        expect(probe.height, JSON.stringify(probe)).toBeGreaterThanOrEqual(60);
        expect(probe.width, JSON.stringify(probe)).toBeGreaterThan(probe.paneWidth * 0.6);
      }
      const composer = await page
        .getByRole("textbox", { name: "Message", exact: true })
        .boundingBox();
      if (!composer) throw new Error("composer is not visible");
      expect(composer.y + composer.height).toBeLessThanOrEqual(height + 1);
    } finally {
      await page.close();
    }
  },
);

test("session rows show the shared state marks, and a finished row's check never animates", async () => {
  const { page, update } = await open(1440, 900);
  try {
    await (await rail(page)).click();
    const started: SnapshotItem = { type: "turn.started", data: { turn_id: "synthetic-turn" } };
    const done: SnapshotItem = {
      type: "turn.done",
      data: {
        status: "success",
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 0,
      },
    };
    const waiting: SnapshotItem = {
      type: "question.asked",
      data: {
        tool_use_id: "q1",
        questions: [{ header: "Choice", question: "Continue?", options: [], multi_select: false }],
      },
    };
    for (const [state, events] of [
      ["working", [started]],
      ["done", [started, done]],
    ] as const) {
      update([...events]);
      const mark = page.locator(`[data-session-id="${ID}"] .m .state-mark[data-state="${state}"]`);
      await mark.waitFor();
      expect(await mark.evaluate((node) => node.parentElement?.getAttribute("aria-hidden"))).toBe(
        "true",
      );
      expect(await page.locator(".sess-activity").count()).toBe(0);
      expect(await page.locator(".sess-dot").count()).toBe(0);
      if (state === "done") {
        expect(await mark.evaluate((node) => node.getAnimations({ subtree: true }).length)).toBe(0);
      }
    }
    // The one live motion left is the working dot's own breathing; reduced motion stills it.
    update([started]);
    const dot = page.locator(`[data-session-id="${ID}"] .state-mark-dot`);
    await dot.waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await dot.evaluate((node) => getComputedStyle(node).animationName)).toBe("none");
    // A chat that needs the user has its one row in the waiting list, with the same mark.
    update([started, waiting]);
    await page.locator('.live-now-row[data-kind="chat"] .state-mark[data-state="needs"]').waitFor();
    expect(await page.locator(`.sess[data-session-id="${ID}"]`).count()).toBe(0);
  } finally {
    await page.close();
  }
});

test.each([
  [1440, 900, 1],
  [400, 700, 1.5],
])(
  "dated row distinguishes test and command waits at %s×%s scale %s",
  async (width, height, scale) => {
    const { page, update, commands } = await open(width, height, scale);
    try {
      await (await rail(page)).click();
      const row = await rail(page);
      const meta = row.locator(".m");
      const idle = meta.filter({ hasText: "live · idle" });
      const done = meta.locator('.state-mark[data-state="done"]');
      const clock = meta.locator('svg[data-icon="clock"]');
      const trigger = row.getByRole("button", { name: "Session menu" });
      async function choose(name: string) {
        await trigger.click();
        const item = page.getByRole("menuitem", { name, exact: true });
        await item.waitFor();
        expect(
          await page.getByRole("menu").evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
        ).toBe(true);
        await item.click();
      }
      async function waiting(label: string) {
        await meta.filter({ hasText: label }).waitFor();
        expect(await idle.count()).toBe(0);
        expect(await done.count()).toBe(0);
        expect(await meta.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        await trigger.click({ trial: true });
      }

      await idle.waitFor();
      expect(await done.count()).toBe(0);
      await choose("Mark as waiting for tests");
      await waiting("Test queue");
      await clock.waitFor();
      expect(await clock.evaluate((node) => node.getAnimations({ subtree: true }).length)).toBe(0);
      await choose("Clear test wait");
      await idle.waitFor();
      expect(await clock.count()).toBe(0);

      await choose("Mark as waiting for tests");
      await waiting("Test queue");
      const running: SnapshotItem[] = [
        { type: "turn.started", data: { turn_id: "next" } },
        {
          type: "tool.started",
          data: {
            block_id: "cmd",
            tool: "Shell",
            parent_id: "",
            row: { head: "Synthetic command", rest: "", tail: "" },
          },
        },
      ];
      update(running);
      await waiting("Awaiting result");
      const finished: SnapshotItem[] = [
        ...running,
        {
          type: "tool.done",
          data: { block_id: "cmd", is_error: false, summary: "ok", preview: "", tail: "" },
        },
        {
          type: "turn.done",
          data: { status: "success", usage: events.USAGE, context_percent: null, duration_ms: 0 },
        },
      ];
      update(finished, {
        shells: [{ block_id: "cmd", description: "Synthetic command", started_at: events.AT }],
      });
      await waiting("Background command");
      update(finished);
      await idle.waitFor();
      await done.waitFor();
      expect(await clock.count()).toBe(0);
      expect(commands).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

test("held session Close remains pointer-accessible in a short scaled drawer", async () => {
  const { page, update, closeRequests } = await open(400, 450, 1.5, true);
  try {
    await (await rail(page)).click();
    update([
      events.userMessage("Synthetic write"),
      events.turnStarted,
      events.toolStarted("write", "Write", { head: "Synthetic write", rest: "", tail: "" }),
      events.toolDone("write"),
      events.turnDone(),
    ] as unknown as SnapshotItem[]);
    const row = await rail(page);
    // The meta line also holds the row's ⋯ trigger, so no element's whole text is an exact
    // match (9a3a9d84 replaced the Uncommitted chip with this line).
    await row.locator(".m", { hasText: "live · idle" }).waitFor();
    await row.getByRole("button", { name: "Session menu" }).press("Enter");
    const close = page.getByRole("menuitem", { name: "Close session", exact: true });
    await close.focus();
    const probe = await close.evaluate(async (node) => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const box = node.getBoundingClientRect();
      const panel = node.closest('[role="menu"]')?.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return {
        hit: node.contains(hit),
        target: hit?.className,
        box: box.toJSON(),
        panel: panel?.toJSON(),
      };
    });
    expect(probe.hit, JSON.stringify(probe)).toBe(true);
    // A move as its own awaited step, before the click: measured directly (scratch run), a bare
    // page.mouse.click() at this exact point sends no session.close, while this two-step sequence
    // does — the Dropdown.Item's onSelect needs the pointer-driven highlight a separate move
    // commits to settle first; the earlier .focus() above only moves native focus, not that.
    await page.mouse.move(probe.box.x + probe.box.width / 2, probe.box.y + probe.box.height / 2);
    await page.mouse.click(probe.box.x + probe.box.width / 2, probe.box.y + probe.box.height / 2);
    // Close asks nothing (App.tsx requestClose): the real click's own proof is the close request
    // it sends, the same signal closeChat.unit.test.tsx's closeSends helper reads. The poll gets
    // the e2e config's 30 s poll budget, not Vitest's 1 s default, which a slow runner can miss.
    await expect.poll(() => closeRequests).toEqual([ID]);
  } finally {
    await page.close();
  }
});

const FIT_SIZES = [
  [1440, 900, 1],
  [1440, 900, 1.5],
  [400, 700, 1],
  [400, 700, 1.5],
  [320, 600, 1],
  [320, 600, 1.5],
] as const;

test.each(FIT_SIZES)(
  "the message box stays in view with the tools panel and selection bar at %s×%s, scale %s",
  async (width, height, scale) => {
    const { page, update } = await open(width, height, scale);
    try {
      await (await rail(page)).click();
      update([
        events.userMessage("Synthetic question"),
        events.turnStarted,
        events.turnDone(),
      ] as unknown as SnapshotItem[]);
      const opener = page.getByRole("button", { name: "Find, select and export (Ctrl+F)" });
      const panel = page.getByRole("region", { name: "Find, select and export" });
      const bar = page.getByRole("region", { name: "Selection" });
      const fits = async (state: string) => {
        const probe = await page.evaluate(async () => {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
          const rect = (selector: string) => {
            const box = document.querySelector(selector)?.getBoundingClientRect();
            return box?.height ? [Math.round(box.top), Math.round(box.bottom)] : null;
          };
          // A button counts only when a pointer at its centre lands on it.
          const reachable = (selector: string) => {
            const node = document.querySelector(selector);
            const box = node?.getBoundingClientRect();
            if (!node || !box?.height) return null;
            return node.contains(
              document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
            );
          };
          return {
            message: rect('textarea[aria-label="Message"]'),
            panel: rect(".conversation-tools"),
            bar: rect(".selection-bar"),
            panelClose: reachable('.conversation-tools button[aria-label="Close"]'),
            barClose: reachable('button[aria-label="Close selection"]'),
            viewport: innerHeight,
          };
        });
        const note = `${state} ${width}x${height}@${scale} ${JSON.stringify(probe)}`;
        console.log(note);
        expect.soft(probe.message?.[0], note).toBeGreaterThanOrEqual(0);
        expect.soft(probe.message?.[1], note).toBeLessThanOrEqual(height + 1);
        expect.soft(probe.panelClose, note).not.toBe(false);
        expect.soft(probe.barClose, note).not.toBe(false);
      };

      await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
      await fits("plain");
      await opener.click();
      await panel.waitFor();
      await fits("panel");
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitemcheckbox", { name: "Select for export" }).click();
      await bar.waitFor();
      await fits("bar");
      await opener.click();
      await panel.waitFor();
      await fits("both");
    } finally {
      await page.close();
    }
  },
);

/** Every item of an open menu is inside the window (after scrolling the menu, never the page)
 * and takes a pointer: a trial click runs Playwright's own viewport and hit-target checks. */
async function expectClickable(page: Page, menu: Locator, note: string): Promise<void> {
  await menu.waitFor();
  const items = menu.locator('[role^="menuitem"]');
  expect(await items.count(), note).toBeGreaterThan(0);
  for (const item of await items.all()) {
    await item.evaluate((node) => node.scrollIntoView({ block: "nearest" }));
    const probe = await item.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      return {
        text: node.textContent?.trim(),
        box: [box.left, box.top, box.right, box.bottom].map(Math.round),
        inside:
          box.left >= -1 &&
          box.top >= -1 &&
          box.right <= innerWidth + 1 &&
          box.bottom <= innerHeight + 1,
        hit: node.contains(document.elementFromPoint(x, y)),
        disabled: node.getAttribute("aria-disabled") === "true",
        submenu: node.getAttribute("aria-haspopup") === "menu",
      };
    });
    const where = `${note} ${JSON.stringify(probe)}`;
    console.log(where);
    expect.soft(probe.inside, where).toBe(true);
    expect.soft(probe.hit, where).toBe(true);
    // A trial click hovers, and hovering a submenu trigger opens the submenu, which in a narrow
    // window covers the parent's later items. The caller clicks the trigger for real instead.
    if (probe.inside && !probe.disabled && !probe.submenu)
      await item.click({ trial: true, timeout: 5000 });
  }
}

test.each([
  [1440, 900, 1],
  [1440, 900, 1.5],
  [400, 700, 1],
  [400, 700, 1.5],
])(
  "every ⋯ menu opens on screen and takes a pointer at %s×%s, scale %s",
  async (width, height, scale) => {
    const { page, update } = await open(width, height, scale);
    const size = `${width}x${height}@${scale}`;
    try {
      await (await rail(page)).click();
      update([
        events.userMessage("Synthetic question"),
        events.turnStarted,
        events.turnDone(),
      ] as unknown as SnapshotItem[]);

      await page.getByRole("button", { name: "More actions" }).click();
      await expectClickable(page, page.getByRole("menu"), `${size} reply`);
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });

      await page
        .getByRole("button", { name: /^Tab actions: / })
        .first()
        .click();
      await expectClickable(page, page.getByRole("menu"), `${size} tab`);
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });

      const row = await rail(page);
      await row.getByRole("button", { name: "Session menu" }).click();
      await expectClickable(page, page.getByRole("menu"), `${size} session`);
      await page.getByRole("menuitem", { name: "Color label" }).click();
      await expect.poll(() => page.getByRole("menu").count()).toBe(2);
      await expectClickable(page, page.getByRole("menu").last(), `${size} color`);
    } finally {
      await page.close();
    }
  },
);
