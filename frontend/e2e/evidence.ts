/**
 * Evidence for a failed browser test: a viewport picture (.png) and the page's logs (.json) of
 * every page the test still has open, taken in the runner's `onTaskFinished`, which Vitest calls
 * after the test body and before any `afterEach` or `afterAll` stops a server or a browser.
 * A passing test writes nothing.
 *
 * Where: `evidenceDir()` (`frontend/test-results/e2e-evidence`, git-ignored; `VIKI_E2E_EVIDENCE`
 * moves it), emptied once per run by `evidenceDir.ts`. Files are `<file>--<test>.json` and
 * `<file>--<test>.png`, with `.2.png` and on for further pictures.
 *
 * What: `launchEdge` hands every browser to `watchBrowser`, which records each page's console
 * errors and warnings, page errors, failed requests and responses of 400 and up. A page that
 * closes inside the test body, as the `finally` blocks do, takes a picture at the close; it is
 * kept only if the test then fails. Pictures per failed test: open pages first (those opened by
 * this test or before any test, as `beforeAll` does), then close-time pictures, newest first.
 *
 * Caps: 50 entries per list (the latest kept, the rest counted in `dropped`), 500 characters per
 * entry, 4 pictures per test, the latest 4 close-time pictures held in memory, 5 s per picture
 * of an open page, 1 s per close-time picture, and no writes once the folder holds 50 `.json`.
 * A passing test that closes a stuck page waits at most about 1 s for its close-time picture; a
 * picture that times out is kept as `picture: null` with the page's logs. Every evidence error
 * is one `console.error` line, never a test failure.
 *
 * Not captured: a failure raised by an after-hook; a failure raised in `beforeAll` (the runner
 * never reaches `onTaskFinished` for those tests); `test.concurrent`; `context.close()` or
 * `browser.close()` inside a test body; a page an earlier test opened and left open. A page
 * opened in an after-hook counts as opened before any test, so a later failure of the file
 * shows it.
 *
 * The runner's module instance and a test file's are not the same one, so the shared state lives
 * on `globalThis`.
 */
// This test-local Node API is outside the shared harness's small node.d.ts contract.
// @ts-expect-error test-local Node API
import { mkdir, readdir, writeFile } from "node:fs/promises";
import type { Browser, Page } from "playwright-core";
import { type RunnerTask, type RunnerTestCase, TestRunner, type TestTryOptions } from "vitest";
import { evidenceDir } from "./evidenceDir";

const MAX_ENTRIES = 50;
const ENTRY_CHARS = 500;
const MAX_PICTURES = 4;
const MAX_JSON_FILES = 50;
const SHOT_TIMEOUT_MS = 5_000;
// A passing test pays this wait whenever it closes a page that cannot paint, so it is short.
const CLOSE_SHOT_TIMEOUT_MS = 1_000;

type Entry = Record<string, string | number>;
type ListName = "console" | "pageErrors" | "failedRequests" | "badResponses";
type Lists = Record<ListName, Entry[]>;

interface PageRecord {
  openedBy: string | undefined;
  lists: Lists;
  dropped: Record<ListName, number>;
}

export interface Capture extends Lists {
  phase: "open" | "closing";
  picture: Uint8Array | null;
  url: string;
  capturedAt: string;
  dropped: Record<ListName, number>;
}

interface State {
  browsers: Set<Browser>;
  pages: WeakMap<Page, PageRecord>;
  current: RunnerTask | undefined;
  pending: Capture[];
}

const KEY = Symbol.for("viki-agent.e2e-evidence");
const shared = globalThis as unknown as Record<symbol, State | undefined>;
const state: State = shared[KEY] ?? {
  browsers: new Set(),
  pages: new WeakMap(),
  current: undefined,
  pending: [],
};
shared[KEY] = state;

function oops(what: string, error: unknown): void {
  console.error(`e2e evidence: ${what}: ${String(error).slice(0, 300)}`);
}

function record(rec: PageRecord, list: ListName, entry: Entry): void {
  const clipped: Entry = {};
  for (const [key, value] of Object.entries(entry)) {
    clipped[key] = typeof value === "string" ? value.slice(0, ENTRY_CHARS) : value;
  }
  const items = rec.lists[list];
  items.push(clipped);
  if (items.length > MAX_ENTRIES) {
    items.shift();
    rec.dropped[list]++;
  }
}

function watchPage(page: Page): void {
  if (state.pages.has(page)) return;
  const rec: PageRecord = {
    openedBy: state.current?.id,
    lists: { console: [], pageErrors: [], failedRequests: [], badResponses: [] },
    dropped: { console: 0, pageErrors: 0, failedRequests: 0, badResponses: 0 },
  };
  state.pages.set(page, rec);
  const at = () => new Date().toISOString();
  page.on("console", (message) => {
    if (message.type() !== "error" && message.type() !== "warning") return;
    const where = message.location();
    record(rec, "console", {
      at: at(),
      type: message.type(),
      text: message.text(),
      location: `${where.url}:${where.lineNumber}:${where.columnNumber}`,
    });
  });
  page.on("pageerror", (error) => record(rec, "pageErrors", { at: at(), text: error.message }));
  page.on("requestfailed", (request) =>
    record(rec, "failedRequests", {
      at: at(),
      method: request.method(),
      url: request.url(),
      failure: request.failure()?.errorText ?? "",
    }),
  );
  page.on("response", (response) => {
    if (response.status() < 400) return;
    record(rec, "badResponses", {
      at: at(),
      status: response.status(),
      method: response.request().method(),
      url: response.url(),
    });
  });
  const close = page.close.bind(page);
  page.close = async (options) => {
    if (state.current && !page.isClosed()) {
      state.pending.push(await capture(page, rec, "closing", CLOSE_SHOT_TIMEOUT_MS));
      state.pending = state.pending.slice(-MAX_PICTURES);
    }
    return close(options);
  };
}

