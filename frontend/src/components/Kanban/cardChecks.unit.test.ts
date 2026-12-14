// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import {
  type CardCheckEntry,
  checkActions,
  checkNote,
  checkPassed,
  reviewAssessment,
  reviewKey,
  runsForRef,
  workerRun,
} from "./cardChecks";
import type { CardBody, CardRead } from "./kanbanBody";
import type { KanbanCard } from "./kanbanCards";

// Real seat profile ids from `components/Bots/team.ts`'s fixed TEAM roster, so `teamRoster` seats
// a fixture Bot the same way it would seat a real one.
const CHECKER_PROFILE = "9b0e32bf-2d57-46d8-86ce-799a81ecb248";
const ENGINEER_PROFILE = "3f1c9a6e-5b2d-4e8f-9a07-c41d2b6e8f53";
const OPS_PROFILE = "e7b63f13-9eb1-4b0d-8df6-cc08d3be33a1";

const WORKSPACE = "11111111-0000-4000-8000-000000000001";
const OTHER_WORKSPACE = "22222222-0000-4000-8000-000000000002";
const REF = "kanban/card-1.md";
const AT = "2026-11-01T00:00:00.000Z";

// The real `crypto.subtle.digest` settles on its own native thread, outside vitest's fake timers
// (the WebCrypto timer lesson); stub it with `node:crypto`'s hash, still a real SHA-256, resolved
// as a plain microtask so a test needs no timer advance to see it settle.
function stubDigest(): void {
  vi.spyOn(crypto.subtle, "digest").mockImplementation(
    async (_algorithm, data) =>
      Uint8Array.from(
        createHash("sha256")
          .update(ArrayBuffer.isView(data) ? data : new Uint8Array(data))
          .digest(),
      ).buffer,
  );
}

function card(overrides: Partial<KanbanCard> = {}): KanbanCard {
  return {
    ref: REF,
    title: "Example card",
    owners: ["engineer"],
    status: "review",
    ageDays: 1,
    stale: false,
    unread: null,
    ...overrides,
  };
}

/** Frontmatter plus a `## Handoff` section only: `newestHandoff` never looks past it, and this
 * module reads `## Check`'s verdict from `read.body.verdict`, not by re-parsing the source. */
function source(handoffLines: readonly string[]): string {
  return (
    "---\n" +
    "type: card\n" +
    "status: review\n" +
    "modified: 2026-11-20\n" +
    "---\n" +
    "## Summary\n" +
    "What: Ship the thing.\n" +
    "\n" +
    "## Handoff\n" +
    `${handoffLines.join("\n")}\n`
  );
}

function body(overrides: Partial<CardBody> = {}): CardBody {
  return { what: null, now: null, needs: null, done: null, verdict: null, ...overrides };
}

function read(
  overrides: { handoffLines?: readonly string[]; verdict?: "PASS" | "FAIL" | null } = {},
): CardRead {
  const lines = overrides.handoffLines ?? [
    "- 2026-11-20 · engineer · review · this card · ready for review · none",
  ];
  return {
    source: source(lines),
    sha256: "a".repeat(64),
    body: body({ verdict: overrides.verdict ?? null }),
  };
}

function run(overrides: Partial<BotCardRun> = {}): BotCardRun {
  return {
    ref: REF,
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "ended",
    started_at: "2026-11-19T09:00:00.000Z",
    ended_at: "2026-11-19T09:05:00.000Z",
    ...overrides,
  };
}

function bot(overrides: Partial<BotRow> & { bot_id: string; profile_id: string }): BotRow {
  return {
    workspace_id: WORKSPACE,
    chat_session_id: "00000000-0000-4000-8000-000000000099",
    state_revision: 1,
    created_at: AT,
    updated_at: AT,
    profile: {
      revision: 1,
      archived: false,
      identity: {
        name: "Bot",
        purpose: "",
        avatar_asset_id: null,
        accent: "slate",
        shape: "rounded",
      },
    },
    workspace: { name: "Example vault", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "off" },
    latest_delivery: null,
    card_runs: [],
    ...overrides,
  };
}

const CHECKER_BOT = bot({ bot_id: "checker-bot", profile_id: CHECKER_PROFILE });
const ENGINEER_BOT = bot({ bot_id: "engineer-bot", profile_id: ENGINEER_PROFILE });

function entry(overrides: Partial<CardCheckEntry> = {}): CardCheckEntry {
  return { card: card(), read: read(), modifiedS: 1_795_000_000, key: "key-current", ...overrides };
}

