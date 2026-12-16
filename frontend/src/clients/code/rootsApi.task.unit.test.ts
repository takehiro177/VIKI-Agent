import { expect, test, vi } from "vitest";
import { createRootsApi, RootsApiError, type SessionRootJson } from "./rootsApi";

const S = "11111111-1111-4111-8111-111111111111";
const W = "22222222-2222-4222-8222-222222222222";
const X = "44444444-4444-4444-8444-444444444444";
const Y = "55555555-5555-4555-8555-555555555555";
const T = "33333333-3333-4333-8333-333333333333";
const TX = "66666666-6666-4666-8666-666666666666";
const TY = "77777777-7777-4777-8777-777777777777";
const OID = "a".repeat(40);
const tree = (worktree_id: string, workspace_id: string) => ({
  worktree_id,
  workspace_id,
  branch: "viki/task",
  base_oid: OID,
  path: `C:\\wt\\${worktree_id.slice(0, 4)}`,
  state: "ready",
  created_at: "2026-11-29T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
  origin: "ui",
  name: "task",
  purpose: "",
  pinned: false,
});
const task = {
  session_id: S,
  workspace_id: W,
  worktree_id: T,
  additional_workspace_ids: [X, Y],
  additional_worktree_ids: [TX, TY],
};
const folders = [W, X, Y].map((workspace_id, index) => ({
  workspace_id,
  policy_revision: index + 1,
  root_physical_id: `p${index}`,
}));

function reply(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}
const call = (fetchImpl: typeof fetch) =>
  vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) =>
      error instanceof RootsApiError
        ? { code: error.code, workspaceId: error.workspaceId }
        : "other",
  );

/** The client's task start; `createRootsApi` always has one. */
function start(
  fetchImpl: typeof fetch,
  list: readonly (typeof folders)[number][] = folders,
  purpose?: string,
) {
  const { startTask } = createRootsApi("tok", fetchImpl);
  if (!startTask) throw new Error("no startTask");
  return startTask({
    session_id: S,
    name: "task",
    ...(purpose === undefined ? {} : { purpose }),
    folders: list,
  });
}

test("roots accepts a task row whose every extra folder names its worktree, in order", async () => {
  const api = createRootsApi("t", reply({ roots: [task], truncated: false }));
  expect(await api.roots()).toEqual({ roots: [task], truncated: false });
});

test("today's root shapes still parse unchanged beside task rows", async () => {
  const rows = [
    { session_id: S, workspace_id: W, worktree_id: null },
    { session_id: S, workspace_id: W, worktree_id: T },
    { session_id: S, workspace_id: W, worktree_id: null, additional_workspace_ids: [X] },
    { ...task, session_id: "88888888-8888-4888-8888-888888888888" },
  ];
  expect(await createRootsApi("t", reply({ roots: rows, truncated: false })).roots()).toEqual({
    roots: rows,
    truncated: false,
  });
});

test.each([
  ["extra folders beside a worktree without worktrees", { additional_worktree_ids: undefined }],
  ["fewer worktrees than folders", { additional_worktree_ids: [TX] }],
  ["more worktrees than folders", { additional_worktree_ids: [TX, TY, T] }],
  ["worktrees without a primary worktree", { worktree_id: null }],
  ["a non-UUID worktree", { additional_worktree_ids: [TX, "bad"] }],
  ["a duplicate worktree", { additional_worktree_ids: [TX, TX] }],
  ["the primary worktree again", { additional_worktree_ids: [TX, T] }],
  ["a worktree list that is not a list", { additional_worktree_ids: TX }],
  ["worktrees with no extra folders", { additional_workspace_ids: undefined }],
])("roots refuses a malformed task row: %s", async (_, over) => {
  const row = { ...task, ...over };
  const api = createRootsApi("t", reply({ roots: [row], truncated: false }));
  expect(await refusal(api.roots())).toEqual({ code: "unavailable", workspaceId: null });
});

