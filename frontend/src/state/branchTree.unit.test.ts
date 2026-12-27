import { describe, expect, test } from "vitest";
import type { PullCheckJson, PullJson, PullProjectRowJson } from "../clients/code/pullsApi";
import type { WorktreeJson } from "../clients/code/rootsApi";
import type { BotCardRun, BotRow } from "../clients/messaging/botsApi";
import { branchTree, factsText, type TreeInput, type TreeRow } from "./branchTree";
import type { ProjectGroup, ProjectRow, PullRead } from "./projects";
import type { GitFacts, Stage } from "./stage";

const RUN_CHAT = "11111111-2222-3333-4444-555555555555";

function row(id: string, over: Partial<ProjectRow> & { stage?: Stage } = {}): ProjectRow {
  const stage = over.stage ?? "idle";
  const waiting = stage === "needs_you" ? `chat-${id}` : null;
  return {
    key: id,
    kind: "worktree",
    worktreeId: id,
    pendingId: null,
    workspaceId: "ws",
    name: id,
    branch: `viki/${id}`,
    purpose: "",
    pinned: false,
    card: null,
    origin: "ui",
    bot: false,
    facts: {
      trusted: true,
      phase: "made",
      missing: false,
      merged: false,
      chats: { count: 0, waitingId: waiting, runningId: null },
      git: null,
    },
    stage,
    action: { kind: "none" },
    error: null,
    ...over,
  };
}

function group(rows: ProjectRow[], over: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    workspaceId: "ws",
    name: "viki",
    root: "C:/code/viki",
    gone: false,
    trusted: true,
    mergedCheck: "ok",
    mainChats: { count: 0, waitingId: null, runningId: null },
    base: "origin/main",
    baseRemote: "origin",
    main: { branch: "main", changes: 0, truncated: false },
    rows,
    ...over,
  };
}

const check = (conclusion: PullCheckJson["conclusion"]): PullCheckJson => ({
  name: "ci",
  kind: "check_run",
  status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
  conclusion,
  link: null,
});

function pullJson(over: Partial<PullJson> = {}): PullJson {
  return {
    number: 41,
    title: "t",
    url: "https://github.com/o/r/pull/41",
    state: "OPEN",
    is_draft: false,
    review_decision: null,
    head_ref_name: "h",
    head_ref_oid: "a".repeat(40),
    updated_at: null,
    checks: [],
    ...over,
  };
}

function pulls(
  entries: Record<string, PullProjectRowJson>,
  over: Partial<PullRead> = {},
): PullRead {
  return {
    status: "ok",
    refusal: null,
    byWorktree: new Map(Object.entries(entries)),
    ...over,
  };
}

const withPull = (id: string, over: Partial<PullJson> = {}): PullProjectRowJson => ({
  worktree_id: id,
  pull: pullJson(over),
  others: [],
  head_matches: true,
});

function input(rows: ProjectRow[], over: Partial<TreeInput> = {}): TreeInput {
  return {
    group: group(rows),
    worktrees: [],
    pulls: undefined,
    hereId: null,
    healthFailed: false,
    bots: [],
    chatsIn: () => [],
    ...over,
  };
}

const git = (ahead: number, behind: number): GitFacts => ({
  changes: 0,
  committable: true,
  ahead,
  behind,
  remote: true,
  fastForward: true,
  base: "origin/main",
});

const ids = (input_: TreeInput) => branchTree(input_).rows.map((r) => r.worktreeId);

function botRow(over: Partial<BotRow> & { name?: string } = {}): BotRow {
  const { name = "Ada", ...rest } = over;
  return {
    bot_id: "b1",
    profile_id: "p1",
    workspace_id: "vault",
    chat_session_id: "c",
    state_revision: 1,
    created_at: "",
    updated_at: "",
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "blue", shape: "circle" },
    },
    workspace: null,
    chat: { profile_revision: 1, started: true, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "off" },
    latest_delivery: null,
    ...rest,
  };
}

const wt = (id: string, over: Partial<WorktreeJson> = {}): WorktreeJson => ({
  worktree_id: id,
  workspace_id: "ws",
  branch: `viki/${id}`,
  base_oid: "b".repeat(40),
  path: `C:/code/${id}`,
  state: "ready",
  created_at: "",
  updated_at: "",
  ...over,
});

