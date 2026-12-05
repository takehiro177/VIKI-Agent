import { expect, test, vi } from "vitest";
import { createPullsApi, githubLink, PullsApiError } from "./pullsApi";

const W = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const AUTH = { authorization: "Bearer tok" };
const URL_12 = "https://github.com/o/r/pull/12";
const OID = "a".repeat(40);

const check = (over: Record<string, unknown> = {}) => ({
  name: "build",
  kind: "check_run",
  status: "COMPLETED",
  conclusion: "FAILURE",
  link: "https://github.com/o/r/actions/runs/1/job/2",
  ...over,
});
const pull = (over: Record<string, unknown> = {}) => ({
  number: 12,
  title: "Add the thing",
  url: URL_12,
  state: "OPEN",
  is_draft: false,
  review_decision: "CHANGES_REQUESTED",
  head_ref_name: "viki/thing",
  head_ref_oid: OID,
  updated_at: "2026-11-20T08:00:00Z",
  checks: [check()],
  ...over,
});
const status = (over: Record<string, unknown> = {}) => ({
  pull: pull(),
  others: [9],
  head_matches: true,
  ...over,
});
const talk = (over: Record<string, unknown> = {}) => ({
  ...status(),
  reviews: [
    { author: "alice", state: "CHANGES_REQUESTED", body: "Please fix.", submitted_at: null },
  ],
  comments: [{ author: null, body: "Nice.", created_at: null, url: `${URL_12}#issuecomment-1` }],
  line_comments: [
    {
      path: "src/a.ts",
      line: 4,
      author: "bob",
      body: "Off by one.",
      created_at: "2026-11-20T08:00:00Z",
      url: `${URL_12}#discussion_r2`,
    },
  ],
  cut: false,
  ...over,
});

function reply(body: unknown, statusCode = 200): typeof fetch {
  return vi.fn(
    async () => new Response(JSON.stringify(body), { status: statusCode }),
  ) as typeof fetch;
}
const call = (fetchImpl: typeof fetch) =>
  vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof PullsApiError ? error.code : "other"),
  );

test("status asks for the worktree with the token and parses every field", async () => {
  const fetchImpl = reply(status());
  expect(await createPullsApi("tok", fetchImpl).status(W, T)).toEqual(status());
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/code/${W}/pull?worktree=${T}`);
  expect(init.method).toBe("GET");
  expect(init.headers).toEqual(AUTH);
});

test("status of a branch with no pull request, and of the folder itself", async () => {
  const fetchImpl = reply({ pull: null, others: [], head_matches: false });
  expect(await createPullsApi("tok", fetchImpl).status(W, null)).toEqual({
    pull: null,
    others: [],
    head_matches: false,
  });
  expect(call(fetchImpl)[0]).toBe(`/api/v2/code/${W}/pull`);
});

test("comments asks with comments=1 and parses the reviews and comments", async () => {
  const fetchImpl = reply(talk({ cut: true }));
  expect(await createPullsApi("tok", fetchImpl).comments(W, T)).toEqual(talk({ cut: true }));
  expect(call(fetchImpl)[0]).toBe(`/api/v2/code/${W}/pull?worktree=${T}&comments=1`);
});

test("a check link is kept only when it is an https link on github.com", async () => {
  const at = "@"; // a user before the host, written so the file carries no address-shaped text
  const links = [
    "http://github.com/o/r/actions/runs/1",
    "https://example.test/o/r",
    "https://github.com.example.test/x",
    `https://user${at}github.com/o/r`,
    "https://github.com:8443/o/r",
    "javascript:alert(1)",
    "https://github.com/o/r\n/x",
    "https://github.com/o/r/‮x",
  ];
  const fetchImpl = reply(status({ pull: pull({ checks: links.map((link) => check({ link })) }) }));
  const found = await createPullsApi("tok", fetchImpl).status(W, T);
  expect(found.pull?.checks.map((row) => row.link)).toEqual(links.map(() => null));
  expect(githubLink("https://github.com/o/r/actions/runs/1?check_suite_focus=true")).toBe(
    "https://github.com/o/r/actions/runs/1?check_suite_focus=true",
  );
});