const CHECK_STARTED_AT = "2026-11-20T10:00:00.000Z";
const CHECK_STARTED_MS = Date.parse(CHECK_STARTED_AT);
const FRESH_MODIFIED_S = Math.floor(CHECK_STARTED_MS / 1000);
const STALE_MODIFIED_S = FRESH_MODIFIED_S - 5;

const THREAD_ENDED_AT = "2026-11-19T09:00:00.000Z";
const THREAD_ENDED_MS = Date.parse(THREAD_ENDED_AT);
const UNCHANGED_MODIFIED_S = Math.floor(THREAD_ENDED_MS / 1000);
const CHANGED_MODIFIED_S = UNCHANGED_MODIFIED_S + 5;

describe("reviewKey", () => {
  it("hashes the UTF-8 bytes of the line as lowercase SHA-256 hex", async () => {
    stubDigest();
    const line = "- 2026-11-20 · engineer · review · this card · ready for review · none";
    const expected = createHash("sha256").update(new TextEncoder().encode(line)).digest("hex");
    await expect(reviewKey(line)).resolves.toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hashes two different lines to two different keys", async () => {
    stubDigest();
    const a = await reviewKey("- 2026-11-20 · engineer · review · this card · one · none");
    const b = await reviewKey("- 2026-11-20 · engineer · review · this card · two · none");
    expect(a).not.toBe(b);
  });
});

