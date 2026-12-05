import { expect, test, vi } from "vitest";
import { createStorageApi, STORAGE_REFUSALS, StorageApiError } from "./storageApi";

const W = "33333333-3333-4333-8333-333333333333";
const X = "44444444-4444-4444-8444-444444444444";
const TOKEN = "A".repeat(43);
const AT = "2026-12-05T10:00:00.000Z";
const JSON_HEADERS = { authorization: "Bearer tok", "content-type": "application/json" };

const row = (over: Record<string, unknown> = {}) => ({
  worktree_id: W,
  workspace_id: "ws-1",
  in_home: true,
  tree_bytes: 2254857830,
  scratch_bytes: 325058560,
  measured_at: AT,
  state: "measured",
  ...over,
});
const pending = (over: Record<string, unknown> = {}) =>
  row({
    worktree_id: X,
    in_home: false,
    tree_bytes: null,
    scratch_bytes: null,
    measured_at: null,
    state: "pending",
    ...over,
  });
const home = (over: Record<string, unknown> = {}) => ({
  bytes: 15246245478,
  complete: true,
  free_bytes: 65498251264,
  floor_bytes: 5368709120,
  budget_bytes: 21474836480,
  over_budget: false,
  ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
  measured_at: AT,
  measuring: false,
  work_home: home(),
  session_temp: { bytes: 120000000, folders: 3 },
  worktrees: [row(), pending()],
  ...over,
});
const plan = (over: Record<string, unknown> = {}) => ({
  token: TOKEN,
  expires_at: AT,
  bytes: 3328599654,
  worktrees: [
    {
      worktree_id: W,
      workspace_id: "ws-1",
      bytes: 2100000000,
      entries: [
        { name: "node_modules/", bytes: 1900000000 },
        { name: "dist/", bytes: 200000000 },
      ],
      more: 0,
    },
  ],
  skipped: [{ worktree_id: X, reason: "include_unreadable" }],
  ...over,
});
const done = (over: Record<string, unknown> = {}) => ({
  bytes: 2100000000,
  worktrees: [
    { worktree_id: W, outcome: "reclaimed", bytes: 2100000000, deleted: 2, left: 0 },
    { worktree_id: X, outcome: "skipped", reason: "live", bytes: 0, deleted: 0, left: 0 },
  ],
  ...over,
});

function reply(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}
const call = (fetchImpl: typeof fetch) =>
  vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof StorageApiError ? error.code : "other"),
  );
const refusal = (c: string) => ({ error: { code: c, message: "m" } });

test("read GETs the report with the window token and parses every field", async () => {
  const fetchImpl = reply(report());
  const parsed = await createStorageApi("tok", fetchImpl).read();
  expect(parsed).toEqual(report());
  const [url, init] = call(fetchImpl);
  expect(url).toBe("/api/v2/storage");
  expect(init.method ?? "GET").toBe("GET");
  expect(init.headers).toEqual({ authorization: "Bearer tok" });
});

test("read keeps the nulls of an unmeasured, incomplete report", async () => {
  const answer = report({
    measured_at: null,
    measuring: true,
    work_home: home({
      bytes: null,
      complete: false,
      free_bytes: null,
      budget_bytes: null,
      over_budget: false,
    }),
    session_temp: { bytes: null, folders: 0 },
    worktrees: [
      pending(),
      row({ state: "incomplete", tree_bytes: null, scratch_bytes: null, measured_at: null }),
    ],
  });
  expect(await createStorageApi("tok", reply(answer)).read()).toEqual(answer);
});

test("a measured row may lack scratch, an unmeasured row may not carry sizes", async () => {
  const ok = report({ worktrees: [row({ scratch_bytes: null })] });
  expect(await createStorageApi("tok", reply(ok)).read()).toEqual(ok);
  for (const bad of [
    row({ tree_bytes: null }),
    row({ measured_at: null }),
    pending({ tree_bytes: 5 }),
    pending({ scratch_bytes: 5 }),
    pending({ measured_at: AT }),
    row({ state: "stale" }),
  ])
    expect(await code(createStorageApi("tok", reply(report({ worktrees: [bad] }))).read())).toBe(
      "unavailable",
    );
});

