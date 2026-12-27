import { describe, expect, it } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { TEAM } from "../Bots/team";
import { reviewKey } from "./cardChecks";
import {
  cardTrouble,
  type HealInput,
  type HealKind,
  type HealMemory,
  healAttemptId,
  healChip,
  healKeyTexts,
  healText,
  healView,
  MAX_CARD_STARTS,
  MAX_OPS_RUNS_DAY,
  opsActions,
  opsText,
  RETRY_WAIT_S,
  retryActions,
  retryText,
  SEAT_LOCK_S,
  spentId,
  TROUBLES,
  workerSession,
} from "./cardHeals";
import { attemptId, keyedSession, stateText } from "./cardStarts";
import { type CardRead, handoffKeyText, readCard } from "./kanbanBody";
import type { KanbanCard, KanbanLane, KanbanLaneId } from "./kanbanCards";

const WS = "w1";
const PROJECT_WS = "p1";
const SLUG = "demo";
const A = "kanban/a.md";
const B = "kanban/b.md";
const NOW = Date.parse("2026-12-12T12:00:00.000Z");
// W ended two minutes ago; the card was last changed ten seconds before that, so it is unchanged.
const END = NOW - 120_000;
const MOD_S = Math.floor((END - 10_000) / 1000);
const OLD_SESSION = "11111111-1111-4111-8111-111111111111";
const HANDOFF = "- 2026-12-10 · chief · todo · this card · passed on · none";
const REVIEW_HANDOFF = "- 2026-12-10 · engineer · review · done · ready · none";
const iso = (ms: number): string => new Date(ms).toISOString();

function cardSource(
  over: { status?: string; handoff?: string[]; waits?: string[]; check?: string } = {},
): string {
  const lines = ["---", "type: card", `status: ${over.status ?? "working"}`];
  if (over.waits) lines.push(`waits: "${over.waits.map((name) => `[[${name}]]`).join(" ")}"`);
  lines.push(
    "---",
    "",
    "## Summary",
    "What: Do it.",
    "",
    "## Request",
    "Do it",
    "## Done when",
    "- [ ] It works",
    "",
  );
  if (over.check) lines.push("## Check", over.check, "");
  if (over.handoff) lines.push("## Handoff", ...over.handoff, "");
  return lines.join("\n");
}

function readOf(source: string): CardRead {
  const read = readCard({ note: { source, sha256: "a".repeat(64) } });
  if (read === null) throw new Error("unreadable test card");
  return read;
}

interface Spec {
  card: KanbanCard;
  source: string | null;
  modified: number | null;
}

/** A plain (no project tag) working card owned by the engineer, unchanged since before W ended. */
function spec(
  ref: string,
  over: {
    status?: string | null;
    owners?: string[];
    project?: string;
    source?: string | null;
    modified?: number | null;
    unread?: KanbanCard["unread"];
  } = {},
): Spec {
  const status = over.status === undefined ? "working" : over.status;
  const unread = over.unread ?? null;
  return {
    card: {
      ref,
      title: ref,
      owners: over.owners ?? ["engineer"],
      ...(over.project === undefined ? {} : { project: over.project }),
      status,
      ageDays: 0,
      stale: false,
      unread,
    },
    source: over.source === undefined ? cardSource({ status: status ?? "working" }) : over.source,
    modified: over.modified === undefined ? MOD_S : over.modified,
  };
}

const seatProfile = (seat: string): string => TEAM.find((s) => s.seat === seat)?.profileId ?? "";

function bot(seat: string, runs: BotCardRun[] = [], archived = false): BotRow {
  return {
    bot_id: `bot-${seat}`,
    profile_id: seatProfile(seat),
    workspace_id: WS,
    profile: {
      revision: 1,
      archived,
      identity: { name: seat, purpose: "", avatar_asset_id: null, accent: "blue", shape: "circle" },
    },
    card_runs: runs,
  } as BotRow;
}

function run(ref: string, over: Partial<BotCardRun> = {}): BotCardRun {
  return {
    ref,
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "ended",
    started_at: iso(END - 600_000),
    ended_at: iso(END),
    session_id: OLD_SESSION,
    ...over,
  };
}

const live = (ref: string, over: Partial<BotCardRun> = {}): BotCardRun =>
  run(ref, { state: "live", ended_at: null, started_at: iso(NOW - 5_000), ...over });
/** A live automatic run on another card: it holds one of the cap's slots. */
const autoOn = (ref: string): BotCardRun => live(ref, { auto: true });

function memory(
  over: Partial<Record<Exclude<keyof HealMemory, "started">, string[]>> = {},
  started: Iterable<[string, number]> = [],
): HealMemory {
  return {
    tried: new Set(over.tried),
    used: new Set(over.used),
    dead: new Set(over.dead),
    spent: new Set(over.spent),
    stopped: new Set(over.stopped),
    started: new Map(started),
  };
}

function laneId(card: KanbanCard): KanbanLaneId {
  return card.unread ? "unread" : (card.status as KanbanLaneId);
}