describe("checkActions and checkNote: eligibility", () => {
  it("Review as is never checks", () => {
    const e = entry({
      read: read({
        handoffLines: [
          "- 2026-11-20 · owner · review · this card · moved to review as is on Kanban · none",
        ],
      }),
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("the Checker's own newest line is never treated as a card to check", () => {
    const e = entry({
      read: read({ handoffLines: ["- 2026-11-20 · checker · review · this card · note · none"] }),
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("a card that is not itself in review is left alone", () => {
    const e = entry({ card: card({ status: "working" }) });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("a Handoff line whose own status is not review is left alone", () => {
    const e = entry({
      read: read({
        handoffLines: ["- 2026-11-20 · engineer · blocked · this card · waits · none"],
      }),
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("an unread card (no body) is left alone", () => {
    const e = entry({ read: null });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("a card whose review key has not resolved yet is left alone", () => {
    const e = entry({ key: null });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("a Bot in another workspace never supplies a run or a Checker seat", () => {
    const e = entry();
    const foreignChecker = bot({
      bot_id: "foreign-checker",
      profile_id: CHECKER_PROFILE,
      workspace_id: OTHER_WORKSPACE,
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [foreignChecker], cards: [e] })).toEqual(
      [],
    );
    expect(checkNote(e, [foreignChecker], WORKSPACE)).toBeNull();
  });
});

describe("checkActions: starting a check", () => {
  it("a fresh review with an empty Check section starts one check for the Checker seat's Bot", () => {
    const e = entry();
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([
      { kind: "check", ref: REF, reviewKey: "key-current", bot: CHECKER_BOT },
    ]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("a kept subagent verdict starts nothing", () => {
    const e = entry({ read: read({ verdict: "PASS" }) }); // no check/fix entry anywhere on this card
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT], WORKSPACE)).toBeNull();
  });

  it("a leftover verdict is rechecked once the app already has history on the card", () => {
    const withHistory = bot({
      bot_id: "checker-bot",
      profile_id: CHECKER_PROFILE,
      card_runs: [run({ kind: "check", review_key: "key-old", fixes: 0 })],
    });
    const e = entry({ read: read({ verdict: "PASS" }), key: "key-new" });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [withHistory], cards: [e] })).toEqual([
      { kind: "check", ref: REF, reviewKey: "key-new", bot: withHistory },
    ]);
    expect(checkNote(e, [withHistory], WORKSPACE)).toBeNull();
  });

  it("skips while a run on the card is already live", () => {
    const live = bot({
      bot_id: "engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [run({ kind: "task", state: "live", ended_at: null })],
    });
    const e = entry();
    expect(checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT, live], cards: [e] })).toEqual(
      [],
    );
    expect(checkNote(e, [CHECKER_BOT, live], WORKSPACE)).toBeNull();
  });

  it("leaves a Bot thread's card alone while it is unchanged since the thread ended", () => {
    const threaded = bot({
      bot_id: "engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [
        run({ kind: "thread", started_at: "2026-11-19T08:00:00.000Z", ended_at: THREAD_ENDED_AT }),
      ],
    });
    const e = entry({ modifiedS: UNCHANGED_MODIFIED_S });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT, threaded], cards: [e] }),
    ).toEqual([]);
    expect(checkNote(e, [CHECKER_BOT, threaded], WORKSPACE)).toBeNull();
  });

  it("checks a Bot thread's card once it changed since the thread ended", () => {
    const threaded = bot({
      bot_id: "engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [
        run({ kind: "thread", started_at: "2026-11-19T08:00:00.000Z", ended_at: THREAD_ENDED_AT }),
      ],
    });
    const e = entry({ modifiedS: CHANGED_MODIFIED_S });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [CHECKER_BOT, threaded], cards: [e] }),
    ).toEqual([{ kind: "check", ref: REF, reviewKey: "key-current", bot: CHECKER_BOT }]);
  });

  it("starts nothing when nobody holds the Checker seat", () => {
    const e = entry();
    expect(checkActions({ workspaceId: WORKSPACE, bots: [ENGINEER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [ENGINEER_BOT], WORKSPACE)).toBeNull();
  });
});

describe("checkActions and checkNote: after a check ends", () => {
  function checkerWithRun(overrides: Partial<BotCardRun> = {}): BotRow {
    return bot({
      bot_id: "checker-bot",
      profile_id: CHECKER_PROFILE,
      card_runs: [
        run({
          kind: "check",
          review_key: "key-current",
          started_at: CHECK_STARTED_AT,
          ended_at: "2026-11-20T10:02:00.000Z",
          fixes: 0,
          ...overrides,
        }),
      ],
    });
  }

  it("notes missing when the card has not changed since the check started", () => {
    const checker = checkerWithRun();
    const e = entry({ read: read({ verdict: "PASS" }), modifiedS: STALE_MODIFIED_S });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [checker], cards: [e] })).toEqual([]);
    expect(checkNote(e, [checker], WORKSPACE)).toBe("missing");
  });

  it("notes missing when the check ended with no readable verdict", () => {
    const checker = checkerWithRun();
    const e = entry({ read: read({ verdict: null }), modifiedS: FRESH_MODIFIED_S });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [checker], cards: [e] })).toEqual([]);
    expect(checkNote(e, [checker], WORKSPACE)).toBe("missing");
  });

  it("PASS leaves the card alone", () => {
    const checker = checkerWithRun();
    const e = entry({ read: read({ verdict: "PASS" }), modifiedS: FRESH_MODIFIED_S });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [checker], cards: [e] })).toEqual([]);
    expect(checkNote(e, [checker], WORKSPACE)).toBeNull();
  });

  it("FAIL with no fix entry for the key starts one fix for the review seat's Bot", () => {
    const checker = checkerWithRun();
    const e = entry({ read: read({ verdict: "FAIL" }), modifiedS: FRESH_MODIFIED_S });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [checker, ENGINEER_BOT], cards: [e] }),
    ).toEqual([{ kind: "fix", ref: REF, reviewKey: "key-current", bot: ENGINEER_BOT }]);
    expect(checkNote(e, [checker, ENGINEER_BOT], WORKSPACE)).toBeNull();
  });

  it("FAIL falls back to the wakeTarget of the card's owners when the review seat has no Bot", () => {
    const checker = checkerWithRun();
    const e = entry({
      read: read({
        verdict: "FAIL",
        handoffLines: ["- 2026-11-20 · research · review · this card · ready for review · none"],
      }),
      modifiedS: FRESH_MODIFIED_S,
      card: card({ owners: ["engineer"] }),
    });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [checker, ENGINEER_BOT], cards: [e] }),
    ).toEqual([{ kind: "fix", ref: REF, reviewKey: "key-current", bot: ENGINEER_BOT }]);
  });

  it("FAIL notes no_worker when neither the review seat nor an owner resolves a Bot", () => {
    const checker = checkerWithRun();
    const e = entry({
      read: read({
        verdict: "FAIL",
        handoffLines: ["- 2026-11-20 · research · review · this card · ready for review · none"],
      }),
      modifiedS: FRESH_MODIFIED_S,
      card: card({ owners: ["research"] }),
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [checker], cards: [e] })).toEqual([]);
    expect(checkNote(e, [checker], WORKSPACE)).toBe("no_worker");
  });

  it("FAIL after an Ops Handoff line goes to the owner's Bot, never the Ops seat's", () => {
    const checker = checkerWithRun();
    const opsBot = bot({ bot_id: "ops-bot", profile_id: OPS_PROFILE });
    const e = entry({
      read: read({
        verdict: "FAIL",
        handoffLines: ["- 2026-11-20 · ops · review · this card · ready for review · none"],
      }),
      modifiedS: FRESH_MODIFIED_S,
    });
    const bots = [checker, opsBot, ENGINEER_BOT];
    expect(checkActions({ workspaceId: WORKSPACE, bots, cards: [e] })).toEqual([
      { kind: "fix", ref: REF, reviewKey: "key-current", bot: ENGINEER_BOT },
    ]);
    const lone = [checker, opsBot];
    expect(checkActions({ workspaceId: WORKSPACE, bots: lone, cards: [e] })).toEqual([]);
    expect(checkNote(e, lone, WORKSPACE)).toBe("no_worker");
  });

  it("a re-review after a FAIL checks again", () => {
    const checker = bot({
      bot_id: "checker-bot",
      profile_id: CHECKER_PROFILE,
      card_runs: [
        run({
          kind: "check",
          review_key: "key-a",
          started_at: CHECK_STARTED_AT,
          ended_at: "2026-11-20T10:02:00.000Z",
          fixes: 1,
        }),
      ],
    });
    const fixer = bot({
      bot_id: "engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [
        run({
          kind: "fix",
          review_key: "key-a",
          started_at: "2026-11-20T10:03:00.000Z",
          ended_at: "2026-11-20T10:10:00.000Z",
        }),
      ],
    });
    const e = entry({
      read: read({
        verdict: null,
        handoffLines: [
          "- 2026-11-21 · engineer · review · this card · fixed and ready again · none",
        ],
      }),
      key: "key-b",
      modifiedS: FRESH_MODIFIED_S,
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [checker, fixer], cards: [e] })).toEqual([
      { kind: "check", ref: REF, reviewKey: "key-b", bot: checker },
    ]);
    expect(checkNote(e, [checker, fixer], WORKSPACE)).toBeNull();
  });

  it("the third FAIL only notes", () => {
    const checker = checkerWithRun({ fixes: 2 });
    const e = entry({ read: read({ verdict: "FAIL" }), modifiedS: FRESH_MODIFIED_S });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [checker, ENGINEER_BOT], cards: [e] }),
    ).toEqual([]);
    expect(checkNote(e, [checker, ENGINEER_BOT], WORKSPACE)).toBe("capped");
  });

  it("an ended fix already on the key waits with no new action or note", () => {
    // The worker's fix thread ended without resubmitting a new Handoff line, so the newest line
    // (and its key) is still the one that just failed; no second fix is claimed for it.
    const checker = checkerWithRun();
    const endedFix = bot({
      bot_id: "other-engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [run({ kind: "fix", review_key: "key-current" })],
    });
    const e = entry({ read: read({ verdict: "FAIL" }), modifiedS: FRESH_MODIFIED_S });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [checker, endedFix], cards: [e] })).toEqual(
      [],
    );
    expect(checkNote(e, [checker, endedFix], WORKSPACE)).toBeNull();
  });
});