test("read rejects a malformed report field by field", async () => {
  const bads: Record<string, unknown>[] = [
    report({ measuring: "no" }),
    report({ measured_at: 5 }),
    report({ measured_at: "yesterday" }),
    report({ work_home: home({ bytes: -1 }) }),
    report({ work_home: home({ bytes: 1.5 }) }),
    report({ work_home: home({ complete: 1 }) }),
    report({ work_home: home({ floor_bytes: null }) }),
    report({ work_home: home({ over_budget: null }) }),
    report({ work_home: null }),
    report({ session_temp: { bytes: 1, folders: -1 } }),
    report({ session_temp: { bytes: "1", folders: 1 } }),
    report({ worktrees: "none" }),
    report({ worktrees: [row({ worktree_id: "../x" })] }),
    report({ worktrees: [row({ workspace_id: "" })] }),
    report({ worktrees: [row({ in_home: "yes" })] }),
  ];
  for (const bad of bads)
    expect(await code(createStorageApi("tok", reply(bad)).read())).toBe("unavailable");
  expect(await code(createStorageApi("tok", reply([])).read())).toBe("unavailable");
});

test("the window never receives a path: a row's extra path field is dropped", async () => {
  const parsed = await createStorageApi(
    "tok",
    reply(report({ worktrees: [row({ path: "C:/secret" })] })),
  ).read();
  expect(JSON.stringify(parsed)).not.toContain("secret");
});

test("preview POSTs an empty object and parses the plan", async () => {
  const fetchImpl = reply(plan());
  expect(await createStorageApi("tok", fetchImpl).preview()).toEqual(plan());
  const [url, init] = call(fetchImpl);
  expect(url).toBe("/api/v2/storage/reclaim/preview");
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(init.body).toBe("{}");
});

test("preview with nothing reclaimable has no token and no expiry", async () => {
  const empty = plan({ token: null, expires_at: null, bytes: 0, worktrees: [], skipped: [] });
  expect(await createStorageApi("tok", reply(empty)).preview()).toEqual(empty);
});

test("preview accepts any lowercase snake skip reason and rejects others", async () => {
  const good = plan({
    skipped: [
      { worktree_id: W, reason: "recent" },
      { worktree_id: X, reason: "brand_new_reason" },
    ],
  });
  expect(await createStorageApi("tok", reply(good)).preview()).toEqual(good);
  for (const reason of ["Recent", "a-b", "", "x1", 5, null])
    expect(
      await code(
        createStorageApi("tok", reply(plan({ skipped: [{ worktree_id: W, reason }] }))).preview(),
      ),
    ).toBe("unavailable");
});

test("preview rejects a malformed plan", async () => {
  const tree = plan().worktrees[0];
  const bads = [
    plan({ token: "short" }),
    plan({ token: `${"A".repeat(42)}!` }),
    plan({ token: null }),
    plan({ expires_at: null }),
    plan({ bytes: -5 }),
    plan({ worktrees: [{ ...tree, more: -1 }] }),
    plan({ worktrees: [{ ...tree, more: 1.5 }] }),
    plan({ worktrees: [{ ...tree, entries: [{ name: "", bytes: 1 }] }] }),
    plan({ worktrees: [{ ...tree, entries: [{ name: "dist/", bytes: null }] }] }),
    plan({ worktrees: [{ ...tree, entries: "x" }] }),
    plan({ worktrees: [{ ...tree, worktree_id: "nope" }] }),
    plan({ skipped: "x" }),
  ];
  for (const bad of bads)
    expect(await code(createStorageApi("tok", reply(bad)).preview())).toBe("unavailable");
});

test("preview entries and more are kept as sent", async () => {
  const tree = { ...plan().worktrees[0], more: 7 };
  const answer = plan({ worktrees: [tree] });
  expect((await createStorageApi("tok", reply(answer)).preview()).worktrees[0]?.more).toBe(7);
});

test("reclaim POSTs exactly the token and parses all three outcomes", async () => {
  const answer = done({
    worktrees: [
      { worktree_id: W, outcome: "reclaimed", bytes: 5, deleted: 2, left: 0 },
      { worktree_id: X, outcome: "partial", bytes: 3, deleted: 1, left: 1 },
      { worktree_id: W, outcome: "skipped", reason: "live", bytes: 0, deleted: 0, left: 0 },
    ],
  });
  const fetchImpl = reply(answer);
  expect(await createStorageApi("tok", fetchImpl).reclaim(TOKEN)).toEqual(answer);
  const [url, init] = call(fetchImpl);
  expect(url).toBe("/api/v2/storage/reclaim");
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual({ token: TOKEN });
});

