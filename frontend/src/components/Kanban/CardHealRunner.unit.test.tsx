// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotCardRun, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { VaultMetadataItem } from "../../state/vaultApi";
import { HANG_GUARD_MS } from "../../testing/hangGuard";
import { TEAM } from "../Bots/team";
import { CardHealRunner, type CardHealRunnerProps, type HealLaunchResult } from "./CardHealRunner";
import { START_RETRY_MS } from "./CardStartRunner";
import type { HealView } from "./cardHeals";
import { keyedSession } from "./cardStarts";

// The real `crypto.subtle.digest` settles on its own native thread, outside vitest's fake timers
// (the WebCrypto timer lesson); stub it with `node:crypto`'s hash, still a real SHA-256, resolved
// as a plain microtask.
beforeEach(() => {
  vi.spyOn(crypto.subtle, "digest").mockImplementation(
    async (_algorithm, data) =>
      Uint8Array.from(
        createHash("sha256")
          .update(ArrayBuffer.isView(data) ? data : new Uint8Array(data))
          .digest(),
      ).buffer,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const WORKSPACE = "w1";
const A = "kanban/a.md";
const B = "kanban/b.md";
const C = "kanban/c.md";
const OLD_SESSION = "11111111-1111-4111-8111-111111111111";
const LATER = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-12T12:00:00.000Z");

type Retry = CardHealRunnerProps["retry"];
type Ops = CardHealRunnerProps["ops"];

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

/** Under fake timers: lets the read, the hashing and the passes that follow each other settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await flush();
}

/** Under fake timers (with `Date`): moves the clock, then lets what it started settle. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

function fakeClock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
}

const until = (check: () => void): Promise<void> => waitFor(check, { timeout: HANG_GUARD_MS });

const iso = (ms: number): string => new Date(ms).toISOString();

interface CardSpec {
  ref: string;
  status: string;
  owner: string;
  /** Listed modified time, in seconds. */
  modified: number;
}

/** A card the engineer's run ended `agoS` seconds ago: unchanged since ten seconds before that. */
function stoppedCard(ref: string, agoS: number): CardSpec {
  return {
    ref,
    status: "working",
    owner: "engineer",
    modified: Math.floor((Date.now() - agoS * 1000 - 10_000) / 1000),
  };
}

/** A todo card whose owner seat has no Bot: the `no_bot` trouble, so a delivery to Ops. */
function troubledCard(ref: string, olderS: number): CardSpec {
  return {
    ref,
    status: "todo",
    owner: "writer",
    modified: Math.floor(Date.now() / 1000) - olderS,
  };
}

const sourceOf = (card: CardSpec): string =>
  `---\ntype: card\nstatus: ${card.status}\nmodified: 2026-12-12\n---\n\n## Summary\nWhat: Do it.\n## Request\nDo it\n## Done when\n- [ ] It works\n`;

function metadataItem(card: CardSpec): VaultMetadataItem {
  return {
    ref: card.ref,
    state: "ready",
    reason: null,
    read_bytes: 1,
    display_metadata: {
      state: "ready",
      frontmatter_state: "ready",
      heading_state: "absent",
      display_title: null,
      title_source: null,
      tags: [`owner/${card.owner}`],
      type: "card",
      status: card.status,
    },
  };
}

function vault(cards: readonly CardSpec[], over: { partial?: boolean } = {}) {
  const find = (ref: string): CardSpec => {
    const card = cards.find((c) => c.ref === ref);
    if (!card) throw new Error(`no card ${ref}`);
    return card;
  };
  return {
    entries: vi.fn(async () => ({
      entries: cards.map(({ ref, modified }) => ({ ref, modified })),
      partial: over.partial ?? false,
      partial_reasons: over.partial ? ["deadline"] : [],
      omitted: 0,
    })),
    metadata: vi.fn(async (_id: string, wanted: readonly string[]) => ({
      items: wanted.map((ref) => metadataItem(find(ref))),
      partial: false,
      partial_reasons: [],
      read_bytes: wanted.length,
      omitted: 0,
    })),
    note: vi.fn(async (_id: string, ref: string) => ({
      note: { source: sourceOf(find(ref)), sha256: "a".repeat(64) },
    })),
  };
}

const seatProfileId = (seat: string): string => TEAM.find((s) => s.seat === seat)?.profileId ?? "";
function seatBot(seat: string, cardRuns: BotCardRun[] = []): BotRow {
  return {
    bot_id: `bot-${seat}`,
    profile_id: seatProfileId(seat),
    workspace_id: WORKSPACE,
    profile: {
      revision: 1,
      archived: false,
      identity: {
        name: seat,
        purpose: "",
        avatar_asset_id: null,
        accent: "blue",
        shape: "circle",
      },
    },
    card_runs: cardRuns,
  } as BotRow;
}

function endedRun(ref: string, agoS: number): BotCardRun {
  const end = Date.now() - agoS * 1000;
  return {
    ref,
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "ended",
    started_at: iso(end - 600_000),
    ended_at: iso(end),
    session_id: OLD_SESSION,
  };
}

const scheduler = { state: "running", attended: true, paused: false } as const;
function botsOf(bots: BotRow[]): Pick<BotsApi, "list"> {
  return { list: vi.fn(async () => ({ bots, scheduler, projects: [] })) };
}

/** The engineer, with its ended task runs, and an Ops Bot: A is stopped, B's trouble is for Ops. */
function team(runs: BotCardRun[]): BotRow[] {
  return [seatBot("engineer", runs), seatBot("ops")];
}

interface Rig {
  retry: ReturnType<typeof vi.fn<Retry>>;
  ops: ReturnType<typeof vi.fn<Ops>>;
  onHeal: ReturnType<typeof vi.fn<(view: HealView | null) => void>>;
}
function rig(retry: HealLaunchResult = "started", ops: HealLaunchResult = "started"): Rig {
  return {
    retry: vi.fn<Retry>().mockResolvedValue(retry),
    ops: vi.fn<Ops>().mockResolvedValue(ops),
    onHeal: vi.fn<(view: HealView | null) => void>(),
  };
}

function runner(
  api: ReturnType<typeof vault>,
  botsApi: Pick<BotsApi, "list">,
  r: Rig,
  over: Partial<CardHealRunnerProps> = {},
) {
  return (
    <CardHealRunner
      api={api}
      workspaceId={WORKSPACE}
      botsApi={botsApi}
      changes={0}
      online={true}
      autoIds={new Set<string>()}
      autoVault={true}
      retry={r.retry}
      ops={r.ops}
      onHeal={r.onHeal}
      {...over}
    />
  );
}

const refsOf = (calls: readonly [{ ref: string }, ...unknown[]][]): string[] =>
  calls.map(([action]) => action.ref);

describe("CardHealRunner, retries", () => {
  it("retries a stopped card once, to W's Bot, under its keyed retry session", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig();
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
    const [action, signal, sessionId] = r.retry.mock.calls[0] ?? [];
    expect(action?.ref).toBe(A);
    expect(action?.bot.bot_id).toBe("bot-engineer");
    expect(action?.key).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionId).toBe(action?.sessionId);
    expect(sessionId).toBe(await keyedSession(WORKSPACE, A, action?.key ?? ""));
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(view.container.innerHTML).toBe("");

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await until(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(r.ops).not.toHaveBeenCalled();
  });

  it("retries go before Ops, whatever the listing order", async () => {
    const order: string[] = [];
    // B (a trouble for Ops) is listed first and so is the older change.
    const api = vault([troubledCard(B, 3600), stoppedCard(A, 120)]);
    const r = rig();
    r.retry.mockImplementation(async (action) => {
      order.push(`retry:${action.ref}`);
      return "started";
    });
    r.ops.mockImplementation(async (action) => {
      order.push(`ops:${action.ref}`);
      return "started";
    });
    render(runner(api, botsOf(team([endedRun(A, 120)])), r));
    await until(() => expect(order).toHaveLength(2));
    expect(order).toEqual([`retry:${A}`, `ops:${B}`]);
  });

  it("waits RETRY_WAIT_S after the run ended, on one wake timer, then retries", async () => {
    fakeClock();
    // A ended 20 s ago (due in 40 s), B 10 s ago (due in 50 s).
    const api = vault([stoppedCard(A, 20), stoppedCard(B, 10)]);
    const botsApi = botsOf(team([endedRun(A, 20), endedRun(B, 10)]));
    const off = render(runner(api, botsApi, rig(), { autoVault: false }));
    await settle();
    const baseline = vi.getTimerCount();
    off.unmount();

    const r = rig();
    render(runner(api, botsApi, r));
    await settle();
    expect(r.retry).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(baseline + 1);

    await advance(40_000 - 1);
    expect(r.retry).not.toHaveBeenCalled();
    await advance(1);
    expect(refsOf(r.retry.mock.calls)).toEqual([A]);
    expect(vi.getTimerCount()).toBe(baseline + 1);

    await advance(10_000);
    expect(refsOf(r.retry.mock.calls)).toEqual([A, B]);
    expect(vi.getTimerCount()).toBe(baseline);
  });

  it("starts nothing offline, then the retry once the window is back online", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig();
    const view = render(runner(api, botsApi, r, { online: false }));
    await until(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(r.retry).not.toHaveBeenCalled();
    expect(r.ops).not.toHaveBeenCalled();
    expect(r.onHeal).not.toHaveBeenCalled();

    view.rerender(runner(api, botsApi, r, { online: true }));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
  });

  it("nothing is asked for when no vault and no project is switched on", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const r = rig();
    render(runner(api, botsOf(team([endedRun(A, 120)])), r, { autoVault: false }));
    await until(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(r.retry).not.toHaveBeenCalled();
    expect(r.onHeal).not.toHaveBeenCalled();
  });

  it("a partial listing starts nothing", async () => {
    const api = vault([stoppedCard(A, 120)], { partial: true });
    const r = rig();
    render(runner(api, botsOf(team([endedRun(A, 120)])), r));
    await until(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(r.retry).not.toHaveBeenCalled();
  });

  it("one launch is in flight at a time, then the next card's", async () => {
    const api = vault([stoppedCard(A, 120), stoppedCard(B, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120), endedRun(B, 120)]));
    const first = deferred<HealLaunchResult>();
    const r = rig();
    r.retry.mockReturnValueOnce(first.promise);
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await until(() => expect(api.entries).toHaveBeenCalledTimes(2));
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve("started"));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(2));
    expect(refsOf(r.retry.mock.calls)).toEqual([A, B]);
  });
});

