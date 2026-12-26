import { expect, test, vi } from "vitest";
import {
  CARD_LINE_REFUSALS,
  type CardCheckItem,
  CardLineApiError,
  type CardPublishBody,
  type CardStartBody,
  createCardLineApi,
  MAX_CHECK_CARDS,
} from "./cardLineApi";

const V = "11111111-1111-4111-8111-111111111111";
const BOT = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const RUN = "44444444-4444-4444-8444-444444444444";
const TREE = "55555555-5555-4555-8555-555555555555";
const OID = "a".repeat(40);
const BRANCH = "viki/bot-20261205-a1b2c3";
const URL_41 = "https://github.com/o/r/pull/41";
const JSON_HEADERS = { authorization: "Bearer tok", "content-type": "application/json" };
const start: CardStartBody = { ref: "kanban/Fix login.md", bot_id: BOT, session_id: SESSION };
const publish: CardPublishBody = {
  ref: "kanban/Fix login.md",
  worktree_id: TREE,
  policy_revision: 3,
  root_physical_id: "1:2",
  branch: BRANCH,
  base: "main",
  head_oid: OID,
  title: "Fix login",
};
const checked: CardCheckItem = { ref: "kanban/Fix login.md", bot_id: BOT, auto: false };
const given = { ref: "kanban/Fix login.md", session_id: SESSION };
const started = { run_id: RUN, worktree_id: TREE, branch: BRANCH, made: true };
const published = { outcome: "published", pushed_oid: OID, number: 41, url: URL_41 };

function reply(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}
const call = (fetchImpl: typeof fetch) =>
  vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof CardLineApiError ? error.code : "other"),
  );

