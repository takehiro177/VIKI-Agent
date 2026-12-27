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
  isProven,
  LANDING_IN_FLIGHT,
  reviewAssessment,
  reviewKey,
  runsForRef,
  workerRun,
} from "./cardChecks";
import type { CardBody, CardRead } from "./kanbanBody";
import type { KanbanCard } from "./kanbanCards";
import { reviewRoute } from "./reviewRoute";

// Real seat profile ids from `components/Bots/team.ts`'s fixed TEAM roster, so `teamRoster` seats
// a fixture Bot the same way it would seat a real one.
const VERIFIER_PROFILE = "9b0e32bf-2d57-46d8-86ce-799a81ecb248";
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

const VERIFIER_BOT = bot({ bot_id: "verifier-bot", profile_id: VERIFIER_PROFILE });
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
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("the Verifier's own newest line is never treated as a card to check", () => {
    const e = entry({
      read: read({ handoffLines: ["- 2026-11-20 · verifier · review · this card · note · none"] }),
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("a card that is not itself in review is left alone", () => {
    const e = entry({ card: card({ status: "working" }) });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("a Handoff line whose own status is not review is left alone", () => {
    const e = entry({
      read: read({
        handoffLines: ["- 2026-11-20 · engineer · blocked · this card · waits · none"],
      }),
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("an unread card (no body) is left alone", () => {
    const e = entry({ read: null });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("a card whose review key has not resolved yet is left alone", () => {
    const e = entry({ key: null });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("a Bot in another workspace never supplies a run or a Verifier seat", () => {
    const e = entry();
    const foreignVerifier = bot({
      bot_id: "foreign-verifier",
      profile_id: VERIFIER_PROFILE,
      workspace_id: OTHER_WORKSPACE,
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [foreignVerifier], cards: [e] })).toEqual(
      [],
    );
    expect(checkNote(e, [foreignVerifier], WORKSPACE)).toBeNull();
  });
});

describe("checkActions: starting a check", () => {
  it("a fresh review with an empty Check section starts one check for the Verifier seat's Bot", () => {
    const e = entry();
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([
      { kind: "check", ref: REF, reviewKey: "key-current", bot: VERIFIER_BOT },
    ]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("a kept subagent verdict starts nothing", () => {
    const e = entry({ read: read({ verdict: "PASS" }) }); // no check/fix entry anywhere on this card
    expect(checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT], WORKSPACE)).toBeNull();
  });

  it("a leftover verdict is rechecked once the app already has history on the card", () => {
    const withHistory = bot({
      bot_id: "verifier-bot",
      profile_id: VERIFIER_PROFILE,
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
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT, live], cards: [e] }),
    ).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT, live], WORKSPACE)).toBeNull();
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
      checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT, threaded], cards: [e] }),
    ).toEqual([]);
    expect(checkNote(e, [VERIFIER_BOT, threaded], WORKSPACE)).toBeNull();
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
      checkActions({ workspaceId: WORKSPACE, bots: [VERIFIER_BOT, threaded], cards: [e] }),
    ).toEqual([{ kind: "check", ref: REF, reviewKey: "key-current", bot: VERIFIER_BOT }]);
  });

  it("starts nothing when nobody holds the Verifier seat", () => {
    const e = entry();
    expect(checkActions({ workspaceId: WORKSPACE, bots: [ENGINEER_BOT], cards: [e] })).toEqual([]);
    expect(checkNote(e, [ENGINEER_BOT], WORKSPACE)).toBeNull();
  });
});

describe("checkActions and checkNote: after a check ends", () => {
  function verifierWithRun(overrides: Partial<BotCardRun> = {}): BotRow {
    return bot({
      bot_id: "verifier-bot",
      profile_id: VERIFIER_PROFILE,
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
    const verifier = verifierWithRun();
    const e = entry({ read: read({ verdict: "PASS" }), modifiedS: STALE_MODIFIED_S });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [verifier], cards: [e] })).toEqual([]);
    expect(checkNote(e, [verifier], WORKSPACE)).toBe("missing");
  });

  it("notes missing when the check ended with no readable verdict", () => {
    const verifier = verifierWithRun();
    const e = entry({ read: read({ verdict: null }), modifiedS: FRESH_MODIFIED_S });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [verifier], cards: [e] })).toEqual([]);
    expect(checkNote(e, [verifier], WORKSPACE)).toBe("missing");
  });

  it("accepts only the recorded proof of the current request and criteria", () => {
    const check = verifierWithRun({
      verdict: "PROVEN",
      proof_key: "a".repeat(64),
      check_context: "c".repeat(64),
      head_oid: "d".repeat(40),
    });
    const evidence = { ...read(), proofKey: "a".repeat(64), checkContext: "c".repeat(64) };
    const e = entry({ read: evidence, modifiedS: FRESH_MODIFIED_S });
    expect(
      isProven({ ...e, read: { ...evidence, checkContext: "e".repeat(64) } }, [check], WORKSPACE),
    ).toBe(false);
    expect(isProven(e, [check], WORKSPACE)).toBe(true);
    expect(
      isProven({ ...e, read: { ...evidence, proofKey: "b".repeat(64) } }, [check], WORKSPACE),
    ).toBe(false);
    expect(isProven(e, [verifierWithRun()], WORKSPACE)).toBe(false);
    expect(isProven(e, [], WORKSPACE)).toBe(false);
  });

  it("matches one closing handoff from the main chat only after the check has landed", () => {
    const proof = "a".repeat(64);
    const e = entry({
      card: card({ status: "done" }),
      key: "closing-handoff",
      read: {
        ...read(),
        proofKey: proof,
        checkContext: proof,
        completion: 41,
        priorReviewKey: "key-current",
      },
    });
    const check = {
      verdict: "PROVEN" as const,
      proof_key: proof,
      check_context: proof,
      landing_pr: 41,
      head_oid: "b".repeat(40),
    };
    expect(isProven(e, [verifierWithRun({ ...check, landing: "merged" })], WORKSPACE)).toBe(true);
    expect(isProven(e, [verifierWithRun({ ...check, landing: "waiting" })], WORKSPACE)).toBe(false);
    expect(
      isProven(e, [verifierWithRun({ ...check, landing: "merged", landing_pr: 4 })], WORKSPACE),
    ).toBe(false);
  });

  it("routes a server rejection back even if the author writes PROVEN", () => {
    const check = verifierWithRun({ verdict: "NOT PROVEN", reasons: ["no_evidence"] });
    const e = entry({
      read: { ...read(), body: body({ verdict: "PROVEN" }) },
      modifiedS: FRESH_MODIFIED_S,
    });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [check, ENGINEER_BOT], cards: [e] }),
    ).toEqual([{ kind: "fix", ref: REF, reviewKey: "key-current", bot: ENGINEER_BOT }]);
  });

  it("PASS leaves the card alone", () => {
    const verifier = verifierWithRun();
    const e = entry({ read: read({ verdict: "PASS" }), modifiedS: FRESH_MODIFIED_S });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [verifier], cards: [e] })).toEqual([]);
    expect(checkNote(e, [verifier], WORKSPACE)).toBeNull();
  });

  it("FAIL with no fix entry for the key starts one fix for the review seat's Bot", () => {
    const verifier = verifierWithRun();
    const e = entry({ read: read({ verdict: "FAIL" }), modifiedS: FRESH_MODIFIED_S });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [verifier, ENGINEER_BOT], cards: [e] }),
    ).toEqual([{ kind: "fix", ref: REF, reviewKey: "key-current", bot: ENGINEER_BOT }]);
    expect(checkNote(e, [verifier, ENGINEER_BOT], WORKSPACE)).toBeNull();
  });

  it("FAIL falls back to the wakeTarget of the card's owners when the review seat has no Bot", () => {
    const verifier = verifierWithRun();
    const e = entry({
      read: read({
        verdict: "FAIL",
        handoffLines: ["- 2026-11-20 · research · review · this card · ready for review · none"],
      }),
      modifiedS: FRESH_MODIFIED_S,
      card: card({ owners: ["engineer"] }),
    });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [verifier, ENGINEER_BOT], cards: [e] }),
    ).toEqual([{ kind: "fix", ref: REF, reviewKey: "key-current", bot: ENGINEER_BOT }]);
  });

  it("FAIL notes no_worker when neither the review seat nor an owner resolves a Bot", () => {
    const verifier = verifierWithRun();
    const e = entry({
      read: read({
        verdict: "FAIL",
        handoffLines: ["- 2026-11-20 · research · review · this card · ready for review · none"],
      }),
      modifiedS: FRESH_MODIFIED_S,
      card: card({ owners: ["research"] }),
    });
    expect(checkActions({ workspaceId: WORKSPACE, bots: [verifier], cards: [e] })).toEqual([]);
    expect(checkNote(e, [verifier], WORKSPACE)).toBe("no_worker");
  });

  it("FAIL after an Ops Handoff line goes to the owner's Bot, never the Ops seat's", () => {
    const verifier = verifierWithRun();
    const opsBot = bot({ bot_id: "ops-bot", profile_id: OPS_PROFILE });
    const e = entry({
      read: read({
        verdict: "FAIL",
        handoffLines: ["- 2026-11-20 · ops · review · this card · ready for review · none"],
      }),
      modifiedS: FRESH_MODIFIED_S,
    });
    const bots = [verifier, opsBot, ENGINEER_BOT];
    expect(checkActions({ workspaceId: WORKSPACE, bots, cards: [e] })).toEqual([
      { kind: "fix", ref: REF, reviewKey: "key-current", bot: ENGINEER_BOT },
    ]);
    const lone = [verifier, opsBot];
    expect(checkActions({ workspaceId: WORKSPACE, bots: lone, cards: [e] })).toEqual([]);
    expect(checkNote(e, lone, WORKSPACE)).toBe("no_worker");
  });

  it("a re-review after a FAIL checks again", () => {
    const verifier = bot({
      bot_id: "verifier-bot",
      profile_id: VERIFIER_PROFILE,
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
    expect(checkActions({ workspaceId: WORKSPACE, bots: [verifier, fixer], cards: [e] })).toEqual([
      { kind: "check", ref: REF, reviewKey: "key-b", bot: verifier },
    ]);
    expect(checkNote(e, [verifier, fixer], WORKSPACE)).toBeNull();
  });

  it("the third FAIL only notes", () => {
    const verifier = verifierWithRun({ fixes: 2 });
    const e = entry({ read: read({ verdict: "FAIL" }), modifiedS: FRESH_MODIFIED_S });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [verifier, ENGINEER_BOT], cards: [e] }),
    ).toEqual([]);
    expect(checkNote(e, [verifier, ENGINEER_BOT], WORKSPACE)).toBe("capped");
  });

  it("an ended fix already on the key waits with no new action or note", () => {
    // The worker's fix thread ended without resubmitting a new Handoff line, so the newest line
    // (and its key) is still the one that just failed; no second fix is claimed for it.
    const verifier = verifierWithRun();
    const endedFix = bot({
      bot_id: "other-engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [run({ kind: "fix", review_key: "key-current" })],
    });
    const e = entry({ read: read({ verdict: "FAIL" }), modifiedS: FRESH_MODIFIED_S });
    expect(
      checkActions({ workspaceId: WORKSPACE, bots: [verifier, endedFix], cards: [e] }),
    ).toEqual([]);
    expect(checkNote(e, [verifier, endedFix], WORKSPACE)).toBeNull();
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
      bots: [VERIFIER_BOT],
      cards: [keptEntry, freshEntry, ineligibleEntry],
    });
    expect(actions).toEqual([
      { kind: "check", ref: "kanban/fresh.md", reviewKey: "key-fresh", bot: VERIFIER_BOT },
    ]);
  });
});