test("record never sends a task's worktrees: a task starts only through startTask", async () => {
  const fetchImpl = reply({});
  const sent = createRootsApi("t", fetchImpl).record(task as SessionRootJson);
  expect(await refusal(sent)).toEqual({ code: "invalid_workspace", workspaceId: null });
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("startTask posts exactly the session, name and folders, with no branch, and parses the answer", async () => {
  const worktrees = [tree(T, W), tree(TX, X), tree(TY, Y)];
  const fetchImpl = reply({ root: task, worktrees }, 201);
  const extra = folders.map((folder) => ({ ...folder, path: "C:\\secret" }));
  expect(await start(fetchImpl, extra)).toEqual({ root: task, worktrees });
  const [url, init] = call(fetchImpl);
  expect(url).toBe("/api/v2/session-roots");
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual({
    authorization: "Bearer tok",
    "content-type": "application/json",
  });
  expect(JSON.parse(init.body as string)).toEqual({
    session_id: S,
    name: "task",
    folders,
  });
});

test("startTask accepts one project and returns its registered worktree", async () => {
  const root = { session_id: S, workspace_id: W, worktree_id: T };
  const worktrees = [tree(T, W)];
  const fetchImpl = reply({ root, worktrees }, 201);
  const single = folders.slice(0, 1);
  expect(await start(fetchImpl, single)).toEqual({ root, worktrees });
  expect(JSON.parse(call(fetchImpl)[1].body as string)).toEqual({
    session_id: S,
    name: "task",
    folders: single,
  });
});

test("startTask refuses incomplete or mismatched single-project answers", async () => {
  const root = { session_id: S, workspace_id: W, worktree_id: T };
  for (const answer of [
    { root: null, worktrees: [tree(T, W)] },
    { root: { ...root, worktree_id: null }, worktrees: [] },
    { root, worktrees: [] },
    { root, worktrees: [tree(T, W), tree(TX, X)] },
    { root, worktrees: [tree(TX, W)] },
    { root, worktrees: [tree(T, X)] },
    { root, worktrees: [{ ...tree(T, W), state: "creating" }] },
  ]) {
    expect(await refusal(start(reply(answer, 201), folders.slice(0, 1)))).toEqual({
      code: "unavailable",
      workspaceId: null,
    });
  }
});

test("startTask sends a purpose when there is one, and an empty one is left out", async () => {
  const worktrees = [tree(T, W), tree(TX, X), tree(TY, Y)];
  const withPurpose = reply({ root: task, worktrees }, 201);
  await start(withPurpose, folders, "Safari login loop");
  expect(JSON.parse(call(withPurpose)[1].body as string)).toEqual({
    session_id: S,
    name: "task",
    purpose: "Safari login loop",
    folders,
  });
  const empty = reply({ root: task, worktrees }, 201);
  await start(empty, folders, "");
  expect(JSON.parse(call(empty)[1].body as string)).not.toHaveProperty("purpose");
});

test("startTask keeps each worktree's name, purpose, pinned, origin and card", async () => {
  const card = { vault_id: "v1", ref: "k-1" };
  const worktrees = [
    { ...tree(T, W), name: "a", purpose: "p", pinned: true, origin: "bot", card },
    { ...tree(TX, X), card: null },
    tree(TY, Y),
  ];
  const answer = await start(reply({ root: task, worktrees }, 201));
  expect(answer.worktrees[0]).toMatchObject({
    name: "a",
    purpose: "p",
    pinned: true,
    origin: "bot",
    card,
  });
  expect(answer.worktrees[1]).toMatchObject({ card: null });
  expect(answer.worktrees[2]).toMatchObject({ name: "task", purpose: "", pinned: false });
});

test("startTask refuses a worktree row whose name, purpose or pinned has the wrong type", async () => {
  for (const bad of [{ name: 5 }, { purpose: [] }, { pinned: "yes" }]) {
    const worktrees = [{ ...tree(T, W), ...bad }, tree(TX, X), tree(TY, Y)];
    expect(await refusal(start(reply({ root: task, worktrees }, 201)))).toEqual({
      code: "unavailable",
      workspaceId: null,
    });
  }
});

test.each([
  ["zero folders", []],
  [
    "nine folders",
    Array.from({ length: 9 }, (_, i) => ({
      ...folders[0],
      workspace_id: `${i}${W.slice(1)}`,
    })),
  ],
  ["a repeated folder", [folders[0], folders[0]]],
  ["a non-UUID folder", [folders[0], { ...folders[1], workspace_id: "bad" }]],
])("startTask refuses %s before any request", async (_, list) => {
  const fetchImpl = reply({});
  expect(await refusal(start(fetchImpl, list as typeof folders))).toEqual({
    code: "invalid_workspace",
    workspaceId: null,
  });
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("startTask refuses an answer that is not the task it asked for", async () => {
  const worktrees = [tree(T, W), tree(TX, X), tree(TY, Y)];
  for (const answer of [
    { root: { ...task, session_id: "99999999-9999-4999-8999-999999999999" }, worktrees },
    { root: { ...task, additional_workspace_ids: [Y, X] }, worktrees },
    { root: task, worktrees: worktrees.slice(0, 2) },
    { root: task, worktrees: [worktrees[0], worktrees[1], { ...worktrees[2], state: "kept" }] },
    { root: task, worktrees: [worktrees[0], worktrees[2], worktrees[1]] },
    { root: task },
  ]) {
    expect(await refusal(start(reply(answer, 201)))).toEqual({
      code: "unavailable",
      workspaceId: null,
    });
  }
});

test("a refusal keeps the folder it names, and only a UUID counts as one", async () => {
  const named = reply({ error: { code: "name_taken", message: "m", workspace_id: X } }, 409);
  expect(await refusal(start(named))).toEqual({ code: "name_taken", workspaceId: X });
  const odd = reply({ error: { code: "git_failed", message: "m", workspace_id: "C:\\x" } }, 503);
  expect(await refusal(start(odd))).toEqual({ code: "git_failed", workspaceId: null });
});
