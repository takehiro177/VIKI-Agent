import { expect, test, vi } from "vitest";
import { createOutsideApi } from "./outsideApi";
import { RootsApiError } from "./rootsApi";

const W = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const OID = "a".repeat(40);
const row = (over: Record<string, unknown> = {}) => ({
  path: "C:/tmp/x",
  branch: "feat/x",
  head: OID,
  class: "outside",
  verdict: "clean",
  count: null,
  lock_reason: "",
  remove: true,
  adopt: true,
  forget: false,
  unlock_needed: false,
  ...over,
});
const tree = {
  worktree_id: T,
  workspace_id: W,
  branch: "feat/x",
  base_oid: OID,
  path: "C:\\wt\\x",
  state: "ready",
  created_at: "2026-12-02T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
};

function reply(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}
const call = (fetchImpl: typeof fetch) =>
  vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof RootsApiError ? error.code : "other"),
  );
const admission = { policy_revision: 3, root_physical_id: "phys" };

test("list sends a Bearer GET and parses rows", async () => {
  const fetchImpl = reply({ rows: [row()], claude_count: 2, base: ["main"] });
  const listing = await createOutsideApi("tok", fetchImpl).list(W);
  expect(listing.claudeCount).toBe(2);
  expect(listing.base).toEqual(["main"]);
  expect(listing.rows[0]).toMatchObject({
    path: "C:/tmp/x",
    class: "outside",
    verdict: "clean",
    remove: true,
    unlockNeeded: false,
  });
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/code/${W}/outside-worktrees`);
  expect(init.method).toBe("GET");
  expect(init.headers).toEqual({ authorization: "Bearer tok" });
});

test("list maps an unknown verdict or class to unknown instead of throwing", async () => {
  const fetchImpl = reply({
    rows: [row({ class: "alien", verdict: "wat" })],
    claude_count: 0,
    base: [],
  });
  const { rows } = await createOutsideApi("tok", fetchImpl).list(W);
  expect(rows[0]?.class).toBe("unknown");
  expect(rows[0]?.verdict).toBe("unknown");
  expect(rows[0]?.remove).toBe(false);
  expect(rows[0]?.adopt).toBe(false);
  expect(rows[0]?.forget).toBe(false);
});

test("list refuses a malformed row or a missing field", async () => {
  expect(
    await code(
      createOutsideApi("t", reply({ rows: [row({ path: 4 })], claude_count: 0, base: [] })).list(W),
    ),
  ).toBe("unavailable");
  expect(await code(createOutsideApi("t", reply({ rows: [] })).list(W))).toBe("unavailable");
  expect(
    await code(createOutsideApi("t", reply({ rows: [row()], claude_count: -1, base: [] })).list(W)),
  ).toBe("unavailable");
});

test("list keeps a lock reason and strips control characters", async () => {
  const fetchImpl = reply({
    rows: [row({ verdict: "locked", lock_reason: "in use\u0007 by x" })],
    claude_count: 0,
    base: [],
  });
  const { rows } = await createOutsideApi("t", fetchImpl).list(W);
  expect(rows[0]?.lockReason).toBe("in use by x");
});

test("list reads the ignored count and names; a missing field is null and empty", async () => {
  const fetchImpl = reply({
    rows: [
      row({ ignored_count: 8, ignored: [".venv/", "docs/work/", "a\u0007b", "c", "d"] }),
      row({ ignored_count: 0, ignored: [] }),
      row({ ignored_count: null, ignored: [] }),
      row(),
    ],
    claude_count: 0,
    base: [],
  });
  const { rows } = await createOutsideApi("t", fetchImpl).list(W);
  expect(rows[0]).toMatchObject({
    ignoredCount: 8,
    ignored: [".venv/", "docs/work/", "ab", "c", "d"],
  });
  expect(rows[1]).toMatchObject({ ignoredCount: 0, ignored: [] });
  expect(rows[2]).toMatchObject({ ignoredCount: null, ignored: [] });
  expect(rows[3]).toMatchObject({ ignoredCount: null, ignored: [] });
});

test("list refuses a malformed ignored count or ignored names", async () => {
  const bad = [
    { ignored_count: -1 },
    { ignored_count: 1.5 },
    { ignored_count: "3" },
    { ignored_count: 2, ignored: "x/" },
    { ignored_count: 2, ignored: [4] },
    { ignored_count: 2, ignored: null },
    { ignored_count: 9, ignored: ["a", "b", "c", "d", "e", "f"] },
  ];
  for (const over of bad)
    expect(
      await code(
        createOutsideApi("t", reply({ rows: [row(over)], claude_count: 0, base: [] })).list(W),
      ),
    ).toBe("unavailable");
});

test("list reads the merge proof fields; absent ones are null, null and false", async () => {
  const fetchImpl = reply({
    rows: [
      row({ verdict: "merged", merge: "pr", pr_number: 42, pr_open: false }),
      row({ verdict: "merged", merge: "git", pr_number: null, pr_open: false }),
      row({ verdict: "clean", merge: null, pr_number: 7, pr_open: true }),
      row({ verdict: "locked", merge: "pr", pr_number: 9 }),
      row(),
    ],
    claude_count: 0,
    base: [],
  });
  const { rows } = await createOutsideApi("t", fetchImpl).list(W);
  expect(rows[0]).toMatchObject({ verdict: "merged", merge: "pr", prNumber: 42, prOpen: false });
  expect(rows[0]?.remove).toBe(true);
  expect(rows[1]).toMatchObject({ verdict: "merged", merge: "git", prNumber: null });
  expect(rows[2]).toMatchObject({ merge: null, prNumber: 7, prOpen: true });
  expect(rows[3]).toMatchObject({ verdict: "locked", merge: "pr", prNumber: 9, prOpen: false });
  expect(rows[4]).toMatchObject({ merge: null, prNumber: null, prOpen: false });
});

test("list reads an unknown merge kind as null and keeps the row", async () => {
  const fetchImpl = reply({
    rows: [row({ merge: "svn", pr_number: 3 })],
    claude_count: 0,
    base: [],
  });
  const { rows } = await createOutsideApi("t", fetchImpl).list(W);
  expect(rows[0]).toMatchObject({ merge: null, prNumber: 3, verdict: "clean", remove: true });
});

test("list reads a pr_number that is not a positive integer as null", async () => {
  for (const bad of [0, -4, 1.5, "7", [], {}, Number.MAX_SAFE_INTEGER + 2]) {
    const fetchImpl = reply({ rows: [row({ pr_number: bad })], claude_count: 0, base: [] });
    const { rows } = await createOutsideApi("t", fetchImpl).list(W);
    expect(rows[0]?.prNumber).toBeNull();
  }
});

test("list refuses a merge or pr_open of the wrong type", async () => {
  for (const over of [
    { merge: 1 },
    { merge: [] },
    { merge: true },
    { pr_open: "yes" },
    { pr_open: null },
  ])
    expect(
      await code(
        createOutsideApi("t", reply({ rows: [row(over)], claude_count: 0, base: [] })).list(W),
      ),
    ).toBe("unavailable");
});

test("list reads a new verdict as unknown with no actions, even beside a merge proof", async () => {
  const fetchImpl = reply({
    rows: [row({ verdict: "merged_later", merge: "pr", pr_number: 5, pr_open: true })],
    claude_count: 0,
    base: [],
  });
  const { rows } = await createOutsideApi("t", fetchImpl).list(W);
  expect(rows[0]).toMatchObject({
    verdict: "unknown",
    remove: false,
    adopt: false,
    forget: false,
    unlockNeeded: false,
    merge: "pr",
    prNumber: 5,
  });
});

test("remove reads the pr_open reason", async () => {
  const api = createOutsideApi("t", reply({ outcome: "kept", reason: "pr_open" }));
  expect(
    await api.remove(W, {
      ...admission,
      path: "p",
      head: OID,
      unlock: false,
      ignoredCount: null,
    }),
  ).toEqual({ outcome: "kept", reason: "pr_open", ignoredCount: null });
});

test("remove reads the protected_inside reason", async () => {
  const api = createOutsideApi("t", reply({ outcome: "kept", reason: "protected_inside" }));
  expect(
    await api.remove(W, {
      ...admission,
      path: "p",
      head: OID,
      unlock: false,
      ignoredCount: null,
    }),
  ).toEqual({ outcome: "kept", reason: "protected_inside", ignoredCount: null });
});

test("list rejects a bad workspace id", async () => {
  expect(await code(createOutsideApi("t", reply({})).list("nope"))).toBe("invalid_workspace");
});

test("remove posts exactly the body and parses the outcome", async () => {
  const fetchImpl = reply({ outcome: "archived", reason: null });
  const sent = {
    ...admission,
    path: "C:/tmp/x",
    head: OID,
    unlock: false,
    ignoredCount: 3,
    extra: 1,
  };
  expect(await createOutsideApi("tok", fetchImpl).remove(W, sent)).toEqual({
    outcome: "archived",
    reason: null,
    ignoredCount: null,
  });
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/code/${W}/outside-worktrees/remove`);
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body as string)).toEqual({
    policy_revision: 3,
    root_physical_id: "phys",
    path: "C:/tmp/x",
    head: OID,
    unlock: false,
    ignored_count: 3,
  });
});