async function scene(over: {
  specs: Spec[];
  bots: BotRow[];
  autoVault?: boolean;
  autoIds?: ReadonlySet<string>;
  nowMs?: number;
  memory?: HealMemory;
  skip?: ReadonlySet<string>;
  held?: ReadonlySet<HealKind>;
}): Promise<HealInput> {
  const lanes = new Map<KanbanLaneId, KanbanLane>();
  const modified = new Map<string, number>();
  const bodies = new Map<string, CardRead>();
  for (const { card, source, modified: time } of over.specs) {
    const id = laneId(card);
    const lane = lanes.get(id) ?? { id, cards: [] };
    lane.cards.push(card);
    lanes.set(id, lane);
    if (time !== null) modified.set(card.ref, time);
    if (source !== null) bodies.set(card.ref, readOf(source));
  }
  return settle({
    workspaceId: WS,
    bots: over.bots,
    projects: new Map([[SLUG, PROJECT_WS]]),
    lanes: [...lanes.values()],
    listing: {
      refs: over.specs.map((s) => s.card.ref),
      modified,
      partial: false,
      reasons: [],
      omitted: 0,
    },
    bodies,
    archive: new Map(),
    hashes: new Map(),
    sessions: new Map(),
    autoIds: over.autoIds ?? new Set(),
    autoVault: over.autoVault ?? true,
    nowMs: over.nowMs ?? NOW,
    ...(over.memory === undefined ? {} : { memory: over.memory }),
    ...(over.skip === undefined ? {} : { skip: over.skip }),
    ...(over.held === undefined ? {} : { held: over.held }),
  });
}

/** What the hook does: hash every text `healKeyTexts` asks for and derive its sessions, until the
 * deciders ask for nothing new (a trouble found in one pass asks for its Ops text in the next). */
async function settle(base: HealInput): Promise<HealInput> {
  let input = base;
  for (let pass = 0; pass < 4; pass++) {
    const { texts, sessionFor } = healKeyTexts(input);
    const hashes = new Map(input.hashes);
    const sessions = new Map(input.sessions);
    for (const text of texts) if (!hashes.has(text)) hashes.set(text, await reviewKey(text));
    for (const { ref, text } of sessionFor) {
      const key = hashes.get(text);
      if (key === undefined) continue;
      const id = attemptId(WS, ref, key);
      if (!sessions.has(id)) sessions.set(id, await keyedSession(WS, ref, key));
    }
    if (hashes.size === input.hashes.size && sessions.size === input.sessions.size) return input;
    input = { ...input, hashes, sessions };
  }
  return input;
}

const textOf = (s: Spec): string =>
  healText(s.card, s.source === null ? null : readOf(s.source), s.modified ?? undefined);
const keyOf = (text: string): Promise<string> => reviewKey(text);
const retryKeyOf = async (s: Spec): Promise<string> => keyOf(retryText(textOf(s)));
const retrySessionOf = async (s: Spec): Promise<string> =>
  keyedSession(WS, s.card.ref, await retryKeyOf(s));
const startSessionOf = async (s: Spec): Promise<string> =>
  keyedSession(WS, s.card.ref, await keyOf(textOf(s)));
const opsKeyOf = async (s: Spec, trouble: Parameters<typeof opsText>[1]): Promise<string> =>
  keyOf(opsText(textOf(s), trouble));

/** The card A of most tests: stopped (W ended, card unchanged), the engineer's. */
const stoppedA = spec(A);

describe("the heal constants", () => {
  it("match the server's", () => {
    expect([RETRY_WAIT_S, MAX_OPS_RUNS_DAY, MAX_CARD_STARTS, SEAT_LOCK_S]).toEqual([60, 6, 8, 120]);
  });

  it("TROUBLES lists the troubles in protocol order", () => {
    expect(TROUBLES).toEqual([
      "unread",
      "no_bot",
      "waits_dead",
      "spent",
      "seat_locked",
      "stalled",
      "check_capped",
      "check_missing",
      "question",
      "unproven",
      "no_predicate",
    ]);
  });
});

describe("healText", () => {
  it("is the state text of a read card", () => {
    const s = spec(A, { source: cardSource({ handoff: [HANDOFF] }) });
    expect(healText(s.card, readOf(s.source ?? ""), 5)).toBe(stateText(s.card, s.source ?? ""));
  });

  it("is unread and the listing's modified seconds for a card with no body", () => {
    const s = spec(A, { source: null });
    expect(healText(s.card, null, 1234)).toBe("unread\n1234");
    expect(healText(s.card, undefined, undefined)).toBe("unread\n");
  });
});