describe("checkActions: several cards at once", () => {
  it("collects one action per eligible card, in the given order, and skips the rest", () => {
    const keptEntry = entry({
      card: card({ ref: "kanban/kept.md" }),
      read: read({ verdict: "PASS" }),
    });
    const freshEntry = entry({
      card: card({ ref: "kanban/fresh.md" }),
      key: "key-fresh",
    });
    const ineligibleEntry = entry({
      card: card({ ref: "kanban/other.md", status: "blocked" }),
    });
    const actions = checkActions({
      workspaceId: WORKSPACE,
      bots: [CHECKER_BOT],
      cards: [keptEntry, freshEntry, ineligibleEntry],
    });
    expect(actions).toEqual([
      { kind: "check", ref: "kanban/fresh.md", reviewKey: "key-fresh", bot: CHECKER_BOT },
    ]);
  });
});

describe("checkPassed", () => {
  function checkerWithRun(overrides: Partial<BotCardRun> = {}, workspace = WORKSPACE): BotRow {
    return bot({
      bot_id: "checker-bot",
      profile_id: CHECKER_PROFILE,
      workspace_id: workspace,
      card_runs: [
        run({
          kind: "check",
          review_key: "key-current",
          started_at: CHECK_STARTED_AT,
          ended_at: "2026-11-20T10:02:00.000Z",
          ...overrides,
        }),
      ],
    });
  }
  const passed = (e: CardCheckEntry, bots: BotRow[]) => checkPassed(e, bots, WORKSPACE);
  const fresh = (over: Partial<CardCheckEntry> = {}) =>
    entry({ read: read({ verdict: "PASS" }), modifiedS: FRESH_MODIFIED_S, ...over });

  it("is true for a review card whose Checker run on this review key ended with a PASS", () => {
    expect(passed(fresh(), [checkerWithRun()])).toBe(true);
  });

  it("withholds an unmatched verdict, stale view and previous check from the review queue", () => {
    const bots = [checkerWithRun()];
    expect(reviewAssessment(fresh(), bots, WORKSPACE)?.verdict).toBe("PASS");
    expect(reviewAssessment(fresh(), bots, WORKSPACE, true)).toBeNull();
    expect(reviewAssessment(fresh(), [CHECKER_BOT], WORKSPACE)?.verdict).toBeNull();
    expect(reviewAssessment(fresh({ key: "other" }), bots, WORKSPACE)).toEqual({
      verdict: null,
      eligible: "check",
      note: null,
    });
    expect(reviewAssessment(fresh({ modifiedS: STALE_MODIFIED_S }), bots, WORKSPACE)).toEqual({
      verdict: null,
      eligible: null,
      note: "missing",
    });
  });

  it("is false for a FAIL or a missing verdict", () => {
    expect(passed(fresh({ read: read({ verdict: "FAIL" }) }), [checkerWithRun()])).toBe(false);
    expect(passed(fresh({ read: read({ verdict: null }) }), [checkerWithRun()])).toBe(false);
  });

  it("is false while the card has not changed since the check started (not counted)", () => {
    expect(passed(fresh({ modifiedS: STALE_MODIFIED_S }), [checkerWithRun()])).toBe(false);
    expect(passed(fresh({ modifiedS: undefined }), [checkerWithRun()])).toBe(false);
  });

  it("is false for a kept verdict no Checker run produced", () => {
    expect(passed(fresh(), [])).toBe(false);
    expect(passed(fresh(), [CHECKER_BOT])).toBe(false);
  });

  it("is false when the Checker's run is on another review key", () => {
    expect(passed(fresh({ key: "key-other" }), [checkerWithRun()])).toBe(false);
    expect(passed(fresh({ key: null }), [checkerWithRun()])).toBe(false);
  });

  it("is false while any run on the card is live", () => {
    const live = bot({
      bot_id: "engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [run({ kind: "fix", state: "live", ended_at: null })],
    });
    expect(passed(fresh(), [checkerWithRun(), live])).toBe(false);
  });

  it("is false for a card that is not in review or was not read", () => {
    expect(passed(fresh({ card: card({ status: "working" }) }), [checkerWithRun()])).toBe(false);
    expect(passed(fresh({ read: null }), [checkerWithRun()])).toBe(false);
  });

  it("ignores a Checker run of another workspace", () => {
    expect(passed(fresh(), [checkerWithRun({}, OTHER_WORKSPACE)])).toBe(false);
  });

  it("agrees with checkActions: a PASS that starts nothing is the one that passes", () => {
    const checker = checkerWithRun();
    const e = fresh();
    expect(checkActions({ workspaceId: WORKSPACE, bots: [checker], cards: [e] })).toEqual([]);
    expect(checkNote(e, [checker], WORKSPACE)).toBeNull();
    expect(passed(e, [checker])).toBe(true);
  });
});

