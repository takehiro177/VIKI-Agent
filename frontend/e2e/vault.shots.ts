/**
 * The Vault view for a person to look at: the front page, Knowledge, Everything else and an open
 * note, wide and narrow, light and dark, and the note at 150% text. Real Edge against the real
 * server over a small made-up vault, so nothing here has to follow the app's own requests.
 *
 * Run from frontend/ after a build, since the server serves `frontend/dist`:
 *   npx vitest run --config vitest.shots.config.ts e2e/vault.shots.ts
 *
 * PNGs land in `frontend/test-results/vault/`.
 */
// @ts-expect-error the shot harness's node.d.ts only declares its server helpers.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
// @ts-expect-error see above
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, test } from "vitest";
import { appUrl, launchEdge, openApp, TEST_TOKEN } from "./harness";
import { type Server, startServer } from "./server";
import { navigateSidebar } from "./sidebar-navigation";

const OUT = "test-results/vault";
const DAY_S = 24 * 60 * 60;
const day = (age: number) => new Date(Date.now() - age * DAY_S * 1000).toISOString().slice(0, 10);

const note = (title: string, age: number, fields: string, body: string) =>
  `---\n${fields}\ncreated: ${day(age + 20)}\nmodified: ${day(age)}\n---\n\n# ${title}\n\n${body}\n`;

/** What the vault holds: the file, how many days ago it changed, and its text. */
const NOTES: readonly (readonly [ref: string, age: number, text: string])[] = [
  ["00-inbox/capture.md", 1, `---\ncaptured: ${day(1)}\n---\n\nA captured idea ready to sort.\n`],
  [
    "30-knowledge/summary.md",
    0,
    note(
      "A useful summary",
      0,
      "type: note\nstatus: evergreen\nconfidence: high\ntags: [planning]",
      "## Summary\n\nA concise summary a person wrote for this vault. It links to [[research-map]].\n\n" +
        "## Next steps\n\n- Keep the note's own path in sight.\n- Read the links and the history below.",
    ),
  ],
  [
    "30-knowledge/old-knowledge.md",
    45,
    note(
      "Old knowledge",
      45,
      "type: thinking\nstatus: draft\ntags: [research]",
      "## Summary\n\nAn older note worth finding again.",
    ),
  ],
  [
    "50-maps/research-map.md",
    3,
    note(
      "Research map",
      3,
      "type: moc\nstatus: evergreen\ntags: [research]",
      "## Summary\n\nThe research notes in one place: [[summary]], [[old-knowledge]].",
    ),
  ],
  ["30-knowledge/moved.md", 2, "# Moved\n\nThis file goes away after its bookmark.\n"],
  ["90-archive/legacy.md", 6, "# Legacy note\n\nAn archived note.\n"],
  ["field notes/field-note.md", 8, "# Field note\n\nA note in a folder of one's own.\n"],
];

let browser: Browser | undefined;
let server: Server | undefined;

async function api(path: string, method = "GET", body?: unknown): Promise<Record<string, unknown>> {
  if (!server) throw new Error("the server did not start");
  const response = await fetch(`${server.origin}/api/v2/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TEST_TOKEN}`,
      Origin: server.origin,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  browser = await launchEdge();
  server = await startServer({ git: true });
  const vault = join(server.scratch, "vault");
  for (const [ref, age, text] of NOTES) {
    const path = join(vault, ...ref.split("/"));
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text, "utf-8");
    const changed = Date.now() / 1000 - age * DAY_S;
    utimesSync(path, changed, changed);
  }
  const { active_id } = await api("workspaces");
  for (const ref of ["30-knowledge/summary.md", "30-knowledge/moved.md"])
    await api(`vaults/${active_id}/bookmarks/${ref}`, "PUT");
  rmSync(join(vault, "30-knowledge", "moved.md"));
}, 120_000);

afterAll(async () => {
  await server?.stop();
  await browser?.close();
});

const tab = (page: Page, name: string) =>
  page.getByRole("group", { name: "Vault view" }).getByRole("button", { name, exact: true });

async function openNote(page: Page): Promise<void> {
  await page.locator('[data-vault-kind="lead"][data-vault-ref="30-knowledge/summary.md"]').click();
  const open = page.getByRole("article", { name: "Selected note" });
  await open.getByRole("heading", { name: "Next steps" }).waitFor();
  await open.getByRole("button", { name: "Remove bookmark 30-knowledge/summary.md" }).waitFor();
}

/** What each picture shows, and what must be on screen before it is taken. */
const VIEWS: Readonly<Record<string, (page: Page) => Promise<void>>> = {
  front: async (page) => {
    await page.getByText("1 capture waiting", { exact: true }).waitFor();
    await page.getByText("Not in the vault listing", { exact: true }).waitFor();
  },
  knowledge: async (page) => {
    await tab(page, "Knowledge").click();
    await page.locator('[data-vault-ref="30-knowledge/old-knowledge.md"]').first().waitFor();
  },
  else: async (page) => {
    await tab(page, "Everything else").click();
    await page.locator('[data-vault-ref="field notes/field-note.md"]').first().waitFor();
  },
  reader: openNote,
};

async function take(view: string, width: number, theme: "light" | "dark", name: string) {
  if (!browser || !server) throw new Error("not started");
  const page = await openApp(browser, {
    url: appUrl(server.port),
    viewport: { width, height: width === 400 ? 700 : 1000 },
  });
  try {
    await page.emulateMedia({ colorScheme: theme });
    await navigateSidebar(page, "Vault");
    await page.getByRole("region", { name: "Vault overview" }).waitFor();
    await VIEWS[view]?.(page);
    await page.evaluate(() => document.fonts.ready);
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    if (sideways > 1) throw new Error(`${name} scrolls ${sideways} px sideways`);
    await page.screenshot({ path: `${OUT}/${name}.png` });
  } finally {
    await page.close();
  }
}

test("every Vault view, wide and narrow, light and dark", async () => {
  for (const view of Object.keys(VIEWS))
    for (const width of [1440, 400])
      for (const theme of ["light", "dark"] as const)
        await take(view, width, theme, `vault-${view}-${width}-${theme}`);
}, 300_000);

test("an open note at 150% text", async () => {
  const { revision } = await api("settings");
  await api("settings", "PATCH", {
    command_id: crypto.randomUUID(),
    expected_revision: revision,
    changes: { "accessibility.font_scale": 1.5 },
  });
  for (const theme of ["light", "dark"] as const)
    await take("reader", 400, theme, `vault-reader-400-${theme}-scale-1_5`);
}, 120_000);