describe("facts per row", () => {
  test("the six facts of the mock", () => {
    const rows = [
      row("a", { facts: { ...row("a").facts, git: git(3, 1) } }),
      row("b", { facts: { ...row("b").facts, git: git(2, 0) } }),
      row("c", { facts: { ...row("c").facts, git: git(0, 4) } }),
      row("d"),
      row("e"),
      row("f"),
    ];
    const tree = branchTree(
      input(rows, {
        pulls: pulls({
          a: withPull("a", { number: 41 }),
          b: { worktree_id: "b", pull: null, others: [], head_matches: false },
          c: withPull("c", { number: 38, state: "MERGED" }),
          d: withPull("d", { number: 12, state: "CLOSED" }),
          e: withPull("e", { number: 7 }),
        }),
      }),
    );
    const text = Object.fromEntries(tree.rows.map((r) => [r.worktreeId, factsText(r)]));
    expect(text).toEqual({
      a: "↑3 ↓1 · #41",
      b: "↑2 · no PR",
      c: "↓4 · #38 merged",
      d: "#12 closed",
      e: "#7",
      f: "",
    });
  });

  test("commits with nothing to count against read as unknown, not as none", () => {
    const facts = { ...row("a").facts, git: { ...git(0, 0), uncounted: true } };
    expect(branchTree(input([row("a", { facts })])).rows[0]?.arrows).toBe("↑? ↓?");
  });

  test("unknown git leaves the arrows out and zero counts show nothing", () => {
    const tree = branchTree(
      input([row("a"), row("b", { facts: { ...row("b").facts, git: git(0, 0) } })]),
    );
    expect(tree.rows.map((r) => r.arrows)).toEqual(["", ""]);
  });

  test("unknown pull request: no read, a refusal, a row error or no row", () => {
    const rows = [row("a")];
    const pullOf = (p: PullRead | undefined) => branchTree(input(rows, { pulls: p })).rows[0]?.pull;
    expect(pullOf(undefined)).toBeNull();
    expect(pullOf(pulls({}, { refusal: "gh_missing" }))).toBeNull();
    expect(pullOf(pulls({ a: { worktree_id: "a", error: "git_failed" } }))).toBeNull();
    expect(pullOf(pulls({}))).toBeNull();
  });

  test("an open pull request's checks: failed beats running beats passed; none gives null", () => {
    const checks = (list: PullCheckJson[]) =>
      branchTree(input([row("a")], { pulls: pulls({ a: withPull("a", { checks: list }) }) }))
        .rows[0]?.pull;
    expect(checks([check("SUCCESS"), check("FAILURE"), check(null)])).toEqual({
      kind: "open",
      number: 41,
      checks: "failed",
    });
    expect(checks([check("SUCCESS"), check(null)])).toMatchObject({ checks: "running" });
    expect(checks([check("SUCCESS")])).toMatchObject({ checks: "passed" });
    expect(checks([])).toMatchObject({ checks: null });
  });
});

describe("base line", () => {
  test("name from main.branch, else the base without its remote", () => {
    expect(branchTree(input([])).baseName).toBe("main");
    const noMain = group([], { main: null });
    expect(branchTree(input([], { group: noMain })).baseName).toBe("main");
    const detached = group([], { main: { branch: null, changes: 0, truncated: false } });
    expect(branchTree(input([], { group: detached })).baseName).toBe("main");
    const nothing = group([], { main: null, base: null, baseRemote: null });
    expect(branchTree(input([], { group: nothing })).baseName).toBeNull();
  });

  test("main state: clean, changed, unknown", () => {
    const main = (changes: number) =>
      group([], { main: { branch: "main", changes, truncated: false } });
    expect(branchTree(input([], { group: main(0) })).mainState).toBe("clean");
    expect(branchTree(input([], { group: main(3) })).mainState).toBe("3 changed");
    expect(branchTree(input([], { group: group([], { main: null }) })).mainState).toBeNull();
  });

  test("main state: a truncated count reads as a floor", () => {
    const main = group([], { main: { branch: "main", changes: 500, truncated: true } });
    expect(branchTree(input([], { group: main })).mainState).toBe("500+ changed");
  });

  test("gone beats untrusted beats ok, and a refused tree has no rows", () => {
    const rows = [row("a")];
    const gone = branchTree(input(rows, { group: group(rows, { gone: true, trusted: false }) }));
    expect(gone.state).toBe("gone");
    expect(gone.rows).toEqual([]);
    const untrusted = branchTree(input(rows, { group: group(rows, { trusted: false }) }));
    expect(untrusted.state).toBe("untrusted");
    expect(untrusted.rows).toEqual([]);
    expect(untrusted.shown).toBe(0);
    const guarded = group(rows, { trusted: false, protection: "matched" });
    expect(branchTree(input(rows, { group: guarded }))).toMatchObject({
      state: "protected",
      rows: [],
    });
    expect(branchTree(input(rows)).state).toBe("ok");
  });

  test("gitFailed follows healthFailed; pending rows are not listed", () => {
    const pending = row("p", { kind: "pending", worktreeId: null });
    const tree = branchTree(input([row("a"), pending], { healthFailed: true }));
    expect(tree.gitFailed).toBe(true);
    expect(tree.rows.map((r) => r.worktreeId)).toEqual(["a"]);
  });
});

