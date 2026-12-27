import { afterEach, expect, test, vi } from "vitest";
import { type AgentChange, AgentChangesApiError, createAgentChangesApi } from "./agentChangesApi";

afterEach(() => {
  vi.useRealTimers();
});

function reply(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof AgentChangesApiError ? error.code : "other"),
  );

const SETTING = {
  change_id: "c1",
  session_id: "s1",
  kind: "setting",
  summary: { key: "chat.default_mode", from: "manual", to: "auto", reset: false },
  expires_in_s: 600,
};
const ROUTINE = {
  change_id: "c2",
  session_id: "s2",
  kind: "routine_enable",
  summary: { routine_id: "r1", name: "Morning brief", revision: 3 },
  expires_in_s: 599,
};
const ROUTINE_FULL = {
  change_id: "c6",
  session_id: "s3",
  kind: "routine_enable",
  summary: {
    routine_id: "r2",
    name: "Weekly digest",
    revision: 1,
    schedule: { kind: "weekly", times: ["08:00"], days: [1, 2, 3, 4, 5], timezone: "Asia/Tokyo" },
    profile: { profile_id: "p1", name: "Research assistant" },
    workspace: { workspace_id: "w1", name: "Garden vault" },
    cards_seat: "research",
    prompt: "Summarize the week.",
  },
  expires_in_s: 600,
};

test("list GETs with the Bearer token, no body, and parses both kinds", async () => {
  const fetchImpl = reply({ seq: 5, changes: [SETTING, ROUTINE] });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/v2/agent-changes");
  expect(init.method).toBe("GET");
  expect(init.headers).toEqual({ authorization: "Bearer tok" });
  expect(init.body).toBeUndefined();
  expect(result).toEqual({ seq: 5, changes: [SETTING, ROUTINE], notices: [] });
});

test("an unrecognized or malformed kind is dropped, not fatal to the rest of the list", async () => {
  const unknownKind = { ...SETTING, change_id: "c3", kind: "future_kind" };
  const malformedSetting = { ...SETTING, change_id: "c4", summary: { key: "x" } };
  const fetchImpl = reply({ seq: 1, changes: [SETTING, unknownKind, malformedSetting, ROUTINE] });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes.map((change: AgentChange) => change.change_id)).toEqual(["c1", "c2"]);
});

const WORKTREE = {
  change_id: "c7",
  session_id: "s4",
  kind: "worktree_done",
  summary: {
    worktree_id: "w1",
    name: "fix-login",
    project: "app",
    branch: "viki/fix-login",
    path: "C:/work/app/fix-login",
  },
  expires_in_s: 600,
};

test("a worktree_done parses with its five strings; a missing or non-string one drops it", async () => {
  const noPath = { summary: { ...WORKTREE.summary, path: undefined } };
  const numeric = { summary: { ...WORKTREE.summary, branch: 3 } };
  const fetchImpl = reply({
    seq: 1,
    changes: [
      WORKTREE,
      { ...WORKTREE, change_id: "c8", ...noPath },
      { ...WORKTREE, change_id: "c9", ...numeric },
    ],
  });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes).toEqual([WORKTREE]);
});

test("a reset carries no `to`, only reset: true, and still parses", async () => {
  const reset = {
    ...SETTING,
    change_id: "c5",
    summary: { key: "chat.default_model", from: "sonnet", to: null, reset: true },
  };
  const fetchImpl = reply({ seq: 1, changes: [reset] });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes).toEqual([reset]);
});

test("a setting's summary keeps only its key, both values and reset", async () => {
  const extra = {
    ...SETTING,
    change_id: "c8",
    summary: { ...SETTING.summary, from_truncated: true, to_offset: 12 },
  };
  const fetchImpl = reply({ seq: 1, changes: [extra] });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes).toEqual([{ ...extra, summary: SETTING.summary }]);
});

test("a routine_enable's schedule, profile, workspace and prompt parse through", async () => {
  const fetchImpl = reply({ seq: 1, changes: [ROUTINE_FULL] });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes).toEqual([ROUTINE_FULL]);
});