test("remove sends the listed ignored count, or null when the row did not read it", async () => {
  const body = async (ignoredCount: number | null) => {
    const fetchImpl = reply({ outcome: "removed", reason: null });
    await createOutsideApi("t", fetchImpl).remove(W, {
      ...admission,
      path: "p",
      head: OID,
      unlock: true,
      ignoredCount,
    });
    return JSON.parse(call(fetchImpl)[1].body as string);
  };
  expect((await body(0)).ignored_count).toBe(0);
  expect((await body(12)).ignored_count).toBe(12);
  expect((await body(null)).ignored_count).toBeNull();
});

test("list reads a submodule verdict and drops any action the row claims", async () => {
  const fetchImpl = reply({
    rows: [
      row({ verdict: "submodule", remove: true, adopt: true, forget: true, unlock_needed: true }),
    ],
    claude_count: 0,
    base: [],
  });
  const { rows } = await createOutsideApi("tok", fetchImpl).list(W);
  expect(rows[0]?.verdict).toBe("submodule");
  expect(rows[0]).toMatchObject({
    remove: false,
    adopt: false,
    forget: false,
    unlockNeeded: false,
  });
});

test("remove accepts forgotten and an unknown reason string", async () => {
  const api = createOutsideApi("t", reply({ outcome: "kept", reason: "brand_new" }));
  const answer = await api.remove(W, {
    ...admission,
    path: "p",
    head: OID,
    unlock: true,
    ignoredCount: null,
  });
  expect(answer).toEqual({ outcome: "kept", reason: "unknown", ignoredCount: null });
  const gone = createOutsideApi("t", reply({ outcome: "forgotten", reason: null }));
  expect(
    (
      await gone.remove(W, {
        ...admission,
        path: "p",
        head: OID,
        unlock: false,
        ignoredCount: null,
      })
    ).outcome,
  ).toBe("forgotten");
});

