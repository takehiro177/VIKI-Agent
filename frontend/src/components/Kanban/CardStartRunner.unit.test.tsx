// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotCardRun, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { VaultApi, VaultMetadataItem } from "../../state/vaultApi";
import { TEAM } from "../Bots/team";
import {
  CardStartRunner,
  type CardStartRunnerProps,
  START_RETRY_MS,
  type StartLaunchResult,
} from "./CardStartRunner";
import { handoffKeyText } from "./kanbanBody";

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
const PROJECT_WS = "p1";
const SLUG = "demo";
const REFS = ["kanban/a.md", "kanban/b.md", "kanban/c.md"] as const;
const [A, B, C] = REFS;
const MODIFIED_S = Math.floor(Date.parse("2026-11-20T10:00:00.000Z") / 1000);
const AUTO = new Set([PROJECT_WS]) as ReadonlySet<string>;

type Launch = CardStartRunnerProps["launch"];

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

/** Under fake timers (setTimeout only): moves the clock, then lets what it started settle. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
}

const OWNER_CLOSED = "## Handoff\n- 2026-12-01 · owner · done · this card · approved · none\n";
function source(): string {
  return "---\ntype: card\nstatus: todo\nmodified: 2026-11-20\n---\n\n## Summary\nWhat: Do it.\n## Request\nDo it\n## Done when\n- [ ] It works\n";
}

function metadataItem(ref: string, plain = false, status = "todo"): VaultMetadataItem {
  return {
    ref,
    state: "ready",
    reason: null,
    read_bytes: 1,
    display_metadata: {
      state: "ready",
      frontmatter_state: "ready",
      heading_state: "absent",
      display_title: null,
      title_source: null,
      tags: plain ? ["owner/engineer"] : ["owner/engineer", `project/${SLUG}`],
      type: "card",
      status,
    },
  };
}

/** What a test may change between reads of one `vault`: a card's status, text and listed time. */
type Cards = Record<string, { status?: string; source?: string; modified?: number }>;

/** A vault whose kanban/ holds todo cards; each later ref is listed one second newer. `cards` (read
 * on every call) overrides a ref's status, file text or listed time. */
function vault(
  refs: readonly string[],
  over: { partial?: boolean; omitted?: number; plain?: boolean; cards?: Cards } = {},
) {
  const cards = over.cards ?? {};
  return {
    entries: vi.fn(async () => ({
      entries: refs.map((ref, index) => ({
        ref,
        modified: cards[ref]?.modified ?? MODIFIED_S + index,
      })),
      partial: over.partial ?? false,
      partial_reasons: over.partial ? ["deadline"] : [],
      omitted: over.omitted ?? 0,
    })),
    metadata: vi.fn(async (_id: string, wanted: readonly string[]) => ({
      items: wanted.map((ref) => metadataItem(ref, over.plain, cards[ref]?.status)),
      partial: false,
      partial_reasons: [],
      read_bytes: wanted.length,
      omitted: 0,
    })),
    note: vi.fn(async (_id: string, ref: string) => ({
      note: { source: cards[ref]?.source ?? source(), sha256: "a".repeat(64) },
    })),
  };
}

const seatProfileId = (seat: string): string => TEAM.find((s) => s.seat === seat)?.profileId ?? "";
function engineer(cardRuns: BotCardRun[] = []): BotRow {
  return {
    bot_id: "bot-engineer",
    profile_id: seatProfileId("engineer"),
    workspace_id: WORKSPACE,
    profile: {
      revision: 1,
      archived: false,
      identity: {
        name: "Engineer",
        purpose: "",
        avatar_asset_id: null,
        accent: "blue",
        shape: "circle",
      },
    },
    card_runs: cardRuns,
  } as BotRow;
}
function run(ref: string, over: Partial<BotCardRun> = {}): BotCardRun {
  return {
    ref,
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "live",
    started_at: "2026-12-06T09:00:00.000Z",
    ended_at: null,
    ...over,
  };
}