test("reclaim refuses a malformed token locally", async () => {
  const fetchImpl = reply(done());
  const api = createStorageApi("tok", fetchImpl);
  for (const bad of ["", "short", `${"A".repeat(42)}/`, 5 as never])
    expect(await code(api.reclaim(bad))).toBe("invalid_body");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("reclaim rejects a malformed outcome", async () => {
  const one = (over: Record<string, unknown>) =>
    done({
      worktrees: [{ worktree_id: W, outcome: "reclaimed", bytes: 1, deleted: 1, left: 0, ...over }],
    });
  const bads = [
    one({ outcome: "gone" }),
    one({ outcome: "skipped" }),
    one({ outcome: "skipped", reason: "No Way" }),
    one({ deleted: -1 }),
    one({ left: "0" }),
    one({ bytes: null }),
    done({ bytes: -1 }),
    done({ worktrees: {} }),
  ];
  for (const bad of bads)
    expect(await code(createStorageApi("tok", reply(bad)).reclaim(TOKEN))).toBe("unavailable");
});

test("every refusal code arrives as StorageApiError(code), listed or not", async () => {
  for (const c of [...STORAGE_REFUSALS, "something_new"]) {
    const api = createStorageApi("tok", reply(refusal(c), 409));
    expect(await code(api.read())).toBe(c);
    expect(await code(api.preview())).toBe(c);
    expect(await code(api.reclaim(TOKEN))).toBe(c);
  }
  expect(STORAGE_REFUSALS).toEqual(
    expect.arrayContaining(["reclaim_expired", "reclaim_busy", "invalid_body", "overloaded"]),
  );
});

test("a 404 or 405 with no code reads as not_found, other failures as unavailable", async () => {
  for (const status of [404, 405])
    expect(await code(createStorageApi("tok", reply({}, status)).read())).toBe("not_found");
  const html = vi.fn(async () => new Response("<html>", { status: 404 })) as typeof fetch;
  expect(await code(createStorageApi("tok", html).preview())).toBe("not_found");
  expect(await code(createStorageApi("tok", reply({}, 500)).read())).toBe("unavailable");
  expect(await code(createStorageApi("tok", reply({ error: {} }, 500)).reclaim(TOKEN))).toBe(
    "unavailable",
  );
  const down = vi.fn(async () => {
    throw new TypeError("offline");
  }) as typeof fetch;
  await expect(createStorageApi("tok", down).read()).rejects.toThrow();
});

test("a coded 404 keeps its code", async () => {
  expect(
    await code(createStorageApi("tok", reply(refusal("reclaim_expired"), 404)).reclaim(TOKEN)),
  ).toBe("reclaim_expired");
});

test("an aborted signal cancels before and during the call", async () => {
  const fetchImpl = reply(report());
  const gone = new AbortController();
  gone.abort();
  await expect(createStorageApi("tok", fetchImpl).read(gone.signal)).rejects.toThrow("cancelled");
  await expect(createStorageApi("tok", fetchImpl).preview(gone.signal)).rejects.toThrow(
    "cancelled",
  );
  await expect(createStorageApi("tok", fetchImpl).reclaim(TOKEN, gone.signal)).rejects.toThrow(
    "cancelled",
  );
  expect(fetchImpl).not.toHaveBeenCalled();

  const live = new AbortController();
  const hang = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  ) as unknown as typeof fetch;
  const pendingCall = createStorageApi("tok", hang).preview(live.signal);
  live.abort();
  await expect(pendingCall).rejects.toThrow("aborted");
});

test("read, preview and reclaim time out after 15 s, 150 s and 600 s", async () => {
  vi.useFakeTimers();
  try {
    const hang = () =>
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal?.addEventListener("abort", () => reject(new Error("timed out"))),
          ),
      ) as unknown as typeof fetch;
    const cases: [
      string,
      number,
      (api: ReturnType<typeof createStorageApi>) => Promise<unknown>,
    ][] = [
      ["read", 15_000, (api) => api.read()],
      ["preview", 150_000, (api) => api.preview()],
      ["reclaim", 600_000, (api) => api.reclaim(TOKEN)],
    ];
    for (const [, ms, run] of cases) {
      let settled = false;
      const p = run(createStorageApi("tok", hang())).then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(settled).toBe(true);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("the client's own timeout is a timed_out error, the caller's abort is not", async () => {
  vi.useFakeTimers();
  try {
    const hang = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    ) as unknown as typeof fetch;
    const slow = code(createStorageApi("tok", hang).reclaim(TOKEN));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(await slow).toBe("timed_out");

    const live = new AbortController();
    const stopped = code(createStorageApi("tok", hang).reclaim(TOKEN, live.signal));
    live.abort();
    expect(await stopped).toBe("other");
  } finally {
    vi.useRealTimers();
  }
});