test("a refusal's code is kept", async () => {
  const fetchImpl = reply({ error: { code: "gh_signed_out", message: "x" } }, 409);
  expect(await code(createPullsApi("tok", fetchImpl).status(W, T))).toBe("gh_signed_out");
  expect(await code(createPullsApi("tok", reply({}, 500)).status(W, T))).toBe("unavailable");
});

test("an answer that is not the contract's shape is unavailable", async () => {
  const bad = [
    {},
    status({ others: "no" }),
    status({ others: [0] }),
    status({ head_matches: "yes" }),
    status({ pull: pull({ number: 0 }) }),
    status({ pull: pull({ title: 3 }) }),
    status({ pull: pull({ state: "DRAFT" }) }),
    status({ pull: pull({ is_draft: "no" }) }),
    status({ pull: pull({ review_decision: "MAYBE" }) }),
    status({ pull: pull({ head_ref_oid: "abc" }) }),
    status({ pull: pull({ checks: "none" }) }),
    status({ pull: pull({ checks: [check({ name: 1 })] }) }),
    status({ pull: pull({ checks: [check({ conclusion: "BROKEN" })] }) }),
    status({ pull: pull({ checks: [check({ status: "DONE" })] }) }),
    // A link that is not that pull request's own page on github.com.
    status({ pull: pull({ url: "https://example.test/o/r/pull/12" }) }),
    status({ pull: pull({ url: "https://github.com/o/r/pull/13" }) }),
    status({ pull: pull({ url: "https://github.com/o/r/issues/12" }) }),
    status({ pull: pull({ url: "javascript:alert(1)" }) }),
  ];
  for (const body of bad) {
    expect(await code(createPullsApi("tok", reply(body)).status(W, T))).toBe("unavailable");
  }
  const badTalk = [
    talk({ reviews: "none" }),
    talk({ cut: "no" }),
    talk({ reviews: [{ author: 1, state: null, body: "x", submitted_at: null }] }),
    talk({ reviews: [{ author: null, state: "GREAT", body: "x", submitted_at: null }] }),
    talk({ comments: [{ author: null, body: null, created_at: null, url: `${URL_12}#c` }] }),
    // A comment whose link is not on its pull request's page.
    talk({ comments: [{ author: null, body: "x", created_at: null, url: URL_12 }] }),
    talk({
      comments: [{ author: null, body: "x", created_at: null, url: "https://github.com/o/r#c" }],
    }),
    talk({
      line_comments: [
        { path: "a", line: 0, author: null, body: "x", created_at: null, url: `${URL_12}#d` },
      ],
    }),
    talk({
      line_comments: [
        { path: 3, line: null, author: null, body: "x", created_at: null, url: `${URL_12}#d` },
      ],
    }),
  ];
  for (const body of badTalk) {
    expect(await code(createPullsApi("tok", reply(body)).comments(W, T))).toBe("unavailable");
  }
});