describe("checkPassed", () => {
  function verifierWithRun(overrides: Partial<BotCardRun> = {}, workspace = WORKSPACE): BotRow {
    return bot({
      bot_id: "verifier-bot",
      profile_id: VERIFIER_PROFILE,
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

  it("is true for a review card whose Verifier run on this review key ended with a PASS", () => {
    expect(passed(fresh(), [verifierWithRun()])).toBe(true);
  });

  it("withholds an unmatched verdict, stale view and previous check from the review queue", () => {
    const bots = [verifierWithRun()];
    expect(reviewAssessment(fresh(), bots, WORKSPACE)?.verdict).toBe("PASS");
    expect(reviewAssessment(fresh(), bots, WORKSPACE, true)).toBeNull();
    expect(reviewAssessment(fresh(), [VERIFIER_BOT], WORKSPACE)?.verdict).toBeNull();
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
    expect(passed(fresh({ read: read({ verdict: "FAIL" }) }), [verifierWithRun()])).toBe(false);
    expect(passed(fresh({ read: read({ verdict: null }) }), [verifierWithRun()])).toBe(false);
  });

  it("is false while the card has not changed since the check started (not counted)", () => {
    expect(passed(fresh({ modifiedS: STALE_MODIFIED_S }), [verifierWithRun()])).toBe(false);
    expect(passed(fresh({ modifiedS: undefined }), [verifierWithRun()])).toBe(false);
  });

  it("is false for a kept verdict no Verifier run produced", () => {
    expect(passed(fresh(), [])).toBe(false);
    expect(passed(fresh(), [VERIFIER_BOT])).toBe(false);
  });

  it("is false when the Verifier's run is on another review key", () => {
    expect(passed(fresh({ key: "key-other" }), [verifierWithRun()])).toBe(false);
    expect(passed(fresh({ key: null }), [verifierWithRun()])).toBe(false);
  });

  it("is false while any run on the card is live", () => {
    const live = bot({
      bot_id: "engineer-bot",
      profile_id: ENGINEER_PROFILE,
      card_runs: [run({ kind: "fix", state: "live", ended_at: null })],
    });
    expect(passed(fresh(), [verifierWithRun(), live])).toBe(false);
  });

  it("is false for a card that is not in review or was not read", () => {
    expect(passed(fresh({ card: card({ status: "working" }) }), [verifierWithRun()])).toBe(false);
    expect(passed(fresh({ read: null }), [verifierWithRun()])).toBe(false);
  });

  it("ignores a Verifier run of another workspace", () => {
    expect(passed(fresh(), [verifierWithRun({}, OTHER_WORKSPACE)])).toBe(false);
  });

  it("agrees with checkActions: a PASS that starts nothing is the one that passes", () => {
    const verifier = verifierWithRun();
    const e = fresh();
    expect(checkActions({ workspaceId: WORKSPACE, bots: [verifier], cards: [e] })).toEqual([]);
    expect(checkNote(e, [verifier], WORKSPACE)).toBeNull();
    expect(passed(e, [verifier])).toBe(true);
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

describe("reviewRoute closes", () => {
  const bot = (profile: string, runs: Partial<BotCardRun>[], archived = false): BotRow =>
    ({
      bot_id: profile,
      profile_id: profile,
      workspace_id: WORKSPACE,
      profile: { revision: 1, archived, identity: { name: "Bot" } },
      card_runs: runs.map((over) => ({
        ref: REF,
        kind: "task",
        review_key: null,
        fixes: 0,
        state: "ended",
        started_at: AT,
        ended_at: AT,
        proof_key: "b".repeat(64),
        ...over,
      })),
    }) as BotRow;
  const entry: CardCheckEntry = { card: card(), read: read(), modifiedS: 0, key: "k" };
  const of = (bots: BotRow[], over: Partial<CardCheckEntry> = {}) =>
    reviewRoute({ ...entry, ...over }, bots, WORKSPACE).closes;

  it("answers no_verifier only without a usable Verifier, on a review card nobody works on", () => {
    const worker = bot(ENGINEER_PROFILE, [{}]);
    expect(of([worker])).toBe("no_verifier");
    expect(of([worker, bot(VERIFIER_PROFILE, [], true)])).toBe("no_verifier");
    expect(of([worker, bot(VERIFIER_PROFILE, [])])).toBeNull();
    expect(of([bot(ENGINEER_PROFILE, [{ state: "live", ended_at: null }])])).toBeNull();
    expect(of([worker], { card: card({ status: "blocked" }) })).toBeNull();
  });

  it.each([...LANDING_IN_FLIGHT])("leaves a card the server is landing alone (%s)", (landing) => {
    expect(of([bot(ENGINEER_PROFILE, [{ kind: "check", landing }])])).toBeNull();
  });

  it("answers merged once the server will not close it and no run is live", () => {
    const merged = { kind: "check", landing: "merged" } as const;
    const verifier = (over: Partial<BotCardRun>) => bot(VERIFIER_PROFILE, [{ ...merged, ...over }]);
    expect(of([verifier({ closing: true })])).toBeNull();
    expect(of([verifier({ closing: false })])).toBe("merged");
    expect(of([verifier({})])).toBe("merged");
    expect(of([verifier({ closing: false, landing_reason: "base_unproven" })])).toBe(
      "unproven_base",
    );
    const author = bot(ENGINEER_PROFILE, [{ state: "live", ended_at: null }]);
    expect(of([verifier({}), author])).toBeNull();
  });
});