describe("retryActions, the retry table", () => {
  const engineerWith = (runs: BotCardRun[]): BotRow => bot("engineer", runs);

  it("row 9: a stopped card past the wait gets one retry, to W's Bot, under the retry key", async () => {
    const engineer = engineerWith([run(A)]);
    const input = await scene({ specs: [stoppedA], bots: [engineer, bot("ops")] });
    const key = await retryKeyOf(stoppedA);
    expect(retryActions(input)).toEqual({
      actions: [
        {
          ref: A,
          card: stoppedA.card,
          bot: engineer,
          key,
          sessionId: await retrySessionOf(stoppedA),
        },
      ],
      nextAtMs: null,
    });
    expect(key).toBe(await keyOf(`${textOf(stoppedA)}\nretry`));
  });

  it("does not wait for an end stamped before the computer's clock was set back", async () => {
    const input = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A)])],
      nowMs: END - 9 * 3_600_000,
    });
    const next = retryActions(input);
    expect([next.actions.length, next.nextAtMs]).toEqual([1, null]);
  });

  it("row 8: before the wait it sets a timer, shows retry_soon and keeps the card out of Needs you", async () => {
    const input = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A)])],
      nowMs: END + (RETRY_WAIT_S - 30) * 1000,
    });
    expect(retryActions(input)).toEqual({ actions: [], nextAtMs: END + RETRY_WAIT_S * 1000 });
    expect(healChip(input, stoppedA.card)).toBe("retry_soon");
    const view = healView(input);
    expect(view?.stopped.has(A)).toBe(true);
    expect(view?.away.has(A)).toBe(true);
    expect(view?.chips.get(A)).toBe("retry_soon");
    expect(view?.workspaceId).toBe(WS);
  });

  it("rows 1 and 2: a live run on the card, or a card changed after W ended, is not stopped", async () => {
    const liveRun = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A)]), bot("ops", [live(A)])],
    });
    expect(retryActions(liveRun).actions).toEqual([]);
    expect(healView(liveRun)?.stopped.has(A)).toBe(false);

    const changed = spec(A, { modified: Math.floor(END / 1000) + 5 });
    const late = await scene({ specs: [changed], bots: [engineerWith([run(A)])] });
    expect(retryActions(late).actions).toEqual([]);
    expect(healView(late)?.stopped.has(A)).toBe(false);
  });

  it("row 4: a handed card is stopped only when W ran under its start or retry key", async () => {
    const handed = spec(A, {
      status: "todo",
      source: cardSource({ status: "todo", handoff: [HANDOFF] }),
    });
    const other = await scene({ specs: [handed], bots: [engineerWith([run(A)])] });
    expect(healView(other)?.stopped.has(A)).toBe(false);
    expect(retryActions(other).actions).toEqual([]);

    for (const session of [await startSessionOf(handed), await retrySessionOf(handed)]) {
      const keyed = await scene({
        specs: [handed],
        bots: [engineerWith([run(A, { session_id: session })])],
      });
      expect(healView(keyed)?.stopped.has(A)).toBe(true);
    }
  });

  it("row 6: a stopped card whose retry session is used is stalled, gets no retry and goes to Ops", async () => {
    const used = engineerWith([run(A, { session_id: await retrySessionOf(stoppedA) })]);
    const input = await scene({ specs: [stoppedA], bots: [used, bot("ops")] });
    expect(cardTrouble(input, stoppedA.card)).toBe("stalled");
    expect(retryActions(input).actions).toEqual([]);
    const sent = opsActions(input).actions;
    expect(sent.map((a) => [a.ref, a.trouble, a.bot.bot_id])).toEqual([[A, "stalled", "bot-ops"]]);
    expect(sent[0]?.key).toBe(await opsKeyOf(stoppedA, "stalled"));
    expect(sent[0]?.sessionId).toBe(await keyedSession(WS, A, await opsKeyOf(stoppedA, "stalled")));
  });

  it("row 6: a retry the runner saw used, refused or fail also makes the card stalled; one it only asked about does not", async () => {
    const id = healAttemptId(WS, A, "retry", await retryKeyOf(stoppedA));
    const bots = [engineerWith([run(A)]), bot("ops")];
    for (const kind of ["used", "dead"] as const) {
      const input = await scene({ specs: [stoppedA], bots, memory: memory({ [kind]: [id] }) });
      expect(cardTrouble(input, stoppedA.card)).toBe("stalled");
      expect(retryActions(input).actions).toEqual([]);
    }
    const asked = await scene({ specs: [stoppedA], bots, memory: memory({ tried: [id] }) });
    expect(cardTrouble(asked, stoppedA.card)).toBeNull();
    expect(retryActions(asked).actions).toEqual([]);
    expect(healView(asked)?.away.has(A)).toBe(true);
  });

  it("row 6: a retry whose W Bot is gone counts as used", async () => {
    const gone = bot("engineer", [run(A)], true);
    const input = await scene({ specs: [stoppedA], bots: [gone, bot("ops")] });
    expect(cardTrouble(input, stoppedA.card)).toBe("stalled");
    expect(retryActions(input).actions).toEqual([]);
  });

  it("row 7: eight starts across the Bots, or a spent answer, make the card spent, with no retry", async () => {
    const engineer = engineerWith([run(A, { starts: 5 })]);
    const chief = bot("chief", [run(A, { starts: 3, started_at: iso(END - 900_000) })]);
    const input = await scene({ specs: [stoppedA], bots: [engineer, chief, bot("ops")] });
    expect(cardTrouble(input, stoppedA.card)).toBe("spent");
    expect(retryActions(input).actions).toEqual([]);
    expect(opsActions(input).actions.map((a) => a.trouble)).toEqual(["spent"]);

    const seven = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A, { starts: MAX_CARD_STARTS - 1 })])],
    });
    expect(cardTrouble(seven, stoppedA.card)).toBeNull();
    const told = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A)])],
      memory: memory({ spent: [spentId(WS, A)] }),
    });
    expect(cardTrouble(told, stoppedA.card)).toBe("spent");
  });

  it("row 5: with the scope off nothing is retried and there is no heal view", async () => {
    const bots = [engineerWith([run(A)]), bot("ops")];
    const off = await scene({ specs: [stoppedA], bots, autoVault: false });
    expect(retryActions(off)).toEqual({ actions: [], nextAtMs: null });
    expect(opsActions(off).actions).toEqual([]);
    expect(healView(off)).toBeNull();
  });

  it("row 5: a code card needs its project switched on; another card's scope does not carry over", async () => {
    const code = spec(A, { project: SLUG });
    const bots = [engineerWith([run(A)]), bot("ops")];
    const on = await scene({
      specs: [code],
      bots,
      autoVault: false,
      autoIds: new Set([PROJECT_WS]),
    });
    expect(retryActions(on).actions.map((a) => a.ref)).toEqual([A]);

    const plainOnly = await scene({ specs: [code], bots, autoVault: true });
    expect(retryActions(plainOnly).actions).toEqual([]);
    const view = healView(plainOnly);
    expect(view?.stopped.has(A)).toBe(true);
    expect(view?.away.has(A)).toBe(false);
    expect(view?.chips.has(A)).toBe(false);
  });

  it("row 9: the retry waits for room under the cap of automatic runs", async () => {
    const full = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A), autoOn("kanban/x.md"), autoOn("kanban/y.md")])],
    });
    expect(retryActions(full).actions).toEqual([]);
    expect(healView(full)?.away.has(A)).toBe(true);
  });

  it("passes over a skipped attempt and an attempt already asked, and sorts oldest change first", async () => {
    const second = spec(B, { modified: MOD_S - 100 });
    const bots = [engineerWith([run(A), run(B)])];
    const both = await scene({ specs: [stoppedA, second], bots });
    expect(retryActions(both).actions.map((a) => a.ref)).toEqual([B, A]);

    const idA = healAttemptId(WS, A, "retry", await retryKeyOf(stoppedA));
    const skipped = await scene({ specs: [stoppedA, second], bots, skip: new Set([idA]) });
    expect(retryActions(skipped).actions.map((a) => a.ref)).toEqual([B]);
    const asked = await scene({
      specs: [stoppedA, second],
      bots,
      memory: memory({ tried: [idA] }),
    });
    expect(retryActions(asked).actions.map((a) => a.ref)).toEqual([B]);
  });

  it("the timer is the earliest not-yet-due retry", async () => {
    const later = spec(B);
    const bots = [
      engineerWith([
        run(A, { ended_at: iso(NOW - 50_000) }),
        run(B, { ended_at: iso(NOW - 20_000) }),
      ]),
    ];
    const input = await scene({
      specs: [
        { ...stoppedA, modified: Math.floor((NOW - 70_000) / 1000) },
        { ...later, modified: Math.floor((NOW - 30_000) / 1000) },
      ],
      bots,
    });
    expect(retryActions(input)).toEqual({ actions: [], nextAtMs: NOW - 50_000 + 60_000 });
  });
});