test("a routine_enable's malformed schedule drops only the schedule, never the change", async () => {
  const malformed = {
    ...ROUTINE_FULL,
    change_id: "c7",
    summary: { ...ROUTINE_FULL.summary, schedule: { kind: "weekly" } },
  };
  const fetchImpl = reply({ seq: 1, changes: [malformed] });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes).toEqual([
    { ...malformed, summary: { ...malformed.summary, schedule: undefined } },
  ]);
});

test("a routine_enable with none of the new fields still parses (an older server)", async () => {
  const fetchImpl = reply({ seq: 1, changes: [ROUTINE] });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes).toEqual([ROUTINE]);
});

test("a routine that takes no cards has no card seat", async () => {
  const none = { ...ROUTINE, summary: { ...ROUTINE.summary, cards_seat: null } };
  const result = await createAgentChangesApi("tok", reply({ seq: 1, changes: [none] })).list();
  expect(result.changes).toEqual([ROUTINE]);
});

test("a malformed top-level answer is unavailable", async () => {
  for (const body of [{ seq: 1 }, { changes: [] }, { seq: "1", changes: [] }, []]) {
    expect(await codeOf(createAgentChangesApi("tok", reply(body)).list())).toBe("unavailable");
  }
});

test("a refusal carries its code and message, else unavailable", async () => {
  const refused = reply({ error: { code: "overloaded", message: "too busy" } }, 429);
  await expect(createAgentChangesApi("tok", refused).list()).rejects.toMatchObject({
    code: "overloaded",
    message: "too busy",
  });
  expect(await codeOf(createAgentChangesApi("tok", reply({}, 500)).list())).toBe("unavailable");
});

test("a 404 with no JSON body (the surface itself is gone) defaults to not_found", async () => {
  const gone = vi.fn(async () => new Response("Not Found", { status: 404 })) as typeof fetch;
  expect(await codeOf(createAgentChangesApi("tok", gone).list())).toBe("not_found");
});

test("an answer over 24 MiB is unavailable", async () => {
  const big = vi.fn(
    async () =>
      new Response(
        `${JSON.stringify({ seq: 1, changes: [] })}${" ".repeat(24 * 1024 * 1024 + 1024)}`,
        { status: 200 },
      ),
  ) as typeof fetch;
  expect(await codeOf(createAgentChangesApi("tok", big).list())).toBe("unavailable");
});

test("16 whole prompts at their worst-case escaped size fit under the 4 MiB bound", async () => {
  // A 32,768-byte prompt of control characters escapes to 6 bytes each: about 192 KiB a change.
  const prompt = "\u0001".repeat(32768);
  const changes = Array.from({ length: 16 }, (_, n) => ({
    ...ROUTINE_FULL,
    change_id: `c${n}`,
    summary: { ...ROUTINE_FULL.summary, prompt },
  }));
  const body = JSON.stringify({ seq: 1, changes });
  expect(body.length).toBeGreaterThan(3 * 1024 * 1024);
  const result = await createAgentChangesApi("tok", reply({ seq: 1, changes })).list();
  expect(result.changes.map((change: AgentChange) => change.summary)).toEqual(
    changes.map((change) => change.summary),
  );
});

test("a change under way or failed parses with its state; an unknown state drops it", async () => {
  const applying = { ...SETTING, state: "applying" };
  const failed = { ...ROUTINE, state: "failed", error: "The routine changed." };
  const bare = { ...ROUTINE, change_id: "c9", state: "failed" };
  const odd = { ...SETTING, change_id: "c8", state: "paused" };
  const result = await createAgentChangesApi(
    "tok",
    reply({ seq: 1, changes: [applying, failed, bare, odd] }),
  ).list();
  expect(result.changes).toEqual([applying, failed, { ...bare, error: "" }]);
});

test.each([
  ["apply", 600_000],
  ["reject", 15_000],
] as const)("a decision to %s gives the server %i ms", async (decision, limit) => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const hung = ((_input: RequestInfo | URL, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  void createAgentChangesApi("tok", hung)
    .decide("c1", decision)
    .catch(() => undefined);
  await vi.advanceTimersByTimeAsync(limit - 1);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal?.aborted).toBe(true);
});