describe("CardHealRunner, server answers", () => {
  it("busy: asked again on the next read with the same session, not at once", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig();
    r.retry.mockResolvedValueOnce("busy");
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(2));
    expect(r.retry.mock.calls[1]?.[2]).toBe(r.retry.mock.calls[0]?.[2]);
  });

  it("busy: asked again START_RETRY_MS later on the same read, once", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 120)]);
    const r = rig();
    r.retry.mockResolvedValueOnce("busy");
    render(runner(api, botsOf(team([endedRun(A, 120)])), r));
    await settle();
    expect(r.retry).toHaveBeenCalledTimes(1);

    await advance(START_RETRY_MS - 1);
    expect(r.retry).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(r.retry).toHaveBeenCalledTimes(2);
    expect(r.retry.mock.calls[1]?.[2]).toBe(r.retry.mock.calls[0]?.[2]);
    await advance(START_RETRY_MS);
    expect(r.retry).toHaveBeenCalledTimes(2);
    expect(api.entries).toHaveBeenCalledTimes(1);
  });

  it("a busy attempt and a due retry share one wake timer", async () => {
    fakeClock();
    // A is due now and answers busy (asked again in 60 s); B falls due in 30 s.
    const api = vault([stoppedCard(A, 120), stoppedCard(B, 30)]);
    const botsApi = botsOf(team([endedRun(A, 120), endedRun(B, 30)]));
    const off = render(runner(api, botsApi, rig(), { autoVault: false }));
    await settle();
    const baseline = vi.getTimerCount();
    off.unmount();

    const r = rig();
    r.retry.mockResolvedValueOnce("busy");
    render(runner(api, botsApi, r));
    await settle();
    expect(refsOf(r.retry.mock.calls)).toEqual([A]);
    expect(vi.getTimerCount()).toBe(baseline + 1);

    await advance(30_000);
    expect(refsOf(r.retry.mock.calls)).toEqual([A, B]);
    expect(vi.getTimerCount()).toBe(baseline + 1);

    await advance(START_RETRY_MS - 30_000);
    expect(refsOf(r.retry.mock.calls)).toEqual([A, B, A]);
  });

  it("held stops its own kind for the listing, not the other: a held retry still lets Ops go", async () => {
    const api = vault([stoppedCard(A, 120), troubledCard(B, 3600)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig("held", "started");
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.ops).toHaveBeenCalledTimes(1));
    expect(refsOf(r.ops.mock.calls)).toEqual([B]);
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);

    // A newer read asks the held retry again, with the same session.
    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(2));
    expect(r.retry.mock.calls[1]?.[2]).toBe(r.retry.mock.calls[0]?.[2]);
    expect(r.ops).toHaveBeenCalledTimes(1);
  });

  it("a held Ops delivery is asked again START_RETRY_MS later with the same session", async () => {
    fakeClock();
    const api = vault([troubledCard(B, 3600)]);
    const r = rig();
    r.ops.mockResolvedValueOnce("held");
    render(runner(api, botsOf(team([])), r));
    await settle();
    expect(r.ops).toHaveBeenCalledTimes(1);
    await advance(START_RETRY_MS - 1);
    expect(r.ops).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(r.ops).toHaveBeenCalledTimes(2);
    expect(r.ops.mock.calls[1]?.[2]).toBe(r.ops.mock.calls[0]?.[2]);
    expect(r.ops.mock.calls[0]?.[0].trouble).toBe("no_bot");
  });

  it("used: the retry's card turns stalled and goes to Ops; the retry is not asked again", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig("used", "started");
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.ops).toHaveBeenCalledTimes(1));
    const [action, , sessionId] = r.ops.mock.calls[0] ?? [];
    expect([action?.ref, action?.trouble, action?.bot.bot_id]).toEqual([A, "stalled", "bot-ops"]);
    expect(sessionId).toBe(await keyedSession(WORKSPACE, A, action?.key ?? ""));

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await until(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(r.ops).toHaveBeenCalledTimes(1);
  });

  it("spent (a start budget used up, as the server's auto_budget) sends the card to Ops as spent", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const r = rig("spent", "started");
    render(runner(api, botsOf(team([endedRun(A, 120)])), r));
    await until(() => expect(r.ops).toHaveBeenCalledTimes(1));
    expect(r.ops.mock.calls[0]?.[0].trouble).toBe("spent");
    expect(r.retry).toHaveBeenCalledTimes(1);
  });

  it("refused and a throwing retry are never asked again, and the card goes to Ops as stalled", async () => {
    for (const answer of ["refused", "throws"] as const) {
      const api = vault([stoppedCard(A, 120)]);
      const botsApi = botsOf(team([endedRun(A, 120)]));
      const r = rig("started", "started");
      if (answer === "refused") r.retry.mockResolvedValue("refused");
      else r.retry.mockRejectedValue(new Error("boom"));
      const view = render(runner(api, botsApi, r));
      await until(() => expect(r.ops).toHaveBeenCalledTimes(1));
      expect(r.ops.mock.calls[0]?.[0].trouble).toBe("stalled");

      view.rerender(runner(api, botsApi, r, { changes: 1 }));
      await until(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
      await flush();
      expect(r.retry).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it("a refused Ops delivery is not asked again and shows ops_failed", async () => {
    fakeClock();
    const api = vault([troubledCard(B, 3600)]);
    const botsApi = botsOf(team([]));
    const r = rig("started", "refused");
    const view = render(runner(api, botsApi, r));
    await settle();
    expect(r.ops).toHaveBeenCalledTimes(1);

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await settle();
    await advance(START_RETRY_MS * 2);
    expect(r.ops).toHaveBeenCalledTimes(1);
    expect(r.onHeal.mock.lastCall?.[0]?.chips.get(B)).toBe("ops_failed");
  });

  it("stopped (the owner stopped W's run): no second retry, no Ops, and the card leaves away and the chips", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig("stopped", "started");
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
    await until(() => {
      const last = r.onHeal.mock.lastCall?.[0];
      expect(last?.stopped.has(A)).toBe(true);
      expect(last?.away.has(A)).toBe(false);
      expect(last?.chips.has(A)).toBe(false);
    });

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await until(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(r.ops).not.toHaveBeenCalled();
  });

  it("started: a later run of the card that ends after the retry began counts the retry as used, so the card goes to Ops", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 120)]);
    let bots = team([endedRun(A, 120)]);
    const botsApi: Pick<BotsApi, "list"> = {
      list: vi.fn(async () => ({ bots, scheduler, projects: [] })),
    };
    const r = rig("started", "started");
    const view = render(runner(api, botsApi, r));
    await settle();
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(r.ops).not.toHaveBeenCalled();

    // Another Bot's run of the card, under another session, ends after the retry was asked.
    await advance(10_000);
    bots = [
      ...team([endedRun(A, 120)]),
      seatBot("desk", [{ ...endedRun(A, 0), session_id: LATER }]),
    ];
    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await settle();
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(r.ops).toHaveBeenCalledTimes(1);
    expect(r.ops.mock.calls[0]?.[0].trouble).toBe("stalled");
  });

  it("held (a retry): the card leaves away and the chips until the hold clears, then is asked again", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 120)]);
    const r = rig("started", "started");
    r.retry.mockResolvedValueOnce("held");
    render(runner(api, botsOf(team([endedRun(A, 120)])), r));
    await settle();
    expect(r.retry).toHaveBeenCalledTimes(1);
    const held = r.onHeal.mock.lastCall?.[0];
    expect(held?.stopped.has(A)).toBe(true);
    expect(held?.away.has(A)).toBe(false);
    expect(held?.chips.has(A)).toBe(false);

    await advance(START_RETRY_MS);
    expect(r.retry).toHaveBeenCalledTimes(2);
    expect(r.onHeal.mock.lastCall?.[0]?.away.has(A)).toBe(true);
  });

  it("held, persisting: across two reads and a busy-retry firing no view sent has the card away", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig("held", "started");
    const view = render(runner(api, botsApi, r));
    await settle();
    expect(r.retry).toHaveBeenCalledTimes(1);
    const seen = r.onHeal.mock.calls.length;

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await settle();
    await advance(START_RETRY_MS);
    view.rerender(runner(api, botsApi, r, { changes: 2 }));
    await settle();
    expect(botsApi.list).toHaveBeenCalledTimes(3);
    expect(r.retry.mock.calls.length).toBeGreaterThanOrEqual(3);
    const sent = r.onHeal.mock.calls.slice(seen).map(([v]) => v);
    expect(sent.every((v) => v !== null && !v.away.has(A) && !v.chips.has(A))).toBe(true);
  });

  it("unready (a Bot whose profile can't start a chat): that card alone leaves away and its chip, and is asked again", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 120), stoppedCard(B, 100)]);
    const r = rig("started", "started");
    r.retry.mockResolvedValueOnce("unready");
    render(runner(api, botsOf(team([endedRun(A, 120), endedRun(B, 100)])), r));
    await settle();
    expect(refsOf(r.retry.mock.calls)).toEqual([A, B]);
    const view = r.onHeal.mock.lastCall?.[0];
    expect(view?.stopped.has(A)).toBe(true);
    expect(view?.away.has(A)).toBe(false);
    expect(view?.chips.has(A)).toBe(false);
    expect(view?.away.has(B)).toBe(true);

    await advance(START_RETRY_MS);
    expect(refsOf(r.retry.mock.calls)).toEqual([A, B, A]);
    expect(r.onHeal.mock.lastCall?.[0]?.away.has(A)).toBe(true);
  });

  it("held (Ops): a stalled card waiting on Ops leaves away until the hold clears", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 120)]);
    const r = rig("used", "started");
    r.ops.mockResolvedValueOnce("held");
    render(runner(api, botsOf(team([endedRun(A, 120)])), r));
    await settle();
    expect(r.ops).toHaveBeenCalledTimes(1);
    const held = r.onHeal.mock.lastCall?.[0];
    expect(held?.stopped.has(A)).toBe(true);
    expect(held?.away.has(A)).toBe(false);

    await advance(START_RETRY_MS);
    expect(r.ops).toHaveBeenCalledTimes(2);
    expect(r.onHeal.mock.lastCall?.[0]?.away.has(A)).toBe(true);
  });

  it("a stopped Ops answer with no W counts as refused: not asked again, ops_failed", async () => {
    fakeClock();
    const api = vault([troubledCard(B, 3600)]);
    const botsApi = botsOf(team([]));
    const r = rig("started", "stopped");
    const view = render(runner(api, botsApi, r));
    await settle();
    expect(r.ops).toHaveBeenCalledTimes(1);

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await settle();
    await advance(START_RETRY_MS * 2);
    expect(r.ops).toHaveBeenCalledTimes(1);
    expect(r.onHeal.mock.lastCall?.[0]?.chips.get(B)).toBe("ops_failed");
  });

  it("no second delivery goes while Ops has one in flight", async () => {
    const api = vault([troubledCard(B, 3600), troubledCard(C, 1800)]);
    const botsApi = botsOf(team([]));
    const first = deferred<HealLaunchResult>();
    const r = rig();
    r.ops.mockReturnValueOnce(first.promise);
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.ops).toHaveBeenCalledTimes(1));
    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await until(() => expect(api.entries).toHaveBeenCalledTimes(2));
    await flush();
    expect(r.ops).toHaveBeenCalledTimes(1);
    expect(refsOf(r.ops.mock.calls)).toEqual([B]);
  });
});