test("remove reads the ignored count strictly; a missing field is null", async () => {
  const send = { ...admission, path: "p", head: OID, unlock: false, ignoredCount: null };
  const read = (body: Record<string, unknown>) =>
    createOutsideApi("t", reply({ outcome: "removed", reason: null, ...body })).remove(W, send);
  expect((await read({ ignored_count: 4 })).ignoredCount).toBe(4);
  expect((await read({ ignored_count: 0 })).ignoredCount).toBe(0);
  expect((await read({ ignored_count: null })).ignoredCount).toBeNull();
  expect((await read({})).ignoredCount).toBeNull();
  for (const bad of [-1, 2.5, "4", []])
    expect(await code(read({ ignored_count: bad }))).toBe("unavailable");
});

test("remove refuses an unknown outcome and surfaces the server code", async () => {
  const bad = createOutsideApi("t", reply({ outcome: "exploded", reason: null }));
  expect(
    await code(
      bad.remove(W, { ...admission, path: "p", head: OID, unlock: false, ignoredCount: null }),
    ),
  ).toBe("unavailable");
  const refused = createOutsideApi("t", reply({ error: { code: "locked", message: "x" } }, 409));
  expect(
    await code(
      refused.remove(W, { ...admission, path: "p", head: OID, unlock: false, ignoredCount: null }),
    ),
  ).toBe("locked");
});

test("adopt posts name and parses the worktree", async () => {
  const fetchImpl = reply({ worktree: tree }, 201);
  const answer = await createOutsideApi("tok", fetchImpl).adopt(W, {
    ...admission,
    path: "C:/tmp/x",
    name: "x",
  });
  expect(answer.worktree_id).toBe(T);
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/code/${W}/outside-worktrees/adopt`);
  expect(JSON.parse(init.body as string)).toEqual({ ...admission, path: "C:/tmp/x", name: "x" });
});

test("adopt without a name sends null", async () => {
  const fetchImpl = reply({ worktree: tree }, 201);
  await createOutsideApi("t", fetchImpl).adopt(W, { ...admission, path: "p" });
  expect(JSON.parse(call(fetchImpl)[1].body as string).name).toBeNull();
});

test("move posts to the worktree route", async () => {
  const fetchImpl = reply({ worktree: tree });
  await createOutsideApi("tok", fetchImpl).move(T, { ...admission, name: "y" });
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/worktrees/${T}/move`);
  expect(JSON.parse(init.body as string)).toEqual({ ...admission, name: "y" });
  expect(
    await code(createOutsideApi("t", reply({})).move("bad", { ...admission, name: "y" })),
  ).toBe("invalid_workspace");
});
