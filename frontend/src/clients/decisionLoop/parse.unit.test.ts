// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isQuestionProposalItem } from "../../state/decisionsApi";
import { decisionLoopExamples } from "./fake";
import {
  parseActProposalResult,
  parseCallDetail,
  parseCalls,
  parseChangeActResult,
  parseDataDeleted,
  parseDataRecord,
  parseDataRecords,
  parseDataSummary,
  parseDeleted,
  parseError,
  parseLauncher,
  parseMission,
  parsePage,
  parsePageMissions,
  parseProposalResult,
  parseQuestionProposal,
  parseTestResult,
} from "./parse";
import { CANDIDATES, MAX_ACTION_NAMES, MAX_SAVED_ACTIONS, PICTURE_COUNTS, TOPICS } from "./types";

const EXAMPLES = decisionLoopExamples();
function some<T>(found: T | undefined): T {
  if (found === undefined) throw new Error("the examples lack it");
  return found;
}
const ALL_PARSERS: ((value: unknown) => unknown)[] = [
  parseLauncher,
  parsePage,
  parseCalls,
  parseCallDetail,
  parseMission,
  parseTestResult,
  parseError,
  parsePageMissions,
  parseDeleted,
  parseQuestionProposal,
  parseChangeActResult,
  parseActProposalResult,
  parseDataDeleted,
  parseDataRecord,
  parseDataRecords,
  parseDataSummary,
];