describe("cardTrouble", () => {
  const ops = bot("ops");

  it("unread: a card whose front matter is unsupported or truncated", async () => {
    for (const code of ["unsupported", "truncated"] as const) {
      const s = spec(A, { status: null, owners: [], source: null, unread: { code, reason: null } });
      const input = await scene({ specs: [s], bots: [ops] });
      expect(cardTrouble(input, s.card)).toBe("unread");
      expect(textOf(s)).toBe(`unread\n${MOD_S}`);
    }
    for (const code of ["retry", "stopped", "changed", "name", "cap", "unreadable"] as const) {
      const s = spec(A, { status: null, owners: [], source: null, unread: { code, reason: null } });
      expect(cardTrouble(await scene({ specs: [s], bots: [ops] }), s.card)).toBeNull();
    }
  });

  it("no_bot: a todo card whose owner seat has no Bot, ahead of waits_dead", async () => {
    const s = spec(A, {
      status: "todo",
      owners: ["writer"],
      source: cardSource({ status: "todo", waits: ["Gone"] }),
    });
    const input = await scene({ specs: [s], bots: [bot("engineer"), ops] });
    expect(cardTrouble(input, s.card)).toBe("no_bot");
    expect(opsActions(input).actions.map((a) => a.trouble)).toEqual(["no_bot"]);
  });

  it("waits_dead: a todo card that waits on a card that is missing", async () => {
    const s = spec(A, { status: "todo", source: cardSource({ status: "todo", waits: ["Gone"] }) });
    const input = await scene({ specs: [s], bots: [bot("engineer"), ops] });
    expect(cardTrouble(input, s.card)).toBe("waits_dead");
    const fine = spec(A, { status: "todo" });
    expect(
      cardTrouble(await scene({ specs: [fine], bots: [bot("engineer"), ops] }), fine.card),
    ).toBeNull();
  });

  it("seat_locked: a handed code card whose worktree Bot is not its owner, once unchanged for the wait", async () => {
    const handed = spec(A, {
      status: "todo",
      project: SLUG,
      source: cardSource({ status: "todo", handoff: [HANDOFF] }),
    });
    const bots = [bot("engineer"), bot("chief", [run(A)]), ops];
    const scope = { autoVault: false, autoIds: new Set([PROJECT_WS]) };
    const input = await scene({ specs: [handed], bots, ...scope });
    expect(cardTrouble(input, handed.card)).toBe("seat_locked");

    const wake = (MOD_S + SEAT_LOCK_S) * 1000;
    const fresh = await scene({ specs: [handed], bots, ...scope, nowMs: wake - 1_000 });
    expect(cardTrouble(fresh, handed.card)).toBeNull();
    expect(opsActions(fresh)).toEqual({ actions: [], nextAtMs: wake });

    const setBack = await scene({
      specs: [handed],
      bots,
      ...scope,
      nowMs: (MOD_S - 9 * 3600) * 1000,
    });
    expect(cardTrouble(setBack, handed.card)).toBe("seat_locked");

    const own = await scene({ specs: [handed], bots: [bot("engineer", [run(A)]), ops], ...scope });
    expect(cardTrouble(own, handed.card)).toBeNull();
    const running = await scene({
      specs: [handed],
      bots: [bot("engineer"), bot("chief", [run(A)]), bot("ops", [live(A)])],
      ...scope,
    });
    expect(cardTrouble(running, handed.card)).toBeNull();
  });

  it("check_capped and check_missing: a review card the Verifier failed three times, or ended without a verdict", async () => {
    const handoff = [REVIEW_HANDOFF];
    const failed = spec(A, {
      status: "review",
      source: cardSource({ status: "review", handoff, check: "Verdict: FAIL" }),
    });
    const key = await keyOf(handoffKeyText(failed.source ?? "") ?? "");
    const checkRun = (over: Partial<BotCardRun>): BotCardRun =>
      run(A, { kind: "check", review_key: key, started_at: iso(END - 60_000), ...over });
    const capped = await scene({
      specs: [failed],
      bots: [bot("verifier", [checkRun({ fixes: 2 })]), ops],
    });
    expect(cardTrouble(capped, failed.card)).toBe("check_capped");

    const open = spec(A, { status: "review", source: cardSource({ status: "review", handoff }) });
    const missing = await scene({
      specs: [open],
      bots: [bot("verifier", [checkRun({})]), ops],
    });
    expect(cardTrouble(missing, open.card)).toBe("check_missing");
    expect(opsActions(missing).actions.map((a) => a.trouble)).toEqual(["check_missing"]);

    const waiting = await scene({ specs: [open], bots: [bot("verifier"), ops] });
    expect(cardTrouble(waiting, open.card)).toBeNull();
  });
});