describe("workerRun", () => {
  const engineer = bot({
    bot_id: "engineer-bot",
    profile_id: ENGINEER_PROFILE,
    card_runs: [run({ started_at: "2026-11-19T09:00:00.000Z" })],
  });
  const opsWith = (over: Partial<BotCardRun> = {}) =>
    bot({
      bot_id: "ops-bot",
      profile_id: OPS_PROFILE,
      card_runs: [run({ started_at: "2026-11-19T10:00:00.000Z", ...over })],
    });
  const worker = (bots: BotRow[], c: KanbanCard = card({ status: "working" })) =>
    workerRun(c, runsForRef(bots, WORKSPACE, c.ref), "ops-bot");

  it("is the newest run by started_at, with its Bot", () => {
    const ops = opsWith();
    expect(worker([engineer])?.bot).toBe(engineer);
    expect(worker([engineer])?.run.started_at).toBe("2026-11-19T09:00:00.000Z");
    expect(worker([engineer, ops], card({ owners: ["ops"] }))?.bot).toBe(ops);
  });

  it("leaves out the Ops Bot's run unless the card is owned by ops", () => {
    expect(worker([engineer, opsWith()])?.bot).toBe(engineer);
    expect(worker([opsWith()])).toBeNull();
  });

  it("never picks a thread run", () => {
    const thread = bot({
      bot_id: "thread-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [run({ kind: "thread", started_at: "2026-11-19T11:00:00.000Z" })],
    });
    expect(worker([engineer, thread])?.bot).toBe(engineer);
    expect(worker([thread])).toBeNull();
  });

  it("is null with no run, or with a null Ops Bot id keeps every run", () => {
    expect(worker([])).toBeNull();
    expect(workerRun(card(), runsForRef([opsWith()], WORKSPACE, REF), null)?.bot.bot_id).toBe(
      "ops-bot",
    );
  });
});