describe("nesting", () => {
  const rows = () => [row("parent"), row("child"), row("solo")];
  const based = (child: string, base: string | null | undefined) =>
    pulls({
      [child]: withPull(child, base === undefined ? {} : { base_ref_name: base }),
    });

  test("a pull request based on another worktree's branch nests under it", () => {
    const tree = branchTree(input(rows(), { pulls: based("child", "viki/parent") }));
    expect(tree.rows.map((r) => [r.worktreeId, r.depth])).toEqual([
      ["parent", 0],
      ["child", 1],
      ["solo", 0],
    ]);
  });

  test("without base_ref_name, or with another base, nothing nests", () => {
    for (const p of [based("child", undefined), based("child", null), based("child", "main")]) {
      expect(branchTree(input(rows(), { pulls: p })).rows.every((r) => r.depth === 0)).toBe(true);
    }
    expect(branchTree(input(rows())).rows.every((r) => r.depth === 0)).toBe(true);
  });

  test("a closed or merged pull request still nests", () => {
    const p = pulls({
      child: withPull("child", { state: "MERGED", base_ref_name: "viki/parent" }),
    });
    expect(branchTree(input(rows(), { pulls: p })).rows.map((r) => r.depth)).toEqual([0, 1, 0]);
  });

  test("never depth 2: a grandchild stays on top, and a cycle nests nothing", () => {
    const chain = pulls({
      b: withPull("b", { base_ref_name: "viki/a" }),
      c: withPull("c", { base_ref_name: "viki/b" }),
    });
    const tree = branchTree(input([row("a"), row("b"), row("c")], { pulls: chain }));
    expect(Math.max(...tree.rows.map((r) => r.depth))).toBe(1);
    expect(tree.rows.map((r) => [r.worktreeId, r.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 0],
    ]);
    const loop = pulls({
      a: withPull("a", { base_ref_name: "viki/b" }),
      b: withPull("b", { base_ref_name: "viki/a" }),
    });
    expect(
      branchTree(input([row("a"), row("b")], { pulls: loop })).rows.map((r) => r.depth),
    ).toEqual([0, 0]);
  });

  test("a child follows its parent even when its own stage ranks earlier", () => {
    const list = [
      row("kid", { stage: "needs_you" }),
      row("dad", { stage: "working" }),
      row("x", { stage: "in_review" }),
    ];
    const tree = branchTree(input(list, { pulls: based("kid", "viki/dad") }));
    expect(tree.rows.map((r) => r.worktreeId)).toEqual(["dad", "kid", "x"]);
  });

  test("a needs-you child lifts its group above a working row", () => {
    const list = [
      row("w", { stage: "working" }),
      row("dad", { stage: "idle" }),
      row("kid", { stage: "needs_you" }),
    ];
    const tree = branchTree(input(list, { pulls: based("kid", "viki/dad") }));
    expect(tree.rows.map((r) => r.worktreeId)).toEqual(["dad", "kid", "w"]);
  });

  test("a family ranks by its best member that is neither idle nor merged", () => {
    const list = [
      row("dad", { stage: "merged" }),
      row("kid", { stage: "working" }),
      row("rm", { stage: "ready_to_merge" }),
    ];
    const tree = branchTree(input(list, { pulls: based("kid", "viki/dad") }));
    expect(tree.rows.map((r) => r.worktreeId)).toEqual(["rm", "dad", "kid"]);
  });

  test("a parent in another project's rows is not found: only this group's rows count", () => {
    const tree = branchTree(input([row("kid")], { pulls: based("kid", "viki/dad") }));
    expect(tree.rows.map((r) => r.depth)).toEqual([0]);
  });
});