test("a bad id is refused before any request", async () => {
  const fetchImpl = reply(status());
  const api = createPullsApi("tok", fetchImpl);
  expect(await code(api.status("../x", null))).toBe("invalid_workspace");
  expect(await code(api.comments(W, "nope"))).toBe("invalid_workspace");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("the merge facts are optional, so an older server's pull still parses", async () => {
  const old = await createPullsApi("tok", reply(status())).status(W, T);
  expect(old.pull?.mergeable).toBeUndefined();
  expect(old.pull?.merge_state).toBeUndefined();
  expect(old.pull?.base_ref_name).toBeUndefined();
  const facts = { mergeable: "MERGEABLE", merge_state: "CLEAN", base_ref_name: "main" };
  const fresh = await createPullsApi("tok", reply(status({ pull: pull(facts) }))).status(W, T);
  expect(fresh.pull).toMatchObject(facts);
  const nulls = { mergeable: null, merge_state: null, base_ref_name: null };
  const unknown = await createPullsApi("tok", reply(status({ pull: pull(nulls) }))).status(W, T);
  expect(unknown.pull).toMatchObject(nulls);
  for (const over of [
    { mergeable: "MAYBE" },
    { merge_state: "FINE" },
    { base_ref_name: 3 },
    { mergeable: 1 },
  ]) {
    expect(
      await code(createPullsApi("tok", reply(status({ pull: pull(over) }))).status(W, T)),
    ).toBe("unavailable");
  }
});

const W2 = "44444444-4444-4444-8444-444444444444";
const projectRows = (over: Record<string, unknown> = {}) => ({
  workspace_id: W,
  worktrees: [
    { worktree_id: T, ...status({ pull: pull({ mergeable: "MERGEABLE" }) }) },
    { worktree_id: W2, pull: null, others: [], head_matches: false },
    { worktree_id: W2, error: "not_listed" },
  ],
  ...over,
});

test("project reads every worktree's pull request in one call", async () => {
  const fetchImpl = reply(projectRows());
  expect(await createPullsApi("tok", fetchImpl).project(W)).toEqual(projectRows());
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/code/${W}/pulls`);
  expect(init.method).toBe("GET");
  expect(init.headers).toEqual(AUTH);
  for (const error of ["not_listed", "branch_missing", "not_github", "git_failed"]) {
    const rows = projectRows({ worktrees: [{ worktree_id: T, error }] });
    expect(await createPullsApi("tok", reply(rows)).project(W)).toEqual(rows);
  }
});

test("project refuses shapes the contract does not allow", async () => {
  const bad = [
    {},
    projectRows({ workspace_id: "x" }),
    projectRows({ worktrees: "none" }),
    projectRows({ worktrees: [{ worktree_id: "x", error: "not_listed" }] }),
    projectRows({ worktrees: [{ worktree_id: T, error: "Not-Listed" }] }),
    projectRows({ worktrees: [{ worktree_id: T, error: 5 }] }),
    projectRows({ worktrees: [{ worktree_id: T, ...status({ head_matches: "yes" }) }] }),
    projectRows({ worktrees: [{ worktree_id: T, ...status({ pull: pull({ number: 0 }) }) }] }),
    projectRows({ worktrees: [status()] }),
  ];
  for (const body of bad) {
    expect(await code(createPullsApi("tok", reply(body)).project(W))).toBe("unavailable");
  }
  expect(await code(createPullsApi("tok", reply({}, 409)).project("nope"))).toBe(
    "invalid_workspace",
  );
});

test("project keeps a refusal's code and tells an older server from a failure", async () => {
  const refused = reply({ error: { code: "gh_signed_out", message: "x" } }, 409);
  expect(await code(createPullsApi("tok", refused).project(W))).toBe("gh_signed_out");
  expect(await code(createPullsApi("tok", reply({ detail: "Not Found" }, 404)).project(W))).toBe(
    "not_found",
  );
  const text = vi.fn(async () => new Response("Method Not Allowed", { status: 405 }));
  expect(await code(createPullsApi("tok", text as typeof fetch).project(W))).toBe("not_found");
  expect(await code(createPullsApi("tok", reply({}, 500)).project(W))).toBe("unavailable");
});

test("project gives up after 75 seconds and a cancelled signal never reaches the network", async () => {
  vi.useFakeTimers();
  try {
    const hang = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ) as unknown as typeof fetch;
    const read = createPullsApi("tok", hang).project(W);
    const settled = read.then(
      () => "done",
      () => "failed",
    );
    await vi.advanceTimersByTimeAsync(74_999);
    expect(vi.mocked(hang).mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toBe("failed");
  } finally {
    vi.useRealTimers();
  }
  const fetchImpl = reply(projectRows());
  const controller = new AbortController();
  controller.abort();
  await expect(createPullsApi("tok", fetchImpl).project(W, controller.signal)).rejects.toThrow(
    "cancelled",
  );
  expect(fetchImpl).not.toHaveBeenCalled();
});