describe("CardHealRunner, unmounting", () => {
  it("aborts the in-flight launch and starts nothing more", async () => {
    const api = vault([stoppedCard(A, 120), stoppedCard(B, 120)]);
    const first = deferred<HealLaunchResult>();
    const r = rig();
    r.retry.mockReturnValueOnce(first.promise);
    const view = render(runner(api, botsOf(team([endedRun(A, 120), endedRun(B, 120)])), r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
    const signal = r.retry.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);

    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => first.resolve("started"));
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);
  });

  it("a launch that settles after it with anything but started is asked again with its session", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const first = deferred<HealLaunchResult>();
    const r = rig();
    r.retry.mockReturnValueOnce(first.promise);
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
    view.unmount();
    // The claim may have landed before the abort: the card is neither dead nor given a new id.
    await act(async () => first.resolve("refused"));
    await flush();

    render(runner(api, botsApi, r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(2));
    expect(r.retry.mock.calls[1]?.[2]).toBe(r.retry.mock.calls[0]?.[2]);
  });

  it("a started card is not retried again after a remount", async () => {
    const api = vault([stoppedCard(A, 120)]);
    const botsApi = botsOf(team([endedRun(A, 120)]));
    const r = rig();
    const view = render(runner(api, botsApi, r));
    await until(() => expect(r.retry).toHaveBeenCalledTimes(1));
    view.unmount();
    render(runner(api, botsApi, r));
    await until(() => expect(api.entries).toHaveBeenCalledTimes(2));
    await flush();
    expect(r.retry).toHaveBeenCalledTimes(1);
  });

  it("drops the wake timer", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 20)]);
    const botsApi = botsOf(team([endedRun(A, 20)]));
    const off = render(runner(api, botsApi, rig(), { autoVault: false }));
    await settle();
    const baseline = vi.getTimerCount();
    off.unmount();

    const r = rig();
    const view = render(runner(api, botsApi, r));
    await settle();
    expect(vi.getTimerCount()).toBe(baseline + 1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(baseline);
    await advance(120_000);
    expect(r.retry).not.toHaveBeenCalled();
  });
});