const scheduler = { state: "running", attended: true, paused: false } as const;
function botsOf(
  bots: BotRow[],
  projects = [{ workspace_id: PROJECT_WS, slug: SLUG }],
): Pick<BotsApi, "list"> {
  return { list: vi.fn(async () => ({ bots, scheduler, projects })) };
}

/** A Bots list the test can change between reads. */
function movingBots(initial: BotRow[]): {
  botsApi: Pick<BotsApi, "list">;
  set(bots: BotRow[]): void;
} {
  let bots = initial;
  return {
    botsApi: {
      list: vi.fn(async () => ({
        bots,
        scheduler,
        projects: [{ workspace_id: PROJECT_WS, slug: SLUG }],
      })),
    },
    set(next) {
      bots = next;
    },
  };
}

function props(
  over: Partial<CardStartRunnerProps> & Pick<CardStartRunnerProps, "api" | "botsApi" | "launch">,
): CardStartRunnerProps {
  return { workspaceId: WORKSPACE, changes: 0, online: true, autoIds: AUTO, ...over };
}

const refsOf = (launch: ReturnType<typeof vi.fn<Launch>>): string[] =>
  launch.mock.calls.map(([action]) => action.ref);

describe("CardStartRunner", () => {
  it("starts the oldest todo card with a fresh session id, a second read starts none again", async () => {
    const api = vault([B, A]);
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    // B is listed first, so older; both fit in the cap of 2.
    expect(refsOf(launch)).toEqual([B, A]);
    const [action, signal, sessionId] = launch.mock.calls[0] ?? [];
    expect(action?.bot.bot_id).toBe("bot-engineer");
    expect(action?.card.ref).toBe(B);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(launch.mock.calls[1]?.[2]).not.toBe(sessionId);
    expect(view.container.innerHTML).toBe("");

    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("never launches more than the cap from one read, whatever happens to the first", async () => {
    const api = vault([A, B, C]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    await flush();
    expect(refsOf(launch)).toEqual([A, B]);
  });

  it("a live auto run takes a slot, so one card more starts and then none", async () => {
    const api = vault([A, B, C]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const bots = [engineer([run("kanban/z.md", { auto: true })])];
    render(<CardStartRunner {...props({ api, botsApi: botsOf(bots), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();
    expect(refsOf(launch)).toEqual([A]);
  });

  it("does not start a card that has a run, or when the cap is full", async () => {
    const api = vault([A, B]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const withRun = botsOf([
      engineer([run(A, { state: "ended", ended_at: "2026-12-06T09:30:00.000Z" })]),
    ]);
    const view = render(<CardStartRunner {...props({ api, botsApi: withRun, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(refsOf(launch)).toEqual([B]);
    view.unmount();

    const full = vault([A, B]);
    const bots = [
      engineer([run("kanban/y.md", { auto: true }), run("kanban/z.md", { auto: true })]),
    ];
    const fullLaunch = vi.fn<Launch>().mockResolvedValue("started");
    render(
      <CardStartRunner {...props({ api: full, botsApi: botsOf(bots), launch: fullLaunch })} />,
    );
    await waitFor(() => expect(full.note).toHaveBeenCalledTimes(2));
    await flush();
    expect(fullLaunch).not.toHaveBeenCalled();
  });

  it("starts nothing when no project is switched on, or the Bot's project is not", async () => {
    const api = vault([A]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const botsApi = botsOf([engineer()]);
    const view = render(
      <CardStartRunner {...props({ api, botsApi, launch, autoIds: new Set<string>() })} />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();

    view.rerender(
      <CardStartRunner {...props({ api, botsApi, launch, autoIds: new Set(["p2"]) })} />,
    );
    await flush();
    expect(launch).not.toHaveBeenCalled();

    view.rerender(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  });

  it("launches a plain card (no project tag) only with autoVault, even with no project switched on", async () => {
    const api = vault([A], { plain: true });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const botsApi = botsOf([engineer()]);
    const none = new Set<string>();
    const view = render(<CardStartRunner {...props({ api, botsApi, launch, autoIds: none })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();

    view.rerender(
      <CardStartRunner {...props({ api, botsApi, launch, autoIds: none, autoVault: true })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(refsOf(launch)).toEqual([A]);
  });

  it("AC-10: the card's project tag picks the project, not its owner Bot", async () => {
    const api = vault([A]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    // The slug is registered under p2 (not switched on): nothing starts.
    const other = botsOf([engineer()], [{ workspace_id: "p2", slug: SLUG }]);
    const view = render(<CardStartRunner {...props({ api, botsApi: other, launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
    view.unmount();
    // Registered under the switched-on project p1: the Bot (with no folder of its own) starts it.
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  });

  it("a busy answer is tried again on the next read with the same session id, not at once", async () => {
    const api = vault([A]);
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(launch.mock.calls[1]?.[0].ref).toBe(A);
    // A2: the retry names the session the first try used, so the server can replay its claim.
    expect(launch.mock.calls[1]?.[2]).toBe(launch.mock.calls[0]?.[2]);

    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 2 })} />);
    await waitFor(() => expect(api.entries).toHaveBeenCalledTimes(3));
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("keeps the session id of a busy card across a remount, and gives other cards their own", async () => {
    const api = vault([A, B]);
    const botsApi = botsOf([engineer()]);
    const launch = vi
      .fn<Launch>()
      .mockResolvedValueOnce("busy")
      .mockResolvedValueOnce("started")
      .mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    const [first, second] = launch.mock.calls;
    expect(first?.[0].ref).toBe(A);
    expect(second?.[0].ref).toBe(B);
    expect(second?.[2]).not.toBe(first?.[2]);
    view.unmount();

    render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
    expect(launch.mock.calls[2]?.[0].ref).toBe(A);
    expect(launch.mock.calls[2]?.[2]).toBe(first?.[2]);
  });

  it("a started card is not offered again after a remount", async () => {
    const api = vault([A]);
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.unmount();
    render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(api.entries).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("a refused card is not asked again in this window, even after a remount, and gives its slot up", async () => {
    const api = vault([A, B, C]);
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("refused").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
    // A was refused and passed over, so B and C (the cap of 2) both start.
    expect(refsOf(launch)).toEqual([A, B, C]);
    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(3);

    view.unmount();
    render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(botsApi.list).toHaveBeenCalledTimes(3));
    await flush();
    expect(launch).toHaveBeenCalledTimes(3);
  });

  it("a failed start is not asked again, and a throwing launch counts as failed", async () => {
    const api = vault([A]);
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockRejectedValue(new Error("boom"));
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(api.entries).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("starts no second launch while one is in flight, then the next card's", async () => {
    const api = vault([A, B]);
    const botsApi = botsOf([engineer()]);
    const first = deferred<StartLaunchResult>();
    const launch = vi.fn<Launch>().mockReturnValueOnce(first.promise).mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(api.entries).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve("started"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(refsOf(launch)).toEqual([A, B]);
  });

  it("starts nothing offline, then the card once the window is back online", async () => {
    const api = vault([A]);
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch, online: false })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();

    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, online: true })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  });

  it("unmounting aborts the in-flight launch and starts nothing more", async () => {
    const api = vault([A, B]);
    const first = deferred<StartLaunchResult>();
    const launch = vi.fn<Launch>().mockReturnValueOnce(first.promise).mockResolvedValue("started");
    const view = render(
      <CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    const signal = launch.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);

    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => first.resolve("started"));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("a partial listing starts nothing", async () => {
    const api = vault([A], { partial: true });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
  });

  it("a listing with omitted cards starts nothing", async () => {
    const api = vault([A], { omitted: 1 });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
  });

  it("a stale read starts nothing until a clean read lands", async () => {
    // Fake timers keep the read loop's own retry from starting a pass between the steps.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const listing = {
      entries: [{ ref: A, modified: MODIFIED_S }],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    };
    const entries = vi
      .fn<VaultApi["entries"]>()
      .mockResolvedValueOnce(listing)
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(listing);
    const api = { ...vault([A]), entries };
    // No registered project until the read that fails a second time in a row, and so turns stale.
    const list = vi
      .fn<BotsApi["list"]>()
      .mockResolvedValueOnce({ bots: [engineer()], scheduler, projects: [] })
      .mockResolvedValueOnce({ bots: [engineer()], scheduler, projects: [] })
      .mockResolvedValue({
        bots: [engineer()],
        scheduler,
        projects: [{ workspace_id: PROJECT_WS, slug: SLUG }],
      });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const runner = (changes: number) => (
      <CardStartRunner {...props({ api, botsApi: { list }, launch, changes })} />
    );
    const view = render(runner(0));
    await flush();
    view.rerender(runner(1));
    await flush();
    view.rerender(runner(2));
    await flush();
    expect(entries).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenCalledTimes(3);
    expect(launch).not.toHaveBeenCalled();

    view.rerender(runner(3));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("a busy answer is tried again after START_RETRY_MS on the same read, with the same session id", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = vault([A]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    await advance(START_RETRY_MS - 1);
    expect(launch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[1]?.[2]).toBe(launch.mock.calls[0]?.[2]);
    await advance(START_RETRY_MS);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(api.entries).toHaveBeenCalledTimes(1);
  });

  it("a newer read tries a busy card at once and drops the older read's retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = vault([A]);
    const botsApi = botsOf([engineer()]);
    const launch = vi
      .fn<Launch>()
      .mockResolvedValueOnce("busy")
      .mockResolvedValueOnce("busy")
      .mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    await advance(10_000);
    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
    // The first read's retry would have come now; only the newer read's, 10 s later, is left.
    await advance(START_RETRY_MS - 10_000);
    expect(launch).toHaveBeenCalledTimes(2);
    await advance(10_000);
    expect(launch).toHaveBeenCalledTimes(3);
  });

  it("R2: a launch that settles after an unmount, with anything but started, keeps its session id and is asked again", async () => {
    const api = vault([A]);
    const botsApi = botsOf([engineer()]);
    const first = deferred<StartLaunchResult>();
    const launch = vi.fn<Launch>().mockReturnValueOnce(first.promise).mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.unmount();
    // The claim may have landed before the abort, so the card is neither dead nor given a new id.
    await act(async () => first.resolve("failed"));
    await flush();

    render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(launch.mock.calls[1]?.[0].ref).toBe(A);
    expect(launch.mock.calls[1]?.[2]).toBe(launch.mock.calls[0]?.[2]);
  });

  it("R2: a refusal that settles after an unmount is asked again too", async () => {
    const api = vault([A, B]);
    const botsApi = botsOf([engineer()]);
    const first = deferred<StartLaunchResult>();
    const second = deferred<StartLaunchResult>();
    const launch = vi
      .fn<Launch>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => first.resolve("refused"));
    await flush();
    render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(refsOf(launch)).toEqual([A, A]);
    await act(async () => second.resolve("started"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
    expect(refsOf(launch)).toEqual([A, A, B]);
  });

  it("R3: busy cards give up their slots on the same read, so a free card behind them is asked", async () => {
    const api = vault([A, B, C]);
    const botsApi = botsOf([engineer()]);
    const launch = vi
      .fn<Launch>()
      .mockResolvedValueOnce("busy")
      .mockResolvedValueOnce("busy")
      .mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
    expect(refsOf(launch)).toEqual([A, B, C]);
    await flush();
    expect(launch).toHaveBeenCalledTimes(3);
  });

  it("R3: a live automatic run still holds a slot, busy cards or not", async () => {
    const api = vault([A, B, C]);
    const bots = [engineer([run("kanban/z.md", { auto: true })])];
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf(bots), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    await flush();
    expect(refsOf(launch)).toEqual([A, B]);
  });

  it("R1: a lost answer whose claim landed is replayed on a remount that already lists the claim", async () => {
    const api = vault([A]);
    const moving = movingBots([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi: moving.botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();
    view.unmount();

    // The server's Start completed: the Bots list now carries A's live automatic claim.
    moving.set([engineer([run(A, { auto: true })])]);
    render(<CardStartRunner {...props({ api, botsApi: moving.botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(refsOf(launch)).toEqual([A, A]);
    expect(launch.mock.calls[1]?.[2]).toBe(launch.mock.calls[0]?.[2]);
  });

  it("R1: the replay also happens on the next read of one mount, with another live auto card and its own run not taking a slot", async () => {
    const api = vault([A]);
    const moving = movingBots([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi: moving.botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();

    moving.set([engineer([run("kanban/z.md", { auto: true }), run(A, { auto: true })])]);
    view.rerender(
      <CardStartRunner {...props({ api, botsApi: moving.botsApi, launch, changes: 1 })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(refsOf(launch)).toEqual([A, A]);
    expect(launch.mock.calls[1]?.[2]).toBe(launch.mock.calls[0]?.[2]);
  });

  it("R1: once the claim has ended, nothing is replayed and the kept session id is dropped", async () => {
    const api = vault([A]);
    const moving = movingBots([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi: moving.botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();

    moving.set([
      engineer([run(A, { auto: true, state: "ended", ended_at: "2026-12-06T09:02:00.000Z" })]),
    ]);
    view.rerender(
      <CardStartRunner {...props({ api, botsApi: moving.botsApi, launch, changes: 1 })} />,
    );
    await waitFor(() => expect(moving.botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    // The run is pruned later and the card reads never started: it gets a new session id.
    moving.set([engineer()]);
    view.rerender(
      <CardStartRunner {...props({ api, botsApi: moving.botsApi, launch, changes: 2 })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(launch.mock.calls[1]?.[2]).not.toBe(launch.mock.calls[0]?.[2]);
  });

  it("N1: a held answer stops the pass for that listing, then asks again after START_RETRY_MS with the same session id", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = vault([A, B, C]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("held").mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await flush();
    // Two more todo cards are free, yet none is asked on this listing.
    expect(refsOf(launch)).toEqual([A]);

    await advance(START_RETRY_MS - 1);
    expect(launch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(refsOf(launch)).toEqual([A, A, B]);
    expect(launch.mock.calls[1]?.[2]).toBe(launch.mock.calls[0]?.[2]);
  });

  it("N1: a held answer is asked again on the next read, and a second held stops that one too", async () => {
    const api = vault([A, B, C]);
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValue("held");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    await flush();
    expect(refsOf(launch)).toEqual([A, A]);
    expect(launch.mock.calls[1]?.[2]).toBe(launch.mock.calls[0]?.[2]);
  });

  it("unmounting drops the retry timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = vault([A]);
    const launch = vi.fn<Launch>().mockResolvedValue("busy");
    const view = render(
      <CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />,
    );
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
    view.unmount();
    await advance(START_RETRY_MS * 2);
    expect(launch).toHaveBeenCalledTimes(1);
  });
});

describe("CardStartRunner: hand-offs, keys and waits", () => {
  const DEP = "kanban/Dep.md";
  const ARCHIVED = "90-archive/kanban/Old.md";
  const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

  const handoffLine = (text: string): string =>
    `- 2026-12-10 · chief · todo · this card · ${text} · none`;
  function markedSource(over: { line?: string; waits?: string[] } = {}): string {
    const waits = over.waits ? [`waits: "${over.waits.map((n) => `[[${n}]]`).join(" ")}"`] : [];
    return [
      "---",
      "type: card",
      "status: todo",
      ...waits,
      "---",
      "",
      "## Summary",
      "What: Do it.",
      "",
      "## Request",
      "Do it",
      "## Done when",
      "- [ ] It works",
      "## Handoff",
      over.line ?? handoffLine("passed on"),
      "",
    ].join("\n");
  }
  /** The start key a marked card's state text hashes to (owner engineer). */
  function startKeyOf(text: string, waits: string[] = []): string {
    return sha(`${handoffKeyText(text) ?? ""}\nengineer\n${waits.join(",")}`);
  }
  /** The keyed session id, derived here with node:crypto (the app derives it in the window). */
  function sessionOf(ref: string, key: string): string {
    const head = Uint8Array.from(sha(`${WORKSPACE}\0${ref}\0${key}`).match(/../g) ?? [], (h) =>
      Number.parseInt(h, 16),
    ).slice(0, 16);
    head[6] = ((head[6] ?? 0) & 0x0f) | 0x40;
    head[8] = ((head[8] ?? 0) & 0x3f) | 0x80;
    const hex = [...head].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  it("a card with no hand-off marker starts unkeyed under a fresh session id", async () => {
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(
      <CardStartRunner {...props({ api: vault([A]), botsApi: botsOf([engineer()]), launch })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    const [action, , sessionId] = launch.mock.calls[0] ?? [];
    expect(action?.startKey).toBeNull();
    expect(action?.message).toBe("first");
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(crypto.subtle.digest).not.toHaveBeenCalled();
  });

  it("a hand-off card starts under its start key and the keyed session of that key", async () => {
    const text = markedSource();
    const api = vault([A], { cards: { [A]: { source: text } } });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    const [action, , sessionId] = launch.mock.calls[0] ?? [];
    expect(action?.startKey).toBe(startKeyOf(text));
    expect(action?.message).toBe("first");
    expect(sessionId).toBe(sessionOf(A, startKeyOf(text)));
  });

  it("row 6: a hand-off card starts only once its key has been hashed", async () => {
    const gate = deferred<void>();
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async (_algorithm, data) => {
      await gate.promise;
      return Uint8Array.from(
        createHash("sha256")
          .update(ArrayBuffer.isView(data) ? data : new Uint8Array(data))
          .digest(),
      ).buffer;
    });
    const api = vault([A], { cards: { [A]: { source: markedSource() } } });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
    await act(async () => gate.resolve());
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  });

  it("a refused key is not asked again, and a new hand-off gets a new key and a new session", async () => {
    const first = markedSource({ line: handoffLine("first pass") });
    const cards: Cards = { [A]: { source: first } };
    const api = vault([A], { cards });
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("refused").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    // The card is handed on again: a new Handoff line, a later change time.
    const second = markedSource({ line: handoffLine("second pass") });
    cards[A] = { source: second, modified: MODIFIED_S + 100 };
    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 2 })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    const [one, two] = launch.mock.calls;
    expect(one?.[0].startKey).toBe(startKeyOf(first));
    expect(two?.[0].startKey).toBe(startKeyOf(second));
    expect(two?.[0].startKey).not.toBe(one?.[0].startKey);
    expect(two?.[2]).toBe(sessionOf(A, startKeyOf(second)));
    expect(two?.[2]).not.toBe(one?.[2]);
  });

  it("a refused keyed attempt gives its slot up, so the card behind it starts", async () => {
    const marked = (n: string) => markedSource({ line: handoffLine(`pass ${n}`) });
    const cards: Cards = {
      [A]: { source: marked("a") },
      [B]: { source: marked("b") },
      [C]: { source: marked("c") },
    };
    const launch = vi.fn<Launch>().mockResolvedValueOnce("refused").mockResolvedValue("started");
    render(
      <CardStartRunner
        {...props({ api: vault([A, B, C], { cards }), botsApi: botsOf([engineer()]), launch })}
      />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
    expect(refsOf(launch)).toEqual([A, B, C]);
  });

  it("a replayed claim keeps its start key and message", async () => {
    const text = markedSource();
    const api = vault([A], { cards: { [A]: { source: text } } });
    const moving = movingBots([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi: moving.botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();

    // The claim landed: the Bots list now shows its live automatic task run.
    moving.set([engineer([run(A, { auto: true, session_id: launch.mock.calls[0]?.[2] ?? "" })])]);
    view.rerender(
      <CardStartRunner {...props({ api, botsApi: moving.botsApi, launch, changes: 1 })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    const [one, two] = launch.mock.calls;
    expect(two?.[0].startKey).toBe(startKeyOf(text));
    expect(two?.[0].startKey).toBe(one?.[0].startKey);
    expect(two?.[0].message).toBe("first");
    expect(two?.[2]).toBe(one?.[2]);
  });

  it("a started card forgets the kept sessions of its other keys", async () => {
    const cards: Cards = { [A]: { source: markedSource({ line: handoffLine("one") }) } };
    const api = vault([A], { cards });
    const moving = movingBots([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi: moving.botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();

    // The card is handed on again before the lost answer settled; the new key starts.
    cards[A] = { source: markedSource({ line: handoffLine("two") }), modified: MODIFIED_S + 100 };
    view.rerender(
      <CardStartRunner {...props({ api, botsApi: moving.botsApi, launch, changes: 1 })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    await flush();

    // Its claim is live now. The first key's kept session must not be replayed against it.
    moving.set([engineer([run(A, { auto: true })])]);
    view.rerender(
      <CardStartRunner {...props({ api, botsApi: moving.botsApi, launch, changes: 2 })} />,
    );
    await waitFor(() => expect(moving.botsApi.list).toHaveBeenCalledTimes(3));
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("keyed starts share the cap of two with live automatic runs", async () => {
    const marked = (n: string) => markedSource({ line: handoffLine(`pass ${n}`) });
    const cards: Cards = {
      [A]: { source: marked("a") },
      [B]: { source: marked("b") },
      [C]: { source: marked("c") },
    };
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(
      <CardStartRunner
        {...props({ api: vault([A, B, C], { cards }), botsApi: botsOf([engineer()]), launch })}
      />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    await flush();
    expect(refsOf(launch)).toEqual([A, B]);
    view.unmount();

    const one = vi.fn<Launch>().mockResolvedValue("started");
    const bots = [engineer([run("kanban/z.md", { auto: true })])];
    render(
      <CardStartRunner
        {...props({ api: vault([A, B, C], { cards }), botsApi: botsOf(bots), launch: one })}
      />,
    );
    await waitFor(() => expect(one).toHaveBeenCalledTimes(1));
    await flush();
    expect(refsOf(one)).toEqual([A]);
  });

  it("a card waits for a working card, then starts once it is done, keyed with its waits", async () => {
    const text = markedSource({ waits: ["Dep"] });
    const cards: Cards = { [A]: { source: text }, [DEP]: { status: "working" } };
    const api = vault([A, DEP], { cards });
    const botsApi = botsOf([engineer()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardStartRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).not.toHaveBeenCalled();

    cards[DEP] = { status: "done", source: OWNER_CLOSED, modified: MODIFIED_S + 50 };
    view.rerender(<CardStartRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch.mock.calls[0]?.[0].startKey).toBe(startKeyOf(text, ["Dep"]));
  });

  it("an archived card that is done lets the waiting card start; a cancelled one never does", async () => {
    const text = markedSource({ waits: ["Old"] });
    const cards: Cards = {
      [A]: { source: text },
      [ARCHIVED]: { status: "done", source: OWNER_CLOSED },
    };
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const api = vault([A, ARCHIVED], { cards });
    const view = render(
      <CardStartRunner {...props({ api, botsApi: botsOf([engineer()]), launch })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.unmount();

    const gone = vi.fn<Launch>().mockResolvedValue("started");
    const dead = vault([A, ARCHIVED], { cards: { ...cards, [ARCHIVED]: { status: "cancelled" } } });
    render(
      <CardStartRunner {...props({ api: dead, botsApi: botsOf([engineer()]), launch: gone })} />,
    );
    await waitFor(() => expect(dead.metadata).toHaveBeenCalledTimes(2));
    await flush();
    expect(gone).not.toHaveBeenCalled();
  });

  it("a review card counts as met only with a passed check on its current Handoff", async () => {
    const reviewLine = "- 2026-11-20 · writer · review · this card · ready · none";
    const reviewText = (verdict: string): string =>
      [
        "---",
        "type: card",
        "status: review",
        "---",
        "",
        "## Request",
        "Do it",
        "## Done when",
        "- [x] Done",
        "## Check",
        verdict,
        "",
        "## Handoff",
        reviewLine,
        "",
      ].join("\n");
    const key = sha(handoffKeyText(reviewText("Verdict: PASS")) ?? "");
    const check = run(DEP, {
      kind: "check",
      review_key: key,
      verdict: "PROVEN",
      proof_key: sha('["Do it","Done"]'),
      check_context: sha(JSON.stringify(["- [x] Done", reviewLine])),
      head_oid: "b".repeat(40),
      landing: "merged",
      state: "ended",
      started_at: "2026-11-20T09:59:00.000Z",
      ended_at: "2026-11-20T09:59:30.000Z",
    });
    const start = async (verdict: string, runs: BotCardRun[]) => {
      const cards: Cards = {
        [A]: { source: markedSource({ waits: ["Dep"] }) },
        [DEP]: { status: "review", source: reviewText(verdict) },
      };
      const api = vault([A, DEP], { cards });
      const launch = vi.fn<Launch>().mockResolvedValue("started");
      const view = render(
        <CardStartRunner
          {...props({
            api,
            botsApi: botsOf([
              engineer([]),
              {
                ...engineer(runs),
                bot_id: "review-bot",
                profile_id: "9b0e32bf-2d57-46d8-86ce-799a81ecb248",
              },
            ]),
            launch,
          })}
        />,
      );
      await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
      await flush();
      view.unmount();
      return launch;
    };
    expect(await start("Verdict: PASS", [check])).toHaveBeenCalledTimes(1);
    expect(
      await start("Verdict: PROVEN", [{ ...check, verdict: "NOT PROVEN" }]),
    ).not.toHaveBeenCalled();
  });
});

it("does not claim work advertised as server-run", async () => {
  const api = vault([A]);
  const fallback = botsOf([engineer()]);
  const botsApi: Pick<BotsApi, "list"> = {
    list: async () => ({ ...(await fallback.list()), card_runner: true }),
  };
  const launch = vi.fn<Launch>().mockResolvedValue("started");
  render(<CardStartRunner {...props({ api, botsApi, launch })} />);
  await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
  await flush();
  expect(launch).not.toHaveBeenCalled();
});

it("asks which plain cards wait for a first Start when the server starts the work", async () => {
  const api = vault([A], { plain: true });
  const fallback = botsOf([engineer()]);
  const botsApi: Pick<BotsApi, "list"> = {
    list: async () => ({ ...(await fallback.list()), card_runner: true }),
  };
  const launch = vi.fn<Launch>().mockResolvedValue("started");
  const onCheckStarts = vi
    .fn<NonNullable<CardStartRunnerProps["onCheckStarts"]>>()
    .mockRejectedValue(new Error("overloaded"));
  const base = props({ api, botsApi, launch, onCheckStarts, autoVault: true });
  const { rerender } = render(<CardStartRunner {...base} />);
  await waitFor(() =>
    expect(onCheckStarts).toHaveBeenCalledWith([{ ref: A, bot_id: "bot-engineer", auto: true }]),
  );
  await flush();
  expect(launch).not.toHaveBeenCalled();
  // Off for this vault: nothing would start by itself, so nothing is asked.
  onCheckStarts.mockClear();
  rerender(<CardStartRunner {...base} autoVault={false} changes={1} />);
  await flush();
  expect(onCheckStarts).not.toHaveBeenCalled();
});
