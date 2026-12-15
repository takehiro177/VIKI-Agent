import { describe, expect, test } from "vitest";
import type { PullCheckJson, PullJson, PullProjectRowJson } from "../../clients/code/pullsApi";
import type { HealthRead, ProjectGroup, ProjectRow, PullRead } from "../../state/projects";
import type { Stage } from "../../state/stage";
import type { CardRead } from "../Kanban/kanbanBody";
import {
  type CardWorktree,
  cardWorktrees,
  chipFacts,
  closedResult,
  HOME_PROJECTS,
  homeProjects,
} from "./botHomeWork";

const VAULT = "vault";

function row(
  id: string,
  over: Partial<ProjectRow> & { stage?: Stage; ref?: string | null; vault?: string } = {},
): ProjectRow {
  const { ref = null, vault = VAULT, ...rest } = over;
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
    card: ref === null ? null : { vault_id: vault, ref },
    origin: "ui",
    bot: false,
    facts: {
      trusted: true,
      phase: "made",
      missing: false,
      merged: false,
      chats: { count: 0, waitingId: null, runningId: null },
      git: null,
    },
    stage: "idle",
    action: { kind: "none" },
    error: null,
    ...rest,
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
  return { status: "ok", refusal: null, byWorktree: new Map(Object.entries(entries)), ...over };
}

const withPull = (id: string, over: Partial<PullJson> = {}): PullProjectRowJson => ({
  worktree_id: id,
  pull: pullJson(over),
  others: [],
  head_matches: true,
});

const REF = "kanban/a.md";
const refs = new Set([REF]);

function one(
  g: ProjectGroup,
  p?: PullRead,
  over: { refs?: ReadonlySet<string>; health?: ReadonlyMap<string, HealthRead> } = {},
) {
  return cardWorktrees({
    groups: [g],
    ...(p === undefined ? {} : { pulls: new Map([[g.workspaceId, p]]) }),
    vaultId: VAULT,
    refs,
    ...over,
  });
}

const oneRow = (p?: PullRead, rowOver: Parameters<typeof row>[1] = {}) =>
  one(group([row("w1", { ref: REF, ...rowOver })]), p).get(REF);

describe("cardWorktrees", () => {
  test("one chip per ref: the Bot copy wins, else the first in group order", () => {
    const g = group([row("first", { ref: REF }), row("copy", { ref: REF, bot: true })]);
    // facts.card marks the Bot copy.
    const copy = row("copy", { ref: REF, bot: true });
    g.rows[1] = { ...copy, facts: { ...copy.facts, card: true } };
    expect(one(g).get(REF)?.worktreeId).toBe("copy");
    const plain = group([row("first", { ref: REF }), row("second", { ref: REF })]);
    expect(one(plain).get(REF)?.worktreeId).toBe("first");
  });

  test("rows of another vault, of another ref or with no card are ignored", () => {
    const g = group([
      row("other-vault", { ref: REF, vault: "elsewhere" }),
      row("other-ref", { ref: "kanban/z.md" }),
      row("no-card"),
    ]);
    expect(one(g).size).toBe(0);
    expect(one(group([row("w", { ref: REF })]), undefined, { refs: new Set() }).size).toBe(0);
  });

  test("a row keeps its name, stage and project", () => {
    const w = oneRow(undefined, { stage: "needs_you", name: "fix-x" });
    expect(w).toMatchObject({
      workspaceId: "ws",
      worktreeId: "w1",
      name: "fix-x",
      stage: "needs_you",
    });
  });

  test("open pull request with failed, passed and running checks", () => {
    const at = (c: PullCheckJson[]) =>
      chipFacts(oneRow(pulls({ w1: withPull("w1", { checks: c }) })) as CardWorktree);
    expect(at([check("FAILURE")])).toEqual({ text: "#41", checks: "failed" });
    expect(at([check("SUCCESS")])).toEqual({ text: "#41", checks: "passed" });
    expect(at([check(null)])).toEqual({ text: "#41", checks: "running" });
    expect(at([])).toEqual({ text: "#41", checks: null });
  });

  test("merged, closed and no pull request carry no check state", () => {
    const at = (p: PullProjectRowJson) => chipFacts(oneRow(pulls({ w1: p })) as CardWorktree);
    expect(at(withPull("w1", { state: "MERGED", number: 38 }))).toEqual({
      text: "#38 merged",
      checks: null,
    });
    expect(at(withPull("w1", { state: "CLOSED", number: 39 })).text).toBe("#39 closed");
    expect(at({ worktree_id: "w1", pull: null, others: [], head_matches: true })).toEqual({
      text: "no PR",
      checks: null,
    });
  });

  test("a refusal keeps no pull request", () => {
    for (const refusal of ["gh_missing", "gh_signed_out", "not_github"]) {
      const w = oneRow(pulls({ w1: withPull("w1") }, { refusal }));
      expect(w?.row?.pull ?? null).toBeNull();
      expect(chipFacts(w as CardWorktree).text).toBe("");
    }
  });

  test("a row error and no read keep no pull request", () => {
    const err = oneRow(pulls({ w1: { worktree_id: "w1", error: "git_failed" } }));
    expect(err?.row?.pull ?? null).toBeNull();
    const none = oneRow(undefined);
    expect(none?.row?.pull ?? null).toBeNull();
    expect(chipFacts(none as CardWorktree)).toEqual({ text: "", checks: null });
  });

  test("an untrusted or gone project has no row", () => {
    for (const over of [{ trusted: false }, { gone: true }]) {
      const g = group([row("w1", { ref: REF })], over);
      const w = one(g, pulls({ w1: withPull("w1") })).get(REF);
      expect(w?.row ?? null).toBeNull();
      expect(chipFacts(w as CardWorktree).text).toBe("");
    }
  });

  test("git arrows come with the pull words", () => {
    const git = { ahead: 3, behind: 1 };
    const r = row("w1", {
      ref: REF,
      facts: {
        trusted: true,
        phase: "made",
        missing: false,
        merged: false,
        chats: { count: 0, waitingId: null, runningId: null },
        git: {
          changes: 0,
          committable: true,
          remote: true,
          fastForward: true,
          base: "origin/main",
          ...git,
        },
      },
    });
    const w = one(group([r]), pulls({ w1: withPull("w1") })).get(REF);
    expect(chipFacts(w as CardWorktree).text).toBe("↑3 ↓1 · #41");
  });
});