describe("opsActions, the gates", () => {
  const stalled = async (): Promise<BotCardRun> =>
    run(A, { session_id: await retrySessionOf(stoppedA) });
  const base = async (over: Partial<Parameters<typeof scene>[0]> = {}): Promise<HealInput> =>
    scene({
      specs: [stoppedA],
      bots: [bot("engineer", [await stalled()]), bot("ops")],
      ...over,
    });
  const opsId = async (): Promise<string> =>
    healAttemptId(WS, A, "ops", await opsKeyOf(stoppedA, "stalled"));

  it("delivers a troubled card to the Ops Bot when every gate holds", async () => {
    const input = await base();
    const { actions, nextAtMs } = opsActions(input);
    expect(actions.map((a) => [a.ref, a.trouble])).toEqual([[A, "stalled"]]);
    expect(nextAtMs).toBeNull();
    expect(healChip(input, stoppedA.card)).toBeNull();
    expect(healView(input)?.away.has(A)).toBe(true);
  });

  it("G1: needs a Bot on the Ops seat, and a card owned by ops is not delivered", async () => {
    const none = await scene({ specs: [stoppedA], bots: [bot("engineer", [await stalled()])] });
    expect(opsActions(none).actions).toEqual([]);
    expect(healView(none)?.away.has(A)).toBe(false);

    const own = spec(A, { owners: ["ops"] });
    const owned = await scene({
      specs: [own],
      bots: [bot("ops", [run(A, { session_id: await retrySessionOf(own) })])],
    });
    expect(cardTrouble(owned, own.card)).toBe("stalled");
    expect(opsActions(owned).actions).toEqual([]);
  });

  it("G2: needs the scope switch", async () => {
    expect(opsActions(await base({ autoVault: false })).actions).toEqual([]);
  });

  it("G3: waits while the Ops Bot has a live task run, and the card stays out of Needs you", async () => {
    const busy = await base({
      bots: [bot("engineer", [await stalled()]), bot("ops", [live("kanban/other.md")])],
    });
    expect(opsActions(busy).actions).toEqual([]);
    expect(healView(busy)?.away.has(A)).toBe(true);
  });

  it("G4: stops at six Ops task runs in 24 hours, and the card goes back to Needs you", async () => {
    const task = (n: number, ago: number): BotCardRun =>
      run(`kanban/o${n}.md`, { started_at: iso(NOW - ago), ended_at: iso(NOW - ago + 1_000) });
    const five = [1, 2, 3, 4, 5].map((n) => task(n, 3_600_000));
    const bots = async (runs: BotCardRun[]): Promise<BotRow[]> => [
      bot("engineer", [await stalled()]),
      bot("ops", runs),
    ];
    const under = await base({ bots: await bots([...five, task(6, 90_000_000)]) });
    expect(opsActions(under).actions.map((a) => a.ref)).toEqual([A]);
    const capped = await base({ bots: await bots([...five, task(6, 7_200_000)]) });
    expect(opsActions(capped).actions).toEqual([]);
    expect(healView(capped)?.away.has(A)).toBe(false);
  });

  it("G5: a card whose newest Handoff line is Ops's own is not delivered again, and shows ops_failed", async () => {
    const handedBack = spec(A, {
      source: cardSource({ handoff: ["- 2026-12-12 · ops · working · this card · tried · none"] }),
    });
    const input = await scene({
      specs: [handedBack],
      bots: [
        bot("engineer", [run(A, { session_id: await retrySessionOf(handedBack) })]),
        bot("ops"),
      ],
    });
    expect(cardTrouble(input, handedBack.card)).toBe("stalled");
    expect(opsActions(input).actions).toEqual([]);
    expect(healChip(input, handedBack.card)).toBe("ops_failed");
    expect(healView(input)?.away.has(A)).toBe(false);
  });

  it("G6: no delivery while Ops's newest run on the card ended at or after the card's last change", async () => {
    const ranBefore = bot("ops", [
      run(A, { ended_at: iso(NOW - 30_000), started_at: iso(NOW - 90_000) }),
    ]);
    const input = await base({ bots: [bot("engineer", [await stalled()]), ranBefore] });
    expect(opsActions(input).actions).toEqual([]);
    expect(healChip(input, stoppedA.card)).toBe("ops_failed");
    expect(healView(input)?.away.has(A)).toBe(false);

    const older = bot("ops", [
      run(A, { started_at: iso(END - 900_000), ended_at: iso((MOD_S - 60) * 1000) }),
    ]);
    const changedSince = await base({ bots: [bot("engineer", [await stalled()]), older] });
    expect(opsActions(changedSince).actions.map((a) => a.ref)).toEqual([A]);
  });

  it("G7: needs room under the cap of automatic runs", async () => {
    const input = await base({
      bots: [
        bot("engineer", [await stalled(), autoOn("kanban/x.md")]),
        bot("ops", [autoOn("kanban/y.md")]),
      ],
    });
    expect(opsActions(input).actions).toEqual([]);
  });

  it("G8: not a delivery the runner already asked for, and a refused or failed one shows ops_failed", async () => {
    const id = await opsId();
    const asked = await base({ memory: memory({ tried: [id] }) });
    expect(opsActions(asked).actions).toEqual([]);
    expect(healChip(asked, stoppedA.card)).toBeNull();
    expect(healView(asked)?.away.has(A)).toBe(true);

    const failed = await base({ memory: memory({ dead: [id] }) });
    expect(opsActions(failed).actions).toEqual([]);
    expect(healChip(failed, stoppedA.card)).toBe("ops_failed");
    expect(healView(failed)?.away.has(A)).toBe(false);
  });

  it("passes over a skipped attempt, and sends one card at a time, oldest change first", async () => {
    const second = spec(B, { modified: MOD_S - 100 });
    const bots = [
      bot("engineer", [await stalled(), run(B, { session_id: await retrySessionOf(second) })]),
      bot("ops"),
    ];
    const input = await scene({ specs: [stoppedA, second], bots });
    expect(opsActions(input).actions.map((a) => a.ref)).toEqual([B]);
    const skipped = await scene({
      specs: [stoppedA, second],
      bots,
      skip: new Set([healAttemptId(WS, B, "ops", await opsKeyOf(second, "stalled"))]),
    });
    expect(opsActions(skipped).actions.map((a) => a.ref)).toEqual([A]);
  });
});

