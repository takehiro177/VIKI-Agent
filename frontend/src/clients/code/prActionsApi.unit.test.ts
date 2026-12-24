import { expect, test, vi } from "vitest";
import {
  createPrActionsApi,
  PR_ACTION_REFUSALS,
  type PrActionBody,
  PrActionsApiError,
  type PrMergeBody,
} from "./prActionsApi";

const T = "33333333-3333-4333-8333-333333333333";
const OID = "a".repeat(40);
const URL_41 = "https://github.com/o/r/pull/41";
const JSON_HEADERS = { authorization: "Bearer tok", "content-type": "application/json" };
const base = { policy_revision: 3, root_physical_id: "1:2", head_oid: OID };
const withNumber: PrActionBody = { ...base, number: 41 };
const withBase: PrMergeBody = { ...withNumber, base: "main" };
const cleanup = (over: Record<string, unknown> = {}) => ({
  worktree_id: T,
  action: "remove",
  reason: "merged",
  idle_since: null,
  eligible_at: null,
  bytes: null,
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
    (error: unknown) => (error instanceof PrActionsApiError ? error.code : "other"),
  );
const create = { ...base, title: "Fix login redirect", base: "main" };

test("create posts the exact body, title included, and parses the new pull request", async () => {
  const fetchImpl = reply({ outcome: "created", number: 41, url: URL_41 }, 201);
  expect(await createPrActionsApi("tok", fetchImpl).create(T, create)).toEqual({
    outcome: "created",
    number: 41,
    url: URL_41,
  });
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/worktrees/${T}/pull-request/create`);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual(create);
});

test("create sends the base branch the confirm showed and refuses an empty one locally", async () => {
  const fetchImpl = reply({ outcome: "created", number: 41, url: URL_41 }, 201);
  await createPrActionsApi("tok", fetchImpl).create(T, { ...create, base: "release/2" });
  expect(JSON.parse(String(call(fetchImpl)[1].body))).toMatchObject({ base: "release/2" });
  const refused = reply({});
  const api = createPrActionsApi("tok", refused);
  for (const bad of ["", undefined, 5])
    expect(await code(api.create(T, { ...create, base: bad as never }))).toBe("invalid_body");
  expect(refused).not.toHaveBeenCalled();
});

test("create accepts a pull request whose address gh did not print", async () => {
  const answer = { outcome: "created", number: null, url: null };
  expect(await createPrActionsApi("tok", reply(answer, 201)).create(T, create)).toEqual(answer);
});

test("ready and merge post the number and the commit to their own routes", async () => {
  const ready = reply({ outcome: "ready", number: 41 });
  expect(await createPrActionsApi("tok", ready).ready(T, withNumber)).toEqual({
    outcome: "ready",
    number: 41,
  });
  expect(call(ready)[0]).toBe(`/api/v2/worktrees/${T}/pull-request/ready`);
  expect(JSON.parse(String(call(ready)[1].body))).toEqual(withNumber);

  const merged = { outcome: "merged", number: 41, cleanup: cleanup() };
  const merge = reply(merged);
  expect(await createPrActionsApi("tok", merge).merge(T, withBase)).toEqual(merged);
  expect(call(merge)[0]).toBe(`/api/v2/worktrees/${T}/pull-request/merge`);
  expect(JSON.parse(String(call(merge)[1].body))).toEqual(withBase);
});

test("merge sends the base branch the confirm showed and refuses an empty one locally", async () => {
  const fetchImpl = reply({ outcome: "queued", number: 41, cleanup: null });
  await createPrActionsApi("tok", fetchImpl).merge(T, { ...withNumber, base: "release/2" });
  expect(JSON.parse(String(call(fetchImpl)[1].body))).toMatchObject({ base: "release/2" });
  const refused = reply({});
  const api = createPrActionsApi("tok", refused);
  for (const bad of ["", undefined, 5])
    expect(await code(api.merge(T, { ...withNumber, base: bad as never }))).toBe("invalid_body");
  expect(refused).not.toHaveBeenCalled();
});

test("merge parses a kept worktree and a queued merge", async () => {
  const keep = {
    outcome: "merged",
    number: 41,
    cleanup: cleanup({ action: "keep", reason: "live" }),
  };
  expect(await createPrActionsApi("tok", reply(keep)).merge(T, withBase)).toEqual(keep);
  const queued = { outcome: "queued", number: 41, cleanup: null };
  expect(await createPrActionsApi("tok", reply(queued)).merge(T, withBase)).toEqual(queued);
});

test("an answer that is not the contract's shape is unavailable", async () => {
  const api = (body: unknown, status = 200) => createPrActionsApi("tok", reply(body, status));
  const badCreate = [
    {},
    { outcome: "ready", number: 41, url: URL_41 },
    { outcome: "created", number: 41, url: "https://example.test/o/r/pull/41" },
    { outcome: "created", number: 41, url: "https://github.com/o/r/pull/42" },
    { outcome: "created", number: 41, url: null },
    { outcome: "created", number: null, url: URL_41 },
    { outcome: "created", number: 0, url: "https://github.com/o/r/pull/0" },
    { outcome: "created", number: "41", url: URL_41 },
  ];
  for (const body of badCreate)
    expect(await code(api(body, 201).create(T, create))).toBe("unavailable");
  for (const body of [{}, { outcome: "merged", number: 41 }, { outcome: "ready", number: 0 }])
    expect(await code(api(body).ready(T, withNumber))).toBe("unavailable");
  const badMerge = [
    {},
    { outcome: "merged", number: 41 },
    { outcome: "merged", number: 41, cleanup: { ...cleanup(), action: "delete" } },
    { outcome: "merged", number: 41, cleanup: { ...cleanup(), worktree_id: "x" } },
    { outcome: "merged", number: 41, cleanup: { ...cleanup(), bytes: -1 } },
    // A queued merge has nothing to clean up yet.
    { outcome: "queued", number: 41, cleanup: cleanup() },
    { outcome: "closed", number: 41, cleanup: null },
    { outcome: "merged", number: 1.5, cleanup: null },
  ];
  for (const body of badMerge) expect(await code(api(body).merge(T, withBase))).toBe("unavailable");
  expect(await code(api("not json", 500).merge(T, withBase))).toBe("unavailable");
});

test("every refusal the server names keeps its code", async () => {
  expect(PR_ACTION_REFUSALS).toEqual(
    expect.arrayContaining([
      "bot_copy",
      "pr_busy",
      "stale_review",
      "not_pushed",
      "pr_exists",
      "no_base",
      "pr_changed",
      "create_refused",
      "ready_refused",
      "merge_refused",
      "gh_missing",
      "gh_signed_out",
      "not_github",
      "trust_required",
      "workspace_changed",
      "worktree_not_ready",
      "worktree_moved",
      "gh_timeout",
      "gh_failed",
      "merge_unconfirmed",
      "overloaded",
      "unknown_worktree",
      "invalid_body",
      "unauthorized",
      "forbidden_origin",
    ]),
  );
  for (const refusal of PR_ACTION_REFUSALS) {
    const fetchImpl = reply({ error: { code: refusal, message: "m" } }, 409);
    const api = createPrActionsApi("tok", fetchImpl);
    expect(await code(api.create(T, create))).toBe(refusal);
    expect(await code(api.ready(T, withNumber))).toBe(refusal);
    expect(await code(api.merge(T, withBase))).toBe(refusal);
  }
  // A code the client does not know is still that refusal.
  const odd = reply({ error: { code: "something_new", message: "m" } }, 409);
  expect(await code(createPrActionsApi("tok", odd).merge(T, withBase))).toBe("something_new");
});

test("a 404 or 405 without a code is an older server, a failure is unavailable", async () => {
  const text = (status: number) =>
    vi.fn(async () => new Response("x", { status })) as unknown as typeof fetch;
  for (const status of [404, 405])
    expect(await code(createPrActionsApi("tok", text(status)).merge(T, withBase))).toBe(
      "not_found",
    );
  expect(await code(createPrActionsApi("tok", text(500)).merge(T, withBase))).toBe("unavailable");
  expect(await code(createPrActionsApi("tok", reply({}, 404)).create(T, create))).toBe("not_found");
});

test("a bad worktree id is refused before any request", async () => {
  const fetchImpl = reply({});
  const api = createPrActionsApi("tok", fetchImpl);
  expect(await code(api.create("../x", create))).toBe("invalid_worktree");
  expect(await code(api.ready("nope", withNumber))).toBe("invalid_worktree");
  expect(await code(api.merge("", withBase))).toBe("invalid_worktree");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("create and ready wait 90 seconds, merge 200", async () => {
  vi.useFakeTimers();
  try {
    const hang = () =>
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ) as unknown as typeof fetch;
    const runs: [
      string,
      number,
      (api: ReturnType<typeof createPrActionsApi>) => Promise<unknown>,
    ][] = [
      ["create", 90_000, (api) => api.create(T, create)],
      ["ready", 90_000, (api) => api.ready(T, withNumber)],
      ["merge", 200_000, (api) => api.merge(T, withBase)],
    ];
    for (const [, limit, run] of runs) {
      const fetchImpl = hang();
      const pending = run(createPrActionsApi("tok", fetchImpl));
      pending.catch(() => undefined);
      const aborted = () => vi.mocked(fetchImpl).mock.calls[0]?.[1]?.signal?.aborted;
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(aborted()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(aborted()).toBe(true);
      await expect(pending).rejects.toThrow("aborted");
    }
  } finally {
    vi.useRealTimers();
  }
});

test("a cancelled signal never reaches the network", async () => {
  const fetchImpl = reply({});
  const controller = new AbortController();
  controller.abort();
  await expect(
    createPrActionsApi("tok", fetchImpl).merge(T, withBase, controller.signal),
  ).rejects.toThrow("cancelled");
  expect(fetchImpl).not.toHaveBeenCalled();
});