describe("parses every example", () => {
  it("launcher", () => {
    expect(parseLauncher(EXAMPLES.launcher)).toEqual(EXAMPLES.launcher);
  });
  it("page", () => {
    expect(parsePage(EXAMPLES.page)).toEqual(EXAMPLES.page);
  });
  it("preserves up to 400 characters of context on weekly and data rows", () => {
    const limit = "x".repeat(400);
    const held = some(EXAMPLES.page.held_back[0]);
    const weekly = (context: unknown) =>
      parsePage({ ...EXAMPLES.page, held_back: [{ ...held, context }] });
    expect(weekly(limit)?.held_back[0]?.context).toBe(limit);
    expect(weekly(`${limit}x`)).toBeNull();
    expect(weekly(null)).toBeNull();
    for (const data of [EXAMPLES.data_decisions, EXAMPLES.data_suggestions]) {
      const records = (context: unknown) =>
        parseDataRecords({ ...data, rows: [{ ...data.rows[0], context }] });
      expect(records(limit)?.rows[0]).toEqual({ ...data.rows[0], context: limit });
      expect(records(`${limit}x`)).toBeNull();
      expect(records("bad\ncontext")).toBeNull();
      expect(records({})).toBeNull();
    }
  });
  it("parses the learning block exactly", () => {
    expect(parsePage(EXAMPLES.page)?.learning).toEqual(EXAMPLES.page.learning);
  });
  it("reads past the Learning members an earlier server sent", () => {
    // Its Japanese floor and its calibration's per-language scores, whatever they hold.
    const older = {
      ...EXAMPLES.page.learning,
      ja_floor: { start: 0.1, now: 0.1, support: 10 },
      calibration: {
        ...EXAMPLES.page.learning.calibration,
        en: { n: 50, brier: 0.17 },
        ja: { n: 14, brier: null },
      },
    };
    expect(parsePage({ ...EXAMPLES.page, learning: older })?.learning).toEqual(older);
    const odd = { ...older, ja_floor: "x", calibration: { ...older.calibration, ja: -1 } };
    expect(parsePage({ ...EXAMPLES.page, learning: odd })?.learning).toEqual(odd);
    // Any other member still fails the parse.
    const unknown = { ...older, calibration: { ...older.calibration, fr: { n: 1, brier: 0.1 } } };
    expect(parsePage({ ...EXAMPLES.page, learning: unknown })).toBeNull();
  });
  it("calls", () => {
    expect(parseCalls(EXAMPLES.calls)).toEqual(EXAMPLES.calls);
  });
  it("call_detail", () => {
    expect(parseCallDetail(EXAMPLES.call_detail)).toEqual(EXAMPLES.call_detail);
  });
  it("mission", () => {
    expect(parseMission(EXAMPLES.mission)).toEqual(EXAMPLES.mission);
  });
  it("test_result", () => {
    expect(parseTestResult(EXAMPLES.test_result)).toEqual(EXAMPLES.test_result);
  });
  it("error", () => {
    expect(parseError(EXAMPLES.error)).toEqual(EXAMPLES.error);
  });
  it("page.missions (GET missions, POST missions/stop)", () => {
    expect(parsePageMissions(EXAMPLES.page.missions)).toEqual(EXAMPLES.page.missions);
  });
  it("missions.workers lists worker chats, and a missing key reads as none", () => {
    const base = EXAMPLES.page.missions;
    const worker = {
      session_id: "802cfd61-3418-4373-8d49-3f5e5b019d92",
      worktree: "C:/tmp/worker-1",
      project: "viki-agent",
      started_at: "2026-10-21T14:00:00.000Z",
    };
    const parsed = parsePageMissions({ ...base, workers: [worker] });
    expect(parsed?.workers).toEqual([worker]);
    expect(parsePageMissions({ ...base, workers: [] })?.workers).toEqual([]);
    const { workers: _old, ...withoutWorkers } = base;
    expect(parsePageMissions(withoutWorkers)?.workers).toEqual([]);
    expect(parsePage({ ...EXAMPLES.page, missions: withoutWorkers })?.missions.workers).toEqual([]);
    expect(
      parsePage({ ...EXAMPLES.page, missions: { ...base, workers: [worker] } })?.missions.workers,
    ).toEqual([worker]);
  });
  it("a present but malformed missions.workers is refused", () => {
    const base = EXAMPLES.page.missions;
    const worker = {
      session_id: "802cfd61-3418-4373-8d49-3f5e5b019d92",
      worktree: "C:/tmp/worker-1",
      project: "viki-agent",
      started_at: "2026-10-21T14:00:00.000Z",
    };
    const bad: unknown[] = [
      null,
      "x",
      {},
      [null],
      [{ ...worker, extra: 1 }],
      [{ session_id: worker.session_id, worktree: "w", project: "p" }],
      [{ ...worker, session_id: "not-a-uuid" }],
      [{ ...worker, worktree: 1 }],
      [{ ...worker, project: null }],
      [{ ...worker, started_at: "14:00" }],
      [{ ...worker, worktree: "a\u0000b" }],
      Array.from({ length: 21 }, () => worker),
    ];
    for (const workers of bad) {
      expect(parsePageMissions({ ...base, workers })).toBeNull();
      expect(parsePage({ ...EXAMPLES.page, missions: { ...base, workers } })).toBeNull();
    }
  });
  describe("page.picture", () => {
    const picture = EXAMPLES.page.picture;
    const chat = some(picture?.lines[0]);
    const card = some(picture?.lines[1]);
    const withPicture = (value: unknown) => parsePage({ ...EXAMPLES.page, picture: value });
    const withLines = (lines: unknown[]) => withPicture({ ...picture, lines })?.picture?.lines;
    it("parses the example, and off and none with no lines", () => {
      expect(parsePage(EXAMPLES.page)?.picture).toEqual(picture);
      const counts = Object.fromEntries(PICTURE_COUNTS.map((name) => [name, 0]));
      for (const state of ["off", "none"]) {
        const quiet = { state, at: "", chats: false, counts, lines: [] };
        expect(withPicture(quiet)?.picture).toEqual(quiet);
      }
    });
    it("reads a missing picture as null and keeps the page", () => {
      const { picture: _gone, ...older } = EXAMPLES.page;
      const parsed = parsePage(older);
      expect(parsed).not.toBeNull();
      expect(parsed?.picture).toBeNull();
    });
    it("reads a damaged picture as null and keeps the page", () => {
      const bad: unknown[] = [
        null,
        "x",
        { ...picture, state: "gone" },
        { ...picture, at: "noon" },
        { ...picture, chats: "yes" },
        { ...picture, extra: 1 },
        { ...picture, counts: { ...picture?.counts, bot_runs: 1 } },
        { ...picture, counts: { chats: 1 } },
        { ...picture, lines: "x" },
      ];
      for (const value of bad) {
        const parsed = withPicture(value);
        expect(parsed).not.toBeNull();
        expect(parsed?.picture).toBeNull();
      }
    });
    it("keeps a chat line that is not primary and a context_full line with its percent", () => {
      const full = {
        ...chat,
        flag: "context_full",
        percent: 91,
        action: { ...chat.action, primary: false },
      };
      expect(withLines([full])).toEqual([full]);
    });
    it("keeps a looping chat line and drops an unknown chat flag", () => {
      const looping = { ...chat, flag: "looping" };
      expect(withLines([looping])).toEqual([looping]);
      expect(withLines([{ ...chat, flag: "spinning" }, card])).toEqual([card]);
    });
    it("keeps each new kind and flag as the wire sends it", () => {
      const open = (type: string, extra: object) => ({
        type,
        label: "Open",
        primary: false,
        ...extra,
      });
      const scope = { workspace_id: card.action?.workspace_id };
      const base = { ...card, flag: "question", detail: "", worktree: null };
      const lines = [
        {
          ...base,
          kind: "terminal",
          flag: "failed",
          source: "terminals",
          worktree: "t",
        },
        { ...base, kind: "limit", flag: "nearly_full", source: "plan limits" },
        { ...base, flag: "question", detail: "Which bed?", count: 2, total: 5 },
        { ...base, flag: "verdict_fail", count: 1, total: 4 },
        {
          ...base,
          kind: "pull",
          flag: "changes_requested",
          number: 7,
          worktree: "w",
        },
        { ...base, kind: "worktree", flag: "merged", number: 7, source: "git" },
        { ...base, kind: "worktree", flag: "behind", count: 3, source: "git" },
      ].map((line) => ({ ...line, action: open("open_code", scope) }));
      const limit = {
        ...base,
        kind: "limit",
        flag: "nearly_full",
        source: "plan limits",
        percent: 85,
        until: "2026-12-09T15:00:00.000Z",
        action: null,
      };
      expect(withLines([...lines, limit])).toEqual([...lines, limit]);
      expect(withLines([{ ...limit, until: "" }])).toEqual([{ ...limit, until: "" }]);
    });
    it("drops a bad line and keeps the good ones", () => {
      const limit = {
        ...card,
        kind: "limit",
        flag: "nearly_full",
        source: "plan limits",
        percent: 85,
        action: null,
      };
      const badLines: unknown[] = [
        { ...card, action: null },
        { ...chat, action: null },
        { ...limit, until: "soon" },
        { ...limit, percent: -1 },
        { ...limit, flag: "needs_you" },
        { ...card, flag: "nearly_full" },
        { ...chat, detail: "text" },
        { ...card, detail: "a\u0000b" },
        { ...card, until: "2026-12-09T15:00:00.000Z" },
        { ...card, count: -1 },
        { ...card, total: 1.5 },
        { ...card, number: 3 },
        { ...card, percent: 85 },
        { ...card, worktree: "w" },
        { ...chat, flag: "question" },
        { ...chat, kind: "worktree", flag: "dirty" },
        {
          ...chat,
          kind: "worktree",
          flag: "conflict",
          state: null,
          worktree: "w",
        },
        { ...chat, flag: "snoozed" },
        { ...chat, flag: "needs_you" },
        { ...card, flag: "waiting" },
        { ...chat, kind: "bot_run" },
        { ...chat, source: "email" },
        { ...chat, state: "asleep" },
        { ...card, state: "needs" },
        { ...chat, percent: 50 },
        { ...chat, flag: "context_full", percent: -1 },
        { ...card, worktree: "garden-plan" },
        { ...chat, since: "yesterday" },
        { ...chat, title: "a\u0000b" },
        { ...chat, extra: 1 },
        { ...chat, action: { type: "open_inbox", label: "Inbox", primary: true } },
        { ...chat, action: { type: "open_chat", label: "Open", primary: true } },
        null,
        "x",
      ];
      expect(withLines([...badLines, chat, card])).toEqual([chat, card]);
      expect(withLines(badLines)).toEqual([]);
    });
    it("keeps at most 20 lines", () => {
      expect(withLines(Array.from({ length: 21 }, () => chat))).toHaveLength(20);
    });
  });
  it("missions.hold is null or an exact {until: stamp | null}", () => {
    const base = EXAMPLES.page.missions;
    for (const hold of [{ until: "2026-10-21T14:00:00.000Z" }, { until: null }, null]) {
      expect(parsePageMissions({ ...base, hold })).not.toBeNull();
    }
    for (const hold of [{ until: "14:00" }, {}, { until: null, extra: 1 }, "x"]) {
      expect(parsePageMissions({ ...base, hold })).toBeNull();
    }
  });
  it("missions.team is an exact {today, limit, running} of counts", () => {
    const base = EXAMPLES.page.missions;
    const { today, limit } = base.team;
    expect(parsePageMissions({ ...base, team: { today, limit, running: 0 } })).not.toBeNull();
    const bad: unknown[] = [
      { today, limit },
      { today, limit, running: 1, extra: 1 },
      { today, limit, running: -1 },
      null,
    ];
    for (const team of bad) expect(parsePageMissions({ ...base, team })).toBeNull();
    const { team: _team, ...withoutTeam } = base;
    expect(parsePageMissions(withoutTeam)).toBeNull();
  });
  it("missions.look is an exact {today, limit} of counts", () => {
    const base = EXAMPLES.page.missions;
    expect(parsePageMissions({ ...base, look: { today: 0, limit: 3 } })).not.toBeNull();
    const bad: unknown[] = [
      { today: 0 },
      { today: 0, limit: 3, extra: 1 },
      { today: -1, limit: 3 },
      null,
    ];
    for (const look of bad) expect(parsePageMissions({ ...base, look })).toBeNull();
    const { look: _look, ...withoutLook } = base;
    expect(parsePageMissions(withoutLook)).toBeNull();
  });
  it("missions.second_look is an exact {today, limit} of counts", () => {
    const base = EXAMPLES.page.missions;
    expect(parsePageMissions({ ...base, second_look: { today: 0, limit: 3 } })).not.toBeNull();
    const bad: unknown[] = [
      { today: 0 },
      { today: 0, limit: 3, extra: 1 },
      { today: -1, limit: 3 },
      null,
    ];
    for (const second_look of bad) expect(parsePageMissions({ ...base, second_look })).toBeNull();
    const { second_look: _second, ...without } = base;
    expect(parsePageMissions(without)).toBeNull();
  });
  it("missions.project_plan is an exact {today, limit} of counts", () => {
    const base = EXAMPLES.page.missions;
    expect(parsePageMissions({ ...base, project_plan: { today: 0, limit: 3 } })).not.toBeNull();
    const bad: unknown[] = [
      { today: 0 },
      { today: 0, limit: 3, extra: 1 },
      { today: -1, limit: 3 },
      null,
    ];
    for (const project_plan of bad) expect(parsePageMissions({ ...base, project_plan })).toBeNull();
    const { project_plan: _plan, ...without } = base;
    expect(parsePageMissions(without)).toBeNull();
  });
  it("missions.checks is null or an exact {today, limit, running} of counts", () => {
    const base = EXAMPLES.page.missions;
    expect(parsePageMissions({ ...base, checks: null })).not.toBeNull();
    expect(
      parsePageMissions({ ...base, checks: { today: 0, limit: 3, running: 0 } }),
    ).not.toBeNull();
    const bad: unknown[] = [
      { today: 0, limit: 3 },
      { today: 0, limit: 3, running: 0, extra: 1 },
      { today: -1, limit: 3, running: 0 },
    ];
    for (const checks of bad) expect(parsePageMissions({ ...base, checks })).toBeNull();
    const { checks: _checks, ...without } = base;
    expect(parsePageMissions(without)).toBeNull();
  });
  it("learning needs saved_checks", () => {
    const { saved_checks: _gone, ...learning } = EXAMPLES.page.learning;
    expect(parsePage({ ...EXAMPLES.page, learning })).toBeNull();
  });
  it("checks actions need a workspace_id", () => {
    const item = some(EXAMPLES.launcher.items.find((i) => i.candidate === "commit_checks"));
    for (const type of ["run_checks", "stop_checks"]) {
      const launcher = (action: object) => ({
        ...EXAMPLES.launcher,
        items: [{ ...item, actions: [action] }],
      });
      const workspace_id = some(item.actions[0]).workspace_id;
      const good = { type, label: "Go", primary: true, workspace_id };
      expect(parseLauncher(launcher(good))).not.toBeNull();
      const { workspace_id: _id, ...bare } = good;
      expect(parseLauncher(launcher(bare))).toBeNull();
    }
  });
  it("seat actions need a routine_id", () => {
    const item = some(EXAMPLES.launcher.items.find((i) => i.candidate === "seat_start"));
    for (const type of ["start_seat", "stop_seat"]) {
      const launcher = (action: object) => ({
        ...EXAMPLES.launcher,
        items: [{ ...item, actions: [action] }],
      });
      const good = {
        type,
        label: "Go",
        primary: true,
        routine_id: some(item.actions[0]).routine_id,
      };
      expect(parseLauncher(launcher(good))).not.toBeNull();
      const { routine_id: _id, ...bare } = good;
      expect(parseLauncher(launcher(bare))).toBeNull();
    }
  });
  it("a deleted count (DELETE episodes)", () => {
    expect(parseDeleted({ deleted: 7 })).toEqual({ deleted: 7 });
  });
  it("question_proposal (GET proposals/{id})", () => {
    expect(parseQuestionProposal(EXAMPLES.question_proposal)).toEqual(EXAMPLES.question_proposal);
  });
  it("change_act (POST changes/{id})", () => {
    expect(parseChangeActResult(EXAMPLES.change_act)).toEqual(EXAMPLES.change_act);
  });
  it("decision data responses", () => {
    expect(parseDataSummary(EXAMPLES.data_summary)).toEqual(EXAMPLES.data_summary);
    expect(parseDataRecords(EXAMPLES.data_decisions)).toEqual(EXAMPLES.data_decisions);
    expect(parseDataRecords(EXAMPLES.data_suggestions)).toEqual(EXAMPLES.data_suggestions);
    expect(parseDataRecords(EXAMPLES.data_calls)).toEqual(EXAMPLES.data_calls);
    expect(parseDataRecord(EXAMPLES.data_decision)).toEqual(EXAMPLES.data_decision);
    expect(parseDataRecord(EXAMPLES.data_suggestion)).toEqual(EXAMPLES.data_suggestion);
    expect(parseDataDeleted(EXAMPLES.data_deleted)).toEqual(EXAMPLES.data_deleted);
  });
});