describe("healChip", () => {
  it("ops_live comes first, then ops_failed, then retry_soon", async () => {
    const working = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [run(A)]), bot("ops", [live(A)])],
    });
    expect(healChip(working, stoppedA.card)).toBe("ops_live");

    const id = healAttemptId(WS, A, "ops", await opsKeyOf(stoppedA, "stalled"));
    const used = run(A, { session_id: await retrySessionOf(stoppedA) });
    const both = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [used]), bot("ops", [live(A)])],
      memory: memory({ dead: [id] }),
    });
    expect(healChip(both, stoppedA.card)).toBe("ops_live");
    const failed = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [used]), bot("ops")],
      memory: memory({ dead: [id] }),
    });
    expect(healChip(failed, stoppedA.card)).toBe("ops_failed");
    const soon = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [run(A)])],
      nowMs: END + 10_000,
    });
    expect(healChip(soon, stoppedA.card)).toBe("retry_soon");
  });

  it("a card with nothing to heal has no chip, and the view lists every chip by ref", async () => {
    const quiet = spec(B, { status: "done" });
    const input = await scene({
      specs: [stoppedA, quiet],
      bots: [bot("engineer", [run(A)]), bot("ops")],
      nowMs: END + 10_000,
    });
    expect(healChip(input, quiet.card)).toBeNull();
    expect([...(healView(input)?.chips ?? [])]).toEqual([[A, "retry_soon"]]);
  });
});

describe("healKeyTexts", () => {
  it("asks for the retry text, the start text of a handed card, the review text and the Ops text of a trouble", async () => {
    const handed = spec(A, {
      status: "todo",
      source: cardSource({ status: "todo", handoff: [HANDOFF] }),
    });
    const review = spec(B, {
      status: "review",
      source: cardSource({ status: "review", handoff: [REVIEW_HANDOFF] }),
    });
    const input = await scene({
      specs: [handed, review],
      bots: [
        bot("engineer", [run(A, { session_id: await retrySessionOf(handed) }), run(B)]),
        bot("ops"),
      ],
    });
    const { texts, sessionFor } = healKeyTexts(input);
    expect(texts.has(textOf(handed))).toBe(true);
    expect(texts.has(retryText(textOf(handed)))).toBe(true);
    expect(texts.has(handoffKeyText(review.source ?? "") ?? "")).toBe(true);
    expect(sessionFor).toContainEqual({ ref: A, text: retryText(textOf(handed)) });
    expect(sessionFor).toContainEqual({ ref: A, text: textOf(handed) });
    expect(sessionFor.map((s) => s.ref)).not.toContain(B);

    const stalledText = opsText(textOf(handed), "stalled");
    expect(texts.has(stalledText)).toBe(true);
    expect(sessionFor).toContainEqual({ ref: A, text: stalledText });
  });
});