test("start posts the exact body to the vault's route and parses the claimed run", async () => {
  const fetchImpl = reply(started, 201);
  expect(await createCardLineApi("tok", fetchImpl).start(V, start)).toEqual(started);
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/kanban/${V}/start`);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual(start);
  const reused = { ...started, made: false };
  expect(await createCardLineApi("tok", reply(reused, 201)).start(V, start)).toEqual(reused);
});

test("start accepts the null worktree pair of a card with no project", async () => {
  const plain = { run_id: RUN, worktree_id: null, branch: null, made: false };
  expect(await createCardLineApi("tok", reply(plain, 201)).start(V, start)).toEqual(plain);
  for (const body of [
    { ...plain, branch: BRANCH },
    { ...plain, worktree_id: TREE },
    { ...plain, made: true },
  ])
    expect(await code(createCardLineApi("tok", reply(body, 201)).start(V, start))).toBe(
      "unavailable",
    );
});

test("start sends auto only when it is true, never auto: false", async () => {
  const send = async (body: CardStartBody) => {
    const fetchImpl = reply(started, 201);
    await createCardLineApi("tok", fetchImpl).start(V, body);
    return JSON.parse(String(call(fetchImpl)[1].body));
  };
  expect(await send({ ...start, auto: true })).toEqual({ ...start, auto: true });
  expect(await send(start)).toEqual(start);
  expect(await send({ ...start, auto: false } as unknown as CardStartBody)).not.toHaveProperty(
    "auto",
  );
});

test("a busy wake is distinct from both an owner Start and an automatic start", async () => {
  const fetchImpl = reply(started, 201);
  const api = createCardLineApi("tok", fetchImpl);
  await api.start(V, { ...start, wake: true });
  expect(JSON.parse(String(call(fetchImpl)[1].body))).toEqual({ ...start, wake: true });
  expect(await code(api.start(V, { ...start, wake: true, auto: true }))).toBe("invalid_body");
  expect(await code(api.start(V, { ...start, wake: true, start_key: KEY }))).toBe("invalid_body");
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("the auto refusal codes map as refusals", async () => {
  for (const refusal of ["auto_off", "auto_held", "auto_full", "card_started", "auto_vault_off"]) {
    expect(CARD_LINE_REFUSALS).toContain(refusal);
    const api = createCardLineApi("tok", reply({ error: { code: refusal, message: "m" } }, 409));
    expect(await code(api.start(V, start))).toBe(refusal);
  }
});

const KEY = "ab".repeat(32);

test("start sends start_key only when present and refuses one that is not 64 lowercase hex", async () => {
  const fetchImpl = reply(started, 201);
  const api = createCardLineApi("tok", fetchImpl);
  await api.start(V, { ...start, auto: true, start_key: KEY });
  expect(JSON.parse(String(call(fetchImpl)[1].body))).toEqual({
    ...start,
    auto: true,
    start_key: KEY,
  });
  for (const bad of ["", "AB".repeat(32), "ab".repeat(31), `${"ab".repeat(32)}0`, "g".repeat(64)]) {
    expect(await code(api.start(V, { ...start, auto: true, start_key: bad }))).toBe("invalid_body");
  }
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("check sends start_key only when present and refuses one that is not 64 lowercase hex", async () => {
  const fetchImpl = reply({ codes: [null, null] });
  const api = createCardLineApi("tok", fetchImpl);
  await api.check(V, [checked, { ...checked, ref: "kanban/b.md", auto: true, start_key: KEY }]);
  const sent = JSON.parse(String(call(fetchImpl)[1].body)).cards;
  expect(Object.keys(sent[0]).sort()).toEqual(["auto", "bot_id", "ref"]);
  expect(Object.keys(sent[1]).sort()).toEqual(["auto", "bot_id", "ref", "start_key"]);
  expect(await code(api.check(V, [{ ...checked, start_key: "AB".repeat(32) }]))).toBe(
    "invalid_body",
  );
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("start sends retry only when true, and refuses it without auto and a start key", async () => {
  const fetchImpl = reply(started, 201);
  const api = createCardLineApi("tok", fetchImpl);
  await api.start(V, { ...start, auto: true, start_key: KEY, retry: true });
  expect(JSON.parse(String(call(fetchImpl)[1].body))).toEqual({
    ...start,
    auto: true,
    start_key: KEY,
    retry: true,
  });
  const plain = reply(started, 201);
  await createCardLineApi("tok", plain).start(V, {
    ...start,
    auto: true,
    start_key: KEY,
    retry: false,
  } as unknown as CardStartBody);
  expect(JSON.parse(String(call(plain)[1].body))).not.toHaveProperty("retry");
  const refused = reply(started, 201);
  const strict = createCardLineApi("tok", refused);
  expect(await code(strict.start(V, { ...start, retry: true, start_key: KEY }))).toBe(
    "invalid_body",
  );
  expect(await code(strict.start(V, { ...start, auto: true, retry: true }))).toBe("invalid_body");
  expect(refused).not.toHaveBeenCalled();
});

test("the retry and Ops refusal codes map as refusals", async () => {
  for (const refusal of [
    "retry_early",
    "retry_used",
    "ops_busy",
    "ops_capped",
    "ops_given",
    "owner_stopped",
  ]) {
    expect(CARD_LINE_REFUSALS).toContain(refusal);
    const api = createCardLineApi("tok", reply({ error: { code: refusal, message: "m" } }, 409));
    expect(await code(api.start(V, start))).toBe(refusal);
    expect(await code(api.ops(V, handed))).toBe(refusal);
  }
});

const OPS_KEY = "cd".repeat(32);
const handed = { ref: "kanban/Fix login.md", bot_id: BOT, session_id: SESSION, ops_key: OPS_KEY };

test("ops posts the exact body to the vault's route and parses exactly {run_id}", async () => {
  const fetchImpl = reply({ run_id: RUN }, 201);
  expect(await createCardLineApi("tok", fetchImpl).ops(V, handed)).toEqual({ run_id: RUN });
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/kanban/${V}/ops`);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual(handed);
  for (const body of [{}, { run_id: "x" }, { run_id: 1 }, { run_id: RUN, extra: 1 }])
    expect(await code(createCardLineApi("tok", reply(body, 201)).ops(V, handed))).toBe(
      "unavailable",
    );
});