it("every parser refuses a value that is not the right kind of object", () => {
  for (const parse of ALL_PARSERS) {
    for (const bad of [null, undefined, "x", 42, true, [], {}]) {
      expect(parse(bad)).toBeNull();
    }
  }
});

// ---- a deterministic, programmatic one-field-mutation sweep over every example ----

/** Longer than every string bound this file enforces (the biggest is 20,000), and the wrong
 * shape for every stamp, uuid, item key, display version and enum: wrong for any string field,
 * whatever that field's own rule is. */
const JUNK = "z".repeat(20_001);

type Path = (string | number)[];

/** A deep clone of `root` with the single value at `path` replaced by `value`. */
function withAt(root: unknown, path: Path, value: unknown): unknown {
  if (path.length === 0) return value;
  const next = structuredClone(root) as Record<string, unknown>;
  let node: Record<string, unknown> = next;
  for (let i = 0; i < path.length - 1; i++) {
    node = node[String(path[i])] as Record<string, unknown>;
  }
  node[String(path[path.length - 1])] = value;
  return next;
}

/**
 * Every one-field mutation reachable at and under `node` (found at `path` in `root`), appended to
 * `out` as `{label, value}`: an object gains one unexpected key, and loses each of its own keys
 * one at a time; a string becomes `JUNK` and becomes a number; a number becomes `-1` and becomes
 * a string; a boolean or a `null` becomes `JUNK`. Recurses into every object member and every
 * array element, so one call covers the whole example. Deterministic: same input, same list,
 * same order, every time.
 */
function mutations(
  root: unknown,
  path: Path,
  node: unknown,
  out: { label: string; value: unknown }[],
): void {
  const label = path.length === 0 ? "the root" : path.join(".");
  const at = (value: unknown): unknown => withAt(root, path, value);
  if (Array.isArray(node)) {
    node.forEach((element, index) => {
      mutations(root, [...path, index], element, out);
    });
    return;
  }
  if (node !== null && typeof node === "object") {
    const row = node as Record<string, unknown>;
    const keys = Object.keys(row);
    out.push({
      label: `${label} gains an unexpected key`,
      value: at({ ...row, zz_unexpected: true }),
    });
    for (const key of keys) {
      const without: Record<string, unknown> = { ...row };
      delete without[key];
      out.push({ label: `${label}.${key} is dropped`, value: at(without) });
    }
    for (const key of keys) mutations(root, [...path, key], row[key], out);
    return;
  }
  if (typeof node === "string") {
    out.push({ label: `${label} is too long / the wrong shape`, value: at(JUNK) });
    out.push({ label: `${label} is a number`, value: at(1) });
    return;
  }
  if (typeof node === "number") {
    out.push({ label: `${label} is negative`, value: at(-1) });
    out.push({ label: `${label} is a string`, value: at("x") });
    return;
  }
  if (typeof node === "boolean") {
    out.push({ label: `${label} is a string`, value: at("x") });
    return;
  }
  // node === null
  out.push({ label: `${label} is a junk string instead of null`, value: at(JUNK) });
}

/**
 * The mutation labels that legitimately still parse:
 * - an older server omits the context line in a history or weekly check row;
 * - dropping an evidence chip's only `session_id` (its chat-id field) leaves exactly the
 *   plain-label shape `itemEvidence` also accepts (`{label}`, with neither a note pair nor a
 *   chat id), so the item, and the launcher it sits in, both stay valid;
 * - `learning.bias` and a topic's own fitted offset are the only learning numbers this client
 *   accepts negative (bounds [-3, 1] and [-1.5, 1.5]), so the
 *   sweep's generic "becomes -1" mutation on them is still in range and the page stays valid;
 * - unknown string names drop launcher items, held-back, recent and muted entries, data topics
 *   and history rows. A stored call keeps its row with a null topic;
 * - a missions block without `workers` parses as no workers (a new window on an older server
 *   until the restart), so dropping that key still parses;
 * - a page's `picture` that is missing or damaged reads as null and a damaged line is dropped,
 *   so every mutation at or under it still parses (the picture tests below pin what it becomes).
 * Every other generated mutation is expected to fail the whole parse.
 */
