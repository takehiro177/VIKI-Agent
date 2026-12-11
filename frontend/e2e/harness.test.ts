/**
 * Self-test of the evidence capture (e2e/evidence.ts) against a throwaway page, no app server.
 * Tests 1 and 2 fail on purpose (`test.fails`): the failure is what leaves the evidence that test
 * 4 then reads. Tests run in file order. Tests 1 to 4 write their evidence to a temp folder this
 * file makes; test 5 puts the variable back, so a failure of any later test leaves its evidence
 * in the run's real folder.
 */
// These test-local Node APIs are outside the shared harness's small node.d.ts contract.
// @ts-expect-error test-local Node API
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
  // @ts-expect-error test-local Node API
} from "node:http";
// @ts-expect-error test-local Node API
import { tmpdir } from "node:os";
import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { HANG_GUARD_MS, TEST_HANG_GUARD_MS } from "../src/testing/hangGuard";
import config from "../vitest.e2e.config";
import { type Capture, saveEvidence } from "./evidence";
import { emptyEvidenceDir, evidenceDir } from "./evidenceDir";
import { launchEdge, openApp, stableLayout } from "./harness";

// The browser itself may log "Failed to load resource" for the 404, before or after the probe's
// own lines, so nothing below depends on where it falls.
const PROBE_PAGE = `<!doctype html><title>probe</title><link rel="icon" href="data:,"><h1>probe</h1>
<script>
setTimeout(() => { throw new Error("probe page error"); }, 0);
fetch("/missing").then(() => {
  for (let i = 0; i < 60; i++) console.error("probe line " + i);
  console.error("probe long " + "x".repeat(590));
});
</script>`;

let root = "";
let before: string | undefined;
let browser: Browser | undefined;
let server: HttpServer | undefined;
const stops: number[] = [];

beforeAll(async () => {
  root = await mkdtemp(`${tmpdir()}/viki-e2e-evidence-`);
  before = process.env.VIKI_E2E_EVIDENCE;
  process.env.VIKI_E2E_EVIDENCE = `${root}/run/e2e-evidence`;
  browser = await launchEdge();
});

function restoreEvidenceEnv(): void {
  if (before === undefined) delete process.env.VIKI_E2E_EVIDENCE;
  else process.env.VIKI_E2E_EVIDENCE = before;
}