test("a bad ops is refused before any request", async () => {
  const fetchImpl = reply({ run_id: RUN }, 201);
  const api = createCardLineApi("tok", fetchImpl);
  expect(await code(api.ops("", handed))).toBe("invalid_vault");
  expect(await code(api.ops(V, { ...handed, ref: "" }))).toBe("invalid_body");
  expect(await code(api.ops(V, { ...handed, bot_id: "x" }))).toBe("invalid_body");
  expect(await code(api.ops(V, { ...handed, session_id: "x" }))).toBe("invalid_body");
  for (const bad of ["", "CD".repeat(32), "cd".repeat(31), "g".repeat(64)])
    expect(await code(api.ops(V, { ...handed, ops_key: bad }))).toBe("invalid_body");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("the seat, approval and budget refusal codes map as refusals", async () => {
  for (const refusal of ["card_seat", "auto_budget", "auto_unapproved"]) {
    expect(CARD_LINE_REFUSALS).toContain(refusal);
    const api = createCardLineApi("tok", reply({ error: { code: refusal, message: "m" } }, 409));
    expect(await code(api.start(V, start))).toBe(refusal);
  }
});

test("publish sends auto only when it is true, never auto: false", async () => {
  const send = async (body: CardPublishBody) => {
    const fetchImpl = reply(published, 201);
    await createCardLineApi("tok", fetchImpl).publish(V, body);
    return JSON.parse(String(call(fetchImpl)[1].body));
  };
  expect(await send({ ...publish, auto: true })).toEqual({ ...publish, auto: true });
  expect(await send(publish)).toEqual(publish);
  expect(await send({ ...publish, auto: false } as unknown as CardPublishBody)).not.toHaveProperty(
    "auto",
  );
  expect(await send({ ...publish, auto: 1 } as unknown as CardPublishBody)).not.toHaveProperty(
    "auto",
  );
});

test("the auto publish refusal codes map as refusals", async () => {
  for (const refusal of ["auto_unchecked", "auto_moved", "auto_done", "auto_ci", "auto_foreign"]) {
    expect(CARD_LINE_REFUSALS).toContain(refusal);
    const api = createCardLineApi("tok", reply({ error: { code: refusal, message: "m" } }, 409));
    expect(await code(api.publish(V, publish))).toBe(refusal);
  }
});

test("publish posts the eight pinned values and parses the pull request", async () => {
  const fetchImpl = reply(published, 201);
  expect(await createCardLineApi("tok", fetchImpl).publish(V, publish)).toEqual(published);
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/kanban/${V}/publish`);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual(publish);
});

test("publish accepts a pull request whose link gh did not print: number and url both null", async () => {
  const unlinked = { ...published, number: null, url: null };
  expect(await createCardLineApi("tok", reply(unlinked, 201)).publish(V, publish)).toEqual(
    unlinked,
  );
});

test("release posts the ref and parses the released worktrees", async () => {
  const fetchImpl = reply({ released: [TREE] });
  expect(await createCardLineApi("tok", fetchImpl).release(V, { ref: start.ref })).toEqual({
    released: [TREE],
  });
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/kanban/${V}/release`);
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual({ ref: start.ref });
  expect(await createCardLineApi("tok", reply({ released: [] })).release(V, start)).toEqual({
    released: [],
  });
});

test("check posts the exact cards to the vault's route and parses the codes in order", async () => {
  const cards: CardCheckItem[] = [checked, { ...checked, ref: "kanban/b.md", auto: true }];
  const fetchImpl = reply({ codes: [null, "model_unlisted"] });
  expect(await createCardLineApi("tok", fetchImpl).check(V, cards)).toEqual([
    null,
    "model_unlisted",
  ]);
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/kanban/${V}/check`);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual({ cards });
  const sent = JSON.parse(String(init.body)).cards[0];
  expect(Object.keys(sent).sort()).toEqual(["auto", "bot_id", "ref"]);
});

test("unclaim posts the ref and session id and parses whether a claim was taken back", async () => {
  const fetchImpl = reply({ unclaimed: true });
  expect(await createCardLineApi("tok", fetchImpl).unclaim(V, given)).toBe(true);
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/kanban/${V}/unclaim`);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual(JSON_HEADERS);
  expect(JSON.parse(String(init.body))).toEqual(given);
  expect(await createCardLineApi("tok", reply({ unclaimed: false })).unclaim(V, given)).toBe(false);
});

test("the four launch refusals are listed and keep their code from check and unclaim", async () => {
  for (const refusal of [
    "provider_unavailable",
    "models_unread",
    "model_unlisted",
    "launch_blocked",
  ]) {
    expect(CARD_LINE_REFUSALS).toContain(refusal);
    const api = createCardLineApi("tok", reply({ error: { code: refusal, message: "m" } }, 409));
    expect(await code(api.start(V, start))).toBe(refusal);
    expect(await code(api.check(V, [checked]))).toBe(refusal);
    expect(await code(api.unclaim(V, given))).toBe(refusal);
  }
});

test("check and unclaim answers that are not the contract's shape are unavailable", async () => {
  const api = (body: unknown, status = 200) => createCardLineApi("tok", reply(body, status));
  const two = [checked, { ...checked, ref: "kanban/b.md" }];
  const badCheck = [
    {},
    { codes: "x" },
    { codes: [] },
    { codes: [null, null] },
    { codes: [5] },
    { codes: [""] },
    { codes: [{}] },
    { codes: [null], extra: 1 },
  ];
  for (const body of badCheck)
    expect(await code(api(body).check(V, [checked]))).toBe("unavailable");
  expect(await code(api({ codes: [null] }).check(V, two))).toBe("unavailable");
  const badUnclaim = [{}, { unclaimed: "yes" }, { unclaimed: 1 }, { unclaimed: true, extra: 1 }];
  for (const body of badUnclaim)
    expect(await code(api(body).unclaim(V, given))).toBe("unavailable");
  expect(await code(api("not json", 500).check(V, [checked]))).toBe("unavailable");
  expect(await code(api([], 200).unclaim(V, given))).toBe("unavailable");
  expect(await code(api({}, 404).check(V, [checked]))).toBe("not_found");
});