const EXPECTED_TO_STILL_PARSE =
  /^(held_back|rows)\.\d+\.context is dropped|evidence\.\d+\.session_id is dropped|learning\.bias\.(start|now) is negative|learning\.topics\.\d+\.(start|now) is negative|missions\.workers is dropped|root\.workers is dropped|^picture[ .]|root\.picture is dropped|^items\.\d+\.candidate is too long|^(held_back|recent)\.\d+\.candidate is too long|^muted\.\d+ is too long|^(topics|rows)\.\d+\.topic is too long/;

/** Runs every one-field mutation of `example` through `parse` and asserts each is refused,
 * except the one documented case above, which this asserts still parses. */
function sweep(name: string, parse: (value: unknown) => unknown, example: unknown): void {
  const cases: { label: string; value: unknown }[] = [];
  mutations(example, [], example, cases);
  it.each(cases.map(({ label, value }) => [label, value] as const))(
    `${name}: %s`,
    (label, mutant) => {
      if (EXPECTED_TO_STILL_PARSE.test(label)) {
        expect(parse(mutant)).not.toBeNull();
      } else {
        expect(parse(mutant)).toBeNull();
      }
    },
  );
}

describe("one-field mutations are all rejected", () => {
  sweep("launcher", parseLauncher, EXAMPLES.launcher);
  sweep("page", parsePage, EXAMPLES.page);
  sweep("calls", parseCalls, EXAMPLES.calls);
  sweep("call_detail", parseCallDetail, EXAMPLES.call_detail);
  sweep("mission", parseMission, EXAMPLES.mission);
  sweep("test_result", parseTestResult, EXAMPLES.test_result);
  sweep("error", parseError, EXAMPLES.error);
  sweep(
    "page.missions (GET missions, POST missions/stop)",
    parsePageMissions,
    EXAMPLES.page.missions,
  );
  sweep("deleted (DELETE episodes)", parseDeleted, { deleted: 7 });
  sweep(
    "question_proposal (GET proposals/{id})",
    parseQuestionProposal,
    EXAMPLES.question_proposal,
  );
  sweep("change_act (POST changes/{id})", parseChangeActResult, EXAMPLES.change_act);
  sweep("data_summary", parseDataSummary, EXAMPLES.data_summary);
  sweep("data_decisions", parseDataRecords, EXAMPLES.data_decisions);
  sweep("data_suggestions", parseDataRecords, EXAMPLES.data_suggestions);
  sweep("data_calls", parseDataRecords, EXAMPLES.data_calls);
  sweep("data_decision", parseDataRecord, EXAMPLES.data_decision);
  sweep("data_suggestion", parseDataRecord, EXAMPLES.data_suggestion);
  sweep("data_deleted", parseDataDeleted, EXAMPLES.data_deleted);
});

// ---- named array bounds: one element past the ceiling is refused ----

describe("named array bounds are enforced", () => {
  it("launcher.items stops at 50", () => {
    const items = Array.from({ length: 51 }, () => structuredClone(EXAMPLES.launcher.items[0]));
    expect(parseLauncher({ ...EXAMPLES.launcher, items })).toBeNull();
  });
  it("launcher.started stops at 50", () => {
    const started = Array.from({ length: 51 }, () => EXAMPLES.launcher.started[0]);
    expect(parseLauncher({ ...EXAMPLES.launcher, started })).toBeNull();
  });
  it("calls.calls stops at 20", () => {
    const calls = Array.from({ length: 21 }, () => structuredClone(EXAMPLES.calls.calls[0]));
    expect(parseCalls({ ...EXAMPLES.calls, calls })).toBeNull();
  });
  it("page.recent stops at 20", () => {
    const recent = Array.from({ length: 21 }, () => structuredClone(EXAMPLES.page.recent[0]));
    expect(parsePage({ ...EXAMPLES.page, recent })).toBeNull();
  });
  it("page.held_back stops at 50", () => {
    const held_back = Array.from({ length: 51 }, () => structuredClone(EXAMPLES.page.held_back[0]));
    expect(parsePage({ ...EXAMPLES.page, held_back })).toBeNull();
  });
  it("data summary days and topics stop at their vocabularies", () => {
    const days = Array.from({ length: 367 }, () => structuredClone(EXAMPLES.data_summary.days[0]));
    const topics = Array.from({ length: TOPICS.length + MAX_ACTION_NAMES + 1 }, () =>
      structuredClone(EXAMPLES.data_summary.topics[0]),
    );
    expect(parseDataSummary({ ...EXAMPLES.data_summary, days })).toBeNull();
    expect(parseDataSummary({ ...EXAMPLES.data_summary, topics })).toBeNull();
  });
  it("data records cap rows at 50 and calls at 20", () => {
    const rows = Array.from({ length: 51 }, () => structuredClone(EXAMPLES.data_decisions.rows[0]));
    const calls = Array.from({ length: 21 }, () => structuredClone(EXAMPLES.data_calls.rows[0]));
    expect(parseDataRecords({ ...EXAMPLES.data_decisions, rows })).toBeNull();
    expect(parseDataRecords({ ...EXAMPLES.data_calls, rows: calls })).toBeNull();
  });
  it("data evidence caps at 20", () => {
    const evidence = Array.from({ length: 21 }, () =>
      structuredClone(EXAMPLES.data_decision.evidence[0]),
    );
    expect(parseDataRecord({ ...EXAMPLES.data_decision, evidence })).toBeNull();
  });
  it("data text uses the server's title, why, and what bounds", () => {
    expect(
      parseDataRecords({
        ...EXAMPLES.data_calls,
        rows: [{ ...EXAMPLES.data_calls.rows[0], title: "x".repeat(401) }],
      }),
    ).toBeNull();
    expect(parseDataRecord({ ...EXAMPLES.data_decision, why: "x".repeat(401) })).toBeNull();
    expect(parseDataRecord({ ...EXAMPLES.data_suggestion, what: "x".repeat(301) })).toBeNull();
  });
  it("data summary days use an exact calendar-date shape", () => {
    expect(
      parseDataSummary({
        ...EXAMPLES.data_summary,
        days: [{ ...EXAMPLES.data_summary.days[0], day: "2026-1-21" }],
      }),
    ).toBeNull();
  });
});

describe("stored topics from another release", () => {
  it("drops just the unknown topic from the summary and keeps unwatched", () => {
    const summary = EXAMPLES.data_summary;
    const row = some(summary.topics[0]);
    const old = { ...row, topic: "old_name" };
    const unwatched = { ...row, topic: "unwatched" };
    const read = (topics: unknown[]) => parseDataSummary({ ...summary, topics });
    expect(read([old, unwatched, row])).toEqual({ ...summary, topics: [unwatched, row] });
    expect(read([old])?.topics).toEqual([]);
    expect(read([{ ...row, topic: 7 }])).toBeNull();
    expect(read([{ ...old, held: -1 }])).toBeNull();
  });

  it.each([EXAMPLES.data_decisions, EXAMPLES.data_suggestions])(
    "drops unknown $kind rows and keeps the server counts and cursor",
    (view) => {
      const row = some(view.rows[0]);
      const old = { ...row, topic: "old_name" };
      const read = (rows: unknown[]) => parseDataRecords({ ...view, rows });
      expect(read([old, ...view.rows])).toEqual(view);
      expect(read([old])).toEqual({ ...view, rows: [] });
      expect(read([{ ...row, topic: "unwatched" }])?.rows).toHaveLength(
        view.kind === "decisions" ? 1 : 0,
      );
      expect(read([{ ...row, topic: 7 }])).toBeNull();
      expect(read([{ ...old, id: 7 }])).toBeNull();
      expect(read([old, { ...row, id: 7 }])).toBeNull();
      expect(read(Array(51).fill(old))).toBeNull();
    },
  );

  it("keeps stored calls with a null topic for unknown candidates", () => {
    const view = EXAMPLES.data_calls;
    const [first, ...rest] = view.rows;
    const call = some(first);
    const read = (topic: unknown) =>
      parseDataRecords({ ...view, rows: [{ ...call, topic }, ...rest] });
    for (const topic of ["old_name", "unwatched", null]) {
      expect(read(topic)).toEqual({ ...view, rows: [{ ...call, topic: null }, ...rest] });
    }
    expect(read(7)).toBeNull();
    expect(
      parseDataRecords({ ...view, rows: [{ ...call, topic: "old_name", tokens: -1 }] }),
    ).toBeNull();
  });

  it("refuses a single decision or suggestion with an unknown topic", () => {
    for (const view of [EXAMPLES.data_decision, EXAMPLES.data_suggestion]) {
      expect(parseDataRecord({ ...view, topic: "old_name" })).toBeNull();
    }
  });
});