test("a list request aborts at the 15 s timeout, not before", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const hung = ((_input: RequestInfo | URL, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  void createAgentChangesApi("tok", hung)
    .list()
    .catch(() => undefined);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal?.aborted).toBe(true);
});

test("an aborted signal never reaches fetch", async () => {
  const fetchImpl = reply({ seq: 1, changes: [] });
  const controller = new AbortController();
  controller.abort();
  await expect(createAgentChangesApi("tok", fetchImpl).list(controller.signal)).rejects.toThrow(
    "cancelled",
  );
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("decide POSTs {decision} to the encoded change id and returns state", async () => {
  const fetchImpl = reply({ state: "applied" });
  const result = await createAgentChangesApi("tok", fetchImpl).decide("c 1", "apply");
  const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/v2/agent-changes/c%201");
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual({
    authorization: "Bearer tok",
    "content-type": "application/json",
  });
  expect(init.body).toBe(JSON.stringify({ decision: "apply" }));
  expect(result).toEqual({ state: "applied" });
});

test("decide's 404 and 409 refusals carry the server's own code", async () => {
  const gone = reply({ error: { code: "not_found", message: "gone" } }, 404);
  expect(await codeOf(createAgentChangesApi("tok", gone).decide("c1", "apply"))).toBe("not_found");
  const expired = reply({ error: { code: "expired", message: "expired" } }, 409);
  expect(await codeOf(createAgentChangesApi("tok", expired).decide("c1", "reject"))).toBe(
    "expired",
  );
});

test("decide with no `state` in the answer is unavailable", async () => {
  expect(await codeOf(createAgentChangesApi("tok", reply({})).decide("c1", "apply"))).toBe(
    "unavailable",
  );
});

const OUTSIDE = {
  change_id: "c10",
  session_id: "s4",
  kind: "worktree_change",
  summary: {
    action: "adopt",
    name: "fix-login",
    project: "app",
    branch: "fix/login",
    path: "C:/code/fix-login",
  },
  expires_in_s: 600,
};

test("a worktree_change parses with action adopt, move or remove; any other action or a missing string drops it", async () => {
  const withSummary = (id: string, patch: Record<string, unknown>) => ({
    ...OUTSIDE,
    change_id: id,
    summary: { ...OUTSIDE.summary, ...patch },
  });
  const fetchImpl = reply({
    seq: 1,
    changes: [
      OUTSIDE,
      withSummary("m", { action: "move" }),
      withSummary("r", { action: "remove" }),
      withSummary("x", { action: "format" }),
      withSummary("n", { action: 3 }),
      withSummary("p", { path: undefined }),
      withSummary("b", { branch: 3 }),
    ],
  });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes.map((change: AgentChange) => change.change_id)).toEqual(["c10", "m", "r"]);
});

test("a remove card reads the ignored field as nothing, a count or unknown; a missing or odd one is unknown", async () => {
  const card = (id: string, action: string, patch: Record<string, unknown>) => ({
    ...OUTSIDE,
    change_id: id,
    summary: { ...OUTSIDE.summary, action, ...patch },
  });
  const fetchImpl = reply({
    seq: 1,
    changes: [
      card("empty", "remove", { ignored: "" }),
      card("zero", "remove", { ignored: "0" }),
      card("n", "remove", { ignored: "12" }),
      card("unk", "remove", { ignored: "unknown" }),
      card("missing", "remove", {}),
      card("num", "remove", { ignored: 5 }),
      card("neg", "remove", { ignored: "-3" }),
      card("big", "remove", { ignored: "99999999999999999999" }),
      card("hostile", "remove", { ignored: "<b>7</b> files" }),
      card("adopt", "adopt", { ignored: "9" }),
      card("move", "move", { ignored: "unknown" }),
    ],
  });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  const ignored = Object.fromEntries(
    result.changes.map((change: AgentChange) => [
      change.change_id,
      change.kind === "worktree_change" ? change.summary.ignored : null,
    ]),
  );
  expect(ignored).toEqual({
    empty: "",
    zero: "",
    n: "12",
    unk: "unknown",
    missing: "unknown",
    num: "unknown",
    neg: "unknown",
    big: "unknown",
    hostile: "unknown",
    adopt: "",
    move: "",
  });
});

test("an update worktree_change parses with its source, an abort without one; a bad or missing source drops the update", async () => {
  const card = (id: string, action: string, patch: Record<string, unknown>) => ({
    ...OUTSIDE,
    change_id: id,
    summary: { ...OUTSIDE.summary, action, ...patch },
  });
  const fetchImpl = reply({
    seq: 1,
    changes: [
      card("ub", "update", { source: "base" }),
      card("ur", "update", { source: "remote" }),
      card("ux", "update", { source: "elsewhere" }),
      card("un", "update", {}),
      card("a", "abort", {}),
      card("as", "abort", { source: "base" }),
    ],
  });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes.map((change: AgentChange) => change.change_id)).toEqual([
    "ub",
    "ur",
    "a",
    "as",
  ]);
  const summaries = result.changes.map((change) =>
    change.kind === "worktree_change" ? change.summary : null,
  );
  expect(summaries[0]).toMatchObject({ action: "update", source: "base" });
  expect(summaries[1]).toMatchObject({ action: "update", source: "remote" });
  expect(summaries[2]).toMatchObject({ action: "abort" });
  expect(summaries[2] && "source" in summaries[2]).toBe(false);
  expect(summaries[3] && "source" in summaries[3]).toBe(false);
});

