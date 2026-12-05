import { expect, test, vi } from "vitest";
import { createSyncApi, isOlderServer, SyncApiError } from "./syncApi";

const W = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const OID = "a".repeat(40);
const AUTH = { authorization: "Bearer tok" };
const JSON_HEADERS = { ...AUTH, "content-type": "application/json" };

const row = (over: Record<string, unknown> = {}) => ({
  worktree_id: T,
  branch: "viki/fix-login",
  head_oid: OID,
  changes: 2,
  truncated: false,
  conflicts: 0,
  operation: null,
  base_ahead: 3,
  base_behind: 1,
  remote: { name: "origin", state: "ready", ahead: 0, behind: 0, compare_url: null },
  ...over,
});
const health = (over: Record<string, unknown> = {}) => ({
  workspace_id: W,
  base: { name: "origin/main", oid: OID, remote: "origin" },
  main: { branch: "main", changes: 0, truncated: false },
  worktrees: [row(), { worktree_id: T, error: "git_unavailable" }],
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
    (error: unknown) => (error instanceof SyncApiError ? error.code : "other"),
  );

test("health parses the contract's body and sends the worktree query", async () => {
  const fetchImpl = reply(health());
  expect(await createSyncApi("tok", fetchImpl).health(W)).toEqual(health());
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/code/${W}/health`);
  expect(init.method).toBe("GET");
  expect(init.headers).toEqual(AUTH);

  const one = reply(health({ main: null, worktrees: [row()] }));
  expect((await createSyncApi("tok", one).health(W, T)).main).toBeNull();
  expect(call(one)[0]).toBe(`/api/v2/code/${W}/health?worktree=${T}`);
});

const COMPARE = "https://github.com/o/r/compare/main...viki/fix-login?quick_pull=1";

test("a health row's compare link is kept only when it is a github or gitlab page, else null", async () => {
  const remote = (compare_url: unknown) => ({
    name: "origin",
    state: "ready",
    ahead: 0,
    behind: 0,
    compare_url,
  });
  const read = async (compare_url: unknown) =>
    (
      (
        await createSyncApi(
          "tok",
          reply(health({ worktrees: [row({ remote: remote(compare_url) })] })),
        ).health(W)
      ).worktrees[0] as { remote: { compare_url: string | null } }
    ).remote.compare_url;
  expect(await read(COMPARE)).toBe(COMPARE);
  expect(await read("https://gitlab.com/o/r/-/merge_requests/new")).toBe(
    "https://gitlab.com/o/r/-/merge_requests/new",
  );
  for (const bad of [
    "http://github.com/o/r/compare/a...b",
    "https://example.test/o/r/compare/a...b",
    "https://github.com.example.test/o/r",
    "javascript:alert(1)",
    "https://github.com/o r",
    "https://github.com/",
    "",
    7,
    null,
  ]) {
    expect(await read(bad)).toBeNull();
  }
  // An older server's row has no field at all.
  const old = row({ remote: { name: "origin", state: "ready", ahead: 0, behind: 0 } });
  const parsed = await createSyncApi("tok", reply(health({ worktrees: [old] }))).health(W);
  expect((parsed.worktrees[0] as { remote: unknown }).remote).toEqual(remote(null));
});

test("health accepts the null-count shapes the contract allows", async () => {
  const body = health({
    base: null,
    worktrees: [
      row({
        base_ahead: null,
        base_behind: null,
        operation: "merge",
        conflicts: 2,
        remote: { name: null, state: "none", ahead: null, behind: null },
      }),
      row({ remote: { name: "origin", state: "unsupported", ahead: null, behind: null } }),
      // A remote whose name git itself refuses is unsupported with no name.
      row({ remote: { name: null, state: "unsupported", ahead: null, behind: null } }),
      row({ remote: { name: "origin", state: "ready", ahead: null, behind: null } }),
    ],
  });
  const parsed = await createSyncApi("tok", reply(body)).health(W);
  // Every ready or other remote parses with the link null when the row carries none.
  const rows = (body.worktrees as ReturnType<typeof row>[]).map((entry) => ({
    ...entry,
    remote: { ...entry.remote, compare_url: null },
  }));
  expect(parsed).toEqual({ ...body, worktrees: rows });
});

test("health rejects shapes the contract does not allow", async () => {
  const bad: Record<string, unknown>[] = [
    health({ workspace_id: "x" }),
    health({ base: { name: "origin/main", oid: "zz", remote: "origin" } }),
    health({ base: { name: "origin/main", oid: OID, remote: "-bad" } }),
    health({ main: { branch: "main", changes: -1, truncated: false } }),
    health({ worktrees: [row({ operation: "bisect" })] }),
    health({ worktrees: [row({ changes: 1.5 })] }),
    health({ worktrees: [row({ head_oid: "short" })] }),
    health({ worktrees: [row({ remote: { name: "origin", state: "odd", ahead: 0, behind: 0 } })] }),
    health({
      worktrees: [row({ remote: { name: "origin", state: "unsupported", ahead: 1, behind: 0 } })],
    }),
    health({
      worktrees: [row({ remote: { name: "origin", state: "none", ahead: null, behind: null } })],
    }),
    health({ worktrees: [{ worktree_id: T, error: "Made-Up" }] }),
    health({ worktrees: [{ worktree_id: T, error: "" }] }),
    health({ worktrees: [{ worktree_id: T, error: 5 }] }),
    health({ worktrees: [{ worktree_id: "x", error: "skipped" }] }),
    health({ worktrees: "none" }),
    [] as unknown as Record<string, unknown>,
  ];
  for (const body of bad) {
    expect(await code(createSyncApi("tok", reply(body)).health(W))).toBe("unavailable");
  }
});

test("a row error code the client does not know is that row's error, not a failed read", async () => {
  const codes = ["unsupported_branch", "no_commits", "unknown_worktree", "trust_required"];
  const body = health({
    worktrees: [row(), ...codes.map((error) => ({ worktree_id: T, error }))],
  });
  const read = await createSyncApi("tok", reply(body)).health(W);
  expect(read.worktrees.slice(1)).toEqual(codes.map((error) => ({ worktree_id: T, error })));
});

test("health and fetch tell an older server (404 without a code) from a refusal", async () => {
  const old = await createSyncApi("tok", reply({ detail: "Not Found" }, 404))
    .health(W)
    .catch((error: unknown) => error);
  expect(old).toBeInstanceOf(SyncApiError);
  expect((old as SyncApiError).code).toBe("not_found");
  expect(isOlderServer(old)).toBe(true);

  const fetched = await createSyncApi("tok", reply("x", 404))
    .fetch(W, { policy_revision: 3, root_physical_id: "1:2" })
    .catch((error: unknown) => error);
  expect(isOlderServer(fetched)).toBe(true);

  const typed = await createSyncApi(
    "tok",
    reply({ error: { code: "workspace_changed", message: "m" } }, 404),
  )
    .health(W)
    .catch((error: unknown) => error);
  expect((typed as SyncApiError).code).toBe("workspace_changed");
  expect(isOlderServer(typed)).toBe(false);
  expect(isOlderServer(new Error("x"))).toBe(false);
});

test("fetch posts the exact body and parses each outcome", async () => {
  const body = { policy_revision: 3, root_physical_id: "1:2" };
  for (const answer of [
    { outcome: "fetched", base: "origin/main", oid: OID },
    { outcome: "offline", base: "origin/main", oid: OID },
    { outcome: "offline", base: "origin/main", oid: null },
    { outcome: "local", base: "main", oid: OID },
  ]) {
    const fetchImpl = reply(answer);
    expect(await createSyncApi("tok", fetchImpl).fetch(W, body)).toEqual(answer);
    const [url, init] = call(fetchImpl);
    expect(url).toBe(`/api/v2/code/${W}/fetch`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual(JSON_HEADERS);
    expect(JSON.parse(String(init.body))).toEqual(body);
  }
  for (const answer of [
    { outcome: "fetched", base: "origin/main", oid: null },
    { outcome: "local", base: "main", oid: null },
    { outcome: "pushed", base: "main", oid: OID },
    { outcome: "fetched", base: 3, oid: OID },
    { outcome: "fetched", oid: OID },
  ]) {
    expect(await code(createSyncApi("tok", reply(answer)).fetch(W, body))).toBe("unavailable");
  }
});

const upBody = {
  policy_revision: 3,
  root_physical_id: "1:2",
  head_oid: OID,
  source: "base" as const,
};

test("update posts to the worktree route and parses each outcome", async () => {
  for (const answer of [
    { outcome: "merged", head_oid: "b".repeat(40), fetched: true, source: "origin/main" },
    { outcome: "up_to_date", head_oid: OID, fetched: false, source: "origin/main" },
    { outcome: "conflict", conflicts: 2, head_oid: OID, fetched: true, source: "origin/main" },
  ]) {
    const fetchImpl = reply(answer);
    expect(await createSyncApi("tok", fetchImpl).update(T, upBody)).toEqual(answer);
    const [url, init] = call(fetchImpl);
    expect(url).toBe(`/api/v2/worktrees/${T}/update`);
    expect(init.headers).toEqual(JSON_HEADERS);
    expect(JSON.parse(String(init.body))).toEqual(upBody);
  }
  for (const answer of [
    { outcome: "conflict", head_oid: OID, fetched: true, source: "origin/main" },
    { outcome: "merged", conflicts: 1, head_oid: OID, fetched: true, source: "origin/main" },
    { outcome: "merged", head_oid: "x", fetched: true, source: "origin/main" },
    { outcome: "merged", head_oid: OID, fetched: "yes", source: "origin/main" },
    { outcome: "merged", head_oid: OID, fetched: true },
    { outcome: "rebased", head_oid: OID, fetched: true, source: "origin/main" },
  ]) {
    expect(await code(createSyncApi("tok", reply(answer)).update(T, upBody))).toBe("unavailable");
  }
  expect(await code(createSyncApi("tok", reply({})).update("nope", upBody))).toBe(
    "invalid_workspace",
  );
});

test("abort posts to the worktree route and parses the outcome", async () => {
  const body = { policy_revision: 3, root_physical_id: "1:2", head_oid: OID };
  const fetchImpl = reply({ outcome: "aborted", head_oid: OID });
  expect(await createSyncApi("tok", fetchImpl).abort(T, body)).toEqual({
    outcome: "aborted",
    head_oid: OID,
  });
  expect(call(fetchImpl)[0]).toBe(`/api/v2/worktrees/${T}/abort`);
  for (const answer of [
    { outcome: "merged", head_oid: OID },
    { outcome: "aborted", head_oid: "x" },
  ]) {
    expect(await code(createSyncApi("tok", reply(answer)).abort(T, body))).toBe("unavailable");
  }
});

test("a refusal carries its typed code; anything else is unavailable", async () => {
  const refuse = (c: string) => reply({ error: { code: c, message: "m" } }, 409);
  expect(await code(createSyncApi("tok", refuse("dirty_worktree")).update(T, upBody))).toBe(
    "dirty_worktree",
  );
  expect(await code(createSyncApi("tok", reply({ nope: 1 }, 500)).update(T, upBody))).toBe(
    "unavailable",
  );
});

test("a cancelled signal never reaches the network", async () => {
  const fetchImpl = reply(health());
  const controller = new AbortController();
  controller.abort();
  await expect(createSyncApi("tok", fetchImpl).health(W, null, controller.signal)).rejects.toThrow(
    "cancelled",
  );
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("a 405 without a typed code is an older server too (static files answer a missing POST route)", async () => {
  const post = (text: string) =>
    vi.fn(
      async () => new Response(text, { status: 405, headers: { "content-type": "text/plain" } }),
    );
  const fetched = await createSyncApi("tok", post("Method Not Allowed") as typeof fetch)
    .fetch(W, { policy_revision: 3, root_physical_id: "1:2" })
    .catch((error: unknown) => error);
  expect(isOlderServer(fetched)).toBe(true);
  const updated = await createSyncApi("tok", post("Method Not Allowed") as typeof fetch)
    .update(T, upBody)
    .catch((error: unknown) => error);
  expect(isOlderServer(updated)).toBe(true);
  // A typed 405 stays that code.
  const typed = await createSyncApi("tok", reply({ error: { code: "other", message: "m" } }, 405))
    .health(W)
    .catch((error: unknown) => error);
  expect(isOlderServer(typed)).toBe(false);
});

function gate() {
  const sent: { resolve: () => void }[] = [];
  const fetchImpl = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        sent.push({
          resolve: () => resolve(new Response(JSON.stringify(health()), { status: 200 })),
        });
      }),
  ) as unknown as typeof fetch;
  return { sent, fetchImpl };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("health reads go through one queue of at most 2 in flight per api", async () => {
  const { sent, fetchImpl } = gate();
  const api = createSyncApi("tok", fetchImpl);
  const reads = [api.health(W), api.health(W), api.health(W)];
  await tick();
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  sent[0]?.resolve();
  await tick();
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  sent[1]?.resolve();
  sent[2]?.resolve();
  expect((await Promise.all(reads)).length).toBe(3);
  // Another api instance has its own queue.
  const other = gate();
  const second = createSyncApi("tok", other.fetchImpl);
  void second.health(W);
  void second.health(W);
  void second.health(W);
  await tick();
  expect(other.fetchImpl).toHaveBeenCalledTimes(2);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

test("a queued health read that is cancelled never goes out and frees nothing it did not hold", async () => {
  const { sent, fetchImpl } = gate();
  const api = createSyncApi("tok", fetchImpl);
  const first = api.health(W);
  const second = api.health(W);
  const controller = new AbortController();
  const third = api.health(W, null, controller.signal);
  await tick();
  controller.abort();
  await expect(third).rejects.toThrow("cancelled");
  const fourth = api.health(W);
  sent[0]?.resolve();
  await tick();
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  sent[1]?.resolve();
  sent[2]?.resolve();
  await Promise.all([first, second, fourth]);
});

test("an overloaded health answer is retried once after about a second, then thrown", async () => {
  vi.useFakeTimers();
  try {
    const answers = [
      new Response(JSON.stringify({ error: { code: "overloaded", message: "m" } }), {
        status: 429,
      }),
      new Response(JSON.stringify(health()), { status: 200 }),
    ];
    const fetchImpl = vi.fn(async () => answers.shift() as Response) as unknown as typeof fetch;
    const read = createSyncApi("tok", fetchImpl).health(W);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect((await read).workspace_id).toBe(W);

    const busy = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: "overloaded", message: "m" } }), {
          status: 429,
        }),
    ) as unknown as typeof fetch;
    const failed = code(createSyncApi("tok", busy).health(W));
    await vi.advanceTimersByTimeAsync(2000);
    expect(await failed).toBe("overloaded");
    expect(busy).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("update waits up to 180 seconds and fetch up to 60, past the server's worst case", async () => {
  vi.useFakeTimers();
  try {
    const hang = () =>
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ) as unknown as typeof fetch;
    const aborted = (fetchImpl: typeof fetch) =>
      vi.mocked(fetchImpl).mock.calls[0]?.[1]?.signal?.aborted;
    const update = hang();
    const slow = createSyncApi("tok", update).update(T, upBody);
    slow.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(179_999);
    expect(aborted(update)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(aborted(update)).toBe(true);
    await expect(slow).rejects.toThrow("aborted");

    const fetched = hang();
    const body = { policy_revision: 3, root_physical_id: "1:2" };
    const pending = createSyncApi("tok", fetched).fetch(W, body);
    pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(aborted(fetched)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(aborted(fetched)).toBe(true);
    await expect(pending).rejects.toThrow("aborted");
  } finally {
    vi.useRealTimers();
  }
});