describe("order and fold", () => {
  const many = (n: number, stage: Stage = "working") =>
    Array.from({ length: n }, (_, i) => row(`r${String(i).padStart(2, "0")}`, { stage }));

  test("order: needs you, ready to merge, working, in review, the rest; quiet groups last", () => {
    const list = [
      row("m", { stage: "merged" }),
      row("n", { stage: "needs_you" }),
      row("r", { stage: "ready_to_merge" }),
      row("w", { stage: "working" }),
      row("i", { stage: "in_review" }),
      row("z", { stage: "idle" }),
    ];
    expect(ids(input(list))).toEqual(["n", "r", "w", "i", "z", "m"]);
  });

  test("the mock's seven rows end to end", () => {
    const list = [
      row("fix-login", { stage: "idle" }),
      row("dark-mode", { stage: "ready_to_merge" }),
      row("bot-memory", { stage: "working" }),
      row("memory-tests", { stage: "in_review" }),
      row("docs-cleanup", { stage: "idle" }),
      row("spike-sqlite", { stage: "idle" }),
      row("resume-offset", { stage: "merged" }),
    ];
    const tree = branchTree(input(list, { hereId: "fix-login" }));
    expect(tree.rows.map((r) => r.worktreeId)).toEqual([
      "fix-login",
      "dark-mode",
      "bot-memory",
      "memory-tests",
      "docs-cleanup",
      "spike-sqlite",
      "resume-offset",
    ]);
    expect(tree.rows[0]?.here).toBe(true);
    expect(tree.shown).toBe(5);
    expect(tree.more).toBe("Show 2 more · idle and merged");
  });

  test("three idle rows all show", () => {
    const tree = branchTree(input(many(3, "idle")));
    expect(tree.shown).toBe(3);
    expect(tree.more).toBeNull();
  });

  test("here idle with six active others still leads", () => {
    const tree = branchTree(
      input([...many(6), row("zz-here", { stage: "idle" })], { hereId: "zz-here" }),
    );
    expect(tree.rows[0]?.worktreeId).toBe("zz-here");
    expect(tree.shown).toBe(5);
    expect(tree.more).toBe("Show 2 more");
  });

  test("idle families come before merged-only ones, each by name", () => {
    const list = [
      row("b-merged", { stage: "merged" }),
      row("a-merged", { stage: "merged" }),
      row("z-idle", { stage: "idle" }),
      row("y-idle", { stage: "idle" }),
    ];
    expect(ids(input(list))).toEqual(["y-idle", "z-idle", "a-merged", "b-merged"]);
  });

  test.each([
    [0, 0, null],
    [5, 5, null],
    [6, 6, null],
    [7, 5, "Show 2 more"],
    [12, 5, "Show 7 more"],
  ])("%i active rows show %i", (total, shown, more) => {
    const tree = branchTree(input(many(total)));
    expect(tree.rows).toHaveLength(total);
    expect(tree.shown).toBe(shown);
    expect(tree.more).toBe(more);
  });

  test("hidden rows that are not all quiet use the plain label", () => {
    const tree = branchTree(input([...many(8), row("q", { stage: "idle" })]));
    expect(tree.shown).toBe(5);
    expect(tree.more).toBe("Show 4 more");
  });

  test("exactly one hidden row shows too", () => {
    const tree = branchTree(input([...many(5), row("q", { stage: "merged" })]));
    expect(tree.shown).toBe(6);
    expect(tree.more).toBeNull();
  });

  test("a needs-you row in the sixth family is shown", () => {
    // The here family has five rows, so the needs-you row is the sixth row.
    const kids = ["k1", "k2", "k3", "k4"];
    const list = [
      row("h", { stage: "idle" }),
      ...kids.map((k) => row(k, { stage: "idle" })),
      row("n", { stage: "needs_you" }),
      ...many(4),
    ];
    const p = pulls(
      Object.fromEntries(kids.map((k) => [k, withPull(k, { base_ref_name: "viki/h" })])),
    );
    const tree = branchTree(input(list, { hereId: "h", pulls: p }));
    expect(tree.rows.slice(0, 6).map((r) => r.worktreeId)).toEqual(["h", ...kids, "n"]);
    expect(tree.shown).toBeGreaterThanOrEqual(6);
  });

  test("a family that straddles the target is shown whole", () => {
    const list = [
      ...many(4),
      row("dad", { stage: "idle" }),
      row("kid", { stage: "in_review" }),
      row("zz", { stage: "idle" }),
      row("yy", { stage: "idle" }),
    ];
    const tree = branchTree(
      input(list, { pulls: pulls({ kid: withPull("kid", { base_ref_name: "viki/dad" }) }) }),
    );
    expect(tree.rows.slice(4, 6).map((r) => r.worktreeId)).toEqual(["dad", "kid"]);
    expect(tree.shown).toBe(6);
    expect(tree.more).toBe("Show 2 more · idle and merged");
  });
});