test("a setup worktree_change parses with check, start and reason; a missing one drops it; other actions carry none", async () => {
  const card = (id: string, action: string, patch: Record<string, unknown>) => ({
    ...OUTSIDE,
    change_id: id,
    summary: { ...OUTSIDE.summary, action, ...patch },
  });
  const full = { check: "Install", start: "0123456789abcdef0123", reason: "chat_made" };
  const fetchImpl = reply({
    seq: 1,
    changes: [
      card("s", "setup", full),
      card("nocheck", "setup", { ...full, check: undefined }),
      card("nostart", "setup", { ...full, start: 4 }),
      card("noreason", "setup", { ...full, reason: undefined }),
      card("adopt", "adopt", full),
    ],
  });
  const result = await createAgentChangesApi("tok", fetchImpl).list();
  expect(result.changes.map((change: AgentChange) => change.change_id)).toEqual(["s", "adopt"]);
  const [setup, adopt] = result.changes as [AgentChange, AgentChange];
  expect(setup.kind === "worktree_change" && setup.summary).toMatchObject(full);
  expect(adopt.kind === "worktree_change" && "check" in adopt.summary).toBe(false);
});

const NOTICE = {
  change_id: "n1",
  session_id: "s1",
  kind: "routine_added",
  stopped: false,
  summary: {
    routine_id: "r9",
    name: "Nightly sweep",
    schedule: { kind: "daily", times: ["02:00"], days: [], timezone: "UTC" },
    profile: { profile_id: "p1", name: "Researcher" },
    workspace: { workspace_id: "w1", name: "Garden vault" },
    runs_as_bot: true,
    cards_seat: "research",
    prompt: "Sweep the inbox.",
  },
};

test("list parses notices, drops a malformed one, and treats a missing field as none", async () => {
  const bad = { ...NOTICE, change_id: "n2", summary: { ...NOTICE.summary, runs_as_bot: "yes" } };
  const noProfile = { ...NOTICE, change_id: "n3", summary: { ...NOTICE.summary, profile: null } };
  const result = await createAgentChangesApi(
    "tok",
    reply({ seq: 1, changes: [], notices: [NOTICE, bad, noProfile, 4] }),
  ).list();
  expect(result.notices).toEqual([NOTICE]);
  const older = await createAgentChangesApi("tok", reply({ seq: 1, changes: [] })).list();
  expect(older.notices).toEqual([]);
});

test("a Bot notice needs all four summary fields", async () => {
  const notice = {
    kind: "bot_added",
    change_id: "b1",
    session_id: "s1",
    summary: { bot_id: "bot", name: "Review helper", profile_id: "p1", workspace_id: "w1" },
  };
  const malformed = Object.keys(notice.summary).map((key) => ({
    ...notice,
    summary: { ...notice.summary, [key]: null },
  }));
  const fetchImpl = reply({
    seq: 1,
    changes: [],
    notices: [NOTICE, notice, ...malformed],
  });
  expect((await createAgentChangesApi("tok", fetchImpl).list()).notices).toEqual([
    NOTICE,
    { ...notice, stopped: false },
  ]);
});