/**
 * Watch every page this browser opens, in any context, popups included. Idempotent. Returns the
 * same browser, so `launchEdge` can wrap its result.
 */
export function watchBrowser(browser: Browser): Browser {
  if (state.browsers.has(browser)) return browser;
  state.browsers.add(browser);
  browser.on("disconnected", () => state.browsers.delete(browser));
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    context.on("page", watchPage);
    return context;
  };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => {
    const page = await newPage(options);
    page.context().on("page", watchPage); // its popups: this page owns a context of its own
    watchPage(page);
    return page;
  };
  return browser;
}

async function capture(
  page: Page,
  rec: PageRecord,
  phase: Capture["phase"],
  timeout = SHOT_TIMEOUT_MS,
): Promise<Capture> {
  const capturedAt = new Date().toISOString();
  let picture: Uint8Array | null = null;
  try {
    picture = await page.screenshot({ timeout });
  } catch (error) {
    oops("picture failed", error);
  }
  return {
    phase,
    picture,
    url: page.url().slice(0, ENTRY_CHARS),
    capturedAt,
    console: [...rec.lists.console],
    pageErrors: [...rec.lists.pageErrors],
    failedRequests: [...rec.lists.failedRequests],
    badResponses: [...rec.lists.badResponses],
    dropped: { ...rec.dropped },
  };
}

async function gather(testId: string): Promise<Capture[]> {
  const targets: [Page, PageRecord][] = [];
  for (const browser of state.browsers) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        const rec = state.pages.get(page);
        if (!rec || page.isClosed()) continue;
        if (rec.openedBy !== undefined && rec.openedBy !== testId) continue;
        targets.push([page, rec]);
      }
    }
  }
  const captures: Capture[] = [];
  for (const [page, rec] of targets.slice(0, MAX_PICTURES)) {
    captures.push(await capture(page, rec, "open"));
  }
  return [...captures, ...[...state.pending].reverse()].slice(0, MAX_PICTURES);
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

const dashes = (text: string) => text.replace(/^-+|-+$/g, "");

/**
 * Write the captures of one failed test: `<base>.json` and one `.png` each, `<base>.2.png` and
 * on after the first. Returns the files written; nothing for no captures or a folder that
 * already holds 50 `.json`.
 */
export async function saveEvidence(
  dir: string,
  test: {
    fullName: string;
    fullTestName?: string;
    name: string;
    file: { name: string };
    result?: { errors?: { message?: string }[] };
  },
  captures: Capture[],
): Promise<string[]> {
  if (captures.length === 0) return [];
  const shots = captures.slice(0, MAX_PICTURES);
  const taken = await namesIn(dir);
  if (taken.filter((name) => name.endsWith(".json")).length >= MAX_JSON_FILES) {
    console.error(`e2e evidence: ${dir} holds ${MAX_JSON_FILES} failures already; writing no more`);
    return [];
  }
  await mkdir(dir, { recursive: true });
  const file = test.file.name
    .replace(/\\/g, "/")
    .replace(/^e2e\//, "")
    .replace(/^scenarios\//, "")
    .replace(/\.test\.ts$/, "")
    .replace(/[^A-Za-z0-9]+/g, "-");
  const title = dashes(
    dashes((test.fullTestName ?? test.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 80),
  );
  const stem = `${file}--${title}`;
  let base = stem;
  for (let n = 2; taken.includes(`${base}.json`); n++) base = `${stem}-${n}`;
  const written: string[] = [];
  const entries: unknown[] = [];
  for (const [index, shot] of shots.entries()) {
    const { phase, picture, ...rest } = shot;
    const png = index === 0 ? `${base}.png` : `${base}.${index + 1}.png`;
    if (picture) {
      await writeFile(`${dir}/${png}`, picture);
      written.push(png);
    }
    entries.push({ phase, picture: picture ? png : null, ...rest });
  }
  const report = {
    test: test.fullName,
    file: test.file.name,
    errors: (test.result?.errors ?? []).slice(0, 3).map((e) => (e.message ?? "").slice(0, 2000)),
    captures: entries,
  };
  await writeFile(`${dir}/${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  written.push(`${base}.json`);
  return written;
}

/** The Vitest runner (`config.runner`): the default Vitest runner plus the capture. */
export default class EvidenceRunner extends TestRunner {
  override onBeforeTryTask(test: RunnerTask, options: TestTryOptions): void {
    super.onBeforeTryTask(test, options);
    state.current = test;
    state.pending = [];
  }

  async onTaskFinished(test: RunnerTestCase): Promise<void> {
    try {
      if (test.result?.state !== "fail") return;
      await saveEvidence(evidenceDir(), test, await gather(test.id));
    } catch (error) {
      oops("could not save", error);
    } finally {
      state.current = undefined;
      state.pending = [];
    }
  }
}