describe("row 4a, a worker run its owner stopped", () => {
  const engineerWith = (runs: BotCardRun[]): BotRow => bot("engineer", runs);

  async function stays(input: HealInput, spec: Spec): Promise<void> {
    const view = healView(input);
    expect(view?.stopped.has(spec.card.ref)).toBe(true);
    expect(view?.away.has(spec.card.ref)).toBe(false);
    expect(view?.chips.has(spec.card.ref)).toBe(false);
    expect(cardTrouble(input, spec.card)).toBeNull();
    expect(healChip(input, spec.card)).toBeNull();
    expect(retryActions(input)).toEqual({ actions: [], nextAtMs: null });
    expect(opsActions(input).actions).toEqual([]);
  }

  it("a W marked stopped stays in Needs you: no retry, trouble, chip or away", async () => {
    const input = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A, { stopped: true })]), bot("ops")],
    });
    await stays(input, stoppedA);
  });

  it("the same when W's session is in memory.stopped, though the run carries no mark", async () => {
    const input = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A)]), bot("ops")],
      memory: memory({ stopped: [OLD_SESSION] }),
    });
    await stays(input, stoppedA);
  });

  it("with an empty memory, a stopped W at eight starts is not spent and a stopped retry run is not stalled", async () => {
    const eight = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A, { stopped: true, starts: MAX_CARD_STARTS })]), bot("ops")],
    });
    await stays(eight, stoppedA);

    const retried = await scene({
      specs: [stoppedA],
      bots: [
        engineerWith([run(A, { stopped: true, session_id: await retrySessionOf(stoppedA) })]),
        bot("ops"),
      ],
    });
    await stays(retried, stoppedA);
  });

  it("an owner-stopped todo card with no Bot gets no no_bot delivery", async () => {
    const todo = spec(A, { status: "todo", owners: ["chief"] });
    const input = await scene({
      specs: [todo],
      bots: [engineerWith([run(A, { stopped: true })]), bot("ops")],
    });
    await stays(input, todo);
  });

  it("a review card whose Verifier run its owner stopped gets no check_missing and no Ops attempt", async () => {
    const open = spec(A, {
      status: "review",
      source: cardSource({ status: "review", handoff: [REVIEW_HANDOFF] }),
    });
    const key = await keyOf(handoffKeyText(open.source ?? "") ?? "");
    const checkRun = (over: Partial<BotCardRun>): BotCardRun =>
      run(A, { kind: "check", review_key: key, started_at: iso(END - 60_000), ...over });
    const quiet = (input: HealInput): void => {
      expect(cardTrouble(input, open.card)).toBeNull();
      expect(healChip(input, open.card)).toBeNull();
      expect(healView(input)?.away.has(A)).toBe(false);
      expect(opsActions(input).actions).toEqual([]);
    };
    quiet(
      await scene({
        specs: [open],
        bots: [bot("verifier", [checkRun({ stopped: true })]), bot("ops")],
      }),
    );
    quiet(
      await scene({
        specs: [open],
        bots: [bot("verifier", [checkRun({})]), bot("ops")],
        memory: memory({ stopped: [OLD_SESSION] }),
      }),
    );

    const unmarked = await scene({
      specs: [open],
      bots: [bot("verifier", [checkRun({})]), bot("ops")],
    });
    expect(cardTrouble(unmarked, open.card)).toBe("check_missing");
  });

  it("an unmarked W still gets one retry, then stalled", async () => {
    const fresh = await scene({ specs: [stoppedA], bots: [engineerWith([run(A)]), bot("ops")] });
    expect(retryActions(fresh).actions).toHaveLength(1);
    const used = await scene({
      specs: [stoppedA],
      bots: [engineerWith([run(A, { session_id: await retrySessionOf(stoppedA) })]), bot("ops")],
    });
    expect(cardTrouble(used, stoppedA.card)).toBe("stalled");
  });
});

describe("no_bot names a seat", () => {
  const todo = (owners: string[]): Spec => spec(A, { status: "todo", owners });

  it("a todo card with no owner tag, or one for the human owner, gets no trouble and no delivery", async () => {
    for (const owners of [[], ["owner"]]) {
      const s = todo(owners);
      const input = await scene({ specs: [s], bots: [bot("engineer"), bot("ops")] });
      expect(cardTrouble(input, s.card)).toBeNull();
      expect(opsActions(input).actions).toEqual([]);
    }
  });

  it("a seat tag with no Bot still counts, with or without the owner tag beside it", async () => {
    for (const owners of [["writer"], ["owner", "writer"]]) {
      const s = todo(owners);
      const input = await scene({ specs: [s], bots: [bot("engineer"), bot("ops")] });
      expect(cardTrouble(input, s.card)).toBe("no_bot");
    }
    const served = todo(["owner", "engineer"]);
    const input = await scene({ specs: [served], bots: [bot("engineer"), bot("ops")] });
    expect(cardTrouble(input, served.card)).toBeNull();
  });
});