test("decide sends dismiss", async () => {
  const fetchImpl = reply({ state: "dismissed" });
  await createAgentChangesApi("tok", fetchImpl).decide("n1", "dismiss");
  const init = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit;
  expect(JSON.parse(String(init.body))).toEqual({ decision: "dismiss" });
});

test("a notice's stopped flag parses, defaulting to false, and decide sends stop", async () => {
  const on = { ...NOTICE, change_id: "n4", stopped: true };
  const old = { ...NOTICE, change_id: "n5", stopped: undefined };
  const result = await createAgentChangesApi(
    "tok",
    reply({ seq: 1, changes: [], notices: [on, old] }),
  ).list();
  expect(result.notices.map((n) => n.kind === "routine_added" && n.stopped)).toEqual([true, false]);
  const fetchImpl = reply({ state: "stopped" });
  await createAgentChangesApi("tok", fetchImpl).decide("n1", "stop");
  const init = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit;
  expect(JSON.parse(String(init.body))).toEqual({ decision: "stop" });
});

const SUMMARY = {
  action: "routine_edit",
  name: "Nightly sweep",
  routine_id: "r9",
  facts: [{ label: "vault", value: "Garden vault" }],
  changes: [{ field: "prompt", from: "old", to: "new" }],
};
const MANAGE = {
  change_id: "m1",
  session_id: "s1",
  kind: "manage",
  summary: SUMMARY,
  expires_in_s: 600,
};
const MANAGED = { change_id: "m2", session_id: "s1", kind: "managed", summary: SUMMARY };
const BOT_ADDED = {
  change_id: "b1",
  session_id: "s1",
  kind: "bot_added",
  summary: { bot_id: "b", name: "Scout", profile_id: "p", workspace_id: "w" },
};

test("manage holds, managed and bot_added notices parse", async () => {
  const result = await createAgentChangesApi(
    "tok",
    reply({ seq: 1, changes: [MANAGE], notices: [MANAGED, BOT_ADDED] }),
  ).list();
  expect(result.changes).toEqual([MANAGE]);
  expect(result.notices).toEqual([
    { ...MANAGED, stopped: false },
    { ...BOT_ADDED, stopped: false },
  ]);
});

test("a malformed or unknown manage summary is dropped, not the rest", async () => {
  const bad = [
    { ...SUMMARY, action: "routine_explode" },
    { ...SUMMARY, name: 1 },
    { ...SUMMARY, routine_id: 4 },
    { ...SUMMARY, facts: "none" },
    { ...SUMMARY, facts: [{ label: "secret", value: "x" }] },
    { ...SUMMARY, facts: [{ label: "vault", value: 2 }] },
    { ...SUMMARY, changes: [{ field: "prompt", to: "new" }] },
    { ...SUMMARY, changes: [{ from: null, to: "new" }] },
    { ...SUMMARY, changes: null },
  ].map((summary, n) => ({ ...MANAGE, change_id: `bad${n}`, summary }));
  const result = await createAgentChangesApi(
    "tok",
    reply({
      seq: 1,
      changes: [...bad, MANAGE],
      notices: [
        ...bad.map((item) => ({ ...item, kind: "managed" })),
        { ...BOT_ADDED, summary: { ...BOT_ADDED.summary, bot_id: null } },
        MANAGED,
      ],
    }),
  ).list();
  expect(result.changes.map((change) => change.change_id)).toEqual(["m1"]);
  expect(result.notices.map((notice) => notice.change_id)).toEqual(["m2"]);
});

test("a schedule keeps its start and end dates", async () => {
  const schedule = { ...ROUTINE_FULL.summary.schedule, start_date: "2027-01-04", end_date: null };
  const dated = { ...ROUTINE_FULL, summary: { ...ROUTINE_FULL.summary, schedule } };
  const result = await createAgentChangesApi("tok", reply({ seq: 1, changes: [dated] })).list();
  expect(result.changes[0]?.summary).toMatchObject({ schedule: { start_date: "2027-01-04" } });
});
