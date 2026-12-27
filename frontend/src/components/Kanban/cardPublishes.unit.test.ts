import { describe, expect, it, vi } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import type { CardCheckEntry } from "./cardChecks";
import { type CardCopyState, publishActions } from "./cardPublishes";
import { type CardBody, type CardRead, readCard } from "./kanbanBody";
import type { KanbanCard } from "./kanbanCards";

const VERIFIER_PROFILE = "9b0e32bf-2d57-46d8-86ce-799a81ecb248";
const ENGINEER_PROFILE = "3f1c9a6e-5b2d-4e8f-9a07-c41d2b6e8f53";

const WORKSPACE = "11111111-0000-4000-8000-000000000001";
const OTHER_WORKSPACE = "22222222-0000-4000-8000-000000000002";
const PROJECT = "33333333-0000-4000-8000-000000000003";
const REF = "kanban/card-1.md";
const AT = "2026-11-01T00:00:00.000Z";
const CHECK_STARTED_AT = "2026-11-20T10:00:00.000Z";
const FRESH_MODIFIED_S = Math.floor(Date.parse(CHECK_STARTED_AT) / 1000);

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

function body(verdict: CardBody["verdict"]): CardBody {
  return { what: null, now: null, needs: null, done: null, verdict };
}

function read(verdict: CardBody["verdict"] = "PASS"): CardRead {
  return {
    source:
      "---\ntype: card\nstatus: review\n---\n## Summary\nWhat: Ship it.\n\n## Handoff\n" +
      "- 2026-11-20 · engineer · review · this card · ready · none\n",
    sha256: "a".repeat(64),
    body: body(verdict),
  };
}

function entry(overrides: Partial<CardCheckEntry> = {}): CardCheckEntry {
  return {
    card: card(),
    read: read(),
    modifiedS: FRESH_MODIFIED_S,
    key: "key-current",
    ...overrides,
  };
}

function run(overrides: Partial<BotCardRun> = {}): BotCardRun {
  return {
    ref: REF,
    kind: "check",
    review_key: "key-current",
    fixes: 0,
    state: "ended",
    started_at: CHECK_STARTED_AT,
    ended_at: "2026-11-20T10:02:00.000Z",
    ...overrides,
  };
}

function bot(profile: string, runs: BotCardRun[], workspace = WORKSPACE): BotRow {
  return {
    bot_id: `bot-${profile}-${workspace}`,
    profile_id: profile,
    workspace_id: workspace,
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
    card_runs: runs,
  } as BotRow;
}

const COPY: CardCopyState = { workspaceId: PROJECT, openPr: false, merged: false, closed: false };
const AUTO = new Set([PROJECT]);
const PASSED = [bot(VERIFIER_PROFILE, [run()])];

function actions(
  over: {
    bots?: BotRow[];
    cards?: CardCheckEntry[];
    autoIds?: ReadonlySet<string>;
    copy?: CardCopyState | null;
  } = {},
) {
  const copy = over.copy === undefined ? COPY : over.copy;
  return publishActions({
    workspaceId: WORKSPACE,
    bots: over.bots ?? PASSED,
    cards: over.cards ?? [entry()],
    autoIds: over.autoIds ?? AUTO,
    copyOf: () => copy,
  });
}