// ---- action names: a registered action's name is a candidate and a topic of its own ----

describe("action names", () => {
  const NAME = "act_chat_left_unopened";
  const item = some(EXAMPLES.launcher.items[0]);
  const held = some(EXAMPLES.page.held_back[0]);
  const recent = some(EXAMPLES.page.recent[0]);
  const call = some(EXAMPLES.calls.calls[0]);
  const withItems = (items: unknown[]) => parseLauncher({ ...EXAMPLES.launcher, items });
  const withPage = (patch: object) => parsePage({ ...EXAMPLES.page, ...patch });
  /** Names this window cannot place: wrong case, a digit, no body, doubled or trailing
   * underscores, no prefix, and one character over the 32-character bound. */
  const STRANGE = [
    "act_Chat",
    "act_x1",
    "act_",
    "act__x",
    "act_a_",
    "chat_left_unopened",
    "something_new",
    `act_${"a".repeat(29)}`,
  ];

  it("parses a name wherever a candidate or topic is named", () => {
    const longest = `act_${"a".repeat(28)}`;
    for (const candidate of [NAME, longest]) {
      expect(withItems([{ ...item, candidate }])?.items[0]?.candidate).toBe(candidate);
    }
    expect(withPage({ held_back: [{ ...held, candidate: NAME }] })).not.toBeNull();
    expect(withPage({ recent: [{ ...recent, candidate: NAME }] })).not.toBeNull();
    expect(withPage({ muted: [NAME] })?.muted).toEqual([NAME]);
    expect(parseCalls({ ...EXAMPLES.calls, calls: [{ ...call, candidate: NAME }] })).not.toBeNull();
    expect(parseCallDetail({ ...EXAMPLES.call_detail, candidate: NAME })).not.toBeNull();
    const dataSummary = EXAMPLES.data_summary;
    const topic = { ...some(dataSummary.topics[0]), topic: NAME };
    expect(parseDataSummary({ ...dataSummary, topics: [topic] })).not.toBeNull();
    const decisions = EXAMPLES.data_decisions;
    const decision = { ...some(decisions.rows[0]), topic: NAME };
    expect(parseDataRecords({ ...decisions, rows: [decision] })).not.toBeNull();
    const suggestions = EXAMPLES.data_suggestions;
    const suggestion = { ...some(suggestions.rows[0]), topic: NAME };
    expect(parseDataRecords({ ...suggestions, rows: [suggestion] })).not.toBeNull();
    const calls = EXAMPLES.data_calls;
    const callRow = { ...some(calls.rows[0]), topic: NAME };
    expect(parseDataRecords({ ...calls, rows: [callRow] })).not.toBeNull();
    expect(parseDataRecord({ ...EXAMPLES.data_decision, topic: NAME })).not.toBeNull();
    expect(parseDataRecord({ ...EXAMPLES.data_suggestion, topic: NAME })).not.toBeNull();
  });

  it("drops only the row whose name it cannot place", () => {
    for (const candidate of STRANGE) {
      expect(withItems([{ ...item, candidate }, item])?.items).toEqual([item]);
      expect(withItems([{ ...item, candidate }])?.items).toEqual([]);
      const heldRows = [{ ...held, candidate }, held];
      expect(withPage({ held_back: heldRows })?.held_back).toEqual([held]);
      const recentRows = [{ ...recent, candidate }, recent];
      expect(withPage({ recent: recentRows })?.recent).toEqual([recent]);
      expect(withPage({ muted: [candidate, "uncommitted"] })?.muted).toEqual(["uncommitted"]);
    }
  });

  it("still refuses the whole value for a row that is damaged any other way", () => {
    expect(withItems([{ ...item, candidate: 7 }])).toBeNull();
    expect(withItems([{ ...item, candidate: null }])).toBeNull();
    expect(withItems([{ ...item, what: 1, candidate: NAME }])).toBeNull();
    expect(withItems([{ ...item, candidate: "something_new", what: 1 }, item])?.items).toEqual([
      item,
    ]);
    expect(withPage({ held_back: [{ ...held, candidate: NAME, level: "loud" }] })).toBeNull();
    expect(withPage({ muted: [7] })).toBeNull();
    expect(withPage({ muted: "act_a" })).toBeNull();
  });

  it("refuses an unplaceable name in the views that do not drop rows", () => {
    for (const candidate of STRANGE) {
      expect(parseCalls({ ...EXAMPLES.calls, calls: [{ ...call, candidate }] })).toBeNull();
      expect(parseCallDetail({ ...EXAMPLES.call_detail, candidate })).toBeNull();
      expect(parseDataRecord({ ...EXAMPLES.data_decision, topic: candidate })).toBeNull();
    }
  });

  it("holds the muted list and the summary's topics to the known names plus 64 actions", () => {
    const names = (count: number) =>
      Array.from(
        { length: count },
        (_, i) =>
          `act_${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
      );
    const muted = (count: number) => [...CANDIDATES, ...names(count)];
    expect(withPage({ muted: muted(MAX_ACTION_NAMES) })).not.toBeNull();
    expect(withPage({ muted: muted(MAX_ACTION_NAMES + 1) })).toBeNull();
    const topic = some(EXAMPLES.data_summary.topics[0]);
    const topics = (count: number) => Array.from({ length: count }, () => structuredClone(topic));
    const atMost = TOPICS.length + MAX_ACTION_NAMES;
    expect(parseDataSummary({ ...EXAMPLES.data_summary, topics: topics(atMost) })).not.toBeNull();
    expect(parseDataSummary({ ...EXAMPLES.data_summary, topics: topics(atMost + 1) })).toBeNull();
  });
});

it("data records refuse rows that do not match their view kind", () => {
  expect(
    parseDataRecords({ ...EXAMPLES.data_decisions, rows: EXAMPLES.data_suggestions.rows }),
  ).toBeNull();
  expect(
    parseDataRecords({ ...EXAMPLES.data_suggestions, rows: EXAMPLES.data_decisions.rows }),
  ).toBeNull();
});

// ---- the Learning block's own fixed-size arrays: boundedArray (length only) plus each
// element's own shape check would let a dropped, doubled or substituted member slip through ----

describe("learningView refuses an incomplete or duplicated Learning array", () => {
  function withLearning(patch: Partial<typeof EXAMPLES.page.learning>): unknown {
    return { ...EXAMPLES.page, learning: { ...EXAMPLES.page.learning, ...patch } };
  }

  it("refuses learning.reach missing a level (the reviewer's probe: alert dropped, 3 of 4)", () => {
    const reach = EXAMPLES.page.learning.reach.filter((row) => row.level !== "alert");
    expect(parsePage(withLearning({ reach }))).toBeNull();
  });

  it("refuses learning.questions missing one (the reviewer's probe: 6 of 7)", () => {
    const questions = EXAMPLES.page.learning.questions.slice(1);
    expect(parsePage(withLearning({ questions }))).toBeNull();
  });

  it("refuses a duplicated learning.weights name at length 5 (the reviewer's probe)", () => {
    const original = EXAMPLES.page.learning.weights;
    const first = some(original[0]);
    const weights = original.map((weight, index) => (index === 1 ? { ...first } : weight));
    expect(weights).toHaveLength(original.length); // still 5; "news" is gone, "goal_link" twice
    expect(parsePage(withLearning({ weights }))).toBeNull();
  });

  it("refuses an empty learning.questions array", () => {
    expect(parsePage(withLearning({ questions: [] }))).toBeNull();
  });

  it("refuses a duplicated learning.topics candidate (one lost, length unchanged)", () => {
    const original = EXAMPLES.page.learning.topics;
    const second = some(original[1]);
    const topics = original.map((topic, index) => (index === 0 ? { ...second } : topic));
    expect(topics).toHaveLength(original.length); // still 11; "approvals" gone, "tasks_due" twice
    expect(parsePage(withLearning({ topics }))).toBeNull();
  });

  it("refuses a calibration bin with a wrong edge", () => {
    const original = EXAMPLES.page.learning.calibration.bins;
    const bins = original.map((bin, index) => (index === 0 ? { ...bin, high: 0.25 } : bin));
    const calibration = { ...EXAMPLES.page.learning.calibration, bins };
    expect(parsePage(withLearning({ calibration }))).toBeNull();
  });
});

describe("learningView refuses a bad second_looks block", () => {
  const good = EXAMPLES.page.learning.second_looks;
  function withSecondLooks(second_looks: unknown): unknown {
    return { ...EXAMPLES.page, learning: { ...EXAMPLES.page.learning, second_looks } };
  }
  it("refuses a learning block without second_looks", () => {
    const { second_looks: _gone, ...learning } = EXAMPLES.page.learning;
    expect(parsePage({ ...EXAMPLES.page, learning })).toBeNull();
  });
  it("refuses triggers out of order", () => {
    expect(
      parsePage(withSecondLooks({ ...good, triggers: [...good.triggers].reverse() })),
    ).toBeNull();
  });
  it("refuses kinds out of order", () => {
    expect(parsePage(withSecondLooks({ ...good, kinds: [...good.kinds].reverse() }))).toBeNull();
  });
  it("refuses a negative count", () => {
    const triggers = good.triggers.map((row, index) => (index === 0 ? { ...row, made: -1 } : row));
    expect(parsePage(withSecondLooks({ ...good, triggers }))).toBeNull();
  });
});

describe("learningView refuses a bad project_plans block", () => {
  const good = EXAMPLES.page.learning.project_plans;
  function withProjectPlans(project_plans: unknown): unknown {
    return { ...EXAMPLES.page, learning: { ...EXAMPLES.page.learning, project_plans } };
  }
  it("accepts the example rows", () => {
    expect(parsePage(withProjectPlans(good))).not.toBeNull();
  });
  it("refuses a learning block without project_plans", () => {
    const { project_plans: _gone, ...learning } = EXAMPLES.page.learning;
    expect(parsePage({ ...EXAMPLES.page, learning })).toBeNull();
  });
  it("refuses rows out of order", () => {
    expect(parsePage(withProjectPlans([...good].reverse()))).toBeNull();
  });
  it("refuses an unknown candidate", () => {
    const rows = good.map((row, index) => (index === 0 ? { ...row, candidate: "approvals" } : row));
    expect(parsePage(withProjectPlans(rows))).toBeNull();
  });
  it("refuses a negative count", () => {
    const rows = good.map((row, index) => (index === 0 ? { ...row, made: -1 } : row));
    expect(parsePage(withProjectPlans(rows))).toBeNull();
  });
});

describe("learningView refuses a bad message_drafts block", () => {
  const good = EXAMPLES.page.learning.message_drafts;
  function withMessageDrafts(message_drafts: unknown): unknown {
    return { ...EXAMPLES.page, learning: { ...EXAMPLES.page.learning, message_drafts } };
  }
  it("accepts the example rows", () => {
    expect(parsePage(withMessageDrafts(good))).not.toBeNull();
  });
  it("refuses a learning block without message_drafts", () => {
    const { message_drafts: _gone, ...learning } = EXAMPLES.page.learning;
    expect(parsePage({ ...EXAMPLES.page, learning })).toBeNull();
  });
  it("refuses rows out of order", () => {
    expect(parsePage(withMessageDrafts([...good].reverse()))).toBeNull();
  });
  it("refuses an unknown candidate", () => {
    const rows = good.map((row, index) => (index === 0 ? { ...row, candidate: "approvals" } : row));
    expect(parsePage(withMessageDrafts(rows))).toBeNull();
  });
  it("refuses a negative count", () => {
    const rows = good.map((row, index) => (index === 0 ? { ...row, made: -1 } : row));
    expect(parsePage(withMessageDrafts(rows))).toBeNull();
  });
});

describe("the page refuses a bad missions inbox block and a learning block without inbox_triage", () => {
  function withMissions(missions: unknown): unknown {
    return { ...EXAMPLES.page, missions };
  }
  it("refuses missions without inbox", () => {
    const { inbox: _gone, ...missions } = EXAMPLES.page.missions;
    expect(parsePage(withMissions(missions))).toBeNull();
  });
  it("refuses an inbox with an extra key", () => {
    const inbox = { ...EXAMPLES.page.missions.inbox, running: 0 };
    expect(parsePage(withMissions({ ...EXAMPLES.page.missions, inbox }))).toBeNull();
  });
  it("refuses an inbox with a negative count", () => {
    const inbox = { ...EXAMPLES.page.missions.inbox, today: -1 };
    expect(parsePage(withMissions({ ...EXAMPLES.page.missions, inbox }))).toBeNull();
  });
  it("refuses a learning block without inbox_triage", () => {
    const { inbox_triage: _gone, ...learning } = EXAMPLES.page.learning;
    expect(parsePage({ ...EXAMPLES.page, learning })).toBeNull();
  });
});

describe("the page refuses a bad message_drafts count block", () => {
  it("refuses a page without message_drafts", () => {
    const { message_drafts: _gone, ...page } = EXAMPLES.page;
    expect(parsePage(page)).toBeNull();
  });
  it("refuses a negative count", () => {
    const message_drafts = { ...EXAMPLES.page.message_drafts, today: -1 };
    expect(parsePage({ ...EXAMPLES.page, message_drafts })).toBeNull();
  });
});

// ---- bespoke shapes the generic sweep above cannot reach: ItemAction and ItemEvidence only
// carry the members their own `type` (or their note/chat choice) uses. ----

describe("ItemAction keeps exactly its own type's members", () => {
  function withAction(action: unknown): unknown {
    const launcher = EXAMPLES.launcher as unknown as Record<string, unknown>;
    const item = EXAMPLES.launcher.items[0] as unknown as Record<string, unknown>;
    return { ...launcher, items: [{ ...item, actions: [action] }] };
  }
  const openNote = some(some(EXAMPLES.launcher.items[0]).actions[1]); // {type: "open_note", ...}

  it("accepts the real open_note action unchanged (sanity check for the two tests below)", () => {
    expect(openNote.type).toBe("open_note");
    expect(parseLauncher(withAction(openNote))).not.toBeNull();
  });
  it("rejects open_note missing its ref", () => {
    const { ref: _ref, ...rest } = openNote as unknown as Record<string, unknown>;
    expect(parseLauncher(withAction(rest))).toBeNull();
  });
  it("rejects open_approvals carrying an id its own type never uses", () => {
    expect(
      parseLauncher(
        withAction({
          type: "open_approvals",
          label: "Open Approvals",
          primary: true,
          session_id: some(EXAMPLES.launcher.items[1]).episode_id,
        }),
      ),
    ).toBeNull();
  });

  it("accepts open_vault with its workspace_id and open_messaging bare", () => {
    const workspace = "315d31aa-25ed-45a7-a4b8-5c582ce841fb";
    const vault = {
      type: "open_vault",
      label: "Open vault",
      primary: true,
      workspace_id: workspace,
    };
    expect(parseLauncher(withAction(vault))).not.toBeNull();
    const messaging = { type: "open_messaging", label: "Open Messaging", primary: true };
    expect(parseLauncher(withAction(messaging))).not.toBeNull();
  });
  it("rejects open_vault without its workspace_id", () => {
    expect(
      parseLauncher(withAction({ type: "open_vault", label: "Open vault", primary: true })),
    ).toBeNull();
  });
  it("accepts open_code with its workspace_id and rejects it without", () => {
    const code = {
      type: "open_code",
      label: "Open in Code",
      primary: true,
      workspace_id: "315d31aa-25ed-45a7-a4b8-5c582ce841fb",
    };
    expect(parseLauncher(withAction(code))).not.toBeNull();
    const { workspace_id: _id, ...bare } = code;
    expect(parseLauncher(withAction(bare))).toBeNull();
  });
  it("rejects open_messaging with an extra key", () => {
    expect(
      parseLauncher(
        withAction({
          type: "open_messaging",
          label: "Open Messaging",
          primary: true,
          workspace_id: "315d31aa-25ed-45a7-a4b8-5c582ce841fb",
        }),
      ),
    ).toBeNull();
  });

  it("accepts open_triage and suggest_inbox bare and rejects either with an extra member", () => {
    for (const [type, label] of [
      ["open_triage", "Triage inbox"],
      ["suggest_inbox", "Suggest destinations"],
    ] as const) {
      expect(parseLauncher(withAction({ type, label, primary: true }))).not.toBeNull();
      const extra = {
        type,
        label,
        primary: true,
        workspace_id: "315d31aa-25ed-45a7-a4b8-5c582ce841fb",
      };
      expect(parseLauncher(withAction(extra))).toBeNull();
    }
  });

  // ---- draft_chat / draft_new: a draft action's own `text` ----
  const sessionId = some(EXAMPLES.launcher.started[0]);

  it("draft actions carry their text", () => {
    const draftChat = {
      type: "draft_chat",
      label: "Draft it in this chat",
      primary: true,
      session_id: sessionId,
      text: "Make this a skill.\nDraft a reusable skill.\tThanks.",
    };
    expect(parseLauncher(withAction(draftChat))).not.toBeNull();
    const draftNew = {
      type: "draft_new",
      label: "Draft it in a new chat",
      primary: true,
      text: "Learn these sources:\n- https://example.com",
    };
    expect(parseLauncher(withAction(draftNew))).not.toBeNull();
  });
  it("rejects draft_chat missing its text", () => {
    expect(
      parseLauncher(
        withAction({
          type: "draft_chat",
          label: "Draft it in this chat",
          primary: true,
          session_id: sessionId,
        }),
      ),
    ).toBeNull();
  });
  it("rejects draft_new carrying a session_id its own type never uses", () => {
    expect(
      parseLauncher(
        withAction({
          type: "draft_new",
          label: "Draft it in a new chat",
          primary: true,
          text: "x",
          session_id: sessionId,
        }),
      ),
    ).toBeNull();
  });
  it("rejects draft text below the 1-character minimum", () => {
    expect(
      parseLauncher(
        withAction({ type: "draft_new", label: "Draft it in a new chat", primary: true, text: "" }),
      ),
    ).toBeNull();
  });
  it("rejects draft text over 4,000 UTF-16 units but accepts exactly 4,000", () => {
    const over = withAction({
      type: "draft_new",
      label: "Draft it in a new chat",
      primary: true,
      text: "a".repeat(4_001),
    });
    const atMax = withAction({
      type: "draft_new",
      label: "Draft it in a new chat",
      primary: true,
      text: "a".repeat(4_000),
    });
    expect(parseLauncher(over)).toBeNull();
    expect(parseLauncher(atMax)).not.toBeNull();
  });
  it("rejects a draft text control character other than newline or tab", () => {
    expect(
      parseLauncher(
        withAction({
          type: "draft_new",
          label: "Draft it in a new chat",
          primary: true,
          text: "bad\u0007text",
        }),
      ),
    ).toBeNull();
  });
});

describe("ItemEvidence keeps exactly a note pair, a chat id, or neither", () => {
  function withEvidence(evidence: unknown): unknown {
    const launcher = EXAMPLES.launcher as unknown as Record<string, unknown>;
    const item = EXAMPLES.launcher.items[0] as unknown as Record<string, unknown>;
    return { ...launcher, items: [{ ...item, evidence: [evidence] }] };
  }
  const noteEvidence = some(some(EXAMPLES.launcher.items[0]).evidence[0]); // {label, workspace_id, ref}
  const chatSessionId = some(some(EXAMPLES.launcher.items[1]).evidence[0]).session_id;

  it("accepts the real note chip unchanged (sanity check for the two tests below)", () => {
    expect(parseLauncher(withEvidence(noteEvidence))).not.toBeNull();
  });
  it("rejects a note chip missing its ref (workspace_id without ref)", () => {
    const { ref: _ref, ...rest } = noteEvidence as unknown as Record<string, unknown>;
    expect(parseLauncher(withEvidence(rest))).toBeNull();
  });
  it("rejects evidence carrying both a note and a chat", () => {
    expect(parseLauncher(withEvidence({ ...noteEvidence, session_id: chatSessionId }))).toBeNull();
  });
});

// ---- a question proposal's view: its two wordings are
// pretty JSON shown in a `<pre>`, and its inbox item is held to this file's own exact rule ----

describe("a question proposal's view", () => {
  const view = EXAMPLES.question_proposal;
  function withProposedText(text: string): unknown {
    return { ...view, proposed_text: text };
  }
  function withItem(patch: Record<string, unknown>): Record<string, unknown> {
    return { ...view.proposal, ...patch };
  }

  it("keeps a wording's newlines and tabs, but no other control character", () => {
    expect(parseQuestionProposal(withProposedText('{\n\t"type": "noul"\n}'))).not.toBeNull();
    expect(parseQuestionProposal(withProposedText("bad\u0007text"))).toBeNull();
  });
  it("refuses a wording over 4,000 UTF-16 units but accepts exactly 4,000", () => {
    expect(parseQuestionProposal(withProposedText("a".repeat(4_001)))).toBeNull();
    expect(parseQuestionProposal(withProposedText("a".repeat(4_000)))).not.toBeNull();
  });
  it("holds its item to the exact shape, past what the inbox's own check lets through", () => {
    for (const item of [
      withItem({ extra: true }),
      withItem({ origin: { ...view.proposal.origin, extra: true } }),
      withItem({ origin: { workspace_id: "vault", session_id: null } }),
      withItem({ title: "Question\nchange" }),
      withItem({ reason: "Too\nvague" }),
    ]) {
      expect(isQuestionProposalItem(item)).toBe(true);
      expect(parseQuestionProposal({ ...view, proposal: item })).toBeNull();
    }
  });
  it("createProposal/actProposal's {proposal} is held to that same exact shape", () => {
    expect(parseProposalResult({ proposal: view.proposal })).toEqual(view.proposal);
    for (const item of [
      withItem({ extra: true }),
      withItem({ origin: { ...view.proposal.origin, extra: true } }),
      withItem({ title: "Question\nchange" }),
    ]) {
      expect(isQuestionProposalItem(item)).toBe(true);
      expect(parseProposalResult({ proposal: item })).toBeNull();
    }
  });
});

it("rejects long_context: true (the view only ever carries the literal false)", () => {
  expect(parseCallDetail({ ...EXAMPLES.call_detail, long_context: true })).toBeNull();
});

describe("calls: last_idea_run", () => {
  const run = {
    at: "2026-10-21T15:30:00.000Z",
    digest: "Line one\nLine two",
    reason: "",
    kept: 1,
    dropped: { too_long: 2 },
  };
  it("keeps a well-formed record and a null one", () => {
    expect(parseCalls({ ...EXAMPLES.calls, last_idea_run: run })).toEqual({
      ...EXAMPLES.calls,
      last_idea_run: run,
    });
    expect(parseCalls({ ...EXAMPLES.calls, last_idea_run: null })?.last_idea_run).toBeNull();
  });
  it("drops a malformed record and keeps the rest of the view", () => {
    for (const bad of [
      { ...run, kept: -1 },
      { ...run, at: "yesterday" },
      { ...run, dropped: { too_long: "2" } },
      { ...run, digest: "x".repeat(6_001) },
      { ...run, extra: 1 },
      "text",
    ]) {
      const view = parseCalls({ ...EXAMPLES.calls, last_idea_run: bad });
      expect(view?.last_idea_run).toBeNull();
      expect(view?.calls).toEqual(EXAMPLES.calls.calls);
    }
  });
});

describe("page.saved_actions", () => {
  const row = some(EXAMPLES.page.saved_actions[0]);
  const withRows = (rows: unknown) => parsePage({ ...EXAMPLES.page, saved_actions: rows });
  const rowWith = (over: Record<string, unknown>) => withRows([{ ...row, ...over }]);
  const shadowWith = (over: Record<string, unknown>) =>
    rowWith({ shadow: { ...row.shadow, ...over } });
  const example = { what: "Chat failed and not opened.", at: "2026-10-19T16:00:00.000Z" };

  it("reads the example row, an empty list and every state", () => {
    expect(withRows([row])?.saved_actions).toEqual([row]);
    expect(withRows([])?.saved_actions).toEqual([]);
    for (const state of ["shadow", "ready", "on", "retired"])
      expect(rowWith({ state })).not.toBeNull();
  });
  it("reads a planless row, an on row without a tally and every example bound", () => {
    expect(rowWith({ by_itself: null })).not.toBeNull();
    expect(rowWith({ by_itself: false })).not.toBeNull();
    expect(rowWith({ state: "on", shadow: null })).not.toBeNull();
    expect(shadowWith({ count: 0, examples: [] })).not.toBeNull();
    expect(shadowWith({ count: 10_000 })).not.toBeNull();
    expect(shadowWith({ examples: Array.from({ length: 5 }, () => example) })).not.toBeNull();
    expect(rowWith({ title: "t".repeat(300) })).not.toBeNull();
    expect(shadowWith({ examples: [{ ...example, what: "w".repeat(300) }] })).not.toBeNull();
  });
  it("refuses each field one past its bound", () => {
    const bad: [string, unknown][] = [
      ["24 rows + 1", Array.from({ length: MAX_SAVED_ACTIONS + 1 }, () => row)],
      ["title empty", [{ ...row, title: "" }]],
      ["title 301", [{ ...row, title: "t".repeat(301) }]],
      ["state", [{ ...row, state: "paused" }]],
      ["name not saved", [{ ...row, name: "act_chat_left_unopened" }]],
      ["name bad shape", [{ ...row, name: "act_my_Chat" }]],
      ["shadow_until", [{ ...row, shadow_until: "soon" }]],
      ["by_itself", [{ ...row, by_itself: "yes" }]],
      ["muted", [{ ...row, muted: null }]],
      ["paused", [{ ...row, paused: 1 }]],
      ["extra key", [{ ...row, extra: 1 }]],
      ["count -1", [{ ...row, shadow: { ...row.shadow, count: -1 } }]],
      ["count 10001", [{ ...row, shadow: { ...row.shadow, count: 10_001 } }]],
      [
        "6 examples",
        [{ ...row, shadow: { ...row.shadow, examples: Array.from({ length: 6 }, () => example) } }],
      ],
      [
        "example empty",
        [{ ...row, shadow: { ...row.shadow, examples: [{ ...example, what: "" }] } }],
      ],
      [
        "example 301",
        [{ ...row, shadow: { ...row.shadow, examples: [{ ...example, what: "w".repeat(301) }] } }],
      ],
      ["example at", [{ ...row, shadow: { ...row.shadow, examples: [{ ...example, at: "x" }] } }]],
      ["shadow extra", [{ ...row, shadow: { ...row.shadow, extra: 1 } }]],
    ];
    for (const [label, rows] of bad) expect([label, withRows(rows)]).toEqual([label, null]);
  });
});

describe("parseActProposalResult", () => {
  const WS = "315d31aa-25ed-45a7-a4b8-5c582ce841fb";
  const action = (over: Record<string, unknown> = {}) => ({
    kind: "action_proposal",
    id: "99999999-9999-4999-8999-999999999999",
    origin: { workspace_id: WS, session_id: null },
    revision: "1f44767c51ab81c0e6531908fa99c5d713dbba08c2670dfaa6b84782902e60eb",
    state: "approved",
    attention: false,
    title: "Save as an action: My chat failed and not opened",
    record: {
      title: "My chat failed and not opened",
      when: "A chat failed, after about half an hour or longer.",
      what: "Chat failed and not opened, for about an hour.",
      why: "You accepted this kind of idea three times.",
      buttons: [
        { type: "open_line", label: "Open chat", text: null },
        { type: "draft_chat", label: "Ask in chat", text: "Look at this chat.\nThen report." },
      ],
      cap: "badge",
      cooldown: "One item a day for each thing it matches.",
      shadow: "It runs silently for a week first.",
      by_itself: null,
    },
    accepts: [
      { day: "2026-10-01", count: 1 },
      { day: "2026-10-02", count: 2 },
    ],
    created_at: "2026-10-21T07:50:00.000Z",
    updated_at: "2026-10-21T07:55:00.000Z",
    approved_at: "2026-10-21T07:55:00.000Z",
    rejected_at: null,
    ...over,
  });
  const question = EXAMPLES.question_proposal.proposal;

  it("answers a question item and an action item, each as sent", () => {
    expect(parseActProposalResult({ proposal: question })).toEqual(question);
    expect(parseActProposalResult({ proposal: action() })).toEqual(action());
  });
  it("refuses a result that is neither, or carries more", () => {
    const change = some(EXAMPLES.change_act.change);
    for (const bad of [
      { proposal: change },
      { proposal: null },
      { proposal: { ...action(), extra: 1 } },
      { proposal: action({ state: "handed" }) },
      { proposal: action({ origin: { workspace_id: "w", session_id: null } }) },
      { proposal: action({ title: "a\u0000b" }) },
      { proposal: { ...action(), record: { ...action().record, why: "a\nb" } } },
      {
        proposal: {
          ...action(),
          record: {
            ...action().record,
            buttons: [{ type: "draft_chat", label: "x", text: "a\u0000b" }],
          },
        },
      },
      { proposal: action(), extra: 1 },
      { item: action() },
    ])
      expect(parseActProposalResult(bad)).toBeNull();
  });
  it("leaves parseProposalResult question-only", () => {
    expect(parseProposalResult({ proposal: action() })).toBeNull();
    expect(parseProposalResult({ proposal: question })).toEqual(question);
  });
});