describe("who", () => {
  const card = { vault_id: "vault", ref: "kanban/card-1" };
  const live = (over: Partial<BotCardRun> = {}): BotCardRun[] => [
    {
      ref: card.ref,
      kind: "task",
      review_key: null,
      fixes: 0,
      state: "live",
      started_at: "",
      ended_at: null,
      session_id: RUN_CHAT,
      ...over,
    },
  ];
  const rowOf = (r: ProjectRow, over: Partial<TreeInput> = {}): TreeRow => {
    const tree = branchTree(input([r], over));
    const first = tree.rows[0];
    if (first === undefined) throw new Error("no row");
    return first;
  };

  test("a card's live run names its Bot and opens the run's chat", () => {
    const bot = botRow({ card_runs: live() });
    const got = rowOf(row("a", { card }), { bots: [bot] });
    expect(got.who).toEqual({
      kind: "bot",
      name: "Ada",
      profileId: "p1",
      identity: bot.profile?.identity,
    });
    expect(got.openChat).toBe(RUN_CHAT);
  });

  test("a run's chat that is not a session id is not opened; an ended run or another vault is no match", () => {
    expect(
      rowOf(row("a", { card }), { bots: [botRow({ card_runs: live({ session_id: "thread:1" }) })] })
        .openChat,
    ).toBeNull();
    expect(
      rowOf(row("a", { card }), { bots: [botRow({ card_runs: live({ state: "ended" }) })] }).who,
    ).toBeNull();
    expect(
      rowOf(row("a", { card }), { bots: [botRow({ workspace_id: "other", card_runs: live() })] })
        .who,
    ).toBeNull();
  });

  test("a Bot copy not released names the Bot; the profile is known when one profile has the name", () => {
    const copy = { kind: "task" as const, bot_name: "Ada", title: null, released: false };
    const got = rowOf(row("a"), {
      worktrees: [wt("a", { bot_copy: copy })],
      bots: [botRow(), botRow({ bot_id: "b2" })],
    });
    expect(got.who).toMatchObject({ kind: "bot", name: "Ada", profileId: "p1" });
    expect(got.openChat).toBeNull();
    const split = rowOf(row("a"), {
      worktrees: [wt("a", { bot_copy: copy })],
      bots: [botRow(), botRow({ bot_id: "b2", profile_id: "p2" })],
    });
    expect(split.who).toEqual({ kind: "bot", name: "Ada", profileId: null, identity: null });
    const unknown = rowOf(row("a"), { worktrees: [wt("a", { bot_copy: copy })] });
    expect(unknown.who).toEqual({ kind: "bot", name: "Ada", profileId: null, identity: null });
  });

  test("a released copy or one with no name falls to the chat rules", () => {
    const chats = () => [{ session_id: "s1", title: "Fix it" }];
    const released = { kind: "task" as const, bot_name: "Ada", title: null, released: true };
    expect(
      rowOf(row("a"), { worktrees: [wt("a", { bot_copy: released })], chatsIn: chats }).who,
    ).toEqual({ kind: "chat", title: "Fix it" });
    const nameless = { kind: "task" as const, bot_name: null, title: null, released: false };
    expect(
      rowOf(row("a"), { worktrees: [wt("a", { bot_copy: nameless })], chatsIn: chats }).who,
    ).toEqual({ kind: "chat", title: "Fix it" });
  });

  test("a plain chat: the waiting one first, then the running one, then the first listed", () => {
    const list = [
      { session_id: "s1", title: "First" },
      { session_id: "s2", title: "Second" },
    ];
    const chatsIn = () => list;
    const base = row("a");
    const running = {
      ...base,
      facts: { ...base.facts, chats: { count: 2, waitingId: null, runningId: "s2" } },
    };
    const waiting = {
      ...base,
      facts: { ...base.facts, chats: { count: 2, waitingId: "s2", runningId: "s1" } },
    };
    expect(rowOf(base, { chatsIn })).toMatchObject({ who: { title: "First" }, openChat: "s1" });
    expect(rowOf(running, { chatsIn })).toMatchObject({ who: { title: "Second" }, openChat: "s2" });
    expect(rowOf(waiting, { chatsIn })).toMatchObject({ who: { title: "Second" }, openChat: "s2" });
  });

  test("no Bot and no chat: null; the here row has no who and opens nothing", () => {
    expect(rowOf(row("a"))).toMatchObject({ who: null, openChat: null, here: false });
    const bot = botRow({ card_runs: live() });
    const here = rowOf(row("a", { card }), { bots: [bot], hereId: "a" });
    expect(here).toMatchObject({ who: null, openChat: null, here: true });
  });
});