describe("a retry the server started", () => {
  const retryId = async (): Promise<string> =>
    healAttemptId(WS, A, "retry", await retryKeyOf(stoppedA));
  const withStarted = async (atMs: number): Promise<HealMemory> => {
    const id = await retryId();
    return memory({ tried: [id] }, [[id, atMs]]);
  };

  it("a later run of the card that ended after it counts as used: stalled, to Ops", async () => {
    const input = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [run(A)]), bot("ops")],
      memory: await withStarted(END - 1_000),
    });
    expect(cardTrouble(input, stoppedA.card)).toBe("stalled");
    expect(opsActions(input).actions.map((a) => a.trouble)).toEqual(["stalled"]);
  });

  it("a run that ended before it began is the run it retries: the card waits, no Ops", async () => {
    const input = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [run(A)]), bot("ops")],
      memory: await withStarted(END + 1_000),
    });
    expect(cardTrouble(input, stoppedA.card)).toBeNull();
    expect(opsActions(input).actions).toEqual([]);
    expect(retryActions(input).actions).toEqual([]);
  });
});

describe("an Ops answer used", () => {
  it("keeps the stranded worker and owner controls after Ops leaves the card unchanged", async () => {
    const retry = run(A, {
      auto: true,
      auto_kind: "retry",
      session_id: await retrySessionOf(stoppedA),
    });
    const input = await scene({
      specs: [stoppedA],
      bots: [
        { ...bot("engineer"), kanban_runs: [], kanban_workers: [retry] },
        { ...bot("ops"), kanban_runs: [run(A, { auto: true, auto_kind: "ops" })] },
      ],
    });
    expect(healChip(input, stoppedA.card)).toBe("ops_failed");
    expect(healView(input)?.stopped.has(A)).toBe(true);
    expect(healView(input)?.away.has(A)).toBe(false);
  });

  it("shows ops_failed and takes the card out of away", async () => {
    const used = run(A, { session_id: await retrySessionOf(stoppedA) });
    const id = healAttemptId(WS, A, "ops", await opsKeyOf(stoppedA, "stalled"));
    const input = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [used]), bot("ops")],
      memory: memory({ used: [id] }),
    });
    expect(opsActions(input).actions).toEqual([]);
    expect(healChip(input, stoppedA.card)).toBe("ops_failed");
    const view = healView(input);
    expect(view?.stopped.has(A)).toBe(true);
    expect(view?.away.has(A)).toBe(false);
  });
});

describe("a held kind", () => {
  const retrying = (held: HealKind[]): Promise<HealInput> =>
    scene({
      specs: [stoppedA],
      bots: [bot("engineer", [run(A)]), bot("ops")],
      held: new Set(held),
    });
  const troubled = async (held: HealKind[]): Promise<HealInput> =>
    scene({
      specs: [stoppedA],
      bots: [bot("engineer", [run(A, { session_id: await retrySessionOf(stoppedA) })]), bot("ops")],
      held: new Set(held),
    });

  it("a card waiting on a held retry is not away and shows no retry_soon", async () => {
    const view = healView(await retrying(["retry"]));
    expect(view?.stopped.has(A)).toBe(true);
    expect(view?.away.has(A)).toBe(false);
    expect(view?.chips.has(A)).toBe(false);

    const other = healView(await retrying(["ops"]));
    expect(other?.away.has(A)).toBe(true);
    expect(other?.chips.get(A)).toBe("retry_soon");
    const none = healView(await retrying([]));
    expect(none?.away.has(A)).toBe(true);
    expect(none?.chips.get(A)).toBe("retry_soon");
  });

  it("a troubled card waiting on a held Ops delivery is not away", async () => {
    const held = healView(await troubled(["ops"]));
    expect(held?.stopped.has(A)).toBe(true);
    expect(held?.away.has(A)).toBe(false);

    expect(healView(await troubled(["retry"]))?.away.has(A)).toBe(true);
    expect(healView(await troubled([]))?.away.has(A)).toBe(true);
  });
});

describe("workerSession", () => {
  it("is W's session when W ended, null for a live W or no W", async () => {
    const ended = await scene({ specs: [stoppedA], bots: [bot("engineer", [run(A)]), bot("ops")] });
    expect(workerSession(ended, A)).toBe(OLD_SESSION);
    const liveW = await scene({
      specs: [stoppedA],
      bots: [bot("engineer", [live(A)]), bot("ops")],
    });
    expect(workerSession(liveW, A)).toBeNull();
    const none = await scene({ specs: [stoppedA], bots: [bot("engineer"), bot("ops")] });
    expect(workerSession(none, A)).toBeNull();
  });
});

describe("Chief interventions", () => {
  it("gives one blocked question to Chief with a stable per-card session", async () => {
    const chief = bot("chief");
    const question = spec(A, { status: "blocked", source: cardSource({ status: "blocked" }) });
    const input = await scene({ specs: [question], bots: [chief, bot("ops")] });
    const key = await reviewKey("chief/question");
    const sessionId = await keyedSession(WS, A, key);
    expect(opsActions(input).actions).toMatchObject([
      { bot: chief, key, sessionId, trouble: "question" },
    ]);
    const next = await scene({
      specs: [question],
      bots: [bot("chief", [run(A, { session_id: sessionId })]), bot("ops")],
    });
    expect(opsActions(next).actions).toEqual([]);
  });
  it("asks Chief for a missing predicate, never the owner Bot", async () => {
    const card = spec(A, { status: "todo", source: "## Request\nA report\n" });
    const chief = bot("chief");
    const input = await scene({ specs: [card], bots: [bot("engineer"), bot("ops"), chief] });
    expect(opsActions(input).actions).toMatchObject([{ bot: chief, trouble: "no_predicate" }]);
  });
});