describe("CardHealRunner, the heal view", () => {
  it("sends the view when it changes, once, and null on unmount", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 20)]);
    const botsApi = botsOf(team([endedRun(A, 20)]));
    const r = rig();
    const view = render(runner(api, botsApi, r));
    await settle();
    const last = r.onHeal.mock.lastCall?.[0];
    expect(last?.workspaceId).toBe(WORKSPACE);
    expect(last?.stopped.has(A)).toBe(true);
    expect(last?.away.has(A)).toBe(true);
    expect(last?.chips.get(A)).toBe("retry_soon");
    const sent = r.onHeal.mock.calls.length;

    view.rerender(runner(api, botsApi, r, { changes: 1 }));
    await settle();
    expect(botsApi.list).toHaveBeenCalledTimes(2);
    expect(r.onHeal).toHaveBeenCalledTimes(sent);

    view.unmount();
    expect(r.onHeal).toHaveBeenCalledTimes(sent + 1);
    expect(r.onHeal.mock.lastCall).toEqual([null]);
  });

  it("follows a retry that falls due: the chip goes and the card stays away", async () => {
    fakeClock();
    const api = vault([stoppedCard(A, 20)]);
    const r = rig();
    render(runner(api, botsOf(team([endedRun(A, 20)])), r));
    await settle();
    expect(r.onHeal.mock.lastCall?.[0]?.chips.get(A)).toBe("retry_soon");
    await advance(40_000);
    expect(r.retry).toHaveBeenCalledTimes(1);
    expect(r.onHeal.mock.lastCall?.[0]?.away.has(A)).toBe(true);
  });
});