describe("homeProjects", () => {
  const mk = (project: string, id: string, open: boolean): [string, CardWorktree] => [
    `kanban/${id}.md`,
    {
      workspaceId: project,
      worktreeId: id,
      name: id,
      stage: "idle",
      row: {
        worktreeId: id,
        name: id,
        stage: "idle",
        depth: 0,
        here: false,
        arrows: "",
        pull: open ? { kind: "open", number: 1, checks: null } : { kind: "merged", number: 2 },
        who: null,
        openChat: null,
      },
    },
  ];

  test("distinct ids in first-seen order, with the open ones", () => {
    const m = new Map([mk("b", "1", false), mk("a", "2", true), mk("b", "3", true)]);
    expect(homeProjects(m)).toEqual({ ids: ["b", "a"], open: ["b", "a"] });
    expect(homeProjects(new Map([mk("b", "1", false), mk("a", "2", true)]))).toEqual({
      ids: ["b", "a"],
      open: ["a"],
    });
  });

  test("cut at HOME_PROJECTS; open lists only kept ids", () => {
    expect(HOME_PROJECTS).toBe(4);
    const m = new Map(["p1", "p2", "p3", "p4", "p5"].map((p, i) => mk(p, String(i), true)));
    const r = homeProjects(m);
    expect(r.ids).toEqual(["p1", "p2", "p3", "p4"]);
    expect(r.open).toEqual(["p1", "p2", "p3", "p4"]);
  });

  test("a card with no row is in ids, never in open; empty gives empty", () => {
    const [ref, w] = mk("a", "1", true);
    expect(homeProjects(new Map([[ref, { ...w, row: null }]]))).toEqual({ ids: ["a"], open: [] });
    expect(homeProjects(new Map())).toEqual({ ids: [], open: [] });
  });
});

describe("closedResult", () => {
  const read = (verdict: "PASS" | "FAIL" | null): CardRead => ({
    source: "",
    sha256: "",
    body: { what: null, now: null, needs: null, done: null, verdict },
  });
  const wt = (p?: PullProjectRowJson) =>
    oneRow(p === undefined ? undefined : pulls({ w1: p })) as CardWorktree;

  test("fixes words", () => {
    expect(closedResult({ read: null, fixes: 1 })).toBe("Sent back once");
    expect(closedResult({ read: null, fixes: 2 })).toBe("Sent back twice");
    expect(closedResult({ read: null, fixes: 5 })).toBe("Sent back 5 times");
  });

  test("verdict words when nothing was sent back", () => {
    expect(closedResult({ read: read("PASS"), fixes: 0 })).toBe("Card reports PASS");
    expect(closedResult({ read: read("FAIL"), fixes: null })).toBe("Card reports FAIL");
    expect(closedResult({ read: read(null), fixes: null })).toBe("");
  });

  test("PR words join with a dot, without arrows", () => {
    const merged = wt(withPull("w1", { state: "MERGED", number: 38 }));
    expect(closedResult({ read: read("PASS"), fixes: null, worktree: merged })).toBe(
      "Card reports PASS · #38 merged",
    );
    expect(closedResult({ read: null, fixes: 2, worktree: merged })).toBe(
      "Sent back twice · #38 merged",
    );
    expect(closedResult({ read: null, fixes: null, worktree: merged })).toBe("#38 merged");
  });

  test("no PR words for none, unknown or a missing worktree", () => {
    const none = wt({ worktree_id: "w1", pull: null, others: [], head_matches: true });
    expect(closedResult({ read: read("PASS"), fixes: null, worktree: none })).toBe(
      "Card reports PASS",
    );
    expect(closedResult({ read: null, fixes: null, worktree: none })).toBe("");
    expect(closedResult({ read: null, fixes: null, worktree: wt() })).toBe("");
    expect(closedResult({ read: null, fixes: null })).toBe("");
  });

  test("git arrows never reach a closed result", () => {
    const w: CardWorktree = {
      workspaceId: "ws",
      worktreeId: "w1",
      name: "w1",
      stage: "merged",
      row: {
        worktreeId: "w1",
        name: "w1",
        stage: "merged",
        depth: 0,
        here: false,
        arrows: "↑2",
        pull: { kind: "merged", number: 7 },
        who: null,
        openChat: null,
      },
    };
    expect(closedResult({ read: null, fixes: null, worktree: w })).toBe("#7 merged");
  });
});