describe("publishActions", () => {
  it("offers a passed card whose copy sits in a switched-on project", () => {
    const one = entry();
    expect(actions({ cards: [one] })).toEqual([
      { kind: "publish", ref: REF, reviewKey: "key-current", card: one.card },
    ]);
  });

  it("asks copyOf with the card's ref", () => {
    const copyOf = vi.fn(() => COPY);
    publishActions({
      workspaceId: WORKSPACE,
      bots: PASSED,
      cards: [entry()],
      autoIds: AUTO,
      copyOf,
    });
    expect(copyOf).toHaveBeenCalledWith(REF);
  });

  it("offers nothing without a switched-on project", () => {
    expect(actions({ autoIds: new Set() })).toEqual([]);
    expect(actions({ autoIds: new Set([OTHER_WORKSPACE]) })).toEqual([]);
  });

  it("offers nothing without a card copy", () => {
    expect(actions({ copy: null })).toEqual([]);
  });

  it("offers nothing when the copy's PR is open, merged or closed", () => {
    expect(actions({ copy: { ...COPY, openPr: true } })).toEqual([]);
    expect(actions({ copy: { ...COPY, merged: true } })).toEqual([]);
    expect(actions({ copy: { ...COPY, closed: true } })).toEqual([]);
  });

  it("offers nothing for a FAIL, a missing verdict or an unchanged card", () => {
    expect(actions({ cards: [entry({ read: read("FAIL") })] })).toEqual([]);
    expect(actions({ cards: [entry({ read: read(null) })] })).toEqual([]);
    expect(actions({ cards: [entry({ modifiedS: FRESH_MODIFIED_S - 5 })] })).toEqual([]);
    expect(actions({ cards: [entry({ read: null })] })).toEqual([]);
    expect(actions({ cards: [entry({ key: null })] })).toEqual([]);
  });

  it.each([
    ["Verdict: PASS", 1],
    ["Verdict: FAIL\n```\nVerdict: PASS\n```", 0],
    ["Verdict: FAIL\n~~~\nVerdict: PASS\n~~~", 0],
    ["Verdict: PASS or FAIL", 0],
    ["Verdict: PASS-ish, finding 2 unresolved", 0],
    ["Verdict: PASS\n## Round 2\nVerdict: FAIL", 0],
    ["```\nVerdict: PASS\n```", 0],
  ] as const)("uses the Check verdict in %j before offering a publish", (check, count) => {
    const note = read();
    const source = note.source.replace("## Handoff", `## Check\n${check}\n\n## Handoff`);
    const parsed = readCard({ note: { source, sha256: note.sha256 } });
    expect(actions({ cards: [entry({ read: parsed })] })).toHaveLength(count);
  });

  it("offers nothing while the newest run of the card is not that key's check", () => {
    const later = bot(ENGINEER_PROFILE, [
      run({
        kind: "fix",
        started_at: "2026-11-20T11:00:00.000Z",
        ended_at: "2026-11-20T11:05:00.000Z",
      }),
    ]);
    expect(actions({ bots: [...PASSED, later] })).toEqual([]);
    const thread = bot(ENGINEER_PROFILE, [
      run({
        kind: "thread",
        review_key: null,
        started_at: "2026-11-20T11:00:00.000Z",
        ended_at: "2026-11-20T11:05:00.000Z",
      }),
    ]);
    expect(actions({ bots: [...PASSED, thread] })).toEqual([]);
  });

  it("offers nothing while any run of the card is live", () => {
    const live = bot(ENGINEER_PROFILE, [
      run({
        kind: "task",
        review_key: null,
        state: "live",
        ended_at: null,
        started_at: "2026-11-20T09:00:00.000Z",
      }),
    ]);
    expect(actions({ bots: [...PASSED, live] })).toEqual([]);
  });

  it("offers nothing once any run of the card was an automatic publish", () => {
    const published = bot(ENGINEER_PROFILE, [
      run({
        kind: "task",
        review_key: null,
        started_at: "2026-11-20T09:00:00.000Z",
        ended_at: "2026-11-20T09:30:00.000Z",
        auto: true,
        auto_published: true,
      }),
    ]);
    expect(actions({ bots: [...PASSED, published] })).toEqual([]);
  });

  it("ignores runs of another workspace's Bots", () => {
    const foreign = bot(
      VERIFIER_PROFILE,
      [run({ started_at: "2026-11-20T12:00:00.000Z", kind: "fix" })],
      OTHER_WORKSPACE,
    );
    expect(actions({ bots: [...PASSED, foreign] })).toHaveLength(1);
  });

  it("offers each passed card once, in the order given", () => {
    const other = "kanban/card-2.md";
    const second = entry({ card: card({ ref: other }) });
    const bots = [bot(VERIFIER_PROFILE, [run(), run({ ref: other })])];
    expect(actions({ bots, cards: [entry(), second] }).map((a) => a.ref)).toEqual([REF, other]);
  });
});
