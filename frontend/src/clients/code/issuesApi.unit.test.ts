import { expect, test, vi } from "vitest";
import { createIssuesApi, IssuesApiError } from "./issuesApi";

const W = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const AUTH = { authorization: "Bearer tok" };

const issue = (over: Record<string, unknown> = {}) => ({
  number: 7,
  title: "Crash on start",
  labels: ["bug"],
  author: "someone",
  updated_at: "2026-11-20T08:00:00Z",
  url: "https://github.com/o/r/issues/7",
  ...over,
});
const detail = (over: Record<string, unknown> = {}) => ({
  ...issue(),
  state: "OPEN",
  body: "It crashes.",
  body_truncated: false,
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
    (error: unknown) => (error instanceof IssuesApiError ? error.code : "other"),
  );

test("list parses the open issues and asks for the folder with no query", async () => {
  const fetchImpl = reply({
    issues: [
      issue(),
      issue({
        number: 8,
        url: "https://github.com/o/r/issues/8",
        author: null,
        updated_at: null,
        labels: [],
      }),
    ],
  });
  const found = await createIssuesApi("tok", fetchImpl).list(W, null, null);
  expect(found).toEqual([
    issue(),
    issue({
      number: 8,
      url: "https://github.com/o/r/issues/8",
      author: null,
      updated_at: null,
      labels: [],
    }),
  ]);
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/code/${W}/issues`);
  expect(init.method).toBe("GET");
  expect(init.headers).toEqual(AUTH);
});

test("list names the worktree and the search", async () => {
  const fetchImpl = reply({ issues: [] });
  await createIssuesApi("tok", fetchImpl).list(W, T, "label:bug crash");
  expect(call(fetchImpl)[0]).toBe(`/api/v2/code/${W}/issues?worktree=${T}&q=label%3Abug+crash`);
});

test("view asks for one number and parses the issue", async () => {
  const fetchImpl = reply({ issue: detail({ body_truncated: true, state: null }) });
  expect(await createIssuesApi("tok", fetchImpl).view(W, T, 7)).toEqual(
    detail({ body_truncated: true, state: null }),
  );
  expect(call(fetchImpl)[0]).toBe(`/api/v2/code/${W}/issues?worktree=${T}&number=7`);
});

test("a refusal's code is kept", async () => {
  const fetchImpl = reply({ error: { code: "gh_signed_out", message: "x" } }, 409);
  expect(await code(createIssuesApi("tok", fetchImpl).list(W, null, null))).toBe("gh_signed_out");
});

test("an answer that is not the contract's shape is unavailable", async () => {
  const bad = [
    { issues: "no" },
    { issues: [issue({ number: 0 })] },
    { issues: [issue({ title: 3 })] },
    { issues: [issue({ labels: [1] })] },
    { issues: [issue({ author: 5 })] },
    // A link that is not that issue's own page on github.com.
    { issues: [issue({ url: "https://example.test/o/r/issues/7" })] },
    { issues: [issue({ url: "https://github.com/o/r/issues/8" })] },
    { issues: [issue({ url: "javascript:alert(1)" })] },
  ];
  for (const body of bad) {
    expect(await code(createIssuesApi("tok", reply(body)).list(W, null, null))).toBe("unavailable");
  }
  for (const body of [
    { issue: detail({ body: null }) },
    { issue: detail({ body_truncated: "no" }) },
    {},
  ]) {
    expect(await code(createIssuesApi("tok", reply(body)).view(W, null, 7))).toBe("unavailable");
  }
  expect(await code(createIssuesApi("tok", reply({}, 500)).list(W, null, null))).toBe(
    "unavailable",
  );
});

test("a bad id or number is refused before any request", async () => {
  const fetchImpl = reply({ issues: [] });
  const api = createIssuesApi("tok", fetchImpl);
  expect(await code(api.list("../x", null, null))).toBe("invalid_workspace");
  expect(await code(api.list(W, "nope", null))).toBe("invalid_workspace");
  expect(await code(api.view(W, null, 0))).toBe("invalid_query");
  expect(await code(api.view(W, null, 1.5))).toBe("invalid_query");
  expect(fetchImpl).not.toHaveBeenCalled();
});