test("a bad check or unclaim is refused before any request", async () => {
  const fetchImpl = reply({});
  const api = createCardLineApi("tok", fetchImpl);
  expect(MAX_CHECK_CARDS).toBe(16);
  expect(await code(api.check("../x", [checked]))).toBe("invalid_vault");
  expect(await code(api.unclaim("", given))).toBe("invalid_vault");
  const many = Array.from({ length: MAX_CHECK_CARDS + 1 }, () => checked);
  expect(await code(api.check(V, []))).toBe("invalid_body");
  expect(await code(api.check(V, many))).toBe("invalid_body");
  expect(await code(api.check(V, [{ ...checked, ref: "" }]))).toBe("invalid_body");
  expect(await code(api.check(V, [{ ...checked, bot_id: "x" }]))).toBe("invalid_body");
  expect(await code(api.check(V, [{ ...checked, auto: "no" } as unknown as CardCheckItem]))).toBe(
    "invalid_body",
  );
  expect(await code(api.unclaim(V, { ...given, ref: "" }))).toBe("invalid_body");
  expect(await code(api.unclaim(V, { ...given, session_id: "x" }))).toBe("invalid_body");
  expect(fetchImpl).not.toHaveBeenCalled();
  // The most a request may carry still goes out.
  const full = reply({ codes: Array.from({ length: MAX_CHECK_CARDS }, () => null) });
  const answered = await createCardLineApi("tok", full).check(V, many.slice(0, MAX_CHECK_CARDS));
  expect(answered).toHaveLength(MAX_CHECK_CARDS);
});

test("an answer that is not the contract's shape is unavailable", async () => {
  const api = (body: unknown, status = 200) => createCardLineApi("tok", reply(body, status));
  const badStart = [
    {},
    { ...started, run_id: "x" },
    { ...started, worktree_id: "x" },
    { ...started, branch: "main" },
    { ...started, branch: "viki/bot-2026-a1b2c3" },
    { ...started, made: "yes" },
    { run_id: RUN, worktree_id: TREE, branch: BRANCH },
    { ...started, extra: 1 },
  ];
  for (const body of badStart)
    expect(await code(api(body, 201).start(V, start))).toBe("unavailable");
  const badPublish = [
    {},
    { ...published, outcome: "created" },
    { ...published, pushed_oid: "a".repeat(39) },
    { ...published, pushed_oid: "A".repeat(40) },
    { ...published, number: 0 },
    { ...published, number: "41" },
    { ...published, number: null },
    { ...published, url: null },
    { ...published, url: "https://example.test/o/r/pull/41" },
    { ...published, url: "https://github.com/o/r/pull/42" },
    { ...published, extra: 1 },
  ];
  for (const body of badPublish)
    expect(await code(api(body, 201).publish(V, publish))).toBe("unavailable");
  const badRelease = [
    {},
    { released: "x" },
    { released: ["x"] },
    { released: [TREE, 5] },
    { released: [TREE], extra: 1 },
  ];
  for (const body of badRelease)
    expect(await code(api(body).release(V, { ref: start.ref }))).toBe("unavailable");
  expect(await code(api("not json", 500).start(V, start))).toBe("unavailable");
  expect(await code(api([], 201).publish(V, publish))).toBe("unavailable");
});