afterAll(async () => {
  restoreEvidenceEnv();
  await browser?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

// The stand-in for a scenario file's afterEach: the evidence must exist before this runs.
afterEach(async () => {
  stops.push(Date.now());
  const old = server;
  server = undefined;
  if (!old) return;
  await new Promise<void>((resolve, reject) => {
    old.close((error?: Error) => (error ? reject(error) : resolve()));
    old.closeAllConnections();
  });
});

async function startProbe(): Promise<string> {
  const probe: HttpServer = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(PROBE_PAGE);
    } else {
      response.writeHead(404, { "Content-Type": "text/plain" });
      response.end("missing");
    }
  });
  server = probe;
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(probe.address() as { port: number }).port}/`;
}

async function newProbePage(): Promise<Page> {
  if (!browser) throw new Error("Edge did not launch");
  return browser.newPage();
}

/** Open the probe page and wait until everything the evidence must hold has happened. */
async function loadProbe(page: Page): Promise<void> {
  const url = await startProbe();
  const seen = Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/missing")),
    page.waitForEvent("pageerror"),
    page.waitForEvent("console", {
      predicate: (message) => message.text().startsWith("probe long"),
    }),
  ]);
  await page.goto(url);
  await seen;
}

const OPEN = "a-failed-test-s-open-page-is-captured-before-aftereach-stops-its-server";
const CLOSED = "a-failed-test-s-page-closed-in-finally-keeps-its-closing-picture";

test.fails("a failed test's open page is captured before afterEach stops its server", async () => {
  const page = await newProbePage();
  await loadProbe(page);
  throw new Error("probe failure");
});

test.fails("a failed test's page closed in finally keeps its closing picture", async () => {
  const page = await newProbePage();
  try {
    await loadProbe(page);
    throw new Error("probe failure");
  } finally {
    await page.close();
  }
});

test("a passing test that closes its page leaves nothing", async () => {
  const page = await newProbePage();
  await loadProbe(page);
  await page.close();
});

interface Report {
  file: string;
  errors: string[];
  captures: (Omit<Capture, "picture"> & { picture: string | null })[];
}

function blankShot(): Capture {
  return {
    phase: "open",
    picture: null,
    url: "about:blank",
    capturedAt: new Date().toISOString(),
    console: [],
    pageErrors: [],
    failedRequests: [],
    badResponses: [],
    dropped: { console: 0, pageErrors: 0, failedRequests: 0, badResponses: 0 },
  };
}

const FAILED_TEST = { fullName: "t", name: "t", file: { name: "e2e/harness.test.ts" } };

async function report(base: string): Promise<Report> {
  return JSON.parse(await readFile(`${evidenceDir()}/${base}.json`, "utf8")) as Report;
}

async function isPng(base: string): Promise<boolean> {
  const bytes: Uint8Array = await readFile(`${evidenceDir()}/${base}.png`);
  return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, at) => bytes[at] === byte);
}

test("only the two failures left evidence", async () => {
  const first = `harness--${OPEN}`;
  const second = `harness--${CLOSED}`;
  expect(((await readdir(evidenceDir())) as string[]).sort()).toEqual(
    [`${first}.json`, `${first}.png`, `${second}.json`, `${second}.png`].sort(),
  );

  const firstReport = await report(first);
  expect(firstReport.file).toContain("harness.test.ts");
  expect(firstReport.errors[0]).toContain("probe failure");
  const opened = firstReport.captures;
  expect(opened).toHaveLength(1);
  const [shot] = opened;
  expect(shot?.phase).toBe("open");
  // The save came before the first afterEach stopped its server.
  expect(Date.parse(shot?.capturedAt ?? "")).toBeLessThan(stops[0] ?? 0);
  expect(shot?.console).toHaveLength(50);
  const lines = (shot?.console ?? []).filter((entry) =>
    String(entry.text).startsWith("probe line"),
  );
  expect(lines.at(-1)?.text).toBe("probe line 59");
  expect(shot?.dropped.console).toBeGreaterThanOrEqual(10);
  // One 600-character line went in; entries are cut to 500.
  const long = (shot?.console ?? []).filter((entry) => String(entry.text).startsWith("probe long"));
  expect(long.map((entry) => String(entry.text).length)).toEqual([500]);
  expect(shot?.pageErrors.map((entry) => entry.text)).toContain("probe page error");
  const missing = shot?.badResponses.find((entry) => String(entry.url).endsWith("/missing"));
  expect(missing?.status).toBe(404);

  const closed = (await report(second)).captures;
  expect(closed).toHaveLength(1);
  expect(closed[0]?.phase).toBe("closing");

  expect(await isPng(first)).toBe(true);
  expect(await isPng(second)).toBe(true);
});

test("the folder is emptied only by name and kind, and a full folder takes no more", async () => {
  // Tests 1 to 4 are done with the temp folder: later failures go to the run's real folder.
  restoreEvidenceEnv();
  const mine = `${root}/e2e-evidence`;
  const rerun = `${root}/e2e-evidence-rerun`;
  const photos = `${root}/e2e-evidence-photos`;
  const other = `${root}/other`;
  await mkdir(`${mine}/sub`, { recursive: true });
  for (const dir of [rerun, photos, other]) await mkdir(dir, { recursive: true });
  for (const path of [
    `${mine}/a.png`,
    `${mine}/b.json`,
    `${mine}/keep.txt`,
    `${mine}/sub/c.png`,
    `${rerun}/r.png`,
    `${photos}/p.png`,
    `${other}/d.png`,
    `${other}/e.json`,
  ]) {
    await writeFile(path, "x");
  }
  // Only the two exact names are emptied: a lookalike and an unrelated folder stay whole.
  await emptyEvidenceDir(other);
  await emptyEvidenceDir(photos);
  expect(((await readdir(other)) as string[]).sort()).toEqual(["d.png", "e.json"]);
  expect(await readdir(photos)).toEqual(["p.png"]);
  await emptyEvidenceDir(mine);
  await emptyEvidenceDir(rerun);
  expect(((await readdir(mine)) as string[]).sort()).toEqual(["keep.txt", "sub"]);
  expect(await readdir(`${mine}/sub`)).toEqual(["c.png"]);
  expect(await readdir(rerun)).toEqual([]);

  const full = `${root}/full/e2e-evidence`;
  await mkdir(full, { recursive: true });
  for (let n = 0; n < 50; n++) await writeFile(`${full}/f${n}.json`, "{}");
  expect(await saveEvidence(full, FAILED_TEST, [blankShot()])).toEqual([]);
  expect(await readdir(full)).toHaveLength(50);
});

function dataPage(body: string): string {
  return `data:text/html,${encodeURIComponent(`<!doctype html><title>t</title>${body}`)}`;
}

const GROWING_BOX = (frames: string) => `<div id="box" style="width:100px;height:20px"></div>
<script>
let n = 0;
const box = document.getElementById("box");
const step = () => {
  n++;
  box.style.width = (100 + n * 10) + "px";
  if (${frames}) requestAnimationFrame(step);
};
requestAnimationFrame(step);
</script>`;

test("openApp returns only after the page reports ready", async () => {
  if (!browser) throw new Error("Edge did not launch");
  const page = await openApp(browser, {
    url: dataPage(
      `<script>setTimeout(() => { document.documentElement.dataset.appReady = "true"; }, 300);</script>`,
    ),
  });
  expect(await page.evaluate(() => document.documentElement.dataset.appReady)).toBe("true");
});

test("openApp names the missing signal", async () => {
  if (!browser) throw new Error("Edge did not launch");
  await expect(
    openApp(browser, { url: dataPage("<h1>never ready</h1>"), timeout: 1_000 }),
  ).rejects.toThrow(/data-app-ready/);
});

test("stableLayout waits for motion to stop", async () => {
  const page = await newProbePage();
  await page.goto(dataPage(GROWING_BOX("n < 20")));
  await stableLayout(page, ["#box"]);
  expect(await page.evaluate(() => document.getElementById("box")?.offsetWidth)).toBe(300);
});

test("stableLayout gives up on endless motion", async () => {
  const page = await newProbePage();
  await page.goto(dataPage(GROWING_BOX("true")));
  await expect(stableLayout(page, ["#box"], 1_000)).rejects.toThrow(/#box/);
});

test("saveEvidence writes at most four pictures for one test", async () => {
  const dir = `${root}/cap/e2e-evidence`;
  const shots = Array.from({ length: 6 }, (_, n) => ({
    ...blankShot(),
    picture: new Uint8Array([n]),
  }));
  const written = (await saveEvidence(dir, FAILED_TEST, shots)).sort();
  const base = "harness--t";
  expect(written).toEqual(
    [`${base}.json`, `${base}.png`, `${base}.2.png`, `${base}.3.png`, `${base}.4.png`].sort(),
  );
  expect(((await readdir(dir)) as string[]).sort()).toEqual(written);
  const saved = JSON.parse(await readFile(`${dir}/${base}.json`, "utf8")) as Report;
  expect(saved.captures).toHaveLength(4);
});

test("closing a page that never stops being busy waits about a second for its picture", async () => {
  const page = await newProbePage();
  await page.goto(dataPage("<script>setTimeout(() => { for (;;) {} }, 0);</script>"));
  const started = Date.now();
  await page.close();
  // A bound on real work, not a hang guard: the close-time picture times out at 1 s, and the
  // limit is generous so a loaded machine does not flake. With the 5 s open-page limit it fails.
  expect(Date.now() - started).toBeLessThan(4_000);
});

test("the e2e config runs the evidence runner and empties the folder at the start", () => {
  // Nothing else fails if either line leaves the config, and a runner test cannot see globalSetup.
  expect(config.test?.runner).toBe("./e2e/evidence.ts");
  expect([config.test?.globalSetup].flat()).toContain("./e2e/evidenceDir.ts");
  // The config writes its guards as literals (it cannot import source); they must stay these.
  expect(config.test?.testTimeout).toBe(TEST_HANG_GUARD_MS);
  expect(config.test?.hookTimeout).toBe(TEST_HANG_GUARD_MS);
  expect(config.test?.expect?.poll?.timeout).toBe(HANG_GUARD_MS);
});