test("every refusal the server names keeps its code", async () => {
  expect(CARD_LINE_REFUSALS).toEqual(
    expect.arrayContaining([
      "card_held",
      "not_code_card",
      "several_projects",
      "unknown_project",
      "not_card_worktree",
      "card_changed",
      "card_busy",
      "branch_not_ours",
      "no_base",
      "pr_changed",
      "stale_review",
      "nothing_to_publish",
      "not_pushed",
      "pr_exists",
      "create_refused",
      "gh_missing",
      "gh_signed_out",
      "not_github",
      "trust_required",
      "workspace_changed",
      "worktree_not_ready",
      "worktree_moved",
      "gh_timeout",
      "gh_failed",
      "overloaded",
      "invalid_body",
      "unauthorized",
      "forbidden_origin",
      "card_worktree_stuck",
      "card_cleaning",
      "limit",
      "untrusted",
      "missing",
      "folder_busy",
      "failed",
      "git_settings_changed",
      "git_settings_unavailable",
      "baseline_changed",
      "vault_not_ordinary",
      "vault_unavailable",
      "card_not_found",
      "invalid_input",
      "main_chat",
      "push_unknown",
      "not_repository",
    ]),
  );
  expect(CARD_LINE_REFUSALS).not.toContain("not_granted");
  expect(CARD_LINE_REFUSALS).not.toContain("card_ungranted");
  for (const refusal of CARD_LINE_REFUSALS) {
    const api = createCardLineApi("tok", reply({ error: { code: refusal, message: "m" } }, 409));
    expect(await code(api.start(V, start))).toBe(refusal);
    expect(await code(api.publish(V, publish))).toBe(refusal);
    expect(await code(api.release(V, { ref: start.ref }))).toBe(refusal);
  }
  const odd = reply({ error: { code: "something_new", message: "m" } }, 409);
  expect(await code(createCardLineApi("tok", odd).publish(V, publish))).toBe("something_new");
});

test("a 404 or 405 without a code is an older server, a failure is unavailable", async () => {
  const text = (status: number) =>
    vi.fn(async () => new Response("x", { status })) as unknown as typeof fetch;
  for (const status of [404, 405])
    expect(await code(createCardLineApi("tok", text(status)).start(V, start))).toBe("not_found");
  expect(await code(createCardLineApi("tok", text(500)).publish(V, publish))).toBe("unavailable");
  expect(await code(createCardLineApi("tok", reply({}, 404)).release(V, start))).toBe("not_found");
});

test("a bad vault id or body is refused before any request", async () => {
  const fetchImpl = reply({});
  const api = createCardLineApi("tok", fetchImpl);
  expect(await code(api.start("../x", start))).toBe("invalid_vault");
  expect(await code(api.publish("", publish))).toBe("invalid_vault");
  expect(await code(api.release("nope", start))).toBe("invalid_vault");
  expect(await code(api.start(V, { ...start, ref: "" }))).toBe("invalid_body");
  expect(await code(api.start(V, { ...start, bot_id: "x" }))).toBe("invalid_body");
  expect(await code(api.publish(V, { ...publish, base: "" }))).toBe("invalid_body");
  expect(await code(api.publish(V, { ...publish, title: "" }))).toBe("invalid_body");
  expect(await code(api.publish(V, { ...publish, branch: "" }))).toBe("invalid_body");
  expect(await code(api.publish(V, { ...publish, worktree_id: "x" }))).toBe("invalid_body");
  expect(await code(api.release(V, { ref: "" }))).toBe("invalid_body");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("start waits 150 seconds, publish 200, release, check and unclaim 15", async () => {
  vi.useFakeTimers();
  try {
    const hang = () =>
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ) as unknown as typeof fetch;
    const runs: [number, (api: ReturnType<typeof createCardLineApi>) => Promise<unknown>][] = [
      [150_000, (api) => api.start(V, start)],
      [200_000, (api) => api.publish(V, publish)],
      [15_000, (api) => api.release(V, { ref: start.ref })],
      [15_000, (api) => api.check(V, [checked])],
      [15_000, (api) => api.unclaim(V, given)],
      [15_000, (api) => api.ops(V, handed)],
    ];
    for (const [limit, run] of runs) {
      const fetchImpl = hang();
      const pending = run(createCardLineApi("tok", fetchImpl));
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
    createCardLineApi("tok", fetchImpl).start(V, start, controller.signal),
  ).rejects.toThrow("cancelled");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("releases only a named hold for the displayed run and commit", async () => {
  const fetchImpl = reply({ released: true });
  const api = createCardLineApi("tok", fetchImpl);
  if (!api.letItLand) throw new Error("hold route missing");
  const hold = { run_id: RUN, head_oid: OID, reason: "dependency" } as const;
  await api.letItLand(V, hold);
  const [url, init] = call(fetchImpl);
  expect(url).toBe(`/api/v2/kanban/${V}/let-it-land`);
  expect(JSON.parse(String(init.body))).toEqual(hold);
  for (const reason of ["merge_refused", "no_checks"] as const)
    await expect(api.letItLand(V, { ...hold, reason })).resolves.toBeUndefined();
  await expect(api.letItLand(V, { ...hold, head_oid: "main" })).rejects.toBeInstanceOf(
    CardLineApiError,
  );
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});
